import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPreviewServer, discoverTripDirs, loadTripFiles } from '../tools/preview.mjs';

const PREVIEW_BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'preview.mjs');

describe('Local preview server (tools/preview.mjs)', () => {
  let tmpRoot;
  let tripDir;
  let outsideFile;
  let server;
  let baseUrl;

  before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'th-preview-test-'));
    outsideFile = path.join(tmpRoot, 'secret.txt');
    fs.writeFileSync(outsideFile, 'do-not-leak');

    tripDir = path.join(tmpRoot, 'repo', 'alpha');
    fs.mkdirSync(path.join(tripDir, 'days', 'sub'), { recursive: true });
    fs.mkdirSync(path.join(tripDir, 'notes'), { recursive: true });
    fs.mkdirSync(path.join(tripDir, 'attachments', 'nested'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'repo', 'beta'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'repo', 'docs'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'repo', 'attachments'), { recursive: true });

    fs.writeFileSync(path.join(tmpRoot, 'repo', 'beta', 'trip.yaml'), 'schema: 1\ntitle: "Beta"\n');
    fs.writeFileSync(path.join(tmpRoot, 'repo', 'attachments', 'trip.yaml'), 'schema: 1\ntitle: "Ignored"\n');

    fs.writeFileSync(path.join(tripDir, 'trip.yaml'), 'schema: 1\ntitle: "Alpha $& $1 </script><!--"\n');
    fs.writeFileSync(path.join(tripDir, 'AGENTS.md'), 'ignored\n');
    fs.writeFileSync(path.join(tripDir, 'days', '2027-05-01.yaml'), 'date: "2027-05-01"\ntitle: "One"\n');
    fs.writeFileSync(path.join(tripDir, 'days', 'skip.yml'), 'ignored\n');
    fs.writeFileSync(path.join(tripDir, 'days', '.hidden.yaml'), 'ignored\n');
    fs.writeFileSync(path.join(tripDir, 'days', 'sub', 'deep.yaml'), 'ignored\n');
    fs.writeFileSync(path.join(tripDir, 'notes', 'Guide.MD'), '# Guide\n');
    fs.writeFileSync(path.join(tripDir, 'attachments', 'ticket.pdf'), '%PDF-1.4\n');
    fs.writeFileSync(path.join(tripDir, 'attachments', 'nested', 'pass.pdf'), '%PDF-1.4\nnested\n');
    fs.writeFileSync(path.join(tripDir, 'attachments', '.secret.pdf'), 'hidden');
    fs.symlinkSync(outsideFile, path.join(tripDir, 'attachments', 'escape.pdf'));

    server = createPreviewServer({ tripDir });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('discovers only valid top-level trip folders and loads only spec files', () => {
    assert.deepEqual(discoverTripDirs(path.join(tmpRoot, 'repo')), ['alpha', 'beta']);
    assert.deepEqual(Object.keys(loadTripFiles(tripDir)).sort(), [
      'days/2027-05-01.yaml',
      'notes/Guide.MD',
      'trip.yaml',
    ]);
  });

  it('injects live EMBEDDED_BUNDLE safely with CSP and no-store, and reflects disk edits', async () => {
    const r1 = await fetch(`${baseUrl}/`);
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('cache-control'), 'no-store');
    assert.match(r1.headers.get('content-security-policy') || '', /default-src 'self'/);
    const html1 = await r1.text();
    const m1 = html1.match(/<script id="EMBEDDED_BUNDLE" type="application\/json">([\s\S]*?)<\/script>/);
    assert.ok(m1, 'EMBEDDED_BUNDLE script missing');
    assert.equal(m1[1].includes('<'), false, 'raw "<" must be escaped inside JSON script tag');
    const b1 = JSON.parse(m1[1]);
    assert.match(b1.files['trip.yaml'], /Alpha \$& \$1 <\/script><!--/);
    assert.equal(b1.files['AGENTS.md'], undefined);

    // Live edit on disk shows up on next GET without restarting.
    fs.writeFileSync(path.join(tripDir, 'checklist.md'), '- [ ] Pack\n');
    const r2 = await fetch(`${baseUrl}/`);
    const html2 = await r2.text();
    const b2 = JSON.parse(html2.match(/<script id="EMBEDDED_BUNDLE" type="application\/json">([\s\S]*?)<\/script>/)[1]);
    assert.equal(b2.files['checklist.md'], '- [ ] Pack\n');

    // HEAD returns headers and empty body.
    const rh = await fetch(`${baseUrl}/`, { method: 'HEAD' });
    assert.equal(rh.status, 200);
    assert.equal(await rh.text(), '');
    assert.ok(Number(rh.headers.get('content-length')) > 0);
  });

  it('handles /index.html redirect, /auth/config, no-op /sw.js, /_headers, assets, and read-only 405', async () => {
    const redir = await fetch(`${baseUrl}/index.html?x=1`, { redirect: 'manual' });
    assert.equal(redir.status, 307);
    assert.equal(redir.headers.get('location'), '/?x=1');

    const auth = await fetch(`${baseUrl}/auth/config`);
    assert.equal(auth.status, 200);
    assert.match(auth.headers.get('content-type') || '', /^text\/plain/);

    const sw = await fetch(`${baseUrl}/sw.js`);
    assert.equal(sw.status, 200);
    assert.equal(sw.headers.get('cache-control'), 'no-store');
    assert.match(await sw.text(), /unregister\(\)/);

    assert.equal((await fetch(`${baseUrl}/_headers`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/vendor/yaml.min.js`)).status, 200);

    const post = await fetch(`${baseUrl}/`, { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
  });

  it('serves contained attachments and blocks traversal, symlinks, dotfiles, and bad encoding', async () => {
    const ok = await fetch(`${baseUrl}/attachments/ticket.pdf`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'application/pdf');
    assert.equal(await ok.text(), '%PDF-1.4\n');

    const nested = await fetch(`${baseUrl}/attachments/nested/pass.pdf`);
    assert.equal(nested.status, 200);

    assert.equal((await fetch(`${baseUrl}/attachments/escape.pdf`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/attachments/.secret.pdf`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/attachments/%2e%2e/trip.yaml`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/attachments/..%5ctrip.yaml`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/attachments/%E0%A4%A`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/attachments/a%00.pdf`)).status, 400);
  });

  it('lists discovered trips when CLI is given a multi-trip repo root', () => {
    assert.throws(
      () => execFileSync(process.execPath, [PREVIEW_BIN, path.join(tmpRoot, 'repo')], { encoding: 'utf8', stdio: 'pipe' }),
      (err) => {
        assert.equal(err.status, 2);
        assert.match(err.stderr, /Found trip folder\(s\): alpha, beta/);
        return true;
      }
    );
  });
});
