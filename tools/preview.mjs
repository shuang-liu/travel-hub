#!/usr/bin/env node
// Read-only local preview server for any trip-spec (schema: 1) trip directory.
// Serves live uncommitted files from public/ and <trip-dir> with no caching,
// production _headers (including CSP), a self-unregistering no-op service
// worker, and auth disabled (no GitHub credentials or comments).

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8787;
const DEFAULT_PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
};

const NOOP_SW = [
  "self.addEventListener('install', () => self.skipWaiting());",
  "self.addEventListener('activate', (e) => {",
  '  e.waitUntil(',
  '    caches.keys()',
  '      .then((ks) => Promise.all(ks.map((k) => caches.delete(k))))',
  '      .then(() => self.registration.unregister())',
  '  );',
  '});',
  '',
].join('\n');

const USAGE = `Usage: node tools/preview.mjs <trip-dir> [--port 8787] [--host 127.0.0.1]

Preview a local trip-spec directory (containing trip.yaml) in Travel Hub.
Reads public/ and <trip-dir> fresh on every request (read-only, no-store).

Options:
  -p, --port <port>  Port to listen on (default: $PORT or ${DEFAULT_PORT}; 0 = ephemeral)
      --host <host>  Bind address (default: ${DEFAULT_HOST}, loopback only)
  -h, --help         Show this help message

Tip: run a second instance with a different --port to preview another trip
with isolated browser storage (IndexedDB / localStorage).
`;

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function cmpAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function discoverTripDirs(rootDir) {
  if (!isDir(rootDir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (ent.name.startsWith('.') || ent.name === 'attachments') continue;
    const sub = path.join(rootDir, ent.name);
    if (isDir(sub) && isFile(path.join(sub, 'trip.yaml'))) out.push(ent.name);
  }
  return out.sort(cmpAscii);
}

export function loadTripFiles(tripDir) {
  const files = {};
  for (const name of ['trip.yaml', 'bookings.yaml', 'checklist.md']) {
    const p = path.join(tripDir, name);
    if (isFile(p)) files[name] = fs.readFileSync(p, 'utf8');
  }
  const daysDir = path.join(tripDir, 'days');
  if (isDir(daysDir)) {
    const entries = fs.readdirSync(daysDir, { withFileTypes: true }).sort((a, b) => cmpAscii(a.name, b.name));
    for (const ent of entries) {
      if (!ent.name.startsWith('.') && ent.name.endsWith('.yaml') && isFile(path.join(daysDir, ent.name))) {
        files[`days/${ent.name}`] = fs.readFileSync(path.join(daysDir, ent.name), 'utf8');
      }
    }
  }
  const notesDir = path.join(tripDir, 'notes');
  if (isDir(notesDir)) {
    const entries = fs.readdirSync(notesDir, { withFileTypes: true }).sort((a, b) => cmpAscii(a.name, b.name));
    for (const ent of entries) {
      if (!ent.name.startsWith('.') && ent.name.toLowerCase().endsWith('.md') && isFile(path.join(notesDir, ent.name))) {
        files[`notes/${ent.name}`] = fs.readFileSync(path.join(notesDir, ent.name), 'utf8');
      }
    }
  }
  return files;
}

function readHeadersRules(publicDir) {
  const p = path.join(publicDir, '_headers');
  if (!isFile(p)) return [];
  const rules = [];
  let cur = null;
  for (const raw of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      cur = { pat: trimmed, headers: {} };
      rules.push(cur);
    } else if (cur) {
      const idx = raw.indexOf(':');
      if (idx > 0) cur.headers[raw.slice(0, idx).trim()] = raw.slice(idx + 1).trim();
    }
  }
  return rules;
}

function applyHeaders(publicDir, pathname, res) {
  for (const r of readHeadersRules(publicDir)) {
    if (r.pat === '/*' || r.pat === pathname) {
      for (const [k, v] of Object.entries(r.headers)) res.setHeader(k, v);
    }
  }
  res.setHeader('Cache-Control', 'no-store');
}

function safeDecode(raw) {
  try {
    const decoded = decodeURIComponent(raw);
    if (decoded.includes('\0')) return null;
    return decoded;
  } catch {
    return null;
  }
}

function resolveContainedFile(baseDir, relPath) {
  if (!relPath || relPath.includes('\\')) return null;
  const segs = relPath.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))) return null;
  let baseReal;
  let targetReal;
  try {
    baseReal = fs.realpathSync(baseDir);
    targetReal = fs.realpathSync(path.join(baseReal, ...segs));
  } catch {
    return null;
  }
  const rel = path.relative(baseReal, targetReal);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return isFile(targetReal) ? targetReal : null;
}

function sendBytes(req, res, status, contentType, body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', buf.length);
  res.end(req.method === 'HEAD' ? undefined : buf);
}

function escapeJsonForScript(json) {
  return json
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function createPreviewServer({ tripDir, publicDir = DEFAULT_PUBLIC_DIR }) {
  const resolvedTrip = path.resolve(tripDir);
  const resolvedPub = path.resolve(publicDir);
  const attDir = path.join(resolvedTrip, 'attachments');

  return http.createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        res.setHeader('Cache-Control', 'no-store');
        sendBytes(req, res, 405, 'text/plain; charset=utf-8', 'Read-only preview server\n');
        return;
      }

      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pn = url.pathname;

      if (pn === '/index.html') {
        res.writeHead(307, { Location: '/' + url.search, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      if (pn === '/auth/config') {
        // Non-JSON 200 marks authState as 'unavailable' cleanly without a 404 console error.
        res.setHeader('Cache-Control', 'no-store');
        sendBytes(req, res, 200, 'text/plain; charset=utf-8', 'local-preview\n');
        return;
      }

      if (pn === '/sw.js') {
        applyHeaders(resolvedPub, pn, res);
        sendBytes(req, res, 200, MIME['.js'], NOOP_SW);
        return;
      }

      if (pn === '/_headers') {
        res.setHeader('Cache-Control', 'no-store');
        sendBytes(req, res, 404, 'text/plain; charset=utf-8', 'Not found\n');
        return;
      }

      if (pn === '/') {
        const shell = fs.readFileSync(path.join(resolvedPub, 'index.html'), 'utf8');
        if (!shell.includes('<script>')) {
          throw new Error('Could not find inline <script> tag in public/index.html');
        }
        const payload = escapeJsonForScript(JSON.stringify({ files: loadTripFiles(resolvedTrip), pdfs: {} }));
        const tag = `<script id="EMBEDDED_BUNDLE" type="application/json">${payload}</script>\n`;
        // Use a replacer function so "$" sequences in trip content are never expanded.
        const html = shell.replace('<script>', () => tag + '<script>');
        applyHeaders(resolvedPub, pn, res);
        sendBytes(req, res, 200, MIME['.html'], html);
        return;
      }

      if (pn.startsWith('/attachments/')) {
        const rel = safeDecode(pn.slice('/attachments/'.length));
        if (rel === null) {
          res.setHeader('Cache-Control', 'no-store');
          sendBytes(req, res, 400, 'text/plain; charset=utf-8', 'Bad request\n');
          return;
        }
        const full = resolveContainedFile(attDir, rel);
        if (!full) {
          res.setHeader('Cache-Control', 'no-store');
          sendBytes(req, res, 404, 'text/plain; charset=utf-8', 'Not found\n');
          return;
        }
        applyHeaders(resolvedPub, pn, res);
        const ct = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
        sendBytes(req, res, 200, ct, fs.readFileSync(full));
        return;
      }

      const rel = safeDecode(pn.slice(1));
      if (rel === null) {
        res.setHeader('Cache-Control', 'no-store');
        sendBytes(req, res, 400, 'text/plain; charset=utf-8', 'Bad request\n');
        return;
      }
      const full = resolveContainedFile(resolvedPub, rel);
      if (!full) {
        res.setHeader('Cache-Control', 'no-store');
        sendBytes(req, res, 404, 'text/plain; charset=utf-8', 'Not found\n');
        return;
      }
      applyHeaders(resolvedPub, pn, res);
      const ct = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
      sendBytes(req, res, 200, ct, fs.readFileSync(full));
    } catch (err) {
      res.setHeader('Cache-Control', 'no-store');
      sendBytes(req, res, 500, 'text/plain; charset=utf-8', `Preview error: ${err.message}\n`);
    }
  });
}

function parsePort(raw) {
  if (!/^[0-9]+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : null;
}

function formatHostForUrl(host) {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function runCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        port: { type: 'string', short: 'p' },
        host: { type: 'string', default: DEFAULT_HOST },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (err) {
    process.stderr.write(`error: ${err.message}\n\n${USAGE}`);
    process.exit(2);
  }

  if (parsed.values.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  if (parsed.positionals.length !== 1) {
    process.stderr.write(`error: expected exactly one <trip-dir> argument\n\n${USAGE}`);
    process.exit(2);
  }

  const portRaw = parsed.values.port ?? process.env.PORT ?? String(DEFAULT_PORT);
  const port = parsePort(portRaw);
  if (port === null) {
    process.stderr.write(`error: invalid port ${JSON.stringify(portRaw)} (expected 0–65535)\n`);
    process.exit(2);
  }

  const host = parsed.values.host;
  const tripDir = path.resolve(parsed.positionals[0]);
  if (!isDir(tripDir)) {
    process.stderr.write(`error: not a directory: ${tripDir}\n`);
    process.exit(2);
  }
  if (!isFile(path.join(tripDir, 'trip.yaml'))) {
    const found = discoverTripDirs(tripDir);
    process.stderr.write(`error: no trip.yaml directly inside ${tripDir}\n`);
    if (found.length) {
      process.stderr.write(`Found trip folder(s): ${found.join(', ')}\n`);
      process.stderr.write(`Pass one directly, e.g.: node tools/preview.mjs ${path.join(parsed.positionals[0], found[0])}\n`);
    }
    process.exit(2);
  }

  const server = createPreviewServer({ tripDir });
  server.on('error', (err) => {
    process.stderr.write(`error: ${err.message}\n`);
    process.exit(1);
  });
  server.listen(port, host, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    process.stdout.write(`Travel Hub preview: http://${formatHostForUrl(host)}:${actualPort}/ (${tripDir})\n`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) runCli(process.argv.slice(2));
