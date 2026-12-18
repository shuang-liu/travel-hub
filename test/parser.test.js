import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadParser() {
  const yamlCode = fs.readFileSync(path.join(ROOT, 'public/vendor/yaml.min.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const stripMatch = html.match(/  function stripHtmlCommentsOutsideFences\(md\) \{[\s\S]*?\n  \}/);
  assert.ok(stripMatch, 'stripHtmlCommentsOutsideFences not found');
  const i = html.indexOf('/* @pure-parser-start */');
  const j = html.indexOf('/* @pure-parser-end */');
  assert.ok(i !== -1 && j > i, '@pure-parser markers not found');
  const block = html.slice(i, j);
  const exportsList = [
    'isProtocolTripFile',
    'extractTripsFromGitTree',
    'extractTripEntriesFromGitTree',
    'normalizeAttachmentPath',
    'resolveTripRelativePath',
    'collectMarkdownAttachmentPdfs',
    'formatIsoDateDisplay',
    'formatIsoDateTimeShort',
    'formatIsoSpan',
    'computeStayNight',
    'parseYamlDoc',
    'parseNoteDoc',
    'parseChecklistDoc',
    'parseTripBundle'
  ];
  return vm.runInThisContext(
    `(() => {\n${yamlCode}\n${stripMatch[0]}\n${block}\nreturn { ${exportsList.join(', ')} };\n})()`,
    { filename: 'public/index.html' }
  );
}

function readDirFiles(dir, prefix = '') {
  const out = {};
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) Object.assign(out, readDirFiles(full, rel));
    else out[rel] = fs.readFileSync(full, 'utf8');
  }
  return out;
}

const api = loadParser();

describe('Protocol file filtering & Git tree discovery', () => {
  it('accepts only canonical protocol paths without a filename blacklist', () => {
    for (const ok of ['trip.yaml', 'bookings.yaml', 'checklist.md', 'days/2027-04-10.yaml', 'days/custom-slug.yaml', 'notes/overview.md', 'notes/README.md']) {
      assert.equal(api.isProtocolTripFile(ok), true, ok);
    }
    for (const bad of ['plan.md', 'trip.yml', 'bookings.yml', 'AGENTS.md', 'README.md', 'restaurants.md', 'days/.hidden.yaml', 'days/a.yml', 'days/sub/a.yaml', 'notes/.hidden.md', 'notes/sub/a.md', 'notes/a.txt', 'research/a.md', 'attachments/a.pdf', '/trip.yaml']) {
      assert.equal(api.isProtocolTripFile(bad), false, bad);
    }
  });

  it('discovers trips strictly by trip.yaml and extracts files + attachments', () => {
    const tree = [
      { type: 'blob', path: 'README.md', sha: '1' },
      { type: 'blob', path: 'tools/validate.py', sha: '2' },
      { type: 'blob', path: 'old-trip/plan.md', sha: '3' },
      { type: 'blob', path: '.hidden/trip.yaml', sha: '4' },
      { type: 'blob', path: 'attachments/trip.yaml', sha: '5' },
      { type: 'blob', path: 'kyoto/research/trip.yaml', sha: '6' },
      { type: 'blob', path: 'kyoto/trip.yaml', sha: 'a1' },
      { type: 'blob', path: 'kyoto/bookings.yaml', sha: 'a2' },
      { type: 'blob', path: 'kyoto/AGENTS.md', sha: 'a3' },
      { type: 'blob', path: 'kyoto/days/2027-04-10.yaml', sha: 'a4' },
      { type: 'blob', path: 'kyoto/notes/food.md', sha: 'a5' },
      { type: 'blob', path: 'kyoto/attachments/01-flight.pdf', sha: 'p1' },
      { type: 'blob', path: 'kyoto/attachments/sub/02.pdf', sha: 'p2' },
      { type: 'blob', path: 'alps/trip.yaml', sha: 'b1' }
    ];
    assert.deepEqual(api.extractTripsFromGitTree(tree), { dirs: ['alps', 'kyoto'], hasRootTrip: false });
    assert.deepEqual(api.extractTripsFromGitTree([...tree, { type: 'blob', path: 'trip.yaml', sha: 'r' }]).hasRootTrip, true);
    const entries = api.extractTripEntriesFromGitTree(tree, 'kyoto/');
    assert.deepEqual(entries.files.map((f) => f.path), ['bookings.yaml', 'days/2027-04-10.yaml', 'notes/food.md', 'trip.yaml']);
    assert.deepEqual(entries.attachments.map((a) => [a.sub, a.sha]), [['01-flight.pdf', 'p1'], ['sub/02.pdf', 'p2']]);
  });
});

describe('Relative path resolution & attachment collection', () => {
  it('resolves links relative to the containing file and blocks escapes/schemes', () => {
    assert.equal(api.resolveTripRelativePath('notes/overview.md', '../attachments/a.pdf'), 'attachments/a.pdf');
    assert.equal(api.resolveTripRelativePath('notes/overview.md', './food.md#top'), 'notes/food.md');
    assert.equal(api.resolveTripRelativePath('days/d1.yaml', '../notes/food.md'), 'notes/food.md');
    assert.equal(api.resolveTripRelativePath('checklist.md', './attachments/a%20b.pdf'), 'attachments/a b.pdf');
    assert.equal(api.resolveTripRelativePath('notes/overview.md', '../../etc/passwd'), null);
    assert.equal(api.resolveTripRelativePath('checklist.md', '../other.md'), null);
    assert.equal(api.resolveTripRelativePath('checklist.md', '/abs/path.pdf'), null);
    assert.equal(api.resolveTripRelativePath('checklist.md', '//evil.example/a.pdf'), null);
    assert.equal(api.resolveTripRelativePath('checklist.md', 'javascript:alert(1)'), null);
    assert.equal(api.resolveTripRelativePath('checklist.md', 'https://example.com/a.pdf'), null);
    assert.equal(api.resolveTripRelativePath('checklist.md', '#sec'), null);
    assert.equal(api.normalizeAttachmentPath('attachments/../secret.pdf'), null);
    assert.equal(api.normalizeAttachmentPath('attachments/ok.pdf'), 'attachments/ok.pdf');
  });

  it('collects attachment PDFs only from real Markdown links outside fences and inline code', () => {
    const md = [
      'See [ticket](../attachments/real.pdf) and [`doc`](../attachments/code-label.pdf).',
      'Not a link: ../attachments/prose.pdf or `[fake](../attachments/inline.pdf)`.',
      'External: [ext](https://example.com/attachments/ext.pdf).',
      '<!-- [commented](../attachments/comment.pdf) -->',
      '```markdown',
      '[fenced](../attachments/fenced.pdf)',
      '```'
    ].join('\n');
    const set = new Set();
    api.collectMarkdownAttachmentPdfs(md, 'notes/overview.md', set);
    assert.deepEqual(Array.from(set).sort(), ['code-label.pdf', 'real.pdf']);
  });
});

describe('ISO date formatting & stay nights (UTC, no regex scraping)', () => {
  it('formats single, same-month, cross-month, and cross-year date spans', () => {
    assert.deepEqual(api.formatIsoDateDisplay('2027-04-10'), { num: '04.10', sub: 'Sat', isLong: false, short: '04.10' });
    assert.deepEqual(api.formatIsoDateDisplay('2027-04-10', '2027-04-12'), { num: '04.10–12', sub: 'Sat–Mon', isLong: false, short: '04.10–12' });
    assert.deepEqual(api.formatIsoDateDisplay('2027-04-30', '2027-05-01'), { num: '04.30–05.01', sub: 'Fri–Sat', isLong: true, short: '04.30–05.01' });
    assert.deepEqual(api.formatIsoDateDisplay('2027-12-31', '2028-01-02'), { num: '12.31–01.02', sub: '2027–28', isLong: true, short: '2027.12.31–2028.01.02' });
    assert.equal(api.formatIsoSpan('2027-04-10T09:30', '2027-04-10T11:20'), '04.10 09:30 → 11:20');
    assert.equal(api.formatIsoSpan('2027-04-09T13:10', '2027-04-10T16:00'), '04.09 13:10 → 04.10 16:00');
    assert.equal(api.formatIsoSpan('', '2027-09-30'), 'Until 2027-09-30');
  });

  it('computes multi-night stay indices and ignores single-night or range cards', () => {
    const stay = { type: 'stay', start: '2027-04-10T15:00', end: '2027-04-13T11:00' };
    assert.deepEqual(api.computeStayNight(stay, '2027-04-10'), { night: 1, total: 3 });
    assert.deepEqual(api.computeStayNight(stay, '2027-04-11'), { night: 2, total: 3 });
    assert.deepEqual(api.computeStayNight(stay, '2027-04-12'), { night: 3, total: 3 });
    assert.equal(api.computeStayNight(stay, '2027-04-13'), null);
    assert.equal(api.computeStayNight(stay, '2027-04-10', '2027-04-12'), null);
    assert.equal(api.computeStayNight({ type: 'stay', start: '2027-04-10', end: '2027-04-11' }, '2027-04-10'), null);
  });
});

describe('YAML 1.2 restrictions & exact source line mapping', () => {
  it('rejects anchors, aliases, explicit tags, merge keys, duplicate keys, and multi-doc', () => {
    for (const [name, src] of [
      ['anchor/alias', 'a: &x 1\nb: *x\n'],
      ['tag', 'a: !custom hi\n'],
      ['merge', '<<: { a: 1 }\n'],
      ['dup', 'a: 1\na: 2\n'],
      ['multidoc', 'a: 1\n---\nb: 2\n']
    ]) {
      const errs = [];
      assert.equal(api.parseYamlDoc(src, 't.yaml', errs), null, name);
      assert.ok(errs.length > 0, `${name} should emit error`);
    }
  });

  it('maps literal block scalar lines 1:1 and preserves frontmatter line offsets', () => {
    const dayYaml = [
      'date: "2027-04-10"',       // 1
      'title: "Day One"',         // 2
      'items:',                   // 3
      '  - time: "07:45"',        // 4
      '    highlight: true',      // 5
      '    notes: | # prose',     // 6
      '      First paragraph.',   // 7
      '',                         // 8
      '      - Sub bullet.',      // 9
      '  - notes: >',             // 10
      '      Folded one',         // 11
      '      folded two',         // 12
      ''
    ].join('\n');
    const noteMd = [
      '---',                      // 1
      'title: "Food Guide"',      // 2
      'short_title: "Food"',      // 3
      'order: 5',                 // 4
      '---',                      // 5
      'Intro line.',              // 6
      '',                         // 7
      '## Dinner',                // 8
      '- Ramen spot',             // 9
      ''
    ].join('\n');
    const trip = api.parseTripBundle({
      'trip.yaml': 'schema: 1\ntitle: "T"\nfuture_field: "ignored"\n',
      'days/d.yaml': dayYaml,
      'notes/food.md': noteMd
    });
    assert.deepEqual(trip.errors, []);
    const [it0, it1] = trip.days[0].items;
    assert.equal(it0.lineStart, 4);
    assert.equal(it0.lineEnd, 9);
    assert.deepEqual(it0.notes.lines.map((l) => [l.ln, l.line]), [
      [7, 'First paragraph.'],
      [8, ''],
      [9, '- Sub bullet.']
    ]);
    assert.equal(it1.notes.isLiteral, false);
    assert.deepEqual([it1.notes.lines[0].ln, it1.notes.lines[0].lnEnd], [10, 12]);

    const doc = trip.notes[0];
    assert.equal(doc.title, 'Food Guide');
    assert.equal(doc.shortTitle, 'Food');
    assert.equal(doc.order, 5);
    assert.equal(doc.introLines[0].ln, 6);
    assert.equal(doc.sections[0].lineIdx + 1, 8);
    assert.equal(doc.sections[0].lines[0].ln, 9);
  });

  it('sorts overlapping start-date cards by (date, order, end_date, filename)', () => {
    const trip = api.parseTripBundle({
      'trip.yaml': 'schema: 1\ntitle: "T"\n',
      'days/b-flight.yaml': 'date: "2027-05-03"\nend_date: "2027-05-04"\ntitle: "Overnight"\n',
      'days/z-day.yaml': 'date: "2027-05-03"\ntitle: "Daytime"\n',
      'days/a-early.yaml': 'date: "2027-05-03"\norder: -1\ntitle: "Before"\n'
    });
    assert.deepEqual(trip.days.map((d) => d.title), ['Before', 'Daytime', 'Overnight']);
  });

  it('parses a complete multi-day schema: 1 trip with zero errors and accurate booking spans', () => {
    const files = {
      'trip.yaml': [
        'schema: 1',
        'title: "Kansai Spring — Kyoto & Osaka"',
        'short_title: "Kansai"',
        'start: "2027-04-10"',
        'end: "2027-04-12"',
        'timezone: "Asia/Tokyo"',
        'travelers:',
        '  - id: alex',
        '    name: "Alex Rivera"',
        '  - id: sam',
        '    name: "Sam Patel"',
        'legs:',
        '  - id: kyoto',
        '    title: "Kyoto"',
        '  - id: osaka',
        '    title: "Osaka"',
        ''
      ].join('\n'),
      'bookings.yaml': [
        'bookings:',
        '  - id: flight-outbound',
        '    type: flight',
        '    title: "Sample Air SA101"',
        '    start: "2027-04-09T13:10"',
        '    end: "2027-04-10T16:00"',
        '    timezone: "America/Los_Angeles"',
        '    end_timezone: "Asia/Tokyo"',
        '    passengers:',
        '      - traveler: alex',
        '        codes:',
        '          - label: "Ticket"',
        '            value: "0012345678901"',
        '  - id: stay-kyoto-inn',
        '    type: stay',
        '    title: "Kamo River Inn"',
        '    start: "2027-04-10T15:00"',
        '    end: "2027-04-12T11:00"',
        '    codes:',
        '      - label: "Door code"',
        '        value: "4820#"',
        '    laundry:',
        '      status: available',
        '  - id: activity-cycling',
        '    type: activity',
        '    status: unbooked',
        '    title: "Morning Bike Rental"',
        '    travelers: [sam]',
        ''
      ].join('\n'),
      'days/2027-04-10.yaml': 'date: "2027-04-10"\nleg: kyoto\ntitle: "Arrive"\nbookings:\n  - flight-outbound\n  - id: stay-kyoto-inn\n    role: checkin\n',
      'days/2027-04-11.yaml': 'date: "2027-04-11"\nleg: kyoto\ntitle: "Explore"\nbookings:\n  - id: stay-kyoto-inn\n    role: stay\nitems:\n  - time: "08:00"\n    optional: true\n    bookings: [activity-cycling]\n',
      'days/2027-04-12.yaml': 'date: "2027-04-12"\nleg: osaka\ntitle: "Depart"\n',
      'checklist.md': '## Before departure\n\n- [ ] Activate eSIM\n',
      'notes/overview.md': '---\ntitle: "Overview"\norder: 10\n---\nSee [Apr 10](../days/2027-04-10.yaml).\n'
    };
    const trip = api.parseTripBundle(files);
    assert.deepEqual(trip.errors, []);
    assert.equal(trip.schema, 1);
    assert.equal(trip.shortTitle, 'Kansai');
    assert.equal(trip.travelers.length, 2);
    assert.equal(trip.legs.length, 2);
    assert.equal(trip.bookings.length, 3);
    assert.equal(trip.days.length, 3);
    assert.equal(trip.notes.length, 1);
    assert.ok(trip.checklist);
    assert.deepEqual(trip.bookingDays.get('stay-kyoto-inn').map((d) => d.date), ['2027-04-10', '2027-04-11']);
    const inn = trip.bookingMap.get('stay-kyoto-inn');
    assert.equal(inn.laundry.status, 'available');
    assert.equal(inn.codes.find((c) => c.label === 'Door code').value, '4820#');
    const bkLines = files['bookings.yaml'].split('\n');
    assert.match(bkLines[inn.titleLine - 1], /Kamo River Inn/);
    const out = trip.bookingMap.get('flight-outbound');
    assert.equal(out.passengers[0].codes[0].value, '0012345678901');
  });

  it('parses every example trip in TRIP_SPEC_DIR when provided', { skip: !process.env.TRIP_SPEC_DIR }, () => {
    const exRoot = path.join(process.env.TRIP_SPEC_DIR, 'examples');
    const dirs = fs.readdirSync(exRoot, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.'));
    assert.ok(dirs.length > 0, `no examples found in ${exRoot}`);
    for (const d of dirs) {
      const trip = api.parseTripBundle(readDirFiles(path.join(exRoot, d.name)));
      assert.deepEqual(trip.errors, [], `errors in example ${d.name}`);
      assert.equal(trip.schema, 1, d.name);
      assert.ok(trip.days.length > 0, d.name);
    }
  });

  it('does not crash on broken YAML and reports file:line errors while keeping valid days', () => {
    const trip = api.parseTripBundle({
      'trip.yaml': 'schema: 1\ntitle: "T"\n',
      'days/good.yaml': 'date: "2027-04-10"\ntitle: "Good"\nbookings: [missing-id]\n',
      'days/bad.yaml': 'date: "2027-04-11"\ntitle: [unclosed\n'
    });
    assert.equal(trip.days.length, 1);
    assert.equal(trip.days[0].title, 'Good');
    assert.ok(trip.errors.some((e) => e.file === 'days/bad.yaml'));
    assert.ok(trip.errors.some((e) => e.file === 'days/good.yaml' && e.message.includes('missing-id')));
  });
});
