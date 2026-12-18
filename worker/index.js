// Stateless GitHub App OAuth 2.0 + PKCE auth handler for Travel Hub.
// Uses only standard Web APIs (Request/Response, fetch, Web Crypto) with zero
// runtime dependencies. Trip files and PDFs never pass through this Worker;
// the browser calls api.github.com directly using a short-lived in-memory ghu_
// token while the rotating ghr_ refresh token stays sealed in an HttpOnly cookie.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const HKDF_SALT = encoder.encode('travel-hub-auth-v1');
const PURPOSE_OAUTH = 'th-oauth-state-v1';
const PURPOSE_SESSION = 'th-session-v1';

const OAUTH_TTL_SEC = 600; // 10 minutes
const OAUTH_TTL_MS = OAUTH_TTL_SEC * 1000;
const CLOCK_SKEW_MS = 30_000;
const MAX_SESSION_TTL_SEC = 15_897_600; // 6 months (GitHub refresh_token_expires_in)
const NON_EXPIRING_TTL_SEC = 30 * 86_400; // 30 days fallback if token has no expiry
const REFRESH_SKEW_MS = 5 * 60 * 1000; // refresh ghu_ 5 minutes before expiry
const RACE_FRESH_MS = 60 * 1000; // accept another tab's refreshed token if >60s left
const MIN_SECRET_BYTES = 32;
const MAX_COOKIE_LEN = 4096;
const MAX_BODY_BYTES = 4096;
const UPSTREAM_TIMEOUT_MS = 10_000;
const REVOKE_TIMEOUT_MS = 5_000;
const USER_AGENT = 'travel-hub-auth';
const GITHUB_API_VERSION = '2022-11-28';

const ALLOWED_OAUTH_ERRORS = new Set([
  'access_denied',
  'redirect_uri_mismatch',
  'application_suspended',
  'temporarily_unavailable',
  'server_error',
  'unauthorized_client'
]);

const PERMANENT_REFRESH_ERRORS = new Set([
  'bad_refresh_token',
  'invalid_grant',
  'access_denied'
]);

const TRANSIENT_OR_CONFIG_ERRORS = new Set([
  'temporarily_unavailable',
  'server_error',
  'incorrect_client_credentials',
  'application_suspended'
]);

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'Pragma': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
};

function trimStr(val) {
  return typeof val === 'string' ? val.trim() : '';
}

function readConfig(env) {
  const clientId = trimStr(env?.GITHUB_CLIENT_ID);
  const clientSecret = trimStr(env?.GITHUB_CLIENT_SECRET);
  const sessionSecret = trimStr(env?.SESSION_SECRET);
  const rawSlug = trimStr(env?.GITHUB_APP_SLUG).toLowerCase();
  const appSlug = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(rawSlug) ? rawSlug : '';
  const configured = Boolean(
    clientId &&
    clientSecret &&
    encoder.encode(sessionSecret).byteLength >= MIN_SECRET_BYTES
  );
  return { configured, clientId, clientSecret, sessionSecret, appSlug };
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str) {
  if (typeof str !== 'string' || !str || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const rem = str.length % 4;
  if (rem === 1) return null;
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + (rem ? '='.repeat(4 - rem) : '');
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function randomBase64Url(byteLen) {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

async function sha256Base64Url(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return bytesToBase64Url(new Uint8Array(digest));
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = encoder.encode(a);
  const bb = encoder.encode(b);
  const len = Math.max(ba.length, bb.length);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (i < ba.length ? ba[i] : 0) ^ (i < bb.length ? bb[i] : 0);
  }
  return diff === 0;
}

async function deriveAesKey(secret, purpose) {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    'HKDF',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: HKDF_SALT,
      info: encoder.encode(purpose)
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function sealJson(payload, secret, purpose) {
  const key = await deriveAesKey(secret, purpose);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plaintext = encoder.encode(JSON.stringify(payload));
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(purpose) },
    key,
    plaintext
  );
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(ctBuf))}`;
}

async function unsealJson(token, secret, purpose) {
  if (typeof token !== 'string' || !token || token.length > MAX_COOKIE_LEN) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const iv = base64UrlToBytes(parts[1]);
  const ct = base64UrlToBytes(parts[2]);
  if (!iv || iv.byteLength !== 12 || !ct || ct.byteLength < 16) return null;
  try {
    const key = await deriveAesKey(secret, purpose);
    const ptBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(purpose) },
      key,
      ct
    );
    const parsed = JSON.parse(decoder.decode(ptBuf));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function isLocalHttp(url) {
  return (
    url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')
  );
}

function shouldUseSecureCookie(url) {
  return url.protocol === 'https:' || !isLocalHttp(url);
}

function cookieNames(secure) {
  const prefix = secure ? '__Secure-' : '';
  return {
    oauth: `${prefix}th_oauth`,
    session: `${prefix}th_session`
  };
}

function parseCookies(header) {
  const map = new Map();
  if (!header) return map;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (!name || map.has(name)) continue;
    map.set(name, part.slice(idx + 1).trim());
  }
  return map;
}

function serializeCookie(name, value, { maxAge, secure }) {
  const safeAge = Math.max(0, Math.floor(maxAge));
  const attrs = [
    `${name}=${value}`,
    'Path=/auth',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${safeAge}`
  ];
  if (safeAge === 0) attrs.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

function clearCookie(name, secure) {
  return serializeCookie(name, '', { maxAge: 0, secure });
}

function makeHeaders(extra = {}, cookies = []) {
  const headers = new Headers(SECURITY_HEADERS);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  for (const c of cookies) headers.append('Set-Cookie', c);
  return headers;
}

function jsonResponse(status, body, { cookies = [], extra = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: makeHeaders({ 'Content-Type': 'application/json; charset=utf-8', ...extra }, cookies)
  });
}

function redirectResponse(location, cookies = []) {
  return new Response(null, {
    status: 302,
    headers: makeHeaders({ Location: location }, cookies)
  });
}

function methodNotAllowed(allow) {
  return jsonResponse(405, { error: 'method_not_allowed' }, { extra: { Allow: allow } });
}

function checkSameOriginPost(request, url) {
  const origin = request.headers.get('Origin');
  if (!origin || origin !== url.origin) return false;
  const sfs = request.headers.get('Sec-Fetch-Site');
  if (sfs && sfs !== 'same-origin') return false;
  return true;
}

function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  return undefined;
}

function parsePositiveInt(val) {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

function sanitizeAvatarUrl(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 512) return '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    return u.toString();
  } catch {
    return '';
  }
}

function buildSession(tokenData, user, nowMs) {
  const expiresIn = parsePositiveInt(tokenData.expires_in);
  const rt = typeof tokenData.refresh_token === 'string' && tokenData.refresh_token
    ? tokenData.refresh_token
    : null;
  const rtExpiresIn = rt ? parsePositiveInt(tokenData.refresh_token_expires_in) : null;
  const exp = expiresIn ? nowMs + expiresIn * 1000 : null;
  const rtExp = rt && rtExpiresIn ? nowMs + rtExpiresIn * 1000 : null;
  let maxAge;
  if (rt) {
    maxAge = Math.min(rtExpiresIn || MAX_SESSION_TTL_SEC, MAX_SESSION_TTL_SEC);
  } else if (expiresIn) {
    maxAge = Math.min(expiresIn, MAX_SESSION_TTL_SEC);
  } else {
    maxAge = NON_EXPIRING_TTL_SEC;
  }
  return {
    session: { v: 1, at: tokenData.access_token, exp, rt, rtExp, user },
    maxAge
  };
}

function isValidSession(s) {
  if (!s || s.v !== 1) return false;
  if (typeof s.at !== 'string' || !s.at) return false;
  if (s.exp !== null && (typeof s.exp !== 'number' || !Number.isFinite(s.exp))) return false;
  if (s.rt !== null && (typeof s.rt !== 'string' || !s.rt)) return false;
  if (s.rtExp !== null && (typeof s.rtExp !== 'number' || !Number.isFinite(s.rtExp))) return false;
  if (!s.user || typeof s.user !== 'object' || typeof s.user.login !== 'string' || !s.user.login) return false;
  return true;
}

async function readOptionalJsonBody(request) {
  const contentLen = request.headers.get('Content-Length');
  if (contentLen && Number(contentLen) > MAX_BODY_BYTES) {
    return { ok: false };
  }
  let text = '';
  try {
    text = await request.text();
  } catch {
    return { ok: false };
  }
  if (encoder.encode(text).byteLength > MAX_BODY_BYTES) return { ok: false };
  if (!text.trim()) return { ok: true, value: {} };
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
    return { ok: true, value: parsed };
  } catch {
    return { ok: false };
  }
}

async function postGithubToken(fetchImpl, githubOrigin, params) {
  const res = await fetchImpl(`${githubOrigin}/login/oauth/access_token`, {
    method: 'POST',
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT
    },
    body: new URLSearchParams(params).toString(),
    signal: timeoutSignal(UPSTREAM_TIMEOUT_MS)
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { res, data };
}

function handleConfig(request, cfg, githubOrigin) {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  if (!cfg.configured) {
    return jsonResponse(200, {
      enabled: false,
      configured: false,
      appSlug: null,
      installUrl: null
    });
  }
  return jsonResponse(200, {
    enabled: true,
    configured: true,
    appSlug: cfg.appSlug || null,
    installUrl: cfg.appSlug
      ? `${githubOrigin}/apps/${encodeURIComponent(cfg.appSlug)}/installations/new`
      : null
  });
}

async function handleLogin(request, url, cfg, { nowMs, githubOrigin, secure, names }) {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  if (!cfg.configured) {
    return redirectResponse(`${url.origin}/?auth_error=not_configured`);
  }
  const state = randomBase64Url(32);
  const verifier = randomBase64Url(32); // 43 base64url chars (RFC 7636: 43-128)
  const challenge = await sha256Base64Url(verifier);
  const sealed = await sealJson({ v: 1, state, verifier, iat: nowMs }, cfg.sessionSecret, PURPOSE_OAUTH);

  const authUrl = new URL('/login/oauth/authorize', githubOrigin);
  authUrl.searchParams.set('client_id', cfg.clientId);
  authUrl.searchParams.set('redirect_uri', `${url.origin}/auth/callback`);
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');

  return redirectResponse(authUrl.toString(), [
    serializeCookie(names.oauth, sealed, { maxAge: OAUTH_TTL_SEC, secure })
  ]);
}

async function handleCallback(request, url, cfg, { fetchImpl, nowMs, githubOrigin, githubApiOrigin, secure, names }) {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const clearOauth = clearCookie(names.oauth, secure);
  if (!cfg.configured) {
    return redirectResponse(`${url.origin}/?auth_error=not_configured`, [clearOauth]);
  }

  const oauthErr = url.searchParams.get('error');
  if (oauthErr) {
    const safeErr = ALLOWED_OAUTH_ERRORS.has(oauthErr) ? oauthErr : 'oauth_error';
    return redirectResponse(`${url.origin}/?auth_error=${safeErr}`, [clearOauth]);
  }

  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  const setupAction = url.searchParams.get('setup_action') || '';

  // Guard against login CSRF when a user starts directly from
  // github.com/apps/<slug>/installations/new (no state/PKCE cookie).
  if (setupAction === 'install' || setupAction === 'update' || setupAction === 'request') {
    if (!code) {
      return redirectResponse(`${url.origin}/?auth=installed`, [clearOauth]);
    }
    if (!state) {
      return redirectResponse(`${url.origin}/auth/login`, [clearOauth]);
    }
  }

  const cookies = parseCookies(request.headers.get('Cookie'));
  const pending = await unsealJson(cookies.get(names.oauth), cfg.sessionSecret, PURPOSE_OAUTH);
  const pendingValid = Boolean(
    pending &&
    pending.v === 1 &&
    typeof pending.state === 'string' &&
    typeof pending.verifier === 'string' &&
    typeof pending.iat === 'number' &&
    nowMs >= pending.iat - CLOCK_SKEW_MS &&
    nowMs - pending.iat <= OAUTH_TTL_MS
  );

  if (
    !code || code.length > 512 ||
    !state || state.length > 512 ||
    !pendingValid ||
    !timingSafeEqualStr(state, pending.state)
  ) {
    return redirectResponse(`${url.origin}/?auth_error=state_mismatch`, [clearOauth]);
  }

  let tokenRes;
  let tokenData;
  try {
    ({ res: tokenRes, data: tokenData } = await postGithubToken(fetchImpl, githubOrigin, {
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: `${url.origin}/auth/callback`,
      code_verifier: pending.verifier
    }));
  } catch {
    return redirectResponse(`${url.origin}/?auth_error=token_exchange_failed`, [clearOauth]);
  }

  if (
    !tokenRes.ok ||
    !tokenData ||
    tokenData.error ||
    typeof tokenData.access_token !== 'string' ||
    !tokenData.access_token
  ) {
    const errCode = tokenData?.error === 'bad_verification_code'
      ? 'code_expired'
      : (tokenData?.error === 'redirect_uri_mismatch' ? 'redirect_uri_mismatch' : 'token_exchange_failed');
    return redirectResponse(`${url.origin}/?auth_error=${errCode}`, [clearOauth]);
  }

  let userData;
  try {
    const userRes = await fetchImpl(`${githubApiOrigin}/user`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${tokenData.access_token}`,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': GITHUB_API_VERSION,
        'User-Agent': USER_AGENT
      },
      signal: timeoutSignal(UPSTREAM_TIMEOUT_MS)
    });
    if (!userRes.ok) {
      return redirectResponse(`${url.origin}/?auth_error=user_fetch_failed`, [clearOauth]);
    }
    userData = await userRes.json();
  } catch {
    return redirectResponse(`${url.origin}/?auth_error=user_fetch_failed`, [clearOauth]);
  }

  if (!userData || typeof userData.login !== 'string' || !userData.login || typeof userData.id !== 'number') {
    return redirectResponse(`${url.origin}/?auth_error=user_fetch_failed`, [clearOauth]);
  }

  const user = {
    login: userData.login.slice(0, 100),
    id: userData.id,
    name: typeof userData.name === 'string' ? userData.name.trim().slice(0, 120) : '',
    avatar_url: sanitizeAvatarUrl(userData.avatar_url)
  };

  const { session, maxAge } = buildSession(tokenData, user, nowMs);
  const sealedSession = await sealJson(session, cfg.sessionSecret, PURPOSE_SESSION);

  return redirectResponse(`${url.origin}/?auth=ok`, [
    clearOauth,
    serializeCookie(names.session, sealedSession, { maxAge, secure })
  ]);
}

async function handleToken(request, url, cfg, { fetchImpl, nowMs, githubOrigin, secure, names }) {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  if (!checkSameOriginPost(request, url)) {
    return jsonResponse(403, { error: 'forbidden_origin' });
  }
  if (!cfg.configured) {
    return jsonResponse(503, { error: 'auth_not_configured' });
  }

  const parsedBody = await readOptionalJsonBody(request);
  if (!parsedBody.ok) {
    return jsonResponse(400, { error: 'invalid_request' });
  }
  const force = parsedBody.value.force === true;
  const failedToken = typeof parsedBody.value.failedToken === 'string'
    ? parsedBody.value.failedToken
    : '';

  const cookies = parseCookies(request.headers.get('Cookie'));
  const rawSession = cookies.get(names.session);
  if (!rawSession) {
    return jsonResponse(401, { authenticated: false });
  }

  const session = await unsealJson(rawSession, cfg.sessionSecret, PURPOSE_SESSION);
  if (!isValidSession(session)) {
    return jsonResponse(
      401,
      { authenticated: false, reason: 'invalid_session' },
      { cookies: [clearCookie(names.session, secure)] }
    );
  }

  // Race guard: if another tab already rotated the single-use refresh token,
  // reuse the newly stored access token instead of rotating again.
  if (
    force &&
    failedToken &&
    !timingSafeEqualStr(session.at, failedToken) &&
    (!session.exp || session.exp - nowMs > RACE_FRESH_MS)
  ) {
    return jsonResponse(200, {
      authenticated: true,
      access_token: session.at,
      expires_at: session.exp,
      user: session.user
    });
  }

  if (!force && (!session.exp || session.exp - nowMs > REFRESH_SKEW_MS)) {
    return jsonResponse(200, {
      authenticated: true,
      access_token: session.at,
      expires_at: session.exp,
      user: session.user
    });
  }

  if (!session.rt || (session.rtExp && session.rtExp <= nowMs)) {
    if (!force && session.exp && session.exp > nowMs) {
      return jsonResponse(200, {
        authenticated: true,
        access_token: session.at,
        expires_at: session.exp,
        user: session.user
      });
    }
    return jsonResponse(
      401,
      { authenticated: false, reason: 'expired' },
      { cookies: [clearCookie(names.session, secure)] }
    );
  }

  let tokenRes;
  let tokenData;
  try {
    ({ res: tokenRes, data: tokenData } = await postGithubToken(fetchImpl, githubOrigin, {
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: session.rt
    }));
  } catch {
    return jsonResponse(502, { error: 'upstream_unavailable' });
  }

  const ghErr = typeof tokenData?.error === 'string' ? tokenData.error : '';
  if (tokenRes.status >= 500 || tokenRes.status === 429 || TRANSIENT_OR_CONFIG_ERRORS.has(ghErr)) {
    return jsonResponse(502, { error: 'upstream_unavailable' });
  }

  if (
    PERMANENT_REFRESH_ERRORS.has(ghErr) ||
    tokenRes.status === 400 ||
    tokenRes.status === 401
  ) {
    return jsonResponse(
      401,
      { authenticated: false, reason: 'refresh_failed' },
      { cookies: [clearCookie(names.session, secure)] }
    );
  }

  if (!tokenRes.ok || ghErr || typeof tokenData?.access_token !== 'string' || !tokenData.access_token) {
    return jsonResponse(502, { error: 'upstream_unavailable' });
  }

  const { session: nextSession, maxAge } = buildSession(tokenData, session.user, nowMs);
  const sealed = await sealJson(nextSession, cfg.sessionSecret, PURPOSE_SESSION);

  return jsonResponse(
    200,
    {
      authenticated: true,
      access_token: nextSession.at,
      expires_at: nextSession.exp,
      user: nextSession.user
    },
    { cookies: [serializeCookie(names.session, sealed, { maxAge, secure })] }
  );
}

async function handleLogout(request, url, cfg, { fetchImpl, githubApiOrigin, secure, names }) {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  if (!checkSameOriginPost(request, url)) {
    return jsonResponse(403, { error: 'forbidden_origin' });
  }

  const clearCookies = [
    clearCookie(names.session, secure),
    clearCookie(names.oauth, secure)
  ];

  let revoked = false;
  if (cfg.configured) {
    const cookies = parseCookies(request.headers.get('Cookie'));
    const session = await unsealJson(cookies.get(names.session), cfg.sessionSecret, PURPOSE_SESSION);
    if (session && typeof session.at === 'string' && session.at) {
      try {
        // Revoke only this device's token (/token), not /grant (which signs out all devices).
        const basic = bytesToBase64(encoder.encode(`${cfg.clientId}:${cfg.clientSecret}`));
        const res = await fetchImpl(
          `${githubApiOrigin}/applications/${encodeURIComponent(cfg.clientId)}/token`,
          {
            method: 'DELETE',
            headers: {
              'Authorization': `Basic ${basic}`,
              'Accept': 'application/vnd.github+json',
              'Content-Type': 'application/json',
              'X-GitHub-Api-Version': GITHUB_API_VERSION,
              'User-Agent': USER_AGENT
            },
            body: JSON.stringify({ access_token: session.at }),
            signal: timeoutSignal(REVOKE_TIMEOUT_MS)
          }
        );
        revoked = res.status === 204;
      } catch {
        revoked = false;
      }
    }
  }

  return jsonResponse(200, { ok: true, revoked }, { cookies: clearCookies });
}

export async function handleRequest(request, env = {}, deps = {}) {
  const url = new URL(request.url);
  if (url.pathname !== '/auth' && !url.pathname.startsWith('/auth/')) {
    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not found', {
      status: 404,
      headers: makeHeaders({ 'Content-Type': 'text/plain; charset=utf-8' })
    });
  }

  const cfg = readConfig(env);
  const secure = shouldUseSecureCookie(url);
  const ctx = {
    fetchImpl: deps.fetchImpl || globalThis.fetch,
    nowMs: typeof deps.now === 'function' ? deps.now() : Date.now(),
    githubOrigin: deps.githubOrigin || 'https://github.com',
    githubApiOrigin: deps.githubApiOrigin || 'https://api.github.com',
    secure,
    names: cookieNames(secure)
  };

  switch (url.pathname) {
    case '/auth/config':
      return handleConfig(request, cfg, ctx.githubOrigin);
    case '/auth/login':
      return handleLogin(request, url, cfg, ctx);
    case '/auth/callback':
      return handleCallback(request, url, cfg, ctx);
    case '/auth/token':
      return handleToken(request, url, cfg, ctx);
    case '/auth/logout':
      return handleLogout(request, url, cfg, ctx);
    default:
      return jsonResponse(404, { error: 'not_found' });
  }
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  }
};
