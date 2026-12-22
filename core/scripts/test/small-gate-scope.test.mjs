// S2: a scope or Live change needs an answer given in this landing. Rows on trees.
// Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { principalChanges, coverage, wordsContext } from '../lib/words.mjs';
import { ruleTrail } from '../lib/gate.mjs';
import { CARRIED_YAML, WCTX } from './words-fixture.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const HEADER = '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |';
const SEP = '|---|---|---|---|---|---|---|---|';

const stream = ({ scope = '', live = '' } = {}) => `---
stream: tea-stand
summary: A small stand
state: active
scope_agreed: ${scope}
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

## Features

### Orders
Why: Orders at the till.
State: Started, 2026-11-24
Live: ${live}

${HEADER}
${SEP}
| order-form | next | lead | | | | | |
`;

const ASKED = '2026-11-21';
const turn = (n, { answer = '', asked = ASKED, settles = null } = {}) => `### T${n}: Question ${n}?
- Needs: Marlo
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: ${asked}
${settles === null ? '' : `- Settles: ${settles}\n`}- Answer: ${answer}
`;

const brief = (name, { kind = 'scope', feature = '', turns = [turn(1)] } = {}) => `---
brief: ${name}
kind: ${kind}
stream: ${kind === 'plan' ? '' : 'tea-stand'}
feature: ${feature}
piece:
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

const topPage = `# Top page

## What it is
A product.

## Holds for every stream
- Money is whole pence. (specs/2026-11-26-x.md)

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
const SCOPE = 'scope-tea-stand';
const ans = (q, d = '2026-11-22') => `Marlo, "${q}", ${d}`;
const named = (b, n, q, d = '2026-11-22') => ({ key: 'Principal-words', value: `${b}#T${n}: "${q}" (${d})` });
const kinds = (cs) => cs.map((c) => c.kind);

const world = (files = {}) => tree({ [P]: topPage, [S]: CARRIED_YAML(), [ST]: stream(), ...files });
const scopeBrief = (a, asked = ASKED) => brief(SCOPE, { turns: [turn(1, { answer: a, asked })] });
const run = (b, a, trailers, wctx = WCTX) => {
  const cs = principalChanges(b, a);
  return { cs, ...coverage(cs, trailers, a, [], wctx) };
};

test('S2: a new scope_agreed citing a scope turn answered on main with those words is uncovered', () => {
  const b = world({ [B(SCOPE)]: scopeBrief(ans('Go ahead')) });
  const a = change(b, { [ST]: stream({ scope: ans('Go ahead') }) });
  const r = run(b, a, [named(SCOPE, 1, 'Go ahead')]);
  assert.deepEqual(kinds(r.cs), ['scope']);
  assert.deepEqual(kinds(r.uncovered), ['scope']);
});

test('S2: the same with the turn answered in this landing is covered', () => {
  const b = world({ [B(SCOPE)]: scopeBrief('') });
  const a = change(b, { [ST]: stream({ scope: ans('Go ahead') }), [B(SCOPE)]: scopeBrief(ans('Go ahead')) });
  const r = run(b, a, [named(SCOPE, 1, 'Go ahead')]);
  assert.deepEqual(kinds(r.cs).sort(), ['answer', 'scope']);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
});

test('S2: a turn answered here but dated before its Asked does not cover the scope', () => {
  const b = world({ [B(SCOPE)]: scopeBrief('') });
  const early = ans('Go ahead', '2026-11-20');
  const a = change(b, { [ST]: stream({ scope: early }), [B(SCOPE)]: scopeBrief(early) });
  const r = run(b, a, [named(SCOPE, 1, 'Go ahead', '2026-11-20')]);
  assert.ok(kinds(r.uncovered).includes('scope'), JSON.stringify(kinds(r.uncovered)));
});

test('S2: a turn answered here on the day it was asked covers the scope', () => {
  const b = world({ [B(SCOPE)]: scopeBrief('') });
  const same = ans('Go ahead', ASKED);
  const a = change(b, { [ST]: stream({ scope: same }), [B(SCOPE)]: scopeBrief(same) });
  const r = run(b, a, [named(SCOPE, 1, 'Go ahead', ASKED)]);
  assert.deepEqual(r.uncovered, []);
});

test('S2: a turn re-answered here with new words that the scope_agreed takes does not cover it', () => {
  const b = world({ [ST]: stream({ scope: ans('Go ahead') }), [B(SCOPE)]: scopeBrief(ans('Go ahead')) });
  const now = ans('Go on', '2026-11-23');
  const a = change(b, { [ST]: stream({ scope: now }), [B(SCOPE)]: scopeBrief(now) });
  const r = run(b, a, [named(SCOPE, 1, 'Go on', '2026-11-23')]);
  assert.deepEqual(kinds(r.cs).sort(), ['answer', 'scope']);
  assert.deepEqual(kinds(r.uncovered), ['scope']);
});

test('S2: a first scope settled by a plan turn is still covered', () => {
  const plan = (a) => brief('tea-stand-roadmap', { kind: 'plan', turns: [turn(1, { settles: 'scope tea-stand', answer: a })] });
  const b = world({ [B('tea-stand-roadmap')]: plan('') });
  const a = change(b, { [ST]: stream({ scope: ans('Go ahead') }), [B('tea-stand-roadmap')]: plan(ans('Go ahead')) });
  const r = run(b, a, [named('tea-stand-roadmap', 1, 'Go ahead')]);
  assert.deepEqual(kinds(r.cs).sort(), ['answer', 'scope']);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
});

// ---- Live, with the go_live extra on ----

const ON = `${CARRIED_YAML()}extras:\n  go_live: on\n`;
const goLive = (a, asked = ASKED) => brief('go-live-orders', { kind: 'go-live', feature: 'orders', turns: [turn(1, { answer: a, asked })] });
const onWorld = (files = {}) => world({ [S]: ON, ...files });

test('S2: a Live change citing a go-live turn answered on main is uncovered; answered in this landing it is covered', () => {
  const ctx = wordsContext(ON);
  const old = onWorld({ [B('go-live-orders')]: goLive(ans('Live it')) });
  const a = change(old, { [ST]: stream({ live: ans('Live it') }) });
  const r = run(old, a, [named('go-live-orders', 1, 'Live it')], ctx);
  assert.deepEqual(kinds(r.cs), ['live']);
  assert.deepEqual(kinds(r.uncovered), ['live']);
  const b = onWorld({ [B('go-live-orders')]: goLive('') });
  const here = change(b, { [ST]: stream({ live: ans('Live it') }), [B('go-live-orders')]: goLive(ans('Live it')) });
  const r2 = run(b, here, [named('go-live-orders', 1, 'Live it')], ctx);
  assert.deepEqual(r2.uncovered, []);
  assert.deepEqual(r2.unused, []);
});

// ---- the turn must be on main ----

test('S2 fix: a turn appended in this landing, carrying main\'s old answer, does not cover a new scope', () => {
  const two = (a2) => brief(SCOPE, { turns: [turn(1, { answer: ans('Go ahead') }), turn(2, { answer: a2 })] });
  const b = world({ [B(SCOPE)]: scopeBrief(ans('Go ahead')) });
  const a = change(b, { [ST]: stream({ scope: ans('Go ahead') }), [B(SCOPE)]: two(ans('Go ahead')) });
  const r = run(b, a, [named(SCOPE, 2, 'Go ahead')]);
  assert.deepEqual(kinds(r.uncovered), ['scope']);
  // the control: the same turn on main, empty, answered here with new words, covers
  const b2 = world({ [B(SCOPE)]: two('') });
  const now = ans('Go on', '2026-11-23');
  const a2 = change(b2, { [ST]: stream({ scope: now }), [B(SCOPE)]: two(now) });
  const r2 = run(b2, a2, [named(SCOPE, 2, 'Go on', '2026-11-23')]);
  assert.deepEqual(r2.uncovered, []);
  assert.deepEqual(r2.unused, []);
});

test('S2 fix: an empty turn on main answered with main\'s old words and date does not cover a new scope', () => {
  const two = (a2) => brief(SCOPE, { turns: [turn(1, { answer: ans('Go ahead') }), turn(2, { answer: a2 })] });
  const b = world({ [B(SCOPE)]: two('') });
  const a = change(b, { [ST]: stream({ scope: ans('Go ahead') }), [B(SCOPE)]: two(ans('Go ahead')) });
  const r = run(b, a, [named(SCOPE, 2, 'Go ahead')]);
  assert.deepEqual(kinds(r.cs).sort(), ['answer', 'scope']);
  assert.deepEqual(kinds(r.uncovered), ['scope']);
});

test('S2 fix: a go-live brief written and answered in this landing does not cover a Live change', () => {
  const ctx = wordsContext(ON);
  const b = onWorld();
  const a = change(b, { [ST]: stream({ live: ans('Live it') }), [B('go-live-orders')]: goLive(ans('Live it')) });
  const r = run(b, a, [named('go-live-orders', 1, 'Live it')], ctx);
  assert.deepEqual(kinds(r.uncovered), ['live']);
});

test('S2 fix: an Asked that is not a real date counts for nothing, the scope stays uncovered', () => {
  const b = world({ [B(SCOPE)]: scopeBrief('', '2026-11-31') });
  const early = ans('Go ahead', '2026-11-01');
  const a = change(b, { [ST]: stream({ scope: early }), [B(SCOPE)]: scopeBrief(early, '2026-11-31') });
  const r = run(b, a, [named(SCOPE, 1, 'Go ahead', '2026-11-01')]);
  assert.deepEqual(kinds(r.uncovered).sort(), ['answer', 'scope']);
});

// ---- a first scope may be asked and answered in one landing ----

const firstScope = (b, a, extra = {}) => change(b, { [ST]: stream({ scope: a }), [B(SCOPE)]: scopeBrief(a), ...extra });

test('S2 fix 2: a first scope asked and answered in this landing, in new words, is covered', () => {
  const b = world();
  const r = run(b, firstScope(b, ans('Go ahead')), [named(SCOPE, 1, 'Go ahead')]);
  assert.deepEqual(kinds(r.cs).sort(), ['answer', 'scope']);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
});

test('S2 fix 3: a first scope covered by a turn appended here, in new words, to a scope brief on main is covered', () => {
  const two = (a2) => brief(SCOPE, { turns: [turn(1, { answer: ans('Go ahead') }), turn(2, { answer: a2 })] });
  const b = world({ [B(SCOPE)]: scopeBrief(ans('Go ahead')) });
  const now = ans('Go on', '2026-11-23');
  const a = change(b, { [ST]: stream({ scope: now }), [B(SCOPE)]: two(now) });
  const r = run(b, a, [named(SCOPE, 2, 'Go on', '2026-11-23')]);
  assert.deepEqual(kinds(r.cs).sort(), ['answer', 'scope']);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
});

// "None agreed yet" is judged on main's records: a scope on main cannot be emptied by this path.
for (const [how, emptied] of [
  ['blanks scope_agreed', () => stream()],
  ['removes the scope_agreed line', () => stream().replace(/^scope_agreed: .*\n/m, '')],
]) {
  test(`S2 fix 3: a landing that ${how} of an agreed stream, beside a turn asked and answered here, is refused`, () => {
    const two = (a2) => brief(SCOPE, { turns: [turn(1, { answer: ans('Go ahead') }), turn(2, { answer: a2 })] });
    const b = world({ [ST]: stream({ scope: ans('Go ahead') }), [B(SCOPE)]: scopeBrief(ans('Go ahead')) });
    const a = change(b, { [ST]: emptied(), [B(SCOPE)]: two(ans('Go on', '2026-11-23')) });
    assert.notEqual(a.read(ST), b.read(ST));
    const r = run(b, a, [named(SCOPE, 2, 'Go on', '2026-11-23')]);
    assert.deepEqual(kinds(r.cs).sort(), ['answer', 'scope']);
    assert.deepEqual(kinds(r.uncovered), ['scope']);
  });
}

test('S2 fix 2: a first scope asked and answered in this landing with main\'s old words and date is refused', () => {
  const plan = brief('tea-stand-roadmap', { kind: 'plan', turns: [turn(1, { answer: ans('Go ahead') })] });
  const b = world({ [B('tea-stand-roadmap')]: plan });
  const r = run(b, firstScope(b, ans('Go ahead')), [named(SCOPE, 1, 'Go ahead')]);
  assert.deepEqual(kinds(r.uncovered), ['scope']);
});

test('S2 fix 2: a first scope asked and answered in this landing, dated before its Asked, is refused', () => {
  const b = world();
  const r = run(b, firstScope(b, ans('Go ahead', '2026-11-20')), [named(SCOPE, 1, 'Go ahead', '2026-11-20')]);
  assert.deepEqual(kinds(r.uncovered).sort(), ['answer', 'scope']);
});

test('S2 fix 2: a stream that already has a scope takes no turn appended in this landing, new words included', () => {
  const two = (a2) => brief(SCOPE, { turns: [turn(1, { answer: ans('Go ahead') }), turn(2, { answer: a2 })] });
  const b = world({ [ST]: stream({ scope: ans('Go ahead') }), [B(SCOPE)]: scopeBrief(ans('Go ahead')) });
  const now = ans('Go on', '2026-11-23');
  const a = change(b, { [ST]: stream({ scope: now }), [B(SCOPE)]: two(now) });
  const r = run(b, a, [named(SCOPE, 2, 'Go on', '2026-11-23')]);
  assert.deepEqual(kinds(r.uncovered), ['scope']);
});

test('S2 fix 2: a scope agreed again after a new question that stood unanswered on main is covered', () => {
  const two = (a2) => brief(SCOPE, { turns: [turn(1, { answer: ans('Go ahead') }), turn(2, { answer: a2 })] });
  const b = world({ [ST]: stream({ scope: ans('Go ahead') }), [B(SCOPE)]: two('') });
  const now = ans('Go on', '2026-11-23');
  const a = change(b, { [ST]: stream({ scope: now }), [B(SCOPE)]: two(now) });
  const r = run(b, a, [named(SCOPE, 2, 'Go on', '2026-11-23')]);
  assert.deepEqual(kinds(r.cs).sort(), ['answer', 'scope']);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
});

test('S2 fix: a landing that moves a turn\'s Asked earlier is refused by the trail rule', () => {
  const b = world({ [B(SCOPE)]: scopeBrief('') });
  const early = ans('Go ahead', '2026-11-10');
  const a = change(b, { [ST]: stream({ scope: early }), [B(SCOPE)]: scopeBrief(early, '2026-11-01') });
  const got = ruleTrail({ before: b, after: a, trailers: [] });
  assert.ok(got, 'the trail rule lets the earlier Asked through');
  assert.match(JSON.stringify(got), /turn T1 is changed or removed \(only its Answer may change\)/);
});

test('S2: a Live change citing a go-live turn answered here but dated before its Asked is uncovered', () => {
  const ctx = wordsContext(ON);
  const b = onWorld({ [B('go-live-orders')]: goLive('') });
  const early = ans('Live it', '2026-11-20');
  const a = change(b, { [ST]: stream({ live: early }), [B('go-live-orders')]: goLive(early) });
  const r = run(b, a, [named('go-live-orders', 1, 'Live it', '2026-11-20')], ctx);
  assert.ok(kinds(r.uncovered).includes('live'), JSON.stringify(kinds(r.uncovered)));
});
