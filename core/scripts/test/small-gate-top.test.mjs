// S3: the rest of the top page needs a fresh answer to a turn of a plan brief. Rows on
// trees. Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { principalChanges, coverage } from '../lib/words.mjs';
import { CARRIED_YAML, WCTX } from './words-fixture.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const ASKED = '2026-11-21';
const turn = (n, { answer = '', settles = null } = {}) => `### T${n}: Question ${n}?
- Needs: Marlo
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: ${ASKED}
${settles === null ? '' : `- Settles: ${settles}\n`}- Answer: ${answer}
`;

const brief = (name, { kind, stream = '', piece = '', turns = [turn(1)] }) => `---
brief: ${name}
kind: ${kind}
stream: ${stream}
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

const top = ({ what = 'A product.', streams = ['| tea-stand | Tea | docs/product/streams/tea-stand.md |'], his = 'Going live.' } = {}) => `# Top page

## What it is
${what}

## Holds for every stream
- Money is whole pence. (specs/2026-11-26-x.md)

## Streams
| Stream | Summary | PRD |
|---|---|---|
${streams.join('\n')}

## What is Marlo's
${his}
`;

const stream = `---
stream: tea-stand
summary: A small stand
state: active
scope_agreed:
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
Live:

| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |
|---|---|---|---|---|---|---|---|
| order-form | next | lead | | | | | |
`;

const P = 'docs/product/platform.md';
const S = 'wideawake.yaml';
const ST = 'docs/product/streams/tea-stand.md';
const B = (name) => `docs/product/briefs/${name}.md`;
const ans = (q, d = '2026-11-22') => `Marlo, "${q}", ${d}`;
const named = (b, n, q, d = '2026-11-22') => ({ key: 'Principal-words', value: `${b}#T${n}: "${q}" (${d})` });
const kinds = (cs) => cs.map((c) => c.kind);

const PLAN = (a = '', settles = null) => brief('tea-plan', { kind: 'plan', turns: [turn(1, { answer: a, settles })] });
const SCOPE = (a = '') => brief('scope-tea-stand', { kind: 'scope', stream: 'tea-stand', turns: [turn(1, { answer: a })] });
const PIECE = (a = '') => brief('order-form', { kind: 'piece', stream: 'tea-stand', piece: 'order-form', turns: [turn(1, { answer: a })] });

const world = (files = {}) =>
  tree({ [P]: top(), [S]: CARRIED_YAML(), [ST]: stream, [B('tea-plan')]: PLAN(), [B('scope-tea-stand')]: SCOPE(), [B('order-form')]: PIECE(), ...files });

const run = (b, a, trailers) => {
  const cs = principalChanges(b, a);
  return { cs, ...coverage(cs, trailers, a, [], WCTX) };
};

// The three parts of the rest of the page.
const EDITS = [
  ['What it is', { what: 'A product for stands.' }],
  ['the Streams list', { streams: ['| tea-stand | Tea | docs/product/streams/tea-stand.md |', '| coffee-cart | Coffee | docs/product/streams/coffee-cart.md |'] }],
  ['What is Marlo\'s', { his: 'Going live, and prices.' }],
];

for (const [part, edit] of EDITS) {
  const edited = (b) => change(b, { [P]: top(edit) });

  test(`S3: a change to ${part} lands with a fresh answer to a plan turn, whatever it settles`, () => {
    for (const settles of [null, 'roadmap', 'destination', 'scope tea-stand']) {
      const b = world({ [B('tea-plan')]: PLAN('', settles) });
      const a = change(edited(b), { [B('tea-plan')]: PLAN(ans('Yes'), settles) });
      const r = run(b, a, [named('tea-plan', 1, 'Yes')]);
      assert.deepEqual(kinds(r.cs).sort(), ['answer', 'top-page'], String(settles));
      assert.deepEqual(r.uncovered, [], String(settles));
      assert.deepEqual(r.unused, [], String(settles));
    }
  });

  test(`S3: a change to ${part} is refused with a fresh answer to a piece turn or a scope turn`, () => {
    const b = world();
    for (const [name, make] of [['order-form', PIECE], ['scope-tea-stand', SCOPE]]) {
      const a = change(edited(b), { [B(name)]: make(ans('Yes')) });
      const r = run(b, a, [named(name, 1, 'Yes')]);
      assert.deepEqual(kinds(r.uncovered), ['top-page'], name);
    }
  });

  test(`S3: a change to ${part} is refused with a plan turn written and answered in this landing`, () => {
    const b = world();
    const fresh = brief('cup-plan', { kind: 'plan', turns: [turn(1, { answer: ans('Yes') })] });
    const a = change(edited(b), { [B('cup-plan')]: fresh });
    const r = run(b, a, [named('cup-plan', 1, 'Yes')]);
    assert.deepEqual(kinds(r.uncovered), ['top-page']);
  });

  test(`S3: a change to ${part} is refused with a plan answer whose words and date stand on main`, () => {
    const b = world({ [B('order-form')]: PIECE(ans('Yes')) });
    const a = change(edited(b), { [B('tea-plan')]: PLAN(ans('Yes')) });
    const r = run(b, a, [named('tea-plan', 1, 'Yes')]);
    assert.deepEqual(kinds(r.uncovered), ['top-page']);
  });
}
