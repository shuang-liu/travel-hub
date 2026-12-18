import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handleRequest } from '../worker/index.js';

const BASE_ENV = {
  GITHUB_CLIENT_ID: 'Iv23liTestClientId',
  GITHUB_CLIENT_SECRET: 'super-secret-client-secret-value',
  GITHUB_APP_SLUG: 'travel-hub-demo',
  SESSION_SECRET: '0123456789abcdef0123456789abcdef-extra-entropy'
};

const ORIGIN = 'https://travel-hub.example.workers.dev';
const LOCAL_ORIGIN = 'http://127.0.0.1:8787';

function getSetCookies(res) {
  return res.headers.getSetCookie();
}

function findCookie(res, name) {
  const prefix = `${name}=`;
  const raw = getSetCookies(res).find((c) => c.startsWith(prefix));
  if (!raw) return null;
  const value = raw.slice(prefix.length).split(';')[0];
  return { raw, value };
}

function assertSecurityHeaders(res) {
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(res.headers.get('content-security-policy') || '', /default-src 'none'/);
}

function sha256B64Url(s) {
  return createHash('sha256').update(s).digest('base64url');
}

function jsonRes(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

async function completeLogin({
  origin = ORIGIN,
  env = BASE_ENV,
  nowMs = 1_797_550_000_000,
  tokenPayload = {
    access_token: 'ghu_initial_token',
    expires_in: 28800,
    refresh_token: 'ghr_initial_refresh',
    refresh_token_expires_in: 15897600,
    token_type: 'bearer',
    scope: ''
  },
  userPayload = {
    login: 'octocat',
    id: 42,
    name: 'The Octocat',
    avatar_url: 'https://avatars.githubusercontent.com/u/42?v=4'
  }
} = {}) {
  const secure = origin.startsWith('https:');
  const oauthName = secure ? '__Secure-th_oauth' : 'th_oauth';
  const sessionName = secure ? '__Secure-th_session' : 'th_session';

  const loginRes = await handleRequest(new Request(`${origin}/auth/login`), env, { now: () => nowMs });
  assert.equal(loginRes.status, 302);
  const authLoc = new URL(loginRes.headers.get('location'));
  const state = authLoc.searchParams.get('state');
  const challenge = authLoc.searchParams.get('code_challenge');
  const oauthCookie = findCookie(loginRes, oauthName);
  assert.ok(oauthCookie?.value);

  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url) === 'https://github.com/login/oauth/access_token') {
      return jsonRes(200, tokenPayload);
    }
    if (String(url) === 'https://api.github.com/user') {
      return jsonRes(200, userPayload);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const cbRes = await handleRequest(
    new Request(`${origin}/auth/callback?code=test-code-123&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: `${oauthName}=${oauthCookie.value}` }
    }),
    env,
    { fetchImpl, now: () => nowMs + 1000 }
  );

  return { loginRes, authLoc, state, challenge, oauthCookie, cbRes, calls, oauthName, sessionName };
}

describe('GET /auth/config', () => {
  it('returns enabled config and installUrl when configured', async () => {
    const res = await handleRequest(new Request(`${ORIGIN}/auth/config`), BASE_ENV);
    assert.equal(res.status, 200);
    assertSecurityHeaders(res);
    const body = await res.json();
    assert.deepEqual(body, {
      enabled: true,
      configured: true,
      appSlug: 'travel-hub-demo',
      installUrl: 'https://github.com/apps/travel-hub-demo/installations/new'
    });
  });

  it('omits installUrl when slug is absent or invalid', async () => {
    const res = await handleRequest(
      new Request(`${ORIGIN}/auth/config`),
      { ...BASE_ENV, GITHUB_APP_SLUG: '../evil?x=1' }
    );
    const body = await res.json();
    assert.equal(body.enabled, true);
    assert.equal(body.appSlug, null);
    assert.equal(body.installUrl, null);
  });

  it('fails closed without leaking secret names when unconfigured or short secret', async () => {
    for (const env of [
      {},
      { ...BASE_ENV, GITHUB_CLIENT_SECRET: '' },
      { ...BASE_ENV, SESSION_SECRET: 'too-short' }
    ]) {
      const res = await handleRequest(new Request(`${ORIGIN}/auth/config`), env);
      assert.equal(res.status, 200);
      assertSecurityHeaders(res);
      const text = await res.text();
      assert.doesNotMatch(text, /SESSION_SECRET|GITHUB_CLIENT/);
      assert.deepEqual(JSON.parse(text), {
        enabled: false,
        configured: false,
        appSlug: null,
        installUrl: null
      });
    }
  });
});

describe('GET /auth/login and /auth/callback', () => {
  it('starts OAuth with state, PKCE S256, no scope, and Secure cookie on HTTPS', async () => {
    const { loginRes, authLoc, challenge, oauthCookie, cbRes, calls, oauthName, sessionName } = await completeLogin();
    assertSecurityHeaders(loginRes);
    assert.equal(authLoc.origin + authLoc.pathname, 'https://github.com/login/oauth/authorize');
    assert.equal(authLoc.searchParams.get('client_id'), BASE_ENV.GITHUB_CLIENT_ID);
    assert.equal(authLoc.searchParams.get('redirect_uri'), `${ORIGIN}/auth/callback`);
    assert.equal(authLoc.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authLoc.searchParams.has('scope'), false);
    assert.match(oauthCookie.raw, /Path=\/auth/);
    assert.match(oauthCookie.raw, /HttpOnly/);
    assert.match(oauthCookie.raw, /SameSite=Lax/);
    assert.match(oauthCookie.raw, /Max-Age=600/);
    assert.match(oauthCookie.raw, /Secure/);

    assert.equal(cbRes.status, 302);
    assertSecurityHeaders(cbRes);
    assert.equal(cbRes.headers.get('location'), `${ORIGIN}/?auth=ok`);

    // Verify PKCE verifier matches S256 challenge and is 43 RFC 7636 chars
    assert.equal(calls.length, 2);
    const params = new URLSearchParams(calls[0].init.body);
    const verifier = params.get('code_verifier');
    assert.equal(verifier.length, 43);
    assert.equal(sha256B64Url(verifier), challenge);
    assert.equal(params.get('code'), 'test-code-123');
    assert.equal(params.get('client_secret'), BASE_ENV.GITHUB_CLIENT_SECRET);
    assert.equal(params.get('redirect_uri'), `${ORIGIN}/auth/callback`);

    // Verify /user call used Bearer token
    assert.equal(calls[1].init.headers.Authorization, 'Bearer ghu_initial_token');

    // Verify oauth cookie cleared and session cookie sealed (no plaintext tokens, < 4KB)
    const clearedOauth = findCookie(cbRes, oauthName);
    assert.match(clearedOauth.raw, /Max-Age=0/);
    const sessionCookie = findCookie(cbRes, sessionName);
    assert.ok(sessionCookie?.value.startsWith('v1.'));
    assert.ok(sessionCookie.raw.length < 2048);
    assert.doesNotMatch(sessionCookie.value, /ghu_|ghr_|octocat/);
    assert.match(sessionCookie.raw, /Path=\/auth/);
    assert.match(sessionCookie.raw, /HttpOnly/);
    assert.match(sessionCookie.raw, /SameSite=Lax/);
    assert.match(sessionCookie.raw, /Max-Age=15897600/);
    assert.match(sessionCookie.raw, /Secure/);
  });

  it('omits Secure flag and __Secure- prefix only on local HTTP', async () => {
    const { oauthCookie, cbRes, sessionName } = await completeLogin({ origin: LOCAL_ORIGIN });
    assert.equal(sessionName, 'th_session');
    assert.doesNotMatch(oauthCookie.raw, /;\s*Secure/);
    const sc = findCookie(cbRes, 'th_session');
    assert.ok(sc?.value);
    assert.doesNotMatch(sc.raw, /;\s*Secure/);

    // Non-localhost HTTP still fails safe with Secure
    const remoteHttp = await handleRequest(new Request('http://example.com/auth/login'), BASE_ENV);
    const rc = findCookie(remoteHttp, '__Secure-th_oauth');
    assert.ok(rc);
    assert.match(rc.raw, /;\s*Secure/);
  });

  it('sanitizes non-https avatar_url', async () => {
    const { cbRes, sessionName } = await completeLogin({
      userPayload: { login: 'octocat', id: 42, name: 'Octo', avatar_url: 'javascript:alert(1)' }
    });
    const sc = findCookie(cbRes, sessionName);
    const tokRes = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: `${sessionName}=${sc.value}` }
      }),
      BASE_ENV,
      { now: () => 1_797_550_005_000 }
    );
    const body = await tokRes.json();
    assert.equal(body.user.avatar_url, '');
  });

  it('rejects tampered, expired, missing, and mismatched oauth state and clears cookie', async () => {
    const nowMs = 1_797_550_000_000;
    const loginRes = await handleRequest(new Request(`${ORIGIN}/auth/login`), BASE_ENV, { now: () => nowMs });
    const state = new URL(loginRes.headers.get('location')).searchParams.get('state');
    const oc = findCookie(loginRes, '__Secure-th_oauth').value;
    const tampered = oc.slice(0, -2) + (oc.endsWith('AA') ? 'BB' : 'AA');
    let called = false;
    const fetchImpl = async () => { called = true; throw new Error('should not call'); };

    const cases = [
      { qs: `code=abc&state=wrong`, cookie: `__Secure-th_oauth=${oc}`, t: nowMs + 1000 },
      { qs: `code=abc&state=${state}`, cookie: `__Secure-th_oauth=${tampered}`, t: nowMs + 1000 },
      { qs: `code=abc&state=${state}`, cookie: `__Secure-th_oauth=${oc}`, t: nowMs + 601_000 },
      { qs: `code=abc&state=${state}`, cookie: '', t: nowMs + 1000 },
      { qs: `state=${state}`, cookie: `__Secure-th_oauth=${oc}`, t: nowMs + 1000 }
    ];
    for (const c of cases) {
      const res = await handleRequest(
        new Request(`${ORIGIN}/auth/callback?${c.qs}`, { headers: c.cookie ? { Cookie: c.cookie } : {} }),
        BASE_ENV,
        { fetchImpl, now: () => c.t }
      );
      assert.equal(res.status, 302);
      assert.equal(res.headers.get('location'), `${ORIGIN}/?auth_error=state_mismatch`);
      assert.match(findCookie(res, '__Secure-th_oauth').raw, /Max-Age=0/);
    }
    assert.equal(called, false);
  });

  it('cannot confuse an oauth cookie for a session cookie (distinct HKDF/AAD purpose)', async () => {
    const loginRes = await handleRequest(new Request(`${ORIGIN}/auth/login`), BASE_ENV);
    const oc = findCookie(loginRes, '__Secure-th_oauth').value;
    const res = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: `__Secure-th_session=${oc}` }
      }),
      BASE_ENV
    );
    assert.equal(res.status, 401);
    assert.match(findCookie(res, '__Secure-th_session').raw, /Max-Age=0/);
  });

  it('handles allowlisted and unknown OAuth error params', async () => {
    const r1 = await handleRequest(new Request(`${ORIGIN}/auth/callback?error=access_denied`), BASE_ENV);
    assert.equal(r1.headers.get('location'), `${ORIGIN}/?auth_error=access_denied`);
    assert.match(findCookie(r1, '__Secure-th_oauth').raw, /Max-Age=0/);

    const r2 = await handleRequest(new Request(`${ORIGIN}/auth/callback?error=<script>`), BASE_ENV);
    assert.equal(r2.headers.get('location'), `${ORIGIN}/?auth_error=oauth_error`);
  });

  it('bounces direct setup_action=install with code (no state) to /auth/login without exchanging code', async () => {
    let called = false;
    const fetchImpl = async () => { called = true; throw new Error('must not exchange'); };
    const r1 = await handleRequest(
      new Request(`${ORIGIN}/auth/callback?code=attacker-code&installation_id=99&setup_action=install`),
      BASE_ENV,
      { fetchImpl }
    );
    assert.equal(r1.status, 302);
    assert.equal(r1.headers.get('location'), `${ORIGIN}/auth/login`);
    assert.equal(called, false);

    // setup_action=update without code -> /?auth=installed
    const r2 = await handleRequest(
      new Request(`${ORIGIN}/auth/callback?installation_id=99&setup_action=update`),
      BASE_ENV,
      { fetchImpl }
    );
    assert.equal(r2.status, 302);
    assert.equal(r2.headers.get('location'), `${ORIGIN}/?auth=installed`);

    // setup_action=install WITH forged state -> rejected as state_mismatch
    const r3 = await handleRequest(
      new Request(`${ORIGIN}/auth/callback?code=attacker-code&state=forged&setup_action=install`),
      BASE_ENV,
      { fetchImpl }
    );
    assert.equal(r3.status, 302);
    assert.equal(r3.headers.get('location'), `${ORIGIN}/?auth_error=state_mismatch`);
    assert.equal(called, false);
  });

  it('maps bad_verification_code to code_expired on callback', async () => {
    const { cbRes } = await completeLogin({
      tokenPayload: { error: 'bad_verification_code' }
    });
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get('location'), `${ORIGIN}/?auth_error=code_expired`);
  });

  it('redirects cleanly when unconfigured', async () => {
    const r = await handleRequest(new Request(`${ORIGIN}/auth/login`), {});
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), `${ORIGIN}/?auth_error=not_configured`);
  });
});

describe('POST /auth/token', () => {
  it('enforces method and CSRF checks (Origin + Sec-Fetch-Site)', async () => {
    const getRes = await handleRequest(new Request(`${ORIGIN}/auth/token`), BASE_ENV);
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.get('allow'), 'POST');

    const noOrigin = await handleRequest(new Request(`${ORIGIN}/auth/token`, { method: 'POST' }), BASE_ENV);
    assert.equal(noOrigin.status, 403);

    const badOrigin = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, { method: 'POST', headers: { Origin: 'https://evil.example' } }),
      BASE_ENV
    );
    assert.equal(badOrigin.status, 403);

    const badSfs = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'cross-site' }
      }),
      BASE_ENV
    );
    assert.equal(badSfs.status, 403);
  });

  it('returns 503 when unconfigured and 401 when cookie missing or tampered', async () => {
    const uncfg = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, { method: 'POST', headers: { Origin: ORIGIN } }),
      {}
    );
    assert.equal(uncfg.status, 503);

    const missing = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, { method: 'POST', headers: { Origin: ORIGIN } }),
      BASE_ENV
    );
    assert.equal(missing.status, 401);
    assert.equal(findCookie(missing, '__Secure-th_session'), null);

    const tampered = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: '__Secure-th_session=v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBB' }
      }),
      BASE_ENV
    );
    assert.equal(tampered.status, 401);
    assert.match(findCookie(tampered, '__Secure-th_session').raw, /Max-Age=0/);
  });

  it('serves fresh ghu_ from cookie with zero GitHub calls and never exposes ghr_', async () => {
    const t0 = 1_797_550_000_000;
    const { cbRes, sessionName } = await completeLogin({ nowMs: t0 });
    const sc = findCookie(cbRes, sessionName).value;
    let calls = 0;
    const res = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', Cookie: `${sessionName}=${sc}` }
      }),
      BASE_ENV,
      { fetchImpl: async () => { calls++; throw new Error('unexpected'); }, now: () => t0 + 3600_000 }
    );
    assert.equal(res.status, 200);
    assertSecurityHeaders(res);
    assert.equal(calls, 0);
    const text = await res.text();
    assert.doesNotMatch(text, /ghr_/);
    const body = JSON.parse(text);
    assert.equal(body.authenticated, true);
    assert.equal(body.access_token, 'ghu_initial_token');
    assert.equal(body.expires_at, t0 + 1000 + 28800_000);
    assert.equal(body.user.login, 'octocat');
    assert.equal(findCookie(res, sessionName), null);
  });

  it('rotates refresh token when within 5 minutes of expiry', async () => {
    const t0 = 1_797_550_000_000;
    const { cbRes, sessionName } = await completeLogin({ nowMs: t0 });
    const sc = findCookie(cbRes, sessionName).value;
    const nearExp = t0 + 1000 + 28800_000 - 4 * 60_000;
    let seenParams = null;

    const res = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: `${sessionName}=${sc}` }
      }),
      BASE_ENV,
      {
        now: () => nearExp,
        fetchImpl: async (url, init) => {
          assert.equal(String(url), 'https://github.com/login/oauth/access_token');
          seenParams = new URLSearchParams(init.body);
          return jsonRes(200, {
            access_token: 'ghu_rotated_2',
            expires_in: 28800,
            refresh_token: 'ghr_rotated_2',
            refresh_token_expires_in: 15897600
          });
        }
      }
    );
    assert.equal(res.status, 200);
    assert.equal(seenParams.get('grant_type'), 'refresh_token');
    assert.equal(seenParams.get('refresh_token'), 'ghr_initial_refresh');
    const body = await res.json();
    assert.equal(body.access_token, 'ghu_rotated_2');
    assert.equal(body.user.login, 'octocat');
    const nextCookie = findCookie(res, sessionName);
    assert.ok(nextCookie?.value && nextCookie.value !== sc);

    // Race guard: another tab sends force=true with the old failedToken -> reuse ghu_rotated_2 without calling GitHub
    let raceCalls = 0;
    const raceRes = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          Cookie: `${sessionName}=${nextCookie.value}`
        },
        body: JSON.stringify({ force: true, failedToken: 'ghu_initial_token' })
      }),
      BASE_ENV,
      { now: () => nearExp + 500, fetchImpl: async () => { raceCalls++; throw new Error('unexpected'); } }
    );
    assert.equal(raceRes.status, 200);
    assert.equal(raceCalls, 0);
    assert.equal((await raceRes.json()).access_token, 'ghu_rotated_2');
  });

  it('clears cookie on bad_refresh_token (even HTTP 200) and keeps cookie on 5xx/network error', async () => {
    const t0 = 1_797_550_000_000;
    const { cbRes, sessionName } = await completeLogin({ nowMs: t0 });
    const sc = findCookie(cbRes, sessionName).value;
    const expiredAt = t0 + 30_000_000;

    // 500 upstream -> 502, keep cookie
    const r500 = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: `${sessionName}=${sc}` }
      }),
      BASE_ENV,
      { now: () => expiredAt, fetchImpl: async () => new Response('boom', { status: 500 }) }
    );
    assert.equal(r500.status, 502);
    assert.equal(findCookie(r500, sessionName), null);

    // Network error -> 502, keep cookie
    const rNet = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: `${sessionName}=${sc}` }
      }),
      BASE_ENV,
      { now: () => expiredAt, fetchImpl: async () => { throw new TypeError('offline'); } }
    );
    assert.equal(rNet.status, 502);
    assert.equal(findCookie(rNet, sessionName), null);

    // incorrect_client_credentials -> 502, keep cookie so fixing secret preserves sessions
    const rCred = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: `${sessionName}=${sc}` }
      }),
      BASE_ENV,
      { now: () => expiredAt, fetchImpl: async () => jsonRes(200, { error: 'incorrect_client_credentials' }) }
    );
    assert.equal(rCred.status, 502);
    assert.equal(findCookie(rCred, sessionName), null);

    // bad_refresh_token -> 401, clear cookie
    const rBad = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: `${sessionName}=${sc}` }
      }),
      BASE_ENV,
      { now: () => expiredAt, fetchImpl: async () => jsonRes(200, { error: 'bad_refresh_token' }) }
    );
    assert.equal(rBad.status, 401);
    assert.equal((await rBad.json()).reason, 'refresh_failed');
    assert.match(findCookie(rBad, sessionName).raw, /Max-Age=0/);

    // Expired refresh token -> 401 without calling GitHub, clear cookie
    const rRtExp = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: `${sessionName}=${sc}` }
      }),
      BASE_ENV,
      { now: () => t0 + 16_000_000_000, fetchImpl: async () => { throw new Error('unexpected'); } }
    );
    assert.equal(rRtExp.status, 401);
    assert.equal((await rRtExp.json()).reason, 'expired');
    assert.match(findCookie(rRtExp, sessionName).raw, /Max-Age=0/);
  });

  it('forces rotation when failedToken matches the cookie token', async () => {
    const t0 = 1_797_550_000_000;
    const { cbRes, sessionName } = await completeLogin({ nowMs: t0 });
    const sc = findCookie(cbRes, sessionName).value;
    let calls = 0;
    const res = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          Cookie: `${sessionName}=${sc}`
        },
        body: JSON.stringify({ force: true, failedToken: 'ghu_initial_token' })
      }),
      BASE_ENV,
      {
        now: () => t0 + 10_000,
        fetchImpl: async () => {
          calls++;
          return jsonRes(200, {
            access_token: 'ghu_forced_2',
            expires_in: 28800,
            refresh_token: 'ghr_forced_2',
            refresh_token_expires_in: 15897600
          });
        }
      }
    );
    assert.equal(res.status, 200);
    assert.equal(calls, 1);
    assert.equal((await res.json()).access_token, 'ghu_forced_2');
  });

  it('rejects malformed or oversized JSON body and wrong methods on all routes', async () => {
    const rBad = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: '{not-json'
      }),
      BASE_ENV
    );
    assert.equal(rBad.status, 400);

    const rBig = await handleRequest(
      new Request(`${ORIGIN}/auth/token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pad: 'x'.repeat(5000) })
      }),
      BASE_ENV
    );
    assert.equal(rBig.status, 400);

    for (const [path, method, allow] of [
      ['/auth/config', 'POST', 'GET'],
      ['/auth/login', 'POST', 'GET'],
      ['/auth/callback', 'POST', 'GET'],
      ['/auth/logout', 'GET', 'POST']
    ]) {
      const r = await handleRequest(new Request(`${ORIGIN}${path}`, { method }), BASE_ENV);
      assert.equal(r.status, 405, `${method} ${path}`);
      assert.equal(r.headers.get('allow'), allow);
    }
  });
});

describe('POST /auth/logout and routing', () => {
  it('revokes token via Basic auth DELETE /applications/{client_id}/token and clears cookies', async () => {
    const { cbRes, sessionName, oauthName } = await completeLogin();
    const sc = findCookie(cbRes, sessionName).value;
    let seen = null;
    const res = await handleRequest(
      new Request(`${ORIGIN}/auth/logout`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: `${sessionName}=${sc}` }
      }),
      BASE_ENV,
      {
        fetchImpl: async (url, init) => {
          seen = { url: String(url), init };
          return new Response(null, { status: 204 });
        }
      }
    );
    assert.equal(res.status, 200);
    assertSecurityHeaders(res);
    assert.deepEqual(await res.json(), { ok: true, revoked: true });
    assert.equal(seen.url, `https://api.github.com/applications/${BASE_ENV.GITHUB_CLIENT_ID}/token`);
    assert.equal(seen.init.method, 'DELETE');
    const expectedBasic = Buffer.from(`${BASE_ENV.GITHUB_CLIENT_ID}:${BASE_ENV.GITHUB_CLIENT_SECRET}`).toString('base64');
    assert.equal(seen.init.headers.Authorization, `Basic ${expectedBasic}`);
    assert.deepEqual(JSON.parse(seen.init.body), { access_token: 'ghu_initial_token' });
    assert.match(findCookie(res, sessionName).raw, /Max-Age=0/);
    assert.match(findCookie(res, oauthName).raw, /Max-Age=0/);
  });

  it('still clears cookies and returns ok when revocation fails', async () => {
    const { cbRes, sessionName } = await completeLogin();
    const sc = findCookie(cbRes, sessionName).value;
    const res = await handleRequest(
      new Request(`${ORIGIN}/auth/logout`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: `${sessionName}=${sc}` }
      }),
      BASE_ENV,
      { fetchImpl: async () => { throw new Error('network down'); } }
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, revoked: false });
    assert.match(findCookie(res, sessionName).raw, /Max-Age=0/);
  });

  it('rejects CSRF on logout, returns 404 on unknown /auth/*, and delegates non-/auth to ASSETS', async () => {
    const csrf = await handleRequest(new Request(`${ORIGIN}/auth/logout`, { method: 'POST' }), BASE_ENV);
    assert.equal(csrf.status, 403);

    const unk = await handleRequest(new Request(`${ORIGIN}/auth/unknown`), BASE_ENV);
    assert.equal(unk.status, 404);
    assertSecurityHeaders(unk);

    const bare = await handleRequest(new Request(`${ORIGIN}/auth`), BASE_ENV);
    assert.equal(bare.status, 404);

    let assetHit = false;
    const assetRes = await handleRequest(new Request(`${ORIGIN}/plan.md`), {
      ...BASE_ENV,
      ASSETS: { fetch: async () => { assetHit = true; return new Response('nope', { status: 404 }); } }
    });
    assert.equal(assetHit, true);
    assert.equal(assetRes.status, 404);

    const noAsset = await handleRequest(new Request(`${ORIGIN}/plan.md`), BASE_ENV);
    assert.equal(noAsset.status, 404);
  });
});
