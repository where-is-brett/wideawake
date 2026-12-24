// U+FEFF at the start of a record's text is dropped. In the middle of a text it stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { loadRecords } from '../lib/records.mjs';
import { withProject } from './fixture.mjs';

const MARK = '\uFEFF';

const TOP = 'docs/product/platform.md';
const STREAM = 'docs/product/streams/tea-stand.md';
const BRIEF = 'docs/product/briefs/order-form.md';
const MILESTONE = 'docs/product/milestones/first-order.md';

const FILES = {
  [TOP]: `# Platform

## What it is
A product for tea stands.

## Destination
Every stand takes orders.

## Roadmap
### Now
- first-order: One tea ordered
### Next
- second-order: Two teas ordered
### Later
- A till that prints receipts

## Holds for every stream
- Money is whole pence. (lead, 2026-11-21)

## Streams
| Stream | Summary | PRD |
|---|---|---|
| tea-stand | Tea | \`${STREAM}\` |

## What is Marlo's
Going live.
`,
  [STREAM]: `---
stream: tea-stand
summary: A small stand
state: active
scope_agreed: Marlo, "Go ahead", 2026-11-20
---
# Tea stand

## State
Building orders. Updated 2026-11-25.
The till comes after.

## What it is
A stand that sells tea.

## Not in this stream
Coffee.

## Needs from other streams
Nothing.

## In force
- Every order has a number. (lead, 2026-11-21)

## Features

### Orders
Why: Owners take orders at the till.
State: The form is landed, 2026-11-24
Live: Marlo, "Works at my stand", 2026-11-25

| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |
|---|---|---|---|---|---|---|---|
| order-form | agreed | lead | | lead, 2026-11-21, abc1234 | \`docs/x.md\` | | |
`,
  [BRIEF]: `---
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
Before the till.

## What it is for
Taking an order.
At the counter.

## Turns

### T1: Which size first?
- Needs: Marlo
- Options: small; large
- Proposed: small
- Basis: guess
- If otherwise: change the default
- Meanwhile: build small
- Asked: 2026-11-21
- Protected: src/till.mjs
- Answer: Marlo, "Small", 2026-11-22
`,
  [MILESTONE]: `---
milestone: first-order
accepted:
dropped:
---
# A customer orders one tea

## Path
The order form.

## Legs
| Stream | Leg |
|---|---|
| tea-stand | The order form |

## Joins
The shape of an order.

## Proof
One made-up order.

## Unknowns
None open.

## Check
Round 1.

## Result
Not run yet.

## Review
None yet.
`,
};

const NOTHING = { list: () => [], read: () => null };
const load = (files) => loadRecords(overlay(NOTHING, new Map(Object.entries(withProject(files)))));

// The texts that are kept as they stand in a line, each with the line that starts it.
const PLACES = [
  { name: "a stream's State", file: STREAM, line: 'Building orders. Updated 2026-11-25.', head: '',
    get: (r) => r.streams[0].stateText, plain: 'Building orders. Updated 2026-11-25. The till comes after.' },
  { name: 'a brief\'s "Where this sits"', file: BRIEF, line: 'Orders, first piece.', head: '',
    get: (r) => r.briefs[0].whereThisSits, plain: 'Orders, first piece.\nBefore the till.' },
  { name: 'a brief\'s "What it is for"', file: BRIEF, line: 'Taking an order.', head: '',
    get: (r) => r.briefs[0].whatItIsFor, plain: 'Taking an order.\nAt the counter.' },
  { name: 'a line under Later', file: TOP, line: '- A till that prints receipts', head: '- ',
    get: (r) => r.top.roadmap.later[0], plain: 'A till that prints receipts' },
];

const SECTION = { name: "a milestone page's section", file: MILESTONE, line: 'The order form.', head: '',
  get: (r) => r.milestones[0].path, plain: 'The order form.' };
PLACES.push(SECTION);

// The files with one line of one of them changed.
const edit = (file, line, to) => {
  assert.ok(FILES[file].split('\n').includes(line), `${file} holds the line ${line}`);
  return { ...FILES, [file]: FILES[file].split('\n').map((l) => (l === line ? to : l)).join('\n') };
};

test('the set reads without a problem and holds the five places', () => {
  const r = load(FILES);
  assert.deepEqual(r.problems, []);
  for (const p of PLACES) assert.equal(p.get(r), p.plain, p.name);
});

for (const p of PLACES) {
  const rest = p.line.slice(p.head.length);
  test(`${p.name}: one and two U+FEFF at its start are dropped`, () => {
    for (const marks of [MARK, MARK + MARK]) {
      const r = load(edit(p.file, p.line, p.head + marks + rest));
      assert.equal(p.get(r), p.plain);
      assert.deepEqual(r.problems, []);
    }
  });

  test(`${p.name}: U+FEFF in the middle stays`, () => {
    const marked = `${rest.slice(0, 3)}${MARK}${rest.slice(3)}`;
    const r = load(edit(p.file, p.line, p.head + marked));
    assert.equal(p.get(r), p.plain.replace(rest, marked));
  });
}

test('U+FEFF at the start of a later line of a text stays', () => {
  const r = load(edit(BRIEF, 'Before the till.', `${MARK}Before the till.`));
  assert.equal(r.briefs[0].whereThisSits, `Orders, first piece.\n${MARK}Before the till.`);
});

test('a Later line of nothing but U+FEFF is empty', () => {
  const r = load(edit(TOP, '- A till that prints receipts', `- ${MARK}${MARK}`));
  assert.deepEqual(r.top.roadmap.later, []);
  assert.ok(r.problems.some((s) => /^docs\/product\/platform\.md: Roadmap: Later: line \d+ is empty$/.test(s)), r.problems.join('\n'));
});

// Where a line's text or value begins: the line, a bullet, a heading, a labelled value, a table cell.
const STARTS = [/^/g, /^- /g, /^#+ /g, /^(- )?[A-Za-z_ -]+: /g, /^### T\d+: /g, /\| /g];

const marked = (value, where, out) => {
  if (typeof value === 'string') {
    if (value.startsWith(MARK)) out.push(where);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) marked(v, `${where}.${k}`, out);
  }
};

test('with U+FEFF before any line or value of the set, no text the reader gives begins with it', () => {
  const reached = new Set();
  const found = new Set();
  for (const [file, text] of Object.entries(FILES)) {
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      if (line === '') return;
      const places = new Set(STARTS.flatMap((re) => [...line.matchAll(re)].map((m) => m.index + m[0].length)));
      for (const n of places) {
        const changed = lines.with(i, line.slice(0, n) + MARK + line.slice(n)).join('\n');
        const { ctx, problems, ...given } = load({ ...FILES, [file]: changed });
        const out = [];
        marked(given, '', out);
        for (const o of out) found.add(`${o} <- ${file}:${i + 1}`);
        for (const p of PLACES) if (p.file === file && p.line === line && n === p.head.length) reached.add(p.name);
      }
    });
  }
  assert.deepEqual([...reached].sort(), PLACES.map((p) => p.name).sort(), 'the sweep reached each of the five places');
  assert.deepEqual([...found], []);
});
