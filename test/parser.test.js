import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadParser() {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const grab = (re, label) => {
    const m = html.match(re);
    assert.ok(m, `${label} not found`);
    return m[0];
  };
  const sliceMarkers = (a, b) => {
    const i = html.indexOf(a);
    const j = html.indexOf(b);
    assert.ok(i !== -1 && j > i, `${a}..${b} not found`);
    return html.slice(i, j);
  };
  const stripFn = grab(/  function stripHtmlCommentsOutsideFences\(md\) \{[\s\S]*?\n  \}/, 'stripHtmlCommentsOutsideFences');
  const tableSep = grab(/  const TABLE_SEP_RE = [\s\S]*?function isTableSep\(line\) \{[\s\S]*?\n  \}/, 'isTableSep');
  const parserBlock = sliceMarkers('/* @pure-parser-start */', '/* @pure-parser-end */');
  const dayBlock = sliceMarkers('/* @pure-day-start */', '/* @pure-day-end */');
  return vm.runInThisContext(
    `(() => {\n${stripFn}\n${tableSep}\n${parserBlock}\n${dayBlock}\nreturn { parsePlan, findItinerarySec, findTaskSections, parseTimelineBullet, parseDayCardItems, extractTripsFromGitTree };\n})()`,
    { filename: 'public/index.html' }
  );
}

const api = loadParser();

describe('Itinerary heading hierarchy', () => {
  it('parses standard ## -> ### Leg -> #### Day with exact line indices', () => {
    const md = [
      '# Trip',                     // 1 (idx 0)
      '## Itinerary',               // 2 (idx 1)
      '### Leg 1 (4/10 – 4/11)',    // 3 (idx 2)
      '#### 4/10 Sat · City A',     // 4 (idx 3)
      '- 09:00 Arrive',             // 5 (idx 4)
      '',                           // 6 (idx 5)
      '#### 4/11 Sun · City B',     // 7 (idx 6)
      '- 10:00 Walk',               // 8 (idx 7)
      '### Leg 2（4/12）',          // 9 (idx 8)
      '#### 4/12 Mon · Home',       // 10 (idx 9)
      '- 18:00 Fly',                // 11 (idx 10)
      '## Notes',                   // 12 (idx 11)
      '- Tip',                      // 13 (idx 12)
      ''
    ].join('\n');
    const parsed = api.parsePlan(md);
    const itin = api.findItinerarySec(parsed);
    assert.equal(itin.headingMode, 'standard');
    assert.deepEqual(itin.groups.map((g) => [g.shortLabel, g.lineIdx]), [['Leg 1', 2], ['Leg 2', 8]]);
    assert.deepEqual(itin.h3s.map((d) => [d.title, d.groupIdx, d.lineIdx, d.lastContentIdx, d.endIdx]), [
      ['4/10 Sat · City A', 0, 3, 4, 5],
      ['4/11 Sun · City B', 0, 6, 7, 7],
      ['4/12 Mon · Home', 1, 9, 10, 10]
    ]);
  });

  it('parses flat ### Day when there are no legs', () => {
    const md = '# Trip\n## Itinerary\n### 4/10 · One\n- A\n### 4/11 · Two\n- B\n';
    const itin = api.findItinerarySec(api.parsePlan(md));
    assert.equal(itin.headingMode, 'flat');
    assert.equal(itin.groups.length, 0);
    assert.deepEqual(itin.h3s.map((d) => [d.title, d.groupIdx]), [['4/10 · One', -1], ['4/11 · Two', -1]]);
  });

  it('keeps backwards compatibility with legacy inverted #### Leg -> ### Day', () => {
    const md = '# Trip\n## 每日行程\n#### 南岛（1/13）\n### 1/13 · SFO → CHC\n- **Flight:** XX1\n#### 北岛（1/29）\n### 1/29 · AKL\n- 10:00 Land\n';
    const itin = api.findItinerarySec(api.parsePlan(md));
    assert.equal(itin.headingMode, 'legacy-inverted');
    assert.deepEqual(itin.groups.map((g) => g.shortLabel), ['南岛', '北岛']);
    assert.deepEqual(itin.h3s.map((d) => [d.title, d.groupIdx]), [['1/13 · SFO → CHC', 0], ['1/29 · AKL', 1]]);
  });

  it('handles empty draft headings and standalone ungrouped ### day alongside legs', () => {
    const emptyStd = api.findItinerarySec(api.parsePlan('# T\n## Itinerary\n### Leg 1\n#### 4/10\n'));
    assert.equal(emptyStd.headingMode, 'standard');
    assert.equal(emptyStd.groups.length, 1);
    assert.equal(emptyStd.h3s.length, 1);

    const mixed = api.findItinerarySec(api.parsePlan('# T\n## Itinerary\n### 4/9 · Pre\n- Pack\n### Leg 1\n#### 4/10 · Go\n- Fly\n'));
    assert.equal(mixed.headingMode, 'standard');
    assert.deepEqual(mixed.h3s.map((d) => [d.title, d.groupIdx]), [['4/9 · Pre', -1], ['4/10 · Go', 0]]);
  });

  it('leaves Checklist ### grouping untouched', () => {
    const md = '# T\n## Itinerary\n### Leg 1\n#### 4/10\n- Go\n## Checklist\n### Pre\n- [ ] Passport\n';
    const parsed = api.parsePlan(md);
    const tasks = api.findTaskSections(parsed);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].h3s[0].title, 'Pre');
    assert.equal(tasks[0].h3s[0].tasks.length, 1);
  });
});

describe('Timeline bullet time parsing', () => {
  it('preserves full time ranges and approximate markers', () => {
    assert.deepEqual(api.parseTimelineBullet('- 约 17:00–19:00 晚餐'), {
      timeLabel: '~17:00', timeEnd: '–19:00', hasAmPm: false, rest: '晚餐', isStar: false
    });
    assert.deepEqual(api.parseTimelineBullet('- 09:00 - 11:30 ★Gallery'), {
      timeLabel: '09:00', timeEnd: '–11:30', hasAmPm: false, rest: '★Gallery', isStar: true
    });
    assert.deepEqual(api.parseTimelineBullet('- 17:00~19:00散步'), {
      timeLabel: '17:00', timeEnd: '–19:00', hasAmPm: false, rest: '散步', isStar: false
    });
    assert.deepEqual(api.parseTimelineBullet('- 15:30 前到码头'), {
      timeLabel: '15:30', timeEnd: '', hasAmPm: false, rest: '前到码头', isStar: false
    });
  });

  it('preserves AM/PM without swallowing words like Amsterdam', () => {
    assert.deepEqual(api.parseTimelineBullet('- 9:30am–11:00 AM Tour'), {
      timeLabel: '9:30 AM', timeEnd: '–11:00 AM', hasAmPm: true, rest: 'Tour', isStar: false
    });
    assert.deepEqual(api.parseTimelineBullet('- 9:30-11:00 pm Stargazing'), {
      timeLabel: '9:30', timeEnd: '–11:00 PM', hasAmPm: true, rest: 'Stargazing', isStar: false
    });
    assert.deepEqual(api.parseTimelineBullet('- 10:00 Amsterdam walk'), {
      timeLabel: '10:00', timeEnd: '', hasAmPm: false, rest: 'Amsterdam walk', isStar: false
    });
    assert.deepEqual(api.parseTimelineBullet('- 10:00:30 timestamp'), {
      timeLabel: '·', timeEnd: '', hasAmPm: false, rest: '10:00:30 timestamp', isStar: false
    });
    assert.equal(api.parseTimelineBullet('- 17:00–19:00').rest, '17:00–19:00');
  });
});

describe('Day card sub-bullets and pipe tables', () => {
  it('attaches indented sub-bullets to route, pass, and timeline items and preserves table order', () => {
    const raw = [
      '- **Route:** A → B',
      '  - Drive ~2h via coast',
      '- **Stay:** Harbor Inn',
      '  - 🧺 Free laundry',
      '    - Detergent included',
      '- 09:00 Ferry',
      '  - Arrive 08:40',
      '  1. Board early',
      '',
      '| Opt | Time |',
      '| --- | ---: |',
      '| A | 10:00 |',
      '| B | 11:00 |',
      '',
      '- 14:00 Return'
    ].map((line, i) => ({ idx: i + 10, line }));
    const { routeObj, passes, bodyBlocks } = api.parseDayCardItems(raw);
    assert.equal(routeObj.children.length, 1);
    assert.equal(routeObj.children[0].idx, 11);
    assert.equal(passes.length, 1);
    assert.equal(passes[0].children.length, 2);
    assert.deepEqual(bodyBlocks.map((b) => b.type), ['tl', 'table', 'tl']);
    assert.equal(bodyBlocks[0].items[0].children.length, 2);
    assert.equal(bodyBlocks[1].hdrLn, 20);
    assert.deepEqual(bodyBlocks[1].rows.map((r) => r.ln), [22, 23]);
    assert.equal(bodyBlocks[2].items[0].idx, 24);
  });

  it('does not treat a bullet containing | without a separator row as a table', () => {
    const raw = [
      { idx: 0, line: '- 10:00 Option A | Option B' },
      { idx: 1, line: '- 12:00 Lunch' }
    ];
    const { bodyBlocks } = api.parseDayCardItems(raw);
    assert.deepEqual(bodyBlocks.map((b) => b.type), ['tl']);
    assert.equal(bodyBlocks[0].items.length, 2);
  });
});

describe('Git tree trip discovery', () => {
  it('detects only top-level non-dot directories containing plan.md and tracks root plan.md', () => {
    const tree = [
      { path: 'README.md', type: 'blob' },
      { path: 'schemas/trip.schema.json', type: 'blob' },
      { path: 'tools/check.py', type: 'blob' },
      { path: '.github/plan.md', type: 'blob' },
      { path: 'attachments/plan.md', type: 'blob' },
      { path: 'japan-2027/plan.md', type: 'blob' },
      { path: 'japan-2027/research/plan.md', type: 'blob' },
      { path: 'alps-2028/plan.md', type: 'blob' },
      { path: 'fake-dir/plan.md', type: 'tree' }
    ];
    assert.deepEqual(api.extractTripsFromGitTree(tree), {
      dirs: ['alps-2028', 'japan-2027'],
      hasRootTrip: false
    });
    assert.deepEqual(api.extractTripsFromGitTree([...tree, { path: 'plan.md', type: 'blob' }]), {
      dirs: ['alps-2028', 'japan-2027'],
      hasRootTrip: true
    });
  });
});
