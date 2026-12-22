import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import {
  readFrontMatter, readPrincipalValue, readSource, readTopPage, readStream, readBrief,
  readSettings, settingFor, countWords, slug, loadRecords, setRowCells, setBriefClosed, recordsContext,
} from '../lib/records.mjs';
import { readProject } from '../lib/project.mjs';
import { FIXTURE_YAML, CTX, withProject } from './fixture.mjs';

const HEADER = '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |';
const SEP = '|---|---|---|---|---|---|---|---|';

const STREAM = `---
stream: tea-stand
summary: A small stand: orders, receipts and "more"
state: active
scope_agreed: Marlo, "Go ahead, with "tea" first", 2026-11-20
---
# Tea stand

## State
Building orders. Updated 2026-11-25.

## What it is
A stand that sells tea.

## Not in this stream
Coffee.

## Needs from other streams
Nothing.

## In force
- Every order has a number. (specs/2026-11-20-tea-stand-design.md)
- Prices come from rules. (Marlo, "Prices are head office's", 2026-11-19)
- Receipts are kept. (lead, 2026-11-21)
- Old rule kept. (was features/orders/decided.md#d-1a)

## Features

### Orders
Why: Owners take orders at the till.
State: The form is landed, 2026-11-24
Live:

${HEADER}
${SEP}
| order-form | landed | lead | | lead, 2026-11-21, abc1234 | \`docs/x.md\` | | |
| till-link | agreed | Marlo | order-form | lead for Marlo, 2026-11-22, def5678 | | | |

### Receipts
Why: Customers want a paper receipt.
State: Not started, 2026-11-24
Live: Marlo, "Works at my stand", 2026-11-25

${HEADER}
${SEP}
| receipt-print | next | lead | order-form, till-link | | | | |
`;

const PIECE_BRIEF = `---
brief: order-form
kind: piece
stream: tea-stand
feature: orders
piece: order-form
state: open
updated: 2026-11-21
---
# Order form

## Where this sits
Orders, first piece.

## What it is for
Taking an order.

## Turns

### T1: Which size first?
- Needs: Marlo
- Options: small; large
- Proposed: small
- Basis: sourced: specs/2026-11-20-tea-stand-design.md
- If otherwise: change the default
- Meanwhile: build small
- Asked: 2026-11-21
- Answer:

### T2: Name the till?
- Needs: lead
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: rename
- Meanwhile: use a
- Asked: 2026-11-21
- Answer: Marlo, "Call it "Till"", 2026-11-22
`;

const SCOPE_BRIEF = PIECE_BRIEF.replace('brief: order-form', 'brief: scope-tea-stand')
  .replace('kind: piece', 'kind: scope').replace('feature: orders', 'feature:').replace('piece: order-form', 'piece:');
const MATTER_BRIEF = PIECE_BRIEF.replace('brief: order-form', 'brief: tea-prices')
  .replace('kind: piece', 'kind: matter').replace('feature: orders', 'feature:').replace('piece: order-form', 'piece:');

const PLATFORM = `# Platform

## What it is
A product for tea stands.

## Holds for every stream
- Money is whole pence. (specs/2026-11-26-tea-stand-design.md)
- Marlo signs off. (Marlo, "I sign", 2026-11-18)

## Streams
| Stream | Summary | PRD |
|---|---|---|
| tea-stand | Tea | \`docs/product/streams/tea-stand.md\` |

## What is Marlo's
Going live.
`;

const SETTINGS = `ahead_of_principal:
  default: off          # off | draft | plan | build
  streams:
    tea-stand: draft
  features:
    tea-stand/orders: build
decides:
  streams:
    tea-stand: Marlo    # Marlo | lead
  features:
    tea-stand/receipts: lead
`;

const PLATFORM_PATH = 'docs/product/platform.md';
const NOTHING ={ list: () => [], read: () => null };
// A tree of the files given (path -> text) beside the fixture's project file.
const treeOf = (files) => overlay(NOTHING, new Map(Object.entries(withProject(Object.fromEntries(files)))));

test('readFrontMatter keeps a value with colons and quotes', () => {
  const r = readFrontMatter('---\na: x: "y" z\nb:\n---\nbody\nmore', ['a', 'b'], 'f.md');
  assert.deepEqual(r.problems, []);
  assert.equal(r.value.fields.a, 'x: "y" z');
  assert.equal(r.value.fields.b, '');
  assert.equal(r.value.body, 'body\nmore');
});

test('readPrincipalValue reads a quote that holds a quote mark', () => {
  assert.deepEqual(readPrincipalValue('Marlo, "Say "yes", then go", 2026-11-20', CTX).value, { quote: 'Say "yes", then go', date: '2026-11-20' });
  assert.equal(readPrincipalValue('Marlo, "", 2026-11-20', CTX).value, null);
  assert.equal(readPrincipalValue('lead, 2026-11-20', CTX).value, null);
});

test('readSource reads the four kinds and rejects a line with none', () => {
  assert.deepEqual(readSource('- A rule. (specs/x-y.md)', CTX).value, { kind: 'spec', path: 'docs/superpowers/specs/x-y.md' });
  assert.deepEqual(readSource('A rule (with words). (Marlo, "ok (really)", 2026-11-01)', CTX).value, { kind: 'principal', quote: 'ok (really)', date: '2026-11-01' });
  assert.deepEqual(readSource('A rule. (lead, 2026-11-02)', CTX).value, { kind: 'lead', date: '2026-11-02' });
  assert.deepEqual(readSource('A rule. (was history/old/decided.md#d-9)', CTX).value, { kind: 'was', path: 'docs/product/history/old/decided.md', id: 'd-9' });
  const two = '- As (Marlo, "a", 2026-01-01) said, X. (Marlo, "b", 2026-02-02)';
  assert.deepEqual(readSource(two, CTX).value, { kind: 'principal', quote: 'b', date: '2026-02-02' });
  const bullets = readTopPage(PLATFORM.replace('- Marlo signs off. (Marlo, "I sign", 2026-11-18)', two), CTX);
  assert.equal(bullets.value.holds[1].text, 'As (Marlo, "a", 2026-01-01) said, X.');
  assert.equal(readSource('A rule with no source', CTX).value, null);
  assert.equal(readSource('A rule. (was elsewhere/x.md#d-9)', CTX).value, null);
});

test('readTopPage reads the sections in order and the streams table', () => {
  const r = readTopPage(PLATFORM, CTX);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.sections, ['What it is', 'Holds for every stream', 'Streams', "What is Marlo's"]);
  assert.equal(r.value.holds.length, 2);
  assert.equal(r.value.holds[0].text, 'Money is whole pence.');
  assert.equal(r.value.holds[1].source.kind, 'principal');
  assert.deepEqual(r.value.streams, [{ stream: 'tea-stand', summary: 'Tea', prd: 'docs/product/streams/tea-stand.md' }]);
  assert.equal(r.value.words, countWords(PLATFORM));
});

test('readStream reads state, in force, features, rows', () => {
  const file = 'docs/product/streams/tea-stand.md';
  const r = readStream(STREAM, file, CTX);
  assert.deepEqual(r.problems, []);
  const s = r.value;
  assert.equal(s.stream, 'tea-stand');
  assert.equal(s.summary, 'A small stand: orders, receipts and "more"');
  assert.equal(s.state, 'active');
  assert.deepEqual(s.scope_agreed, { quote: 'Go ahead, with "tea" first', date: '2026-11-20' });
  assert.equal(s.stateDate, '2026-11-25');
  assert.match(s.stateText, /Building orders/);
  assert.equal(s.inForce.length, 4);
  assert.equal(s.inForce[3].source.kind, 'was');
  assert.deepEqual(s.features.map((f) => f.key), ['orders', 'receipts']);
  const [orders, receipts] = s.features;
  assert.equal(orders.name, 'Orders');
  assert.equal(orders.why, 'Owners take orders at the till.');
  assert.equal(orders.stateDate, '2026-11-24');
  assert.equal(orders.live, null);
  assert.deepEqual(receipts.live, { quote: 'Works at my stand', date: '2026-11-25' });
  assert.equal(orders.rows.length, 2);
  const row = orders.rows[0];
  assert.equal(row.piece, 'order-form');
  assert.equal(row.status, 'landed');
  assert.equal(row.decides, 'lead');
  assert.deepEqual(row.after, []);
  assert.equal(row.agreed, 'lead, 2026-11-21, abc1234');
  assert.equal(row.designDoc, 'docs/x.md');
  assert.equal(STREAM.split('\n')[row.line - 1].startsWith('| order-form'), true);
  assert.deepEqual(receipts.rows[0].after, ['order-form', 'till-link']);
  const noFeatures = STREAM.slice(0, STREAM.indexOf('### Orders'));
  assert.deepEqual(readStream(noFeatures, file, CTX).problems, []);
});

test('readBrief reads turns and their identity', () => {
  const r = readBrief(PIECE_BRIEF, 'docs/product/briefs/order-form.md', CTX);
  assert.deepEqual(r.problems, []);
  const b = r.value;
  assert.equal(b.kind, 'piece');
  assert.equal(b.piece, 'order-form');
  assert.equal(b.whereThisSits, 'Orders, first piece.');
  assert.equal(b.turns.length, 2);
  const [t1, t2] = b.turns;
  assert.equal(t1.n, 1);
  assert.equal(t1.question, 'Which size first?');
  assert.equal(t1.needs, 'Marlo');
  assert.equal(t1.basis, 'sourced: specs/2026-11-20-tea-stand-design.md');
  assert.equal(t1.asked, '2026-11-21');
  assert.deepEqual(t1.answer, { kind: 'none' });
  assert.equal(t1.identity, [
    '### T1: Which size first?', '- Needs: Marlo', '- Options: small; large', '- Proposed: small',
    '- Basis: sourced: specs/2026-11-20-tea-stand-design.md', '- If otherwise: change the default',
    '- Meanwhile: build small', '- Asked: 2026-11-21',
  ].join('\n'));
  assert.equal(PIECE_BRIEF.split('\n')[t1.answerLine - 1], '- Answer:');
  assert.deepEqual(t2.answer, { kind: 'principal', quote: 'Call it "Till"', date: '2026-11-22' });
  assert.deepEqual(readBrief(SCOPE_BRIEF, 'docs/product/briefs/scope-tea-stand.md', CTX).problems, []);
  const lead = PIECE_BRIEF.replace('- Answer:\n', '- Answer: lead, 2026-11-23\n');
  assert.deepEqual(readBrief(lead, 'docs/product/briefs/order-form.md', CTX).value.turns[0].answer, { kind: 'lead', date: '2026-11-23' });
});

test('extra: matter_briefs', () => {
  const ctx = recordsContext(readProject(`${FIXTURE_YAML}extras:\n  matter_briefs: on\n`).value);
  assert.deepEqual(readBrief(MATTER_BRIEF, 'docs/product/briefs/tea-prices.md', ctx).problems, []);
});

test('readSettings reads both settings and refuses a fourth level', () => {
  const r = readSettings(SETTINGS, CTX);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value, {
    ahead: { default: 'off', streams: { 'tea-stand': 'draft' }, features: { 'tea-stand/orders': 'build' } },
    decides: { streams: { 'tea-stand': 'Marlo' }, features: { 'tea-stand/receipts': 'lead' } },
  });
  const deep = readSettings(SETTINGS.replace('    tea-stand/orders: build', '    tea-stand/orders:\n      x: build'), CTX);
  assert.ok(deep.problems.length > 0);
  assert.ok(readSettings('ahead_of_principal:\n  default: sometimes\n', CTX).problems.length > 0);
  assert.ok(readSettings('other: 1\n', CTX).problems.length > 0);
});

test('settingFor prefers feature, then stream, then default', () => {
  const s = readSettings(SETTINGS, CTX).value;
  assert.equal(settingFor(s, 'ahead', 'tea-stand', 'orders'), 'build');
  assert.equal(settingFor(s, 'ahead', 'tea-stand', 'receipts'), 'draft');
  assert.equal(settingFor(s, 'ahead', 'other', 'x'), 'off');
  assert.equal(settingFor(s, 'decides', 'tea-stand', 'receipts'), 'lead');
  assert.equal(settingFor(s, 'decides', 'tea-stand', 'orders'), 'Marlo');
  assert.equal(settingFor(s, 'decides', 'other', 'x'), undefined);
});

test('setRowCells changes only the named cells of the named row', () => {
  const out = setRowCells(STREAM, 'receipt-print', { Status: 'agreed', Agreed: 'lead, 2026-11-26, 1234567' });
  const a = STREAM.split('\n');
  const b = out.split('\n');
  const diff = a.map((l, i) => (l === b[i] ? null : i)).filter((i) => i !== null);
  assert.equal(diff.length, 1);
  assert.equal(b[diff[0]], '| receipt-print | agreed | lead | order-form, till-link | lead, 2026-11-26, 1234567 | | | |');
  assert.equal(a.length, b.length);
  const only = setRowCells(STREAM, 'order-form', { Status: 'stopped' });
  assert.ok(only.includes('| order-form | stopped | lead | | lead, 2026-11-21, abc1234 | `docs/x.md` | | |'));
  const crlf = STREAM.replace(/\n/g, '\r\n');
  const outCrlf = setRowCells(crlf, 'till-link', { Status: 'landed' });
  assert.equal(outCrlf.replace(/\r\n/g, '\n'), setRowCells(STREAM, 'till-link', { Status: 'landed' }));
  assert.throws(() => setRowCells(STREAM, 'no-such-piece', { Status: 'next' }));
});

test('setBriefClosed closes and dates', () => {
  const out = setBriefClosed(PIECE_BRIEF, '2026-11-30');
  assert.ok(out.includes('state: closed\nupdated: 2026-11-30\n'));
  assert.equal(out.split('\n').length, PIECE_BRIEF.split('\n').length);
  assert.equal(out.replace('state: closed', 'state: open').replace('updated: 2026-11-30', 'updated: 2026-11-21'), PIECE_BRIEF);
});

test('countWords and slug', () => {
  assert.equal(countWords('a b\n```\nx y z\n```\nc'), 3);
  assert.equal(slug('  Orders & Receipts!  '), 'orders-receipts');
});

test('odd input: CRLF, trailing spaces, a short table row, an unknown section, a turn missing a line, a duplicate key — each a named problem, none throws', () => {
  const file = 'docs/product/streams/tea-stand.md';
  // CRLF and trailing spaces read the same as clean text.
  const messy = STREAM.replace(/\n/g, ' \r\n');
  assert.deepEqual(readStream(messy, file, CTX).problems, []);
  assert.equal(readStream(messy, file, CTX).value.features[1].rows[0].piece, 'receipt-print');
  assert.deepEqual(readBrief(PIECE_BRIEF.replace(/\n/g, '  \r\n'), 'docs/product/briefs/order-form.md', CTX).problems, []);
  assert.deepEqual(readSettings(SETTINGS.replace(/\n/g, ' \r\n'), CTX).problems, []);

  // A short table row.
  const short = readStream(STREAM.replace('| till-link | agreed | Marlo | order-form | lead for Marlo, 2026-11-22, def5678 | | | |', '| till-link | agreed |'), file, CTX);
  assert.ok(short.problems.some((p) => p.startsWith(`${file}: `) && p.includes('cells')), short.problems.join('\n'));

  // An unknown section.
  const unknown = readStream(STREAM.replace('## Features', '## Extras\nx\n\n## Features'), file, CTX);
  assert.ok(unknown.problems.some((p) => p.includes('unknown section') && p.includes('Extras')));
  const unknownP = readTopPage(PLATFORM.replace('## Streams', '## Extras\nx\n\n## Streams'), CTX);
  assert.ok(unknownP.problems.some((p) => p.includes('unknown section')));

  // A turn missing a line.
  const missing = readBrief(PIECE_BRIEF.replace('- Meanwhile: build small\n', ''), 'docs/product/briefs/order-form.md', CTX);
  assert.ok(missing.problems.some((p) => p.includes('T1') && p.includes('Meanwhile')), missing.problems.join('\n'));

  // A duplicate key, in front matter, in a feature list and in settings.
  const dupFm = readFrontMatter('---\na: 1\na: 2\n---\n', ['a']);
  assert.ok(dupFm.problems.some((p) => p.includes('repeated')));
  const dupKey = readStream(STREAM.replace('### Receipts', '### orders'), file, CTX);
  assert.ok(dupKey.problems.some((p) => p.includes('duplicate feature key')));
  const dupSet = readSettings(SETTINGS.replace('    tea-stand: draft', '    tea-stand: draft\n    tea-stand: plan'), CTX);
  assert.ok(dupSet.problems.some((p) => p.includes('duplicate')));

  // Garbage in, no throw.
  for (const junk of ['', '---', '\r\n\r\n', '| |', '#', '---\n---\n']) {
    readStream(junk, file, CTX); readBrief(junk, file, CTX); readTopPage(junk, CTX); readSettings(junk, CTX); readFrontMatter(junk, ['a']);
  }
});

test('loadRecords reads the files through the tree and cross-checks them', () => {
  const files = new Map([
    ['docs/product/platform.md', PLATFORM],
    ['docs/product/settings.yaml', SETTINGS],
    ['docs/product/streams/tea-stand.md', STREAM],
    ['docs/product/briefs/order-form.md', PIECE_BRIEF],
    ['docs/product/briefs/scope-tea-stand.md', SCOPE_BRIEF],
  ]);
  const r = loadRecords(treeOf(files));
  assert.deepEqual(r.problems, []);
  assert.equal(r.streams.length, 1);
  assert.equal(r.briefs.length, 2);
  assert.equal(r.top.streams[0].stream, 'tea-stand');
  assert.equal(r.settings.ahead.default, 'off');

  const empty = loadRecords(treeOf(new Map()));
  assert.ok(empty.problems.some((p) => p.includes('platform.md')));
  // With no project file at all, the project file is the problem.
  const bare = loadRecords(overlay(NOTHING, new Map()));
  assert.ok(bare.problems.some((p) => p.includes('wideawake.yaml')));

  // Readers report only what each file alone shows: cross-file checks belong to checkRecords.
  const other = STREAM.replace('stream: tea-stand', 'stream: cake-stand');
  const dup = loadRecords(treeOf(new Map([...files, ['docs/product/streams/cake-stand.md', other]])));
  assert.deepEqual(dup.problems, []);
  const orphan = PIECE_BRIEF.replace(/order-form/g, 'ghost-piece');
  const o = loadRecords(treeOf(new Map([...files, ['docs/product/briefs/ghost-piece.md', orphan]])));
  assert.deepEqual(o.problems, []);
  const wordy = loadRecords(treeOf(new Map([...files, [PLATFORM_PATH, PLATFORM + 'word '.repeat(801)]])));
  assert.deepEqual(wordy.problems, []);
});

test('extra: matter_briefs', () => {
  const files = new Map([
    ['wideawake.yaml', `${FIXTURE_YAML}extras:\n  matter_briefs: on\n`],
    ['docs/product/platform.md', PLATFORM],
    ['docs/product/settings.yaml', SETTINGS],
    ['docs/product/streams/tea-stand.md', STREAM],
    ['docs/product/briefs/order-form.md', PIECE_BRIEF],
    ['docs/product/briefs/scope-tea-stand.md', SCOPE_BRIEF],
    ['docs/product/briefs/tea-prices.md', MATTER_BRIEF],
  ]);
  const r = loadRecords(treeOf(files));
  assert.deepEqual(r.problems, []);
  assert.equal(r.briefs.length, 3);
});

test('a matter brief is skipped and counted, with one problem', () => {
  const r = loadRecords(treeOf(new Map([
    ['docs/product/platform.md', PLATFORM],
    ['docs/product/streams/tea-stand.md', STREAM],
    ['docs/product/briefs/order-form.md', PIECE_BRIEF],
    ['docs/product/briefs/scope-tea-stand.md', SCOPE_BRIEF],
    ['docs/product/briefs/tea-prices.md', MATTER_BRIEF],
  ])));
  assert.deepEqual(r.briefs.map((b) => b.kind).sort(), ['piece', 'scope']);
  assert.deepEqual(r.skipped, { matter: 1 });
  assert.equal(r.problems.length, 1);
  assert.ok(r.problems[0].includes('tea-prices.md'), r.problems[0]);
});

test('a brief with no kind stays in the list with its problem', () => {
  const base = [
    ['docs/product/platform.md', PLATFORM],
    ['docs/product/streams/tea-stand.md', STREAM],
  ];
  for (const text of [PIECE_BRIEF.replace('kind: piece\n', ''), PIECE_BRIEF.replace('kind: piece', 'kind:')]) {
    const r = loadRecords(treeOf(new Map([...base, ['docs/product/briefs/order-form.md', text]])));
    assert.equal(r.briefs.length, 1);
    assert.deepEqual(r.skipped, {});
    assert.ok(r.problems.length > 0 && r.problems.every((p) => p.includes('order-form.md') && p.includes('kind')), r.problems.join('\n'));
  }
});

test('loadRecords reads the paths the project file names', () => {
  const yaml = FIXTURE_YAML.replace('  top_page: platform.md', '  root: records\n  top_page: home.md');
  assert.notEqual(yaml, FIXTURE_YAML);
  const files = {
    'wideawake.yaml': yaml,
    'records/home.md': PLATFORM.replace('`docs/product/streams/tea-stand.md`', '`records/streams/tea-stand.md`'),
    'records/streams/tea-stand.md': STREAM,
    'records/briefs/order-form.md': PIECE_BRIEF,
  };
  const r = loadRecords(overlay(NOTHING, new Map(Object.entries(files))));
  assert.deepEqual(r.problems, []);
  assert.equal(r.ctx.top, 'records/home.md');
  assert.equal(r.top.streams[0].stream, 'tea-stand');
  assert.equal(r.streams.length, 1);
  assert.equal(r.briefs.length, 1);
  // The default folder is not read when the project file names another.
  const stray = { ...files, 'docs/product/streams/other.md': STREAM.replace('stream: tea-stand', 'stream: other') };
  assert.equal(loadRecords(overlay(NOTHING, new Map(Object.entries(stray)))).streams.length, 1);
});

// ---- the By mark ----

const BRIEF_FILE = 'docs/product/briefs/order-form.md';
const T1_NEEDS = '### T1: Which size first?\n- Needs: Marlo\n';
const T2_NEEDS = '### T2: Name the till?\n- Needs: lead\n';
const markT1 = (line) => PIECE_BRIEF.replace(T1_NEEDS, `${T1_NEEDS}${line}\n`);

test.skip('extra: signed_answers — not in 0.1', () => {
  const plain = readBrief(PIECE_BRIEF, BRIEF_FILE).value.turns[0];
  assert.equal(plain.by, '');
  for (const v of ['tap', 'confirm']) {
    const r = readBrief(markT1(`- By: ${v}`), BRIEF_FILE);
    assert.deepEqual(r.problems, []);
    assert.equal(r.value.turns[0].by, v);
    assert.equal(r.value.turns[1].by, '');
    // The mark is not part of the turn's identity: the lead may mark a turn already asked.
    assert.equal(r.value.turns[0].identity, plain.identity);
  }
  // CRLF and trailing spaces read the same.
  const messy = readBrief(markT1('- By: confirm').replace(/\n/g, '  \r\n'), BRIEF_FILE);
  assert.deepEqual(messy.problems, []);
  assert.equal(messy.value.turns[0].by, 'confirm');
});

test.skip('extra: signed_answers — not in 0.1', () => {
  const cases = [
    [markT1('- By: swipe'), /order-form\.md: turn T1: By "swipe" is not tap or confirm/],
    [markT1('- By: Tap'), /turn T1: By "Tap" is not tap or confirm/],
    [markT1('- By: tap confirm'), /turn T1: By "tap confirm" is not tap or confirm/],
    [markT1('- By:'), /turn T1: By "" is not tap or confirm/],
    [markT1('- By: tap\n- By: tap'), /turn T1: the line "- By:" is repeated/],
    [markT1('- By: tap\n- By: confirm'), /turn T1: the line "- By:" is repeated/],
    [PIECE_BRIEF.replace('- Options: small; large\n', '- Options: small; large\n- By: tap\n'), /turn T1: its lines are out of order/],
    [PIECE_BRIEF.replace('- Answer:\n', '- Answer:\n- By: tap\n'), /turn T1: its lines are out of order/],
    [PIECE_BRIEF.replace(T2_NEEDS, `${T2_NEEDS}- By: tap\n`), /turn T2: By is only for a turn whose Needs is Marlo/],
  ];
  for (const [text, pattern] of cases) {
    const r = readBrief(text, BRIEF_FILE);
    assert.ok(r.problems.some((p) => pattern.test(p)), `${pattern}\n${r.problems.join('\n')}`);
    for (const t of r.value.turns) assert.equal(t.by, '', `${pattern}: T${t.n} read a mark`);
  }
});

test.skip('extra: signed_answers — not in 0.1', () => {
  const cases = [
    // inside another label's text
    [PIECE_BRIEF.replace('- Options: small; large', '- Options: small; - By: tap'), null],
    [PIECE_BRIEF.replace('- Meanwhile: build small', '- Meanwhile: build small - By: confirm'), null],
    // an indented or continuation line
    [markT1('  - By: tap'), /turn T1: line \d+ is not one of its lines/],
    [markT1('-  By: tap'), /turn T1: line \d+ is not one of its lines/],
    [markT1('- by: tap'), /turn T1: line \d+ is not one of its lines/],
    [markT1('- Byline: tap'), /turn T1: line \d+ is not one of its lines/],
    [markT1('* By: tap'), /turn T1: line \d+ is not one of its lines/],
    // under the Turns section but before any turn, and in another section
    [PIECE_BRIEF.replace('## Turns\n', '## Turns\n- By: tap\n'), null],
    [PIECE_BRIEF.replace('Taking an order.', 'Taking an order.\n- By: tap'), null],
  ];
  for (const [text, pattern] of cases) {
    const r = readBrief(text, BRIEF_FILE);
    if (pattern) assert.ok(r.problems.some((p) => pattern.test(p)), `${pattern}\n${r.problems.join('\n')}`);
    for (const t of r.value.turns) assert.equal(t.by, '', `T${t.n} read a mark from:\n${text}`);
  }
});

test.skip('extra: signed_answers — not in 0.1', () => {
  // [text, index of the broken marked turn]
  const cases = [
    [markT1('- By: tap').replace('- Answer:\n', ''), 0],
    [markT1('- By: tap').replace('- Proposed: small\n', '- Proposed: small\njunk\n'), 0],
    [markT1('- By: tap').replace('- Basis: sourced: specs/2026-11-20-tea-stand-design.md', '- Basis: maybe'), 0],
    [markT1('- By: tap').replace('- Asked: 2026-11-21\n- Answer:\n', '- Asked: soon\n- Answer:\n'), 0],
    [markT1('```\n- By: tap\n```'), 0],
    // a second "### T1" heading: the second turn is misnumbered, so its mark is not read
    [PIECE_BRIEF.replace('### T2: Name the till?', '### T1: Name the till?').replace('- Needs: lead\n', '- Needs: Marlo\n- By: tap\n'), 1],
  ];
  for (const [text, k] of cases) {
    const r = readBrief(text, BRIEF_FILE);
    assert.ok(r.problems.length > 0, text);
    assert.equal(r.value.turns[k].by, '', `turn ${k + 1} read a mark from:\n${text}`);
  }
  // A sound marked turn beside a broken one keeps its mark.
  const r = readBrief(markT1('- By: confirm').replace('- Options: a; b\n', '- Options: a; b\njunk\n'), BRIEF_FILE);
  assert.ok(r.problems.some((p) => p.includes('turn T2:')));
  assert.equal(r.value.turns[0].by, 'confirm');
});
