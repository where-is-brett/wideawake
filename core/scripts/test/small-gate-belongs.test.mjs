// F2: removing one of the principal's In force or Holds lines, or moving a row's Decides from the principal
// to the lead, needs a fresh answer in a brief the change belongs to. Rows on trees. Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { principalChanges, coverage } from '../lib/words.mjs';
import { CARRIED_YAML, WCTX } from './words-fixture.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const HEADER = '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |';
const SEP = '|---|---|---|---|---|---|---|---|';
const ASKED = '2026-11-21';
const ANSWERED = '2026-11-22';
const LINE = 'Orders are numbered. (Marlo, "Number them", 2026-11-10)';
const HOLD = 'Money is whole pence. (Marlo, "Whole pence", 2026-11-10)';

const stream = (name, { lines = [], decides = 'Marlo' } = {}) => `---
stream: ${name}
summary: A small stand
state: active
scope_agreed:
---
# ${name}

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
Live:

${HEADER}
${SEP}
| ${name === 'tea-stand' ? 'order-form' : 'cup-count'} | next | ${decides} | | | | | |
| ${name === 'tea-stand' ? 'till-link' : 'urn-check'} | next | lead | | | | | |
`;

const turn = (n, { answer = '' } = {}) => `### T${n}: Question ${n}?
- Needs: Marlo
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: ${ASKED}
- Answer: ${answer}
`;

const brief = (name, { kind, stream: st = '', piece = '', turns }) => `---
brief: ${name}
kind: ${kind}
stream: ${st}
feature: ${kind === 'piece' ? 'orders' : ''}
piece: ${piece}
state: open
updated: 2026-11-21
---
# ${name}

## Where this sits
Here.

## What it is for
Something.

## Turns

${turns.join('\n')}`;

const top = (holds = [HOLD]) => `# Top page

## What it is
A product.

## Holds for every stream
${holds.map((h) => `- ${h}\n`).join('')}
## Streams
| Stream | Summary | PRD |
|---|---|---|
| tea-stand | Tea | docs/product/streams/tea-stand.md |
| coffee-cart | Coffee | docs/product/streams/coffee-cart.md |

## What is Marlo's
Going live.
`;

const P = 'docs/product/platform.md';
const S = 'wideawake.yaml';
const ST = 'docs/product/streams/tea-stand.md';
const CC = 'docs/product/streams/coffee-cart.md';
const B = (name) => `docs/product/briefs/${name}.md`;
const ans = (q) => `Marlo, "${q}", ${ANSWERED}`;
const named = (b, n, q) => ({ key: 'Principal-words', value: `${b}#T${n}: "${q}" (${ANSWERED})` });
const kinds = (cs) => cs.map((c) => c.kind);

// The brief kinds a turn can sit in, each open with turn 1 empty (or answered).
const BRIEFS = (a = '') => ({
  [B('scope-tea-stand')]: brief('scope-tea-stand', { kind: 'scope', stream: 'tea-stand', turns: [turn(1, { answer: a })] }),
  [B('order-form')]: brief('order-form', { kind: 'piece', stream: 'tea-stand', piece: 'order-form', turns: [turn(1, { answer: a })] }),
  [B('till-link')]: brief('till-link', { kind: 'piece', stream: 'tea-stand', piece: 'till-link', turns: [turn(1, { answer: a })] }),
  [B('scope-coffee-cart')]: brief('scope-coffee-cart', { kind: 'scope', stream: 'coffee-cart', turns: [turn(1, { answer: a })] }),
  [B('coffee-plan')]: brief('coffee-plan', { kind: 'plan', turns: [turn(1, { answer: a })] }),
});

const world = (opts = {}) =>
  tree({ [P]: top(opts.holds), [S]: CARRIED_YAML(), [ST]: stream('tea-stand', opts), [CC]: stream('coffee-cart'), ...BRIEFS() });

// The landing answers `name` turn 1 here, on top of `a`.
const answerHere = (a, name) => change(a, { [B(name)]: BRIEFS(ans('Yes'))[B(name)] });

const run = (b, a, trailers) => {
  const cs = principalChanges(b, a);
  return { cs, ...coverage(cs, trailers, a, [], WCTX) };
};
const refused = (r) => assert.ok(kinds(r.uncovered).some((k) => k !== 'answer'), JSON.stringify(kinds(r.uncovered)));
const lands = (r) => {
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
};

// ---- an In force line removed ----

const withLine = () => world({ lines: [LINE] });
const noLine = (b) => change(b, { [ST]: stream('tea-stand', { lines: [] }) });

test('F2: an In force line removed, covered by a fresh answer in the stream scope brief, lands', () => {
  const b = withLine();
  const a = answerHere(noLine(b), 'scope-tea-stand');
  const r = run(b, a, [named('scope-tea-stand', 1, 'Yes')]);
  assert.deepEqual(kinds(r.cs).sort(), ['answer', 'line-removed']);
  lands(r);
});

test('F2: an In force line removed, covered by a fresh answer in a piece brief of the same stream, lands', () => {
  const b = withLine();
  const a = answerHere(noLine(b), 'till-link');
  lands(run(b, a, [named('till-link', 1, 'Yes')]));
});

test('F2: an In force line removed, covered only by a turn of another stream, is refused', () => {
  const b = withLine();
  const a = answerHere(noLine(b), 'scope-coffee-cart');
  refused(run(b, a, [named('scope-coffee-cart', 1, 'Yes')]));
});

test('F2: an In force line removed, covered only by a plan turn, is refused', () => {
  const b = withLine();
  const a = answerHere(noLine(b), 'coffee-plan');
  refused(run(b, a, [named('coffee-plan', 1, 'Yes')]));
});

test('F2: an In force line removed, covered only by a turn written and answered in this landing, is refused', () => {
  const b = withLine();
  const fresh = brief('till-note', { kind: 'piece', stream: 'tea-stand', piece: 'till-note', turns: [turn(1, { answer: ans('Yes') })] });
  const a = change(noLine(b), { [B('till-note')]: fresh });
  refused(run(b, a, [named('till-note', 1, 'Yes')]));
});

// ---- the answer must be fresh: not before Asked, not words already on main ----

const brief1 = (name, a, asked) => BRIEFS(a)[B(name)].replace(`- Asked: ${ASKED}`, `- Asked: ${asked}`);
const wordsOf = (b, n, q, d) => ({ key: 'Principal-words', value: `${b}#T${n}: "${q}" (${d})` });
const refusedAs = (r, kind) => assert.ok(kinds(r.uncovered).includes(kind), JSON.stringify(kinds(r.uncovered)));

test('F2: an In force line removed, covered by a scope answer dated before its Asked, is refused', () => {
  const b = withLine();
  const a = change(noLine(b), { [B('scope-tea-stand')]: brief1('scope-tea-stand', 'Marlo, "Yes", 2026-11-20', ASKED) });
  refusedAs(run(b, a, [wordsOf('scope-tea-stand', 1, 'Yes', '2026-11-20')]), 'line-removed');
  // the control: the same words dated on the Asked day land
  const ok = change(noLine(b), { [B('scope-tea-stand')]: brief1('scope-tea-stand', `Marlo, "Yes", ${ASKED}`, ASKED) });
  lands(run(b, ok, [wordsOf('scope-tea-stand', 1, 'Yes', ASKED)]));
});

test('F2: an In force line removed, covered by a scope answer that quotes the removed line\'s own source, is refused', () => {
  // Asked early enough that only the old words, not the date order, are what refuses it
  const b = change(withLine(), { [B('scope-tea-stand')]: brief1('scope-tea-stand', '', '2026-11-05') });
  const a = change(noLine(b), { [B('scope-tea-stand')]: brief1('scope-tea-stand', 'Marlo, "Number them", 2026-11-10', '2026-11-05') });
  refusedAs(run(b, a, [wordsOf('scope-tea-stand', 1, 'Number them', '2026-11-10')]), 'line-removed');
});

test('F2: an In force line removed, covered by a scope answer whose words and date stand on main in another turn, is refused', () => {
  const b = change(withLine(), { [B('coffee-plan')]: BRIEFS(ans('Yes'))[B('coffee-plan')] });
  const a = answerHere(noLine(b), 'scope-tea-stand');
  refusedAs(run(b, a, [named('scope-tea-stand', 1, 'Yes')]), 'line-removed');
});

test('F2: an In force line removed, covered by a scope answer under an Asked that is no real date, is refused', () => {
  const b = change(withLine(), { [B('scope-tea-stand')]: brief1('scope-tea-stand', '', '2026-02-30') });
  const a = change(noLine(b), { [B('scope-tea-stand')]: brief1('scope-tea-stand', ans('Yes'), '2026-02-30') });
  refusedAs(run(b, a, [named('scope-tea-stand', 1, 'Yes')]), 'line-removed');
});

// ---- a Holds line removed ----

const withHold = () => world({ holds: [HOLD] });
const noHold = (b) => change(b, { [P]: top([]) });

test('F2: a Holds line removed, covered by a fresh answer in a plan brief, lands', () => {
  const b = withHold();
  const a = answerHere(noHold(b), 'coffee-plan');
  const r = run(b, a, [named('coffee-plan', 1, 'Yes')]);
  assert.deepEqual(kinds(r.cs).sort(), ['answer', 'line-removed']);
  lands(r);
});

test('F2: a Holds line removed, covered by a scope turn or a piece turn, is refused', () => {
  const b = withHold();
  refused(run(b, answerHere(noHold(b), 'scope-tea-stand'), [named('scope-tea-stand', 1, 'Yes')]));
  refused(run(b, answerHere(noHold(b), 'order-form'), [named('order-form', 1, 'Yes')]));
});

// ---- a row's Decides moved from the principal to the lead ----

const toLead = (b) => change(b, { [ST]: stream('tea-stand', { decides: 'lead' }) });

test('F2: Decides moved to the lead, covered by that piece brief, lands', () => {
  const b = world();
  const a = answerHere(toLead(b), 'order-form');
  const r = run(b, a, [named('order-form', 1, 'Yes')]);
  assert.deepEqual(kinds(r.cs).sort(), ['answer', 'decides']);
  lands(r);
});

test('F2: Decides moved to the lead, covered by the stream scope brief, lands', () => {
  const b = world();
  const a = answerHere(toLead(b), 'scope-tea-stand');
  lands(run(b, a, [named('scope-tea-stand', 1, 'Yes')]));
});

test('F2: Decides moved to the lead, covered only by another piece brief, is refused', () => {
  const b = world();
  const a = answerHere(toLead(b), 'till-link');
  refused(run(b, a, [named('till-link', 1, 'Yes')]));
});

test('F2: Decides moved to the lead, covered by a piece answer dated before its Asked, is refused', () => {
  const b = world();
  const a = change(toLead(b), { [B('order-form')]: brief1('order-form', 'Marlo, "Yes", 2026-11-20', ASKED) });
  refusedAs(run(b, a, [wordsOf('order-form', 1, 'Yes', '2026-11-20')]), 'decides');
});

test('F2: Decides moved to the lead, covered by a piece answer whose words and date stand on main, is refused', () => {
  const b = change(world(), { [B('coffee-plan')]: BRIEFS(ans('Yes'))[B('coffee-plan')] });
  const a = answerHere(toLead(b), 'order-form');
  refusedAs(run(b, a, [named('order-form', 1, 'Yes')]), 'decides');
});

test('F2: Decides moved to the lead, covered by a piece answer under an Asked that is no real date, is refused', () => {
  const b = change(world(), { [B('order-form')]: brief1('order-form', '', '2026-02-30') });
  const a = change(toLead(b), { [B('order-form')]: brief1('order-form', ans('Yes'), '2026-02-30') });
  refusedAs(run(b, a, [named('order-form', 1, 'Yes')]), 'decides');
});

test('F2: Decides moved to the lead, covered only by another stream or a plan turn, is refused', () => {
  const b = world();
  refused(run(b, answerHere(toLead(b), 'scope-coffee-cart'), [named('scope-coffee-cart', 1, 'Yes')]));
  refused(run(b, answerHere(toLead(b), 'coffee-plan'), [named('coffee-plan', 1, 'Yes')]));
});
