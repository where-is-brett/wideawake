// S1 (the date check only) and F1: an answer dated before its turn's Asked counts for
// nothing; a Holds or In force line of the principal's needs new words. Rows on trees. Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { principalChanges, protectedCovered, coverage } from '../lib/words.mjs';
import { loadRecords } from '../lib/records.mjs';
import { ruleTrail } from '../lib/gate.mjs';
import { CARRIED_YAML, WCTX } from './words-fixture.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const HEADER = '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |';
const SEP = '|---|---|---|---|---|---|---|---|';

const stream = ({ lines = [], scope = '', live = '' } = {}) => `---
stream: tea-stand
summary: A small stand
state: active
scope_agreed:${scope && ` ${scope}`}
---
# Tea stand

## State
Building. Updated 2026-11-25.

## What it is
A stand.

## Not in this stream
Coffee.

## Needs from other streams
Nothing.

## In force
${lines.map((l) => `- ${l}`).join('\n')}

## Features

### Orders
Why: Orders at the till.
State: Started, 2026-11-24
Live:${live && ` ${live}`}

${HEADER}
${SEP}
| order-form | next | lead | | | | | |
`;

const ASKED = '2026-11-21';
const turn = (n, { answer = '', asked = ASKED } = {}) => `### T${n}: Question ${n}?
- Needs: Marlo
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: ${asked}
- Answer: ${answer}
`;

const brief = (name, { state = 'open', turns = [turn(1)] } = {}) => `---
brief: ${name}
kind: piece
stream: tea-stand
feature: orders
piece: ${name}
state: ${state}
updated: 2026-11-21
---
# ${name}

## Where this sits
Here.

## What it is for
Something.

## Turns

${turns.join('\n')}`;

const topPage = ({ holds = ['Money is whole pence. (specs/2026-11-26-x.md)'] } = {}) => `# Top page

## What it is
A product.

## Holds for every stream
${holds.map((l) => `- ${l}`).join('\n')}

## Streams
| Stream | Summary | PRD |
|---|---|---|
| tea-stand | Tea | docs/product/streams/tea-stand.md |

## What is Marlo's
Going live.
`;

const P = 'docs/product/platform.md';
const S = 'wideawake.yaml';
const ST = 'docs/product/streams/tea-stand.md';
const B = (name) => `docs/product/briefs/${name}.md`;
const ans = (q, d = '2026-11-22') => `Marlo, "${q}", ${d}`;
const named = (b, n, q, d = '2026-11-22') => ({ key: 'Principal-words', value: `${b}#T${n}: "${q}" (${d})` });
const plain = (q, d = '2026-11-22') => ({ key: 'Principal-words', value: `"${q}" (${d})` });
const kinds = (cs) => cs.map((c) => c.kind);

const base = (files = {}) => tree({ [P]: topPage(), [S]: CARRIED_YAML(), [ST]: stream(), [B('order-form')]: brief('order-form'), ...files });
const one = (answer, { asked = ASKED, state = 'open' } = {}) => brief('order-form', { state, turns: [turn(1, { answer, asked })] });
const run = (b, a, trailers) => {
  const cs = principalChanges(b, a);
  return { cs, ...coverage(cs, trailers, a, [], WCTX) };
};

// ---- S1: the date check ----

test('S1: a first answer dated before its turn\'s Asked is not covered by its own named trailer', () => {
  const b = base();
  const a = change(b, { [B('order-form')]: one(ans('yes', '2026-11-20')) });
  const r = run(b, a, [named('order-form', 1, 'yes', '2026-11-20')]);
  assert.deepEqual(kinds(r.cs), ['answer']);
  assert.deepEqual(kinds(r.uncovered), ['answer']);
});

test('S1: the same answer dated the same day as Asked is covered', () => {
  const b = base();
  const a = change(b, { [B('order-form')]: one(ans('yes', ASKED)) });
  const r = run(b, a, [named('order-form', 1, 'yes', ASKED)]);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
});

test('S1: a re-answer dated before Asked, with new words, is not covered', () => {
  const b = base({ [B('order-form')]: one(ans('yes')) });
  const a = change(b, { [B('order-form')]: one(ans('no', '2026-11-20')) });
  const r = run(b, a, [named('order-form', 1, 'no', '2026-11-20')]);
  assert.deepEqual(kinds(r.uncovered), ['answer']);
});

test('S1: a first answer dated before Asked does not make its turn fresh', () => {
  const b = base();
  const early = change(b, { [S]: CARRIED_YAML('draft'), [B('order-form')]: one(ans('yes', '2026-11-20')) });
  const r = run(b, early, [named('order-form', 1, 'yes', '2026-11-20')]);
  assert.deepEqual(kinds(r.cs).sort(), ['answer', 'settings']);
  assert.deepEqual(kinds(r.uncovered).sort(), ['answer', 'settings']);
  // the control: dated on Asked, the same landing is covered
  const ok = change(b, { [S]: CARRIED_YAML('draft'), [B('order-form')]: one(ans('yes', ASKED)) });
  assert.deepEqual(run(b, ok, [named('order-form', 1, 'yes', ASKED)]).uncovered, []);
});

// Words already on main, reused as a turn's first answer: on the Asked day the reuse still covers (the
// rows in words.test, fix2.test and final-fix.test pin that); before it, it covers nothing.
for (const [where, held] of [
  ['another turn\'s answer', (v) => ({ [B('old')]: brief('old', { state: 'closed', turns: [turn(1, { answer: v })] }) })],
  ['a scope', (v) => ({ [ST]: stream({ scope: v }) })],
  ['a Live line', (v) => ({ [ST]: stream({ live: v }) })],
]) {
  test(`S1: words standing on main as ${where}, reused as an answer dated before Asked, cover nothing; dated on Asked they cover`, () => {
    const reuse = (day) => {
      const b = base(held(ans('Go on', day)));
      const a = change(b, { [S]: CARRIED_YAML('draft'), [B('order-form')]: one(ans('Go on', day)) });
      return run(b, a, [named('order-form', 1, 'Go on', day)]);
    };
    assert.deepEqual(kinds(reuse('2026-11-20').uncovered).sort(), ['answer', 'settings']);
    assert.deepEqual(reuse(ASKED).uncovered, []);
  });
}

test('S1: protectedCovered gives nothing for an answer dated before Asked, and the trailer on or after it', () => {
  const b = base();
  const early = change(b, { [B('order-form')]: one(ans('yes', '2026-11-20'), { state: 'closed' }) });
  assert.deepEqual(protectedCovered(b, early, [named('order-form', 1, 'yes', '2026-11-20')]), []);
  const onDay = change(b, { [B('order-form')]: one(ans('yes', ASKED), { state: 'closed' }) });
  assert.deepEqual(protectedCovered(b, onDay, [named('order-form', 1, 'yes', ASKED)]), [`order-form#T1: "yes" (${ASKED})`]);
  const after = change(b, { [B('order-form')]: one(ans('yes'), { state: 'closed' }) });
  assert.deepEqual(protectedCovered(b, after, [named('order-form', 1, 'yes')]), ['order-form#T1: "yes" (2026-11-22)']);
});

test('S1: a turn with no Asked line is judged as today', () => {
  const b = base({ [B('order-form')]: one('', { asked: '' }) });
  const a = change(b, { [B('order-form')]: one(ans('yes', '2026-11-20'), { asked: '' }) });
  const r = run(b, a, [named('order-form', 1, 'yes', '2026-11-20')]);
  assert.deepEqual(r.uncovered, []);
  const closed = change(b, { [B('order-form')]: one(ans('yes'), { asked: '', state: 'closed' }) });
  assert.deepEqual(protectedCovered(b, closed, [named('order-form', 1, 'yes')]), ['order-form#T1: "yes" (2026-11-22)']);
});

test('S1: a turn with the Asked line left out is judged as today', () => {
  const noAsked = (s) => s.replace(/^- Asked: .*\n/m, '');
  const b = base({ [B('order-form')]: noAsked(one('')) });
  assert.ok(!noAsked(one('')).includes('Asked'));
  const a = change(b, { [B('order-form')]: noAsked(one(ans('yes', '2026-11-20'))) });
  assert.deepEqual(run(b, a, [named('order-form', 1, 'yes', '2026-11-20')]).uncovered, []);
});

test('S1: an Asked that is not a real date counts for nothing: the answer is not covered', () => {
  const b = base({ [B('order-form')]: one('', { asked: '2026-11-31' }) });
  const a = change(b, { [B('order-form')]: one(ans('yes', '2026-11-01'), { asked: '2026-11-31' }) });
  const r = run(b, a, [named('order-form', 1, 'yes', '2026-11-01')]);
  assert.deepEqual(kinds(r.uncovered), ['answer']);
  const closed = change(b, { [B('order-form')]: one(ans('yes', '2026-11-01'), { asked: '2026-11-31', state: 'closed' }) });
  assert.deepEqual(protectedCovered(b, closed, [named('order-form', 1, 'yes', '2026-11-01')]), []);
});

const trail = (b, a) => ruleTrail({ before: b, after: a, trailers: [] });
const cupNote = (asked) => brief('cup-note', { turns: [turn(1, { asked })] });
const withSecond = (asked1, asked2) => brief('order-form', { turns: [turn(1, { asked: asked1 }), turn(2, { asked: asked2 })] });

test('S1: a new brief\'s turn under an Asked that is no real date is refused by the trail rule', () => {
  const b = base();
  const a = change(b, { [B('cup-note')]: cupNote('2026-11-31') });
  assert.equal(trail(b, a), 'refused: docs/product/briefs/cup-note.md: T1: Asked "2026-11-31" is not a date');
});

test('S1: a new turn in a brief on main under an Asked that is no real date is refused by the trail rule', () => {
  const b = base();
  const a = change(b, { [B('order-form')]: withSecond(ASKED, '2026-11-31') });
  assert.equal(trail(b, a), 'refused: docs/product/briefs/order-form.md: T2: Asked "2026-11-31" is not a date');
});

test('S1: an unreal Asked already on main stops no landing of something else', () => {
  const b = base({ [B('order-form')]: one('', { asked: '2026-11-31' }) });
  assert.deepEqual(loadRecords(b).problems.filter((p) => p.includes('Asked')), []);
  assert.equal(trail(b, change(b, { [B('cup-note')]: cupNote(ASKED) })), null);
  assert.equal(trail(b, change(b, { [B('order-form')]: withSecond('2026-11-31', ASKED) })), null);
});

test('S1: a new question under a real date passes the trail rule', () => {
  const b = base();
  assert.equal(trail(b, change(b, { [B('cup-note')]: cupNote('2028-02-29') })), null);
});

test('S1: an answer already in place on main, the brief closed in this landing, is returned by protectedCovered', () => {
  // dated before its Asked, but judged when it landed: closing the brief over it does not judge it again
  const b = base({ [B('order-form')]: one(ans('yes', '2026-11-20')) });
  const a = change(b, { [B('order-form')]: one(ans('yes', '2026-11-20'), { state: 'closed' }) });
  assert.deepEqual(protectedCovered(b, a, [named('order-form', 1, 'yes', '2026-11-20')]), ['order-form#T1: "yes" (2026-11-20)']);
});

test('S1 (B): two turns answered with the same words and date land together, and in two landings', () => {
  const two = (a1, a2) => brief('order-form', { turns: [turn(1, { answer: a1 }), turn(2, { answer: a2 })] });
  const b = base({ [B('order-form')]: two('', '') });
  const both = change(b, { [B('order-form')]: two(ans('approve'), ans('approve')) });
  const r = run(b, both, [named('order-form', 1, 'approve'), named('order-form', 2, 'approve')]);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
  const first = change(b, { [B('order-form')]: two(ans('approve'), '') });
  assert.deepEqual(run(b, first, [named('order-form', 1, 'approve')]).uncovered, []);
  const second = change(first, { [B('order-form')]: two(ans('approve'), ans('approve')) });
  const r2 = run(first, second, [named('order-form', 2, 'approve')]);
  assert.deepEqual(kinds(r2.cs), ['answer']);
  assert.deepEqual(r2.uncovered, []);
});

// ---- F1: a Holds or In force line needs new words ----

const OLD_HOLD = 'Money is whole pence. (specs/2026-11-26-x.md)';

test('F1: a new Holds line sourced to words standing on main as another turn\'s answer is not covered by a plain trailer', () => {
  const b = base({ [B('order-form')]: one(ans('yes')) });
  const a = change(b, { [P]: topPage({ holds: [OLD_HOLD, `Marlo signs. ${'(Marlo, "yes", 2026-11-22)'}`] }) });
  const r = run(b, a, [plain('yes')]);
  assert.deepEqual(kinds(r.cs), ['line']);
  assert.deepEqual(kinds(r.uncovered), ['line']);
});

test('F1: the same line with words that are new is covered', () => {
  const b = base({ [B('order-form')]: one(ans('yes')) });
  const a = change(b, { [P]: topPage({ holds: [OLD_HOLD, 'Marlo signs. (Marlo, "I sign", 2026-11-22)'] }) });
  const r = run(b, a, [plain('I sign')]);
  assert.deepEqual(kinds(r.cs), ['line']);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
});

test('F1: a new In force line with words that are new is covered, and with old words is not', () => {
  const b = base({ [B('order-form')]: one(ans('yes')) });
  const fresh = change(b, { [ST]: stream({ lines: ['Orders are numbered. (Marlo, "Number them", 2026-11-22)'] }) });
  assert.deepEqual(run(b, fresh, [plain('Number them')]).uncovered, []);
  const old = change(b, { [ST]: stream({ lines: ['Orders are numbered. (Marlo, "yes", 2026-11-22)'] }) });
  assert.deepEqual(kinds(run(b, old, [plain('yes')]).uncovered), ['line']);
});

test('F1: a Holds line whose text changes under its old source is not covered, a one-letter typo fix included', () => {
  const was = 'Marlo signs. (Marlo, "I sign", 2026-11-18)';
  const b = base({ [P]: topPage({ holds: [OLD_HOLD, was] }) });
  for (const text of ['Marlo signs it. (Marlo, "I sign", 2026-11-18)', 'Marlo sign. (Marlo, "I sign", 2026-11-18)']) {
    const a = change(b, { [P]: topPage({ holds: [OLD_HOLD, text] }) });
    const r = run(b, a, [plain('I sign', '2026-11-18')]);
    assert.deepEqual(kinds(r.cs), ['line']);
    assert.deepEqual(kinds(r.uncovered), ['line']);
  }
});

test('F1: an In force line whose text changes under its old source is not covered, a one-letter typo fix included', () => {
  const was = 'Orders are numbered. (Marlo, "Number them", 2026-11-18)';
  const b = base({ [ST]: stream({ lines: [was] }) });
  for (const text of ['Orders are numbered daily. (Marlo, "Number them", 2026-11-18)', 'Orders are numberd. (Marlo, "Number them", 2026-11-18)']) {
    const a = change(b, { [ST]: stream({ lines: [text] }) });
    const r = run(b, a, [plain('Number them', '2026-11-18')]);
    assert.deepEqual(kinds(r.cs), ['line']);
    assert.deepEqual(kinds(r.uncovered), ['line']);
  }
});

test('F1: a line that stays as it is needs nothing', () => {
  const was = 'Orders are numbered. (Marlo, "Number them", 2026-11-18)';
  const b = base({ [ST]: stream({ lines: [was] }) });
  assert.deepEqual(principalChanges(b, b), []);
});
