import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { checkRecords } from '../lib/checks.mjs';
import { FIXTURE_YAML, withProject } from './fixture.mjs';

const HEADER = '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |';
const SEP = '|---|---|---|---|---|---|---|---|';
const SPEC = 'docs/superpowers/specs/2026-11-20-tea-stand-design.md';

const PLATFORM = `# Platform

## What it is
A product for tea stands.

## Holds for every stream
- Money is whole pence. (specs/2026-11-20-tea-stand-design.md)
- Marlo signs off. (Marlo, "I sign", 2026-11-18)

## Streams
| Stream | Summary | PRD |
|---|---|---|
| tea-stand | Tea | \`docs/product/streams/tea-stand.md\` |
| shop-window | Windows | docs/product/streams/shop-window.md |

## What is Marlo's
Going live.
`;

const TEA = `---
stream: tea-stand
summary: A small stand
state: active
scope_agreed: Marlo, "Go ahead", 2026-11-20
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
| order-form | landed | lead | | lead, 2026-11-21, abc1234 | \`docs/design/order-form.md\` | docs/plans/order-form.md | |
| till-link | agreed | Marlo | order-form | lead for Marlo, 2026-11-22, def5678 | | | |

### Receipts
Why: Customers want a paper receipt.
State: Not started, 2026-11-24
Live:

${HEADER}
${SEP}
| receipt-print | next | lead | order-form, till-link | | | | |
`;

const WINDOW = `---
stream: shop-window
summary: Windows
state: proposed
scope_agreed:
---
# Shop window

## State
Not started 2026-11-25.

## What it is
Window displays.

## Not in this stream
Doors.

## Needs from other streams
Nothing.

## In force
- Glass is clean. (lead, 2026-11-21)

## Features

### Displays
Why: Passers-by look.
State: Idea, 2026-11-25
Live:

${HEADER}
${SEP}
| display-rack | next | lead | | | | | |
`;

const brief = ({ name, kind = 'piece', stream = 'tea-stand', feature = 'orders', piece = name, state = 'open', turns }) => `---
brief: ${name}
kind: ${kind}
stream: ${stream}
feature: ${feature}
piece: ${piece}
state: ${state}
updated: 2026-11-22
---
# ${name}

## Where this sits
Orders.

## What it is for
Taking an order.

## Turns

${turns}
`;

const turn = (n, needs, answer) => `### T${n}: A question?
- Needs: ${needs}
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: 2026-11-21
- Answer: ${answer}`;

const base = () => new Map([
  ['docs/product/platform.md', PLATFORM],
  ['wideawake.yaml', FIXTURE_YAML],
  ['docs/product/streams/tea-stand.md', TEA],
  ['docs/product/streams/shop-window.md', WINDOW],
  ['docs/product/briefs/order-form.md', brief({ name: 'order-form', state: 'closed', turns: turn(1, 'lead', 'lead, 2026-11-22') })],
  ['docs/product/briefs/till-link.md', brief({ name: 'till-link', turns: turn(1, 'Marlo', 'Marlo, "Do it", 2026-11-22') })],
  ['docs/product/features/orders/decided.md', '# Decided\n\n## Rule {#d-1a}\nText.\n'],
  ['docs/design/order-form.md', '# Design\n'],
  ['docs/plans/order-form.md', '# Plan\n'],
  [SPEC, '# Spec\n'],
]);
const NOTHING = { list: () => [], read: () => null };
// A tree of the files given (path -> text) beside the fixture's project file.
const treeOf = (map) => overlay(NOTHING, new Map(Object.entries(withProject(Object.fromEntries(map)))));

// The problems of the sound tree with one text replaced in one file.
function change(path, from, to) {
  const map = base();
  const text = map.get(path);
  assert.ok(text.includes(from), `fixture has no ${JSON.stringify(from)} in ${path}`);
  map.set(path, text.replace(from, to));
  return checkRecords(treeOf(map));
}
function withFiles(entries) {
  const map = base();
  for (const [p, t] of entries) map.set(p, t);
  return checkRecords(treeOf(map));
}
function without(p) {
  const map = base();
  map.delete(p);
  return checkRecords(treeOf(map));
}
// Exactly one problem, and it matches.
function only(problems, re) {
  assert.equal(problems.length, 1, `expected one problem, got ${JSON.stringify(problems)}`);
  assert.match(problems[0], re);
}

const TEA_PATH = 'docs/product/streams/tea-stand.md';
const WIN_PATH = 'docs/product/streams/shop-window.md';
const TILL = 'docs/product/briefs/till-link.md';

test('a sound tree has no problems', () => {
  assert.deepEqual(checkRecords(treeOf(base())), []);
});

test('problems are sorted and not repeated', () => {
  const map = base();
  map.set(TEA_PATH, TEA.replace('state: active', 'state: bogus').replace('Live:\n\n' + HEADER, 'Live: nope\n\n' + HEADER));
  const p = checkRecords(treeOf(map));
  assert.ok(p.length >= 2);
  assert.deepEqual(p, [...new Set(p)].sort());
});

test('a missing section is a problem', () => {
  only(change(TEA_PATH, '## Not in this stream\nCoffee.\n\n', ''), /tea-stand\.md: section "Not in this stream" is missing/);
});

test('sections out of order are a problem', () => {
  const swapped = TEA.replace('## What it is\nA stand that sells tea.\n\n## Not in this stream\nCoffee.\n\n', '## Not in this stream\nCoffee.\n\n## What it is\nA stand that sells tea.\n\n');
  assert.notEqual(swapped, TEA);
  only(withFiles([[TEA_PATH, swapped]]), /tea-stand\.md: sections are out of order/);
});

test('a missing front matter key is a problem', () => {
  only(change(TEA_PATH, 'summary: A small stand\n', ''), /tea-stand\.md: front matter key "summary" is missing/);
});

test('an unknown state, kind, status, decides or setting value is a problem', () => {
  only(change(TEA_PATH, 'state: active', 'state: busy'), /state "busy"/);
  assert.ok(change(TILL, 'kind: piece', 'kind: odd').some((s) => /till-link\.md: kind "odd"/.test(s)));
  only(change(TEA_PATH, '| receipt-print | next |', '| receipt-print | maybe |'), /status "maybe"/);
  only(change(TEA_PATH, '| receipt-print | next | lead |', '| receipt-print | next | Sam |'), /decides "Sam"/);
  only(change('wideawake.yaml', 'default: off', 'default: loud'), /default "loud"/);
});

test('a row whose design doc or plan does not exist is a problem', () => {
  only(without('docs/design/order-form.md'), /tea-stand\.md: .*order-form.*design doc "docs\/design\/order-form\.md" does not exist/);
  only(without('docs/plans/order-form.md'), /tea-stand\.md: .*order-form.*plan "docs\/plans\/order-form\.md" does not exist/);
});

test('an In force or Holds line with no source is a problem', () => {
  only(change(TEA_PATH, 'Receipts are kept. (lead, 2026-11-21)', 'Receipts are kept.'), /tea-stand\.md: In force: line \d+ has no source/);
  only(change('docs/product/platform.md', 'Money is whole pence. (specs/2026-11-20-tea-stand-design.md)', 'Money is whole pence.'), /platform\.md: Holds for every stream: line \d+ has no source/);
});

test('a line citing a spec whose piece is replaced or stopped is a problem', () => {
  for (const status of ['replaced', 'stopped']) {
    const edited = TEA.replace('| order-form | landed |', `| order-form | ${status} |`).replace('`docs/design/order-form.md`', `\`${SPEC}\``);
    const p = withFiles([[TEA_PATH, edited]]);
    assert.ok(p.some((s) => /tea-stand\.md: In force: .*specs\/2026-11-20-tea-stand-design\.md.*order-form.*is (replaced|stopped)/.test(s)), JSON.stringify(p));
    assert.ok(p.some((s) => /platform\.md: Holds for every stream: .*order-form.*is (replaced|stopped)/.test(s)), JSON.stringify(p));
  }
});

test('a (was ...) source with no file, or an id not exactly once, is a problem', () => {
  only(without('docs/product/features/orders/decided.md'), /tea-stand\.md: .*docs\/product\/features\/orders\/decided\.md does not exist/);
  only(withFiles([['docs/product/features/orders/decided.md', '# Decided\n\n## Rule {#d-2}\n']]), /tea-stand\.md: .*"\{#d-1a\}", which is in docs\/product\/features\/orders\/decided\.md 0 times, not once/);
  only(withFiles([['docs/product/features/orders/decided.md', '## A {#d-1a}\n## B {#d-1a}\n']]), /2 times, not once/);
});

test('a Replaces naming a piece not replaced is a problem', () => {
  only(change(TEA_PATH, '| receipt-print | next | lead | order-form, till-link | | | | |', '| receipt-print | next | lead | order-form, till-link | | | | till-link |'), /receipt-print.*replaces "till-link".*is not replaced/);
});

test('an After naming no piece is a problem', () => {
  only(change(TEA_PATH, 'order-form, till-link | | | |', 'order-form, ghost | | | |'), /receipt-print.*after "ghost" names no piece/);
});

test('a piece name used in two streams is a problem', () => {
  const p = change(WIN_PATH, '| display-rack |', '| till-link |');
  assert.ok(p.some((s) => /piece "till-link" is in more than one stream: shop-window, tea-stand/.test(s)), JSON.stringify(p));
});

test('a piece brief whose piece has no row, or whose stream has no PRD, is a problem', () => {
  only(withFiles([['docs/product/briefs/ghost.md', brief({ name: 'ghost', turns: turn(1, 'lead', '') })]]), /briefs\/ghost\.md: .*piece "ghost" has no row in stream "tea-stand"/);
  const p = withFiles([['docs/product/briefs/order-form.md', brief({ name: 'order-form', stream: 'nowhere', state: 'closed', turns: turn(1, 'lead', 'lead, 2026-11-22') })]]);
  only(p, /briefs\/order-form\.md: .*stream "nowhere" has no PRD/);
});

test('a piece brief missing stream, feature or piece gets only the reader problems', () => {
  const cross = /has no PRD|is not under feature|has no row in stream|is open but its piece/;
  for (const key of ['stream', 'feature', 'piece']) {
    const line = `${key}: ${key === 'stream' ? 'tea-stand' : key === 'feature' ? 'orders' : 'order-form'}\n`;
    const p = change('docs/product/briefs/order-form.md', line, '');
    assert.ok(p.length >= 1 && p.every((s) => s.startsWith('docs/product/briefs/order-form.md: ')), JSON.stringify(p));
    assert.ok(p.some((s) => s.includes(`front matter key "${key}" is missing`)), JSON.stringify(p));
    assert.deepEqual(p.filter((s) => cross.test(s)), [], JSON.stringify(p));
  }
});

test('an open brief for a landed piece is a problem', () => {
  only(withFiles([['docs/product/briefs/order-form.md', brief({ name: 'order-form', turns: turn(1, 'lead', 'lead, 2026-11-22') })]]), /briefs\/order-form\.md: .*is open but its piece "order-form" is landed/);
});

test('an agreed or landed row deciding Marlo with no turn answered by Marlo is a problem', () => {
  only(withFiles([[TILL, brief({ name: 'till-link', turns: turn(1, 'Marlo', '') })]]), /tea-stand\.md: .*till-link.*Decides: Marlo.*no turn answered by Marlo/);
  const landed = TEA.replace('| order-form | landed | lead |', '| order-form | landed | Marlo |');
  only(withFiles([[TEA_PATH, landed]]), /tea-stand\.md: .*order-form.*Decides: Marlo.*no turn answered by Marlo/);
  const p = without(TILL);
  assert.ok(p.some((s) => /till-link.*Decides: Marlo.*no turn answered by Marlo/.test(s)), JSON.stringify(p));
});

test('a design doc cited by two rows is a problem', () => {
  const edited = TEA.replace('| till-link | agreed | Marlo | order-form | lead for Marlo, 2026-11-22, def5678 | | | |', '| till-link | agreed | Marlo | order-form | lead for Marlo, 2026-11-22, def5678 | docs/design/order-form.md | | |');
  assert.notEqual(edited, TEA);
  only(withFiles([[TEA_PATH, edited]]), /tea-stand\.md: design doc "docs\/design\/order-form\.md" is cited by more than one row: order-form, till-link/);
});

test('platform.md over 800 words is a problem', () => {
  const long = PLATFORM.replace('Going live.', 'word '.repeat(800));
  only(withFiles([['docs/product/platform.md', long]]), /platform\.md: .*words/);
});

test('a stream file not in the Streams table, and a table entry with no file, are problems', () => {
  only(change('docs/product/platform.md', '| shop-window | Windows | docs/product/streams/shop-window.md |\n', ''), /shop-window\.md: .*is not in the Streams table of docs\/product\/platform\.md/);
  only(without(WIN_PATH), /platform\.md: .*stream "shop-window" has no file docs\/product\/streams\/shop-window\.md/);
});

test('a next or agreed row whose Decides disagrees with wideawake.yaml is a problem', () => {
  only(change(TEA_PATH, '| receipt-print | next | lead |', '| receipt-print | next | Marlo |'), /receipt-print.*Decides: Marlo.*wideawake\.yaml says lead/);
  only(change(TEA_PATH, '| till-link | agreed | Marlo |', '| till-link | agreed | lead |'), /till-link.*Decides: lead.*wideawake\.yaml says Marlo/);
  // no entry, no problem; landed rows are not compared
  assert.deepEqual(change(WIN_PATH, '| display-rack | next | lead |', '| display-rack | next | Marlo |'), []);
  assert.deepEqual(change(TEA_PATH, '| order-form | landed | lead |', '| order-form | landed | Marlo |').filter((s) => /wideawake/.test(s)), []);
});

test('a brief turn missing its Asked is a problem', () => {
  only(change(TILL, '- Asked: 2026-11-21\n', ''), /till-link\.md: turn T1: the line "- Asked:" is missing/);
});

test('an Answer in no allowed form is a problem', () => {
  assert.ok(change(TILL, 'Marlo, "Do it", 2026-11-22', 'yes please').some((s) => /till-link\.md: turn T1: Answer is not/.test(s)));
});

test('a State with no date is a problem', () => {
  only(change(TEA_PATH, 'Building orders. Updated 2026-11-25.', 'Building orders.'), /tea-stand\.md: the State section holds no date/);
  only(change(TEA_PATH, 'State: The form is landed, 2026-11-24', 'State: The form is landed'), /tea-stand\.md: feature "Orders": "State:" must end with a date/);
});

test('an Agreed cell in another form is a problem', () => {
  only(change(TEA_PATH, 'lead, 2026-11-21, abc1234', 'lead, 2026-11-21, ABC1234'), /tea-stand\.md: .*order-form.*Agreed .* is not/);
  only(change(TEA_PATH, 'lead for Marlo, 2026-11-22, def5678', 'Marlo, 2026-11-22'), /till-link.*Agreed/);
});

test('an empty tree gives problems and does not crash', () => {
  const p = checkRecords(treeOf(new Map()));
  assert.ok(p.some((s) => /platform\.md: is missing/.test(s)));
});

test('a skipped kind is named once, with its count', () => {
  const matter = (name) => [`docs/product/briefs/${name}.md`, brief({ name, kind: 'matter', feature: '', piece: '', turns: turn(1, 'lead', '') })];
  const notice = (name) => [`docs/product/briefs/${name}.md`, brief({ name, kind: 'notice', feature: '', piece: '', turns: turn(1, 'lead', '') })];
  const p = withFiles([matter('tea-prices'), matter('tea-hours'), notice('tea-news')]);
  const named = p.filter((s) => s.includes('belong to an extra that is off'));
  assert.deepEqual(named, [
    'docs/product/briefs/: 1 brief(s) of kind "notice" belong to an extra that is off',
    'docs/product/briefs/: 2 brief(s) of kind "matter" belong to an extra that is off',
  ].sort());
  assert.deepEqual(p, [...new Set(p)].sort());
});

test('with no project file, the checks name it and nothing else', () => {
  const files = new Map([
    ['docs/product/platform.md', PLATFORM],
    [TEA_PATH, TEA],
    ['docs/product/briefs/order-form.md', brief({ name: 'order-form', state: 'closed', turns: turn(1, 'lead', 'lead, 2026-11-22') })],
  ]);
  const p = checkRecords(overlay(NOTHING, files));
  assert.ok(p.length > 0);
  assert.ok(p.every((s) => s.includes('wideawake.yaml')), p.join('\n'));
});
