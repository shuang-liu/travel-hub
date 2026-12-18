import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadPureAnchors() {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const stripMatch = html.match(/  function stripHtmlCommentsOutsideFences\(md\) \{[\s\S]*?\n  \}/);
  assert.ok(stripMatch, 'stripHtmlCommentsOutsideFences not found in public/index.html');
  const start = html.indexOf('/* @pure-anchors-start */');
  const end = html.indexOf('/* @pure-anchors-end */');
  assert.ok(start !== -1 && end > start, '@pure-anchors markers not found in public/index.html');
  const block = html.slice(start, end);
  const exportsList = [
    'normWs',
    'truncateQuote',
    'tripLabelFor',
    'encodeRepoPath',
    'shaMatches',
    'formatLineSpan',
    'buildPermalinkUrl',
    'parseGitHubPermalink',
    'relTripFile',
    'parseCommentIssue',
    'parseIssueReply',
    'buildCommentIssuePayload',
    'shouldShowIssueTitle',
    'splitFileLines',
    'parseUnifiedPatchToEdits',
    'diffLinesToEdits',
    'mapLineRange'
  ];
  return vm.runInThisContext(
    `(() => {\n${stripMatch[0]}\n${block}\nreturn { ${exportsList.join(', ')} };\n})()`,
    { filename: 'public/index.html' }
  );
}

const api = loadPureAnchors();
const SHA1 = '0123456789abcdef0123456789abcdef01234567';
const SHA2 = 'fedcba9876543210fedcba9876543210fedcba98';

describe('GitHub permalink parsing & building', () => {
  it('builds and parses Markdown single-line and range permalinks with ?plain=1', () => {
    const u1 = api.buildPermalinkUrl('acme/trips', SHA1.toUpperCase(), 'japan-2027/plan.md', 62);
    assert.equal(u1, `https://github.com/acme/trips/blob/${SHA1}/japan-2027/plan.md?plain=1#L62`);
    assert.deepEqual(api.parseGitHubPermalink(u1, 'ACME/Trips'), {
      repo: 'acme/trips',
      sha: SHA1,
      path: 'japan-2027/plan.md',
      lineStart: 62,
      lineEnd: 62,
      url: u1
    });

    const u2 = api.buildPermalinkUrl('acme/trips', SHA1, 'japan-2027/notes (v1).md', 10, 14);
    assert.equal(u2, `https://github.com/acme/trips/blob/${SHA1}/japan-2027/notes%20%28v1%29.md?plain=1#L10-L14`);
    const p2 = api.parseGitHubPermalink(u2, 'acme/trips');
    assert.equal(p2.path, 'japan-2027/notes (v1).md');
    assert.equal(p2.lineStart, 10);
    assert.equal(p2.lineEnd, 14);
  });

  it('accepts short SHAs, CJK paths, missing ?plain=1, #L10-12, and reversed ranges', () => {
    const p = api.parseGitHubPermalink(
      'https://github.com/acme/trips/blob/0123456/trip/%E9%A4%90%E5%8E%85.md#L15-12',
      'acme/trips'
    );
    assert.ok(p);
    assert.equal(p.sha, '0123456');
    assert.equal(p.path, 'trip/餐厅.md');
    assert.equal(p.lineStart, 12);
    assert.equal(p.lineEnd, 15);
    assert.match(p.url, /\?plain=1#L12-L15$/);

    const nonMd = api.buildPermalinkUrl('acme/trips', SHA1, 'trip/bookings.yaml', 4);
    assert.equal(nonMd, `https://github.com/acme/trips/blob/${SHA1}/trip/bookings.yaml#L4`);
  });

  it('rejects non-permalink, cross-repo, branch-ref, traversal, and malformed URLs', () => {
    const bad = [
      '',
      'javascript:alert(1)',
      `https://evil.example/acme/trips/blob/${SHA1}/plan.md#L1`,
      `https://user:pass@github.com/acme/trips/blob/${SHA1}/plan.md#L1`,
      `https://github.com/other/trips/blob/${SHA1}/plan.md#L1`,
      'https://github.com/acme/trips/blob/main/plan.md?plain=1#L1',
      'https://github.com/acme/trips/blob/012345/plan.md#L1',
      `https://github.com/acme/trips/blob/${SHA1}/plan.md`,
      `https://github.com/acme/trips/blob/${SHA1}/plan.md#L0`,
      `https://github.com/acme/trips/blob/${SHA1}/plan.md#L1000001`,
      `https://github.com/acme/trips/blob/${SHA1}/trip/../plan.md#L1`,
      `https://github.com/acme/trips/blob/${SHA1}/trip/%2e%2e/plan.md#L1`,
      `https://github.com/acme/trips/blob/${SHA1}/trip/a%2Fb.md#L1`,
      `https://github.com/acme/trips/blob/${SHA1}/trip//plan.md#L1`,
      `https://github.com/acme/trips/tree/${SHA1}/plan.md#L1`
    ];
    for (const u of bad) {
      assert.equal(api.parseGitHubPermalink(u, 'acme/trips'), null, `expected null for ${u}`);
    }
    assert.equal(api.parseGitHubPermalink(`https://github.com/a%20b/c/blob/${SHA1}/plan.md#L1`), null);
  });

  it('matches full and abbreviated SHAs safely', () => {
    assert.equal(api.shaMatches(SHA1, SHA1.toUpperCase()), true);
    assert.equal(api.shaMatches(SHA1.slice(0, 7), SHA1), true);
    assert.equal(api.shaMatches(SHA1, SHA1.slice(0, 10)), true);
    assert.equal(api.shaMatches(SHA1, SHA2), false);
    assert.equal(api.shaMatches('012345', SHA1), false);
    assert.equal(api.shaMatches('main', 'main'), false);
  });

  it('computes trip labels respecting the 50-char GitHub limit', () => {
    assert.equal(api.tripLabelFor(''), '');
    assert.equal(api.tripLabelFor('/japan-2027/'), 'trip:japan-2027');
    assert.equal(api.tripLabelFor('a'.repeat(45)), `trip:${'a'.repeat(45)}`);
    assert.equal(api.tripLabelFor('a'.repeat(46)), '');
  });
});

describe('Issue payload building & parsing', () => {
  it('round-trips an anchored comment with quote and preserves a user blockquote in body', () => {
    const payload = api.buildCommentIssuePayload({
      repo: 'acme/trips',
      trip: 'japan-2027',
      file: 'plan.md',
      commitSha: SHA1,
      lineStart: 42,
      lineEnd: 42,
      shortSection: '4/10',
      sectionTitle: '4/10 Sat · Tokyo',
      quote: '14:00   check in\nat hotel',
      body: '> previous note\n\nCan we push this to 15:00?'
    });
    assert.deepEqual(payload.labels, ['trip:japan-2027']);
    assert.equal(payload.body.includes('<!--'), false);
    assert.equal(payload.body.includes('th-comment'), false);
    assert.equal(
      payload.body,
      `> 14:00 check in at hotel\n>\n> — [\`plan.md:42\` @ \`0123456\`](https://github.com/acme/trips/blob/${SHA1}/japan-2027/plan.md?plain=1#L42)\n\n> previous note\n\nCan we push this to 15:00?`
    );

    const parsed = api.parseCommentIssue({
      number: 7,
      title: payload.title,
      body: payload.body,
      state: 'open',
      user: { login: 'alex' },
      labels: [{ name: 'trip:japan-2027' }],
      comments: 2
    }, { repo: 'acme/trips', trip: 'japan-2027' });

    assert.equal(parsed.author, 'alex');
    assert.equal(parsed.file, 'plan.md');
    assert.equal(parsed.quote, '14:00 check in at hotel');
    assert.equal(parsed.text, '> previous note\n\nCan we push this to 15:00?');
    assert.equal(parsed.anchor.sha, SHA1);
    assert.equal(parsed.anchor.lineStart, 42);
    assert.equal(parsed.anchor.lineEnd, 42);
    assert.equal(api.shouldShowIssueTitle(parsed), false);
  });

  it('round-trips anchored comment without quote, multi-line range, and repo-root general comment', () => {
    const p1 = api.buildCommentIssuePayload({
      repo: 'acme/trips',
      trip: 'japan-2027',
      file: 'food (draft).md',
      commitSha: SHA1,
      lineStart: 8,
      lineEnd: 11,
      shortSection: 'food · Kyoto',
      quote: '',
      body: 'Pick one of these.'
    });
    const r1 = api.parseCommentIssue(
      { number: 8, title: p1.title, body: p1.body, state: 'open', user: { login: 'sam' }, labels: [] },
      { repo: 'acme/trips', trip: 'japan-2027' }
    );
    assert.equal(r1.file, 'food (draft).md');
    assert.equal(r1.quote, '');
    assert.equal(r1.anchor.lineStart, 8);
    assert.equal(r1.anchor.lineEnd, 11);
    assert.equal(r1.text, 'Pick one of these.');

    const gen = api.buildCommentIssuePayload({
      repo: 'acme/my-trip',
      trip: '',
      body: 'Should we pack rain jackets?\nForecast looks wet.'
    });
    assert.deepEqual(gen.labels, []);
    assert.equal(gen.title, 'Should we pack rain jackets?');
    assert.equal(gen.body, 'Should we pack rain jackets?\nForecast looks wet.');
    const rg = api.parseCommentIssue(
      { number: 9, title: gen.title, body: gen.body, state: 'open', user: { login: 'sam' }, labels: [] },
      { repo: 'acme/my-trip', trip: '' }
    );
    assert.equal(rg.anchor, null);
    assert.equal(rg.file, '');
    assert.equal(api.shouldShowIssueTitle(rg), false);
  });

  it('truncates long quotes with an ellipsis', () => {
    const p = api.buildCommentIssuePayload({
      repo: 'acme/trips',
      trip: 't',
      file: 'plan.md',
      commitSha: SHA1,
      lineStart: 1,
      quote: 'word '.repeat(100),
      body: 'Note'
    });
    const parsed = api.parseCommentIssue(
      { number: 1, title: p.title, body: p.body, state: 'open', user: { login: 'alex' } },
      { repo: 'acme/trips', trip: 't' }
    );
    assert.ok(parsed.quote.length <= 280);
    assert.ok(parsed.quote.endsWith('…'));
  });

  it('parses leading bare permalink, optional agent tag, and leaves batched/freeform issues as General', () => {
    const url = `https://github.com/acme/trips/blob/${SHA1}/japan-2027/plan.md?plain=1#L19`;
    const bare = api.parseCommentIssue({
      number: 10,
      title: 'Ferry timing check',
      body: `*(Sam's agent)*\n\n${url}\n\nIs 15 minutes enough buffer?`,
      state: 'open',
      user: { login: 'sam' }
    }, { repo: 'acme/trips', trip: 'japan-2027' });
    assert.equal(bare.anchor.lineStart, 19);
    assert.equal(bare.file, 'plan.md');
    assert.equal(bare.text, "*(Sam's agent)*\n\nIs 15 minutes enough buffer?");
    assert.equal(api.shouldShowIssueTitle(bare), true);

    const batched = api.parseCommentIssue({
      number: 11,
      title: 'Two quick questions',
      body: `1. Check [line 19](${url})\n2. Check dinner on 4/11`,
      state: 'open',
      user: { login: 'sam' }
    }, { repo: 'acme/trips', trip: 'japan-2027' });
    assert.equal(batched.anchor, null);
    assert.equal(api.shouldShowIssueTitle(batched), true);

    const outside = api.parseCommentIssue({
      number: 12,
      title: 'Other trip',
      body: `https://github.com/acme/trips/blob/${SHA1}/other-trip/plan.md?plain=1#L5\n\nHi`,
      state: 'open',
      user: { login: 'sam' }
    }, { repo: 'acme/trips', trip: 'japan-2027' });
    assert.ok(outside.anchor);
    assert.equal(outside.file, '');

    assert.equal(api.parseCommentIssue({ number: 13, pull_request: {} }, { repo: 'acme/trips' }), null);
  });

  it('strips HTML comments outside fenced code blocks in issues and replies', () => {
    const legacy = api.parseCommentIssue({
      number: 2,
      title: '[1/17] old test',
      body: '<!-- legacy {"v":1} -->\n> quoted\n<!-- /end -->\n\nhello\n```\n<!-- keep -->\n```',
      state: 'closed',
      user: { login: 'alex' }
    }, { repo: 'acme/trips', trip: 't' });
    assert.equal(legacy.anchor, null);
    assert.equal(legacy.text.includes('legacy'), false);
    assert.equal(legacy.text.includes('<!-- keep -->'), true);

    const rep = api.parseIssueReply({
      id: 99,
      body: '<!-- hidden -->\nLooks good!',
      user: { login: 'sam' }
    });
    assert.equal(rep.author, 'sam');
    assert.equal(rep.text, 'Looks good!');
  });
});

describe('Unified patch parsing & line-range mapping', () => {
  it('keeps context lines mapped, shifts untouched lines, and flags edited/deleted lines', () => {
    const patch = [
      '@@ -1,4 +1,5 @@',
      ' a',
      '+X',
      ' b',
      '-c',
      '+c2',
      ' d'
    ].join('\n');
    const edits = api.parseUnifiedPatchToEdits(patch);
    assert.deepEqual(edits, [
      { oldStart: 2, oldCount: 0, newStart: 2, newCount: 1 },
      { oldStart: 3, oldCount: 1, newStart: 4, newCount: 1 }
    ]);
    assert.deepEqual(api.mapLineRange(edits, 1, 1, 5), { status: 'mapped', lineStart: 1, lineEnd: 1, shifted: false });
    assert.deepEqual(api.mapLineRange(edits, 2, 2, 5), { status: 'mapped', lineStart: 3, lineEnd: 3, shifted: true });
    assert.deepEqual(api.mapLineRange(edits, 3, 3, 5), { status: 'outdated', reason: 'modified', newStart: 4, newEnd: 4 });
    assert.deepEqual(api.mapLineRange(edits, 4, 4, 5), { status: 'mapped', lineStart: 5, lineEnd: 5, shifted: true });
    // Insertion strictly inside [1, 2] marks the multi-line range outdated.
    assert.equal(api.mapLineRange(edits, 1, 2, 5).status, 'outdated');
  });

  it('handles zero-count insertions, pure deletions, omitted counts, and EOF-newline-only diffs', () => {
    const topIns = api.parseUnifiedPatchToEdits('@@ -0,0 +1,2 @@\n+h1\n+h2');
    assert.deepEqual(api.mapLineRange(topIns, 1, 3, 5), { status: 'mapped', lineStart: 3, lineEnd: 5, shifted: true });

    const midIns = api.parseUnifiedPatchToEdits('@@ -5,0 +6,3 @@\n+x\n+y\n+z');
    assert.deepEqual(api.mapLineRange(midIns, 3, 5, 10), { status: 'mapped', lineStart: 3, lineEnd: 5, shifted: false });
    assert.deepEqual(api.mapLineRange(midIns, 6, 7, 10), { status: 'mapped', lineStart: 9, lineEnd: 10, shifted: true });
    assert.equal(api.mapLineRange(midIns, 5, 6, 10).status, 'outdated');

    const pureDel = api.parseUnifiedPatchToEdits('@@ -3,2 +2,0 @@\n-gone1\n-gone2');
    assert.deepEqual(api.mapLineRange(pureDel, 2, 2, 4), { status: 'mapped', lineStart: 2, lineEnd: 2, shifted: false });
    assert.deepEqual(api.mapLineRange(pureDel, 3, 3, 4), { status: 'outdated', reason: 'deleted', newStart: 3, newEnd: 2 });
    assert.deepEqual(api.mapLineRange(pureDel, 5, 5, 4), { status: 'mapped', lineStart: 3, lineEnd: 3, shifted: true });

    const single = api.parseUnifiedPatchToEdits('@@ -2 +2 @@\n-old\n+new');
    assert.equal(api.mapLineRange(single, 2, 2, 3).status, 'outdated');
    assert.deepEqual(api.mapLineRange(single, 3, 3, 3), { status: 'mapped', lineStart: 3, lineEnd: 3, shifted: false });

    const eofOnly = api.parseUnifiedPatchToEdits('@@ -2,1 +2,1 @@\n-last\n\\ No newline at end of file\n+last');
    assert.deepEqual(eofOnly, []);

    const blankCtx = api.parseUnifiedPatchToEdits('@@ -1,3 +1,3 @@\n a\n\n-c\n+C\n');
    assert.deepEqual(api.mapLineRange(blankCtx, 2, 2, 3), { status: 'mapped', lineStart: 2, lineEnd: 2, shifted: false });
    assert.equal(api.mapLineRange(blankCtx, 3, 3, 3).status, 'outdated');

    assert.deepEqual(api.mapLineRange([], 1, 1, 0), { status: 'outdated', reason: 'out_of_range' });
    assert.deepEqual(api.mapLineRange([], 10, 10, 5), { status: 'outdated', reason: 'out_of_range' });
  });

  it('handles multi-hunk patches accurately', () => {
    const patch = [
      '@@ -10,3 +10,5 @@',
      ' k10',
      '+add1',
      '+add2',
      ' k11',
      ' k12',
      '@@ -50,4 +52,3 @@',
      ' k50',
      '-del51',
      ' k52',
      ' k53'
    ].join('\n');
    const edits = api.parseUnifiedPatchToEdits(patch);
    assert.deepEqual(api.mapLineRange(edits, 10, 10, 100).lineStart, 10);
    assert.deepEqual(api.mapLineRange(edits, 11, 11, 100).lineStart, 13);
    assert.deepEqual(api.mapLineRange(edits, 50, 50, 100).lineStart, 52);
    assert.equal(api.mapLineRange(edits, 51, 51, 100).reason, 'deleted');
    assert.deepEqual(api.mapLineRange(edits, 52, 52, 100).lineStart, 53);
  });
});

describe('Direct Myers line diff (fallback)', () => {
  it('handles identical, CRLF, empty, and duplicate-line files', () => {
    assert.deepEqual(api.diffLinesToEdits('a\nb\n', 'a\r\nb\r\n'), []);
    assert.deepEqual(api.diffLinesToEdits('', 'x\ny\n'), [{ oldStart: 1, oldCount: 0, newStart: 1, newCount: 2 }]);
    assert.deepEqual(api.diffLinesToEdits('x\ny\n', ''), [{ oldStart: 1, oldCount: 2, newStart: 1, newCount: 0 }]);

    const oldTxt = 'header\n- TBD\nmid\n- TBD\nfooter\n';
    const newTxt = 'header\n- added\n- TBD\nmid\n- TBD\nfooter\n';
    const edits = api.diffLinesToEdits(oldTxt, newTxt);
    assert.deepEqual(api.mapLineRange(edits, 2, 2, 6).lineStart, 3);
    assert.deepEqual(api.mapLineRange(edits, 4, 4, 6).lineStart, 5);
  });

  it('preserves exact line identity and total length across 200 randomized diffs', () => {
    let seed = 0x12345678;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const alphabet = ['a', 'b', 'c', 'd', 'e', 'f', 'g', ''];
    for (let t = 0; t < 200; t++) {
      const len = Math.floor(rand() * 40);
      const oldLines = Array.from({ length: len }, () => alphabet[Math.floor(rand() * alphabet.length)]);
      const newLines = [...oldLines];
      const ops = 1 + Math.floor(rand() * 12);
      for (let o = 0; o < ops; o++) {
        const kind = rand();
        const pos = Math.floor(rand() * (newLines.length + 1));
        if (kind < 0.35) {
          newLines.splice(pos, 0, alphabet[Math.floor(rand() * alphabet.length)]);
        } else if (kind < 0.7 && newLines.length > 0) {
          newLines.splice(Math.min(pos, newLines.length - 1), 1);
        } else if (newLines.length > 0) {
          newLines[Math.min(pos, newLines.length - 1)] = `m${o}`;
        }
      }
      const edits = api.diffLinesToEdits(oldLines, newLines);
      const delta = edits.reduce((acc, e) => acc + (e.newCount - e.oldCount), 0);
      assert.equal(oldLines.length + delta, newLines.length, `trial ${t}: length mismatch`);
      // Verify edits are strictly ordered and non-overlapping.
      for (let i = 1; i < edits.length; i++) {
        assert.ok(edits[i].oldStart > edits[i - 1].oldStart + edits[i - 1].oldCount, `trial ${t}: non-separated edits`);
      }
      // Every mapped line must match the exact line text in newLines and be strictly increasing.
      let prevNew = 0;
      for (let l = 1; l <= oldLines.length; l++) {
        const r = api.mapLineRange(edits, l, l, newLines.length);
        if (r.status === 'mapped') {
          assert.ok(r.lineStart > prevNew, `trial ${t}: non-monotonic`);
          assert.equal(newLines[r.lineStart - 1], oldLines[l - 1], `trial ${t}: line ${l} -> ${r.lineStart} mismatch`);
          prevNew = r.lineStart;
        }
      }
    }
  });
});
