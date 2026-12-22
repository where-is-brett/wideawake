import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import {
  messageTrailers, readWordsTrailer, readUnfreeze, wordsContext, principalChanges, protectedCovered, coverage,
} from '../lib/words.mjs';
import * as wordsLib from '../lib/words.mjs';
import { CARRIED_YAML, WCTX } from './words-fixture.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const HEADER = '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |';
const SEP = '|---|---|---|---|---|---|---|---|';

const stream = ({ scope = '', live = '', lines = [], rows = ['| order-form | next | Marlo | | | | | |'] } = {}) => `---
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
${lines.map((l) => `- ${l}`).join('\n')}

## Features

### Orders
Why: Orders at the till.
State: Started, 2026-11-24
Live: ${live}

${HEADER}
${SEP}
${rows.join('\n')}
`;

const turn = (n, { needs = 'Marlo', answer = '' } = {}) => `### T${n}: Question ${n}?
- Needs: ${needs}
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: 2026-11-21
- Answer: ${answer}
`;

const brief = (name, { kind = 'piece', state = 'open', stream: st = 'tea-stand', feature = 'orders', turns = [turn(1)] } = {}) => `---
brief: ${name}
kind: ${kind}
stream: ${st}
feature: ${feature}
piece: ${kind === 'piece' ? name : ''}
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

const topPage = ({ holds = ['Money is whole pence. (specs/2026-11-26-x.md)'], extra = '' } = {}) => `# Top page

## What it is
A product.${extra}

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
const LEAD = 'docs/product/lead.md';

const ans = (q, d = '2026-11-22') => `Marlo, "${q}", ${d}`;
const t = (key, value) => ({ key, value });
const plain = (q, d = '2026-11-22') => t('Principal-words', `"${q}" (${d})`);
const named = (b, n, q, d = '2026-11-22') => t('Principal-words', `${b}#T${n}: "${q}" (${d})`);

const base = () => tree({
  [P]: topPage(),
  [S]: CARRIED_YAML(),
  [ST]: stream(),
  [B('order-form')]: brief('order-form'),
  [B('scope-tea-stand')]: brief('scope-tea-stand', { kind: 'scope', feature: '' }),
  [B('go-live-orders')]: brief('go-live-orders', { kind: 'go-live' }),
  [B('tea-prices')]: brief('tea-prices', { kind: 'matter', feature: '' }),
});
const answered = (b, name = 'order-form', opts = {}) => change(b, { [B(name)]: brief(name, { ...opts, turns: [turn(1, { answer: ans('yes') })] }) });

// ---- trailers ----

test('a trailer in the subject or mid-body is not a trailer', () => {
  assert.deepEqual(messageTrailers('Principal-words: "x" (2026-11-20)\n\nbody text\n'), []);
  assert.deepEqual(messageTrailers('Subject\n\nbody\nPrincipal-words: "x" (2026-11-20)\nmore text here\n\nSigned-off-by: a\n'), [{ key: 'Signed-off-by', value: 'a' }]);
  assert.deepEqual(messageTrailers('Subject\n\nPrincipal-words: "x" (2026-11-20)\nUnfreeze: a.md, why\n'), [
    { key: 'Principal-words', value: '"x" (2026-11-20)' },
    { key: 'Unfreeze', value: 'a.md, why' },
  ]);
});

test('plain and turn-named trailers parse; an empty quote, a bad date, no quotes do not', () => {
  assert.deepEqual(readWordsTrailer('"Go "ahead"" (2026-11-20)'), { quote: 'Go "ahead"', date: '2026-11-20' });
  assert.deepEqual(readWordsTrailer('  order-form#T2: "yes" (2026-11-20) '), { quote: 'yes', date: '2026-11-20', brief: 'order-form', turn: 2 });
  assert.equal(readWordsTrailer('"" (2026-11-20)'), null);
  assert.equal(readWordsTrailer('"yes" (2026-13-40)'), null);
  assert.equal(readWordsTrailer('"yes" (20-11-2026)'), null);
  assert.equal(readWordsTrailer('yes (2026-11-20)'), null);
  assert.equal(readWordsTrailer('order-form#T0: "yes" (2026-11-20)'), null);
  assert.equal(readWordsTrailer('Order#T1: "yes" (2026-11-20)'), null);
  assert.deepEqual(readUnfreeze('scripts/land, the reason: here'), { path: 'scripts/land', reason: 'the reason: here' });
  assert.equal(readUnfreeze('scripts/land,'), null);
  assert.equal(readUnfreeze('scripts/land'), null);
  assert.equal(readUnfreeze(', reason'), null);
});

// ---- changes ----

const kinds = (cs) => cs.map((c) => c.kind);

test('no change, no changes', () => {
  assert.deepEqual(principalChanges(base(), base()), []);
});

test('answer: a new Marlo answer needs the trailer naming that turn', () => {
  const b = base();
  const a = answered(b);
  const cs = principalChanges(b, a);
  assert.deepEqual(kinds(cs), ['answer']);
  assert.equal(cs[0].quote, 'yes');
  assert.equal(cs[0].date, '2026-11-22');
  assert.equal(cs[0].where, 'order-form#T1');
  assert.deepEqual(coverage(cs, [], a, [], WCTX).uncovered, cs);
  assert.deepEqual(coverage(cs, [plain('yes')], a, [], WCTX).uncovered, cs);
  const ok = coverage(cs, [named('order-form', 1, 'yes')], a, [], WCTX);
  assert.deepEqual(ok, { uncovered: [], unused: [] });
  assert.equal(principalChanges(a, a).length, 0);
});

test('answer: a changed answer counts; an unchanged one does not', () => {
  const a = answered(base());
  const c = change(a, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('no') })] }) });
  const cs = principalChanges(a, c);
  assert.deepEqual(kinds(cs), ['answer']);
  assert.equal(cs[0].quote, 'no');
  assert.deepEqual(coverage(cs, [named('order-form', 1, 'no')], c, [], WCTX), { uncovered: [], unused: [] });
  assert.equal(coverage(cs, [named('order-form', 1, 'yes')], c, [], WCTX).uncovered.length, 1);
});

test('line: a Marlo line added or changed in In force or Holds needs a trailer, plain or turn-named', () => {
  const b = base();
  const line = 'Orders are numbered. (Marlo, "Number them", 2026-11-22)';
  const a = change(b, { [ST]: stream({ lines: [line] }) });
  const cs = principalChanges(b, a);
  assert.deepEqual(kinds(cs), ['line']);
  assert.equal(cs[0].quote, 'Number them');
  assert.equal(coverage(cs, [], a, [], WCTX).uncovered.length, 1);
  assert.equal(coverage(cs, [plain('Number them')], a, [], WCTX).uncovered.length, 0);
  assert.equal(coverage(cs, [plain('Number them', '2026-11-23')], a, [], WCTX).uncovered.length, 1);
  const withTurn = answered(a);
  assert.equal(coverage(cs, [named('order-form', 1, 'yes')], withTurn, [], WCTX).uncovered.length, 1);
  const turnSame = change(a, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('Number them') })] }) });
  assert.equal(coverage(cs, [named('order-form', 1, 'Number them')], turnSame, [], WCTX).uncovered.length, 0);
  // changed text under the same source is a changed line, not a removal
  const c = change(a, { [ST]: stream({ lines: ['Orders are numbered daily. (Marlo, "Number them", 2026-11-22)'] }) });
  assert.deepEqual(kinds(principalChanges(a, c)), ['line']);
  // top page Holds
  const p = change(b, { [P]: topPage({ holds: ['Money is whole pence. (specs/2026-11-26-x.md)', 'Marlo signs. (Marlo, "I sign", 2026-11-18)'] }) });
  const pc = principalChanges(b, p);
  assert.deepEqual(kinds(pc), ['line']);
  assert.equal(pc[0].quote, 'I sign');
});

test('line: lead, spec and was lines are not Marlo lines', () => {
  const b = base();
  const a = change(b, { [ST]: stream({ lines: ['Kept. (lead, 2026-11-22)', 'Spec. (specs/x.md)'] }) });
  assert.deepEqual(principalChanges(b, a), []);
});

test('line-removed: needs a trailer naming a turn he answered in this landing', () => {
  const line = 'Orders are numbered. (Marlo, "Number them", 2026-11-22)';
  const b = change(base(), { [ST]: stream({ lines: [line] }) });
  const a = change(b, { [ST]: stream({ lines: [] }) });
  const cs = principalChanges(b, a);
  assert.deepEqual(kinds(cs), ['line-removed']);
  assert.equal(coverage(cs, [plain('Number them')], a, [], WCTX).uncovered.length, 1);
  assert.equal(coverage(cs, [named('order-form', 1, 'yes')], a, [], WCTX).uncovered.length, 1);
  const withNew = answered(a);
  const csNew = principalChanges(b, withNew);
  assert.deepEqual(kinds(csNew).sort(), ['answer', 'line-removed']);
  assert.deepEqual(coverage(csNew, [named('order-form', 1, 'yes')], withNew, [], WCTX), { uncovered: [], unused: [] });
  // answered before this landing: does not cover
  const old = answered(b);
  const oldAfter = change(old, { [ST]: stream({ lines: [] }) });
  const csOld = principalChanges(old, oldAfter);
  assert.deepEqual(kinds(csOld), ['line-removed']);
  assert.equal(coverage(csOld, [named('order-form', 1, 'yes')], oldAfter, [], WCTX).uncovered.length, 1);
});

test('scope: needs the trailer naming a turn of scope-<stream> with that quote and date', () => {
  const b = base();
  const a = change(b, { [ST]: stream({ scope: ans('Go ahead') }), [B('scope-tea-stand')]: brief('scope-tea-stand', { kind: 'scope', feature: '', turns: [turn(1, { answer: ans('Go ahead') })] }) });
  const cs = principalChanges(b, a).filter((c) => c.kind === 'scope');
  assert.equal(cs.length, 1);
  assert.equal(cs[0].quote, 'Go ahead');
  assert.deepEqual(cs[0].needsTurn.kinds, ['scope']);
  assert.equal(coverage(cs, [plain('Go ahead')], a, [], WCTX).uncovered.length, 1);
  assert.equal(coverage(cs, [named('scope-tea-stand', 1, 'Go ahead')], a, [], WCTX).uncovered.length, 0);
  // a turn of another kind of brief does not do
  const other = change(a, { [B('tea-prices')]: brief('tea-prices', { kind: 'matter', feature: '', turns: [turn(1, { answer: ans('Go ahead') })] }) });
  assert.equal(coverage(cs, [named('tea-prices', 1, 'Go ahead')], other, [], WCTX).uncovered.length, 1);
  // changed scope also counts; unchanged does not
  assert.equal(principalChanges(a, a).length, 0);
  const c = change(a, { [ST]: stream({ scope: ans('Go on') }) });
  assert.equal(principalChanges(a, c).filter((x) => x.kind === 'scope').length, 1);
});

test('"approve" for T2 does not cover a scope_agreed', () => {
  const two = (a2) => brief('order-form', { turns: [turn(1), turn(2, { answer: a2 })] });
  const b = change(base(), { [B('order-form')]: two('') });
  const a = change(b, { [ST]: stream({ scope: ans('approve') }), [B('order-form')]: two(ans('approve')) });
  const cs = principalChanges(b, a);
  assert.deepEqual(kinds(cs).sort(), ['answer', 'scope']);
  const tr = [named('order-form', 2, 'approve')];
  const r = coverage(cs, tr, a, [], WCTX);
  assert.deepEqual(r.uncovered.map((c) => c.kind), ['scope']);
  assert.deepEqual(r.unused, []);
});

test('live: needs a turn of a go-live brief of that stream and feature', () => {
  const b = base();
  const a = change(b, {
    [ST]: stream({ live: ans('Live it') }),
    [B('go-live-orders')]: brief('go-live-orders', { kind: 'go-live', turns: [turn(1, { answer: ans('Live it') })] }),
  });
  const cs = principalChanges(b, a).filter((c) => c.kind === 'live');
  assert.equal(cs.length, 1);
  assert.deepEqual(cs[0].needsTurn, { kinds: ['go-live'], stream: 'tea-stand', feature: 'orders' });
  assert.equal(coverage(cs, [plain('Live it')], a, [], WCTX).uncovered.length, 1);
});

test('extra: go_live', () => {
  const on = `${CARRIED_YAML()}extras:\n  go_live: on\n`;
  const ctx = wordsContext(on);
  const b = change(base(), { [S]: on });
  const a = change(b, {
    [ST]: stream({ live: ans('Live it') }),
    [B('go-live-orders')]: brief('go-live-orders', { kind: 'go-live', turns: [turn(1, { answer: ans('Live it') })] }),
  });
  const cs = principalChanges(b, a).filter((c) => c.kind === 'live');
  assert.equal(coverage(cs, [named('go-live-orders', 1, 'Live it')], a, [], ctx).uncovered.length, 0);
  // a go-live brief of another feature does not
  const wrong = change(a, { [B('go-live-orders')]: brief('go-live-orders', { kind: 'go-live', feature: 'receipts', turns: [turn(1, { answer: ans('Live it') })] }) });
  assert.equal(coverage(cs, [named('go-live-orders', 1, 'Live it')], wrong, [], ctx).uncovered.length, 1);
});

test('top page: any other change to the top page needs a fresh turn of a plan brief', () => {
  const b = change(base(), { [B('tea-plan')]: brief('tea-plan', { kind: 'plan', stream: '', feature: '' }) });
  const a = change(b, { [P]: topPage({ extra: ' More.' }) });
  const withNew = change(a, { [B('tea-plan')]: brief('tea-plan', { kind: 'plan', stream: '', feature: '', turns: [turn(1, { answer: ans('yes') })] }), [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('yes') })] }) });
  const cs = principalChanges(b, withNew).filter((c) => c.kind === 'top-page');
  assert.equal(cs.length, 1);
  assert.equal(coverage(cs, [], withNew, [], WCTX).uncovered.length, 1);
  assert.equal(coverage(cs, [plain('yes')], withNew, [], WCTX).uncovered.length, 1);
  assert.equal(coverage(cs, [named('order-form', 1, 'yes')], withNew, [], WCTX).uncovered.length, 1);
  assert.equal(coverage(cs, [named('tea-plan', 1, 'yes')], withNew, [], WCTX).uncovered.length, 0);
  // a lead-sourced holds line is a top page change, not a free one
  const lead = change(b, { [P]: topPage({ holds: ['Money is whole pence. (specs/2026-11-26-x.md)', 'New. (lead, 2026-11-26)'] }) });
  assert.deepEqual(kinds(principalChanges(b, lead)), ['top-page']);
  // a Marlo line alone is only a line change
  const principalLine = change(b, { [P]: topPage({ holds: ['Money is whole pence. (specs/2026-11-26-x.md)', 'Marlo signs. (Marlo, "I sign", 2026-11-18)'] }) });
  assert.deepEqual(kinds(principalChanges(b, principalLine)), ['line']);
});

test('settings: any change needs a fresh turn', () => {
  const b = base();
  const a = change(b, { [S]: CARRIED_YAML('draft') });
  const withNew = answered(a);
  const cs = principalChanges(b, withNew).filter((c) => c.kind === 'settings');
  assert.equal(cs.length, 1);
  assert.equal(coverage(cs, [named('order-form', 1, 'yes')], withNew, [], WCTX).uncovered.length, 0);
  assert.equal(coverage(cs, [], withNew, [], WCTX).uncovered.length, 1);
});

test('an old quote cannot cover a settings change through a turn answered before this landing', () => {
  const old = answered(base());
  const a = change(old, { [S]: CARRIED_YAML('draft') });
  const cs = principalChanges(old, a);
  assert.deepEqual(kinds(cs), ['settings']);
  const r = coverage(cs, [named('order-form', 1, 'yes')], a, [], WCTX);
  assert.equal(r.uncovered.length, 1);
  assert.deepEqual(r.unused, ['order-form#T1: "yes" (2026-11-22)']);
});

test('decides: a row from Marlo to lead needs a fresh turn; the reverse and new rows do not', () => {
  const b = base();
  const a = change(b, { [ST]: stream({ rows: ['| order-form | next | lead | | | | | |'] }) });
  assert.deepEqual(kinds(principalChanges(b, a)), ['decides']);
  const withNew = answered(a);
  const cs = principalChanges(b, withNew).filter((c) => c.kind === 'decides');
  assert.equal(coverage(cs, [named('order-form', 1, 'yes')], withNew, [], WCTX).uncovered.length, 0);
  assert.equal(coverage(cs, [], withNew, [], WCTX).uncovered.length, 1);
  const back = principalChanges(a, change(a, { [ST]: stream({ rows: ['| order-form | next | Marlo | | | | | |'] }) }));
  assert.deepEqual(back, []);
  const added = change(b, { [ST]: stream({ rows: ['| order-form | next | Marlo | | | | | |', '| till-link | next | lead | | | | | |'] }) });
  assert.deepEqual(principalChanges(b, added), []);
});

test('a turn-named trailer whose quote differs by one character covers nothing', () => {
  const b = base();
  const a = answered(b);
  const cs = principalChanges(b, a);
  const r = coverage(cs, [named('order-form', 1, 'yes.')], a, [], WCTX);
  assert.equal(r.uncovered.length, 1);
  assert.equal(r.unused.length, 1);
  assert.equal(coverage(cs, [named('order-form', 1, 'Yes')], a, [], WCTX).uncovered.length, 1);
  assert.equal(coverage(cs, [named('order-form', 1, 'yes', '2026-11-23')], a, [], WCTX).uncovered.length, 1);
});

test('curly and straight quotes differ', () => {
  const b = base();
  const a = change(b, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('Call it “Till”') })] }) });
  const cs = principalChanges(b, a);
  assert.equal(coverage(cs, [named('order-form', 1, 'Call it "Till"')], a, [], WCTX).uncovered.length, 1);
  assert.equal(coverage(cs, [named('order-form', 1, 'Call it “Till”')], a, [], WCTX).uncovered.length, 0);
});

test('an unused trailer is reported; other keys are ignored; a trailer rule one used is not unused', () => {
  const b = base();
  const a = answered(b);
  const cs = principalChanges(b, a);
  const good = named('order-form', 1, 'yes');
  const extra = plain('something else');
  const r = coverage(cs, [good, extra, t('Signed-off-by', 'x'), t('Principal-words', 'not a trailer value'), t('principal-words', '"yes" (2026-11-22)')], a, [], WCTX);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, ['"something else" (2026-11-22)', 'not a trailer value']);
  assert.deepEqual(coverage([], [extra], a, ['"something else" (2026-11-22)'], WCTX).unused, []);
  assert.deepEqual(coverage([], [extra], a, [], WCTX).unused, ['"something else" (2026-11-22)']);
});

test('lead or void on his turn is never covered', () => {
  const b = base();
  const a = change(b, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: 'lead, 2026-11-22' })] }) });
  const cs = principalChanges(b, a);
  assert.deepEqual(kinds(cs), ['void-or-lead']);
  assert.equal(coverage(cs, [plain('yes'), named('order-form', 1, 'yes')], a, [], WCTX).uncovered.length, 1);
  const v = change(b, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: 'void, 2026-11-22' })] }) });
  assert.deepEqual(kinds(principalChanges(b, v)), ['void-or-lead']);
  // lead's own turns are lead's to answer
  const own = change(b, { [B('order-form')]: brief('order-form', { turns: [turn(1, { needs: 'lead', answer: 'lead, 2026-11-22' })] }) });
  assert.deepEqual(principalChanges(change(b, { [B('order-form')]: brief('order-form', { turns: [turn(1, { needs: 'lead' })] }) }), own), []);
  // already there on main: not a change
  assert.deepEqual(principalChanges(a, a), []);
});

test('void after a new answer of his to an earlier turn passes', () => {
  const b = change(base(), { [B('order-form')]: brief('order-form', { turns: [turn(1), turn(2)] }) });
  const a = change(b, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('no, drop it') }), turn(2, { answer: 'void, 2026-11-22' })] }) });
  const cs = principalChanges(b, a);
  assert.deepEqual(kinds(cs), ['answer']);
  assert.equal(coverage(cs, [named('order-form', 1, 'no, drop it')], a, [], WCTX).uncovered.length, 0);
  // a later answer of the principal's does not help an earlier void
  const l = change(b, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: 'void, 2026-11-22' }), turn(2, { answer: ans('late') })] }) });
  assert.deepEqual(kinds(principalChanges(b, l)).sort(), ['answer', 'void-or-lead']);
});

// ---- rule one ----

test('rule one: a turn answered by him, in a brief not closed on before, covers', () => {
  const b = base();
  const a = answered(b, 'order-form', { state: 'closed' });
  const tr = named('order-form', 1, 'yes');
  assert.deepEqual(protectedCovered(b, a, [tr]), ['order-form#T1: "yes" (2026-11-22)']);
  assert.deepEqual(protectedCovered(b, a, [named('order-form', 1, 'yes.')]), []);
  assert.deepEqual(protectedCovered(b, a, [plain('yes')]), []);
  assert.deepEqual(protectedCovered(b, a, [named('order-form', 2, 'yes')]), []);
  assert.deepEqual(protectedCovered(b, a, [t('Signed-off-by', 'x')]), []);
});

test('rule one: an answered turn in a brief closed on main does not cover a guarded change', () => {
  const closedBefore = answered(base(), 'order-form', { state: 'closed' });
  const a = change(closedBefore, { [S]: CARRIED_YAML('draft') });
  assert.deepEqual(protectedCovered(closedBefore, a, [named('order-form', 1, 'yes')]), []);
  // closed in after only (closed by this landing) still counts
  const open = answered(base());
  const closing = answered(base(), 'order-form', { state: 'closed' });
  assert.equal(protectedCovered(open, closing, [named('order-form', 1, 'yes')]).length, 1);
});

test.skip('extra: consult — not in 0.1', () => {
  const sect = (bullets) => `# Lead\n\n## Rule page changes\n${bullets.map((x) => `- ${x}`).join('\n')}\n\n## Other\nx\n`;
  const bullet = '2026-11-22: new rule; copied over ../CLAUDE.md: yes (Marlo, "Add the rule", 2026-11-22)';
  const old = '2026-11-01: older; copied over ../CLAUDE.md: n/a (Marlo, "Old words", 2026-11-01)';
  const b = change(base(), { [LEAD]: sect([old]) });
  const a = change(b, { [LEAD]: sect([old, bullet]) });
  assert.deepEqual(protectedCovered(b, a, [plain('Add the rule')]), ['"Add the rule" (2026-11-22)']);
  assert.deepEqual(protectedCovered(b, a, [plain('Add the rule', '2026-11-23')]), []);
  assert.deepEqual(protectedCovered(b, a, [plain('Old words', '2026-11-01')]), []);
  assert.deepEqual(protectedCovered(b, a, [named('x', 1, 'Add the rule')]), []);
  // a bullet outside the section does not count
  const out = change(b, { [LEAD]: `${sect([old])}\n- ${bullet}\n` });
  assert.deepEqual(protectedCovered(b, out, [plain('Add the rule')]), []);
  // a lead-sourced bullet does not either
  const leadSrc = change(b, { [LEAD]: sect([old, '2026-11-22: x; copied over ../CLAUDE.md: no (lead, 2026-11-22)']) });
  assert.deepEqual(protectedCovered(b, leadSrc, [plain('Add the rule')]), []);
  // no lead.md before: every bullet is new
  assert.equal(protectedCovered(base(), a, [plain('Old words', '2026-11-01')]).length, 1);
});

// ---- removed, renamed and replaced lines, trailers and old answers ----

test('fix 1: several removed lines are not collapsed into one changed line', () => {
  const L1 = 'Orders are numbered. (Marlo, "Number them", 2026-11-22)';
  const L2 = 'Numbers never repeat. (Marlo, "Number them", 2026-11-22)';
  const b = change(base(), { [ST]: stream({ lines: [L1, L2] }) });
  const a = change(b, { [ST]: stream({ lines: ['Orders are numbered daily. (Marlo, "Number them", 2026-11-22)'] }) });
  const cs = principalChanges(b, a);
  assert.deepEqual(kinds(cs).sort(), ['line', 'line-removed']);
  // The changed line under its old source needs new words.
  assert.equal(coverage(cs, [plain('Number them')], a, [], WCTX).uncovered.map((c) => c.kind).join(), 'line-removed,line');
  // an unrelated line with the same source at another position pairs with nothing
  const a4 = change(b, { [ST]: stream({ lines: ['Anything else. (Marlo, "Number them", 2026-11-22)', L1] }) });
  assert.deepEqual(kinds(principalChanges(b, a4)).sort(), ['line', 'line-removed']);
});

const RULES = (bs) => `# Lead\n\n## Rule page changes\n${bs.map((x) => `- ${x}`).join('\n')}\n\n## Other\nx\n`;
const OLDB = '2026-11-01: older; copied over ../CLAUDE.md: n/a (Marlo, "Old words", 2026-11-01)';

test.skip('extra: consult — not in 0.1', () => {
  const b = change(base(), { [LEAD]: RULES([OLDB]) });
  const added = change(b, { [LEAD]: RULES([OLDB, '2026-11-26: new; copied over ../CLAUDE.md: n/a (Marlo, "Old words", 2026-11-01)']) });
  assert.deepEqual(protectedCovered(b, added, [plain('Old words', '2026-11-01')]), []);
  const edited = change(b, { [LEAD]: RULES(['2026-11-01: older, edited; copied over ../CLAUDE.md: n/a (Marlo, "Old words", 2026-11-01)']) });
  assert.deepEqual(protectedCovered(b, edited, [plain('Old words', '2026-11-01')]), []);
});

test('fix 3: a Marlo row renamed or deleted is a decides change', () => {
  const b = base();
  const fresh = (x) => change(x, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('yes') })] }) });
  const renamed = change(b, { [ST]: stream({ rows: ['| order-form-two | next | lead | | | | | |'] }) });
  assert.deepEqual(kinds(principalChanges(b, renamed)), ['decides']);
  const deleted = change(b, { [ST]: stream({ rows: [] }) });
  assert.deepEqual(kinds(principalChanges(b, deleted)), ['decides']);
  const ok = fresh(deleted);
  const cs = principalChanges(b, ok).filter((c) => c.kind === 'decides');
  assert.equal(coverage(cs, [named('order-form', 1, 'yes')], ok, [], WCTX).uncovered.length, 0);
  // a lead row removed needs nothing from the principal
  const leadRow = change(b, { [ST]: stream({ rows: ['| order-form | next | lead | | | | | |'] }) });
  const gone = change(leadRow, { [ST]: stream({ rows: [] }) });
  assert.deepEqual(principalChanges(leadRow, gone), []);
});

test('fix 4: clearing or replacing his answer is answer-removed and never covered', () => {
  const b = answered(base());
  const cleared = change(b, { [B('order-form')]: brief('order-form', { turns: [turn(1)] }) });
  const cs = principalChanges(b, cleared);
  assert.deepEqual(kinds(cs), ['answer-removed']);
  assert.equal(coverage(cs, [named('order-form', 1, 'yes')], cleared, [], WCTX).uncovered.length, 1);
  assert.equal(coverage(cs, [plain('yes')], cleared, [], WCTX).uncovered.length, 1);
  const gone = change(b, { [B('order-form')]: null });
  assert.deepEqual(kinds(principalChanges(b, gone)), ['answer-removed']);
  const lead = change(b, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: 'lead, 2026-11-23' })] }) });
  assert.ok(kinds(principalChanges(b, lead)).includes('answer-removed'));
});

test('fix 5: a trailer before a --- line is not a trailer, whatever the config', () => {
  assert.deepEqual(messageTrailers('Subject\n\nPrincipal-words: "x" (2026-11-20)\n---\nmore body text here\n'), []);
});

// item 4: a turn whose Answer was empty or absent on before is fresh when answered,
// whatever other record holds the same quote and date.
test('fix 6 (item 4): an old answer copied to a new brief or an empty turn is fresh, named by its trailer', () => {
  const closed = change(base(), { [B('old')]: brief('old', { state: 'closed', turns: [turn(1, { answer: ans('yes', '2026-11-21') })] }) });
  const settings = { [S]: CARRIED_YAML('draft') };
  const h = change(closed, { ...settings, [B('copy')]: brief('copy', { turns: [turn(1, { answer: ans('yes', '2026-11-21') })] }) });
  const csH = principalChanges(closed, h);
  const rH = coverage(csH, [named('copy', 1, 'yes', '2026-11-21')], h, [], WCTX);
  assert.deepEqual(rH.uncovered.map((c) => c.kind).sort(), []);
  const open = change(base(), { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('yes', '2026-11-21') }), turn(2)] }) });
  const i = change(open, { ...settings, [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('yes', '2026-11-21') }), turn(2, { answer: ans('yes', '2026-11-21') })] }) });
  const rI = coverage(principalChanges(open, i), [named('order-form', 2, 'yes', '2026-11-21')], i, [], WCTX);
  assert.deepEqual(rI.uncovered.map((c) => c.kind).sort(), []);
});

test('fix 7: void after an answer of his on main, with no new answer, is void-or-lead', () => {
  const b = change(base(), { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('yes') }), turn(2)] }) });
  const a = change(b, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('yes') }), turn(2, { answer: 'void, 2026-11-22' })] }) });
  assert.deepEqual(kinds(principalChanges(b, a)), ['void-or-lead']);
});

// ---- the project file, the trailer key and what 0.1 never covers ----

test('the trailer key is the project\'s', () => {
  const text = CARRIED_YAML().replace('  name: Marlo\n', '  name: Marlo\n  words_trailer: Marlo-words\n');
  const ctx = wordsContext(text);
  const b = change(base(), { [S]: text });
  const a = answered(b);
  const cs = principalChanges(b, a);
  assert.deepEqual(kinds(cs), ['answer']);
  const own = t('Marlo-words', 'order-form#T1: "yes" (2026-11-22)');
  assert.deepEqual(coverage(cs, [own], a, [], ctx), { uncovered: [], unused: [] });
  const other = coverage(cs, [named('order-form', 1, 'yes')], a, [], ctx);
  assert.equal(other.uncovered.length, 1);
  assert.deepEqual(other.unused, []);
});

test('a branch\'s own project file does not judge it', () => {
  const b = base();
  const a = change(b, {
    [S]: CARRIED_YAML().replace('  name: Marlo\n', '  name: Nell\n'),
    [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: 'Nell, "yes", 2026-11-22' })] }),
  });
  const cs = principalChanges(b, a);
  // Read under main's project, the Nell answer is no answer of the principal's: only the project
  // file change is left (under the branch's own project it would also be an answer).
  assert.deepEqual(kinds(cs), ['settings']);
  const r = coverage(cs, [named('order-form', 1, 'yes')], a, [], WCTX);
  assert.ok(r.uncovered.some((c) => c.kind === 'settings'));
  // The protected check reads the closing brief under main's project too.
  const aClosed = change(a, { [B('order-form')]: brief('order-form', { state: 'closed', turns: [turn(1, { answer: 'Nell, "yes", 2026-11-22' })] }) });
  assert.deepEqual(protectedCovered(b, aClosed, [named('order-form', 1, 'yes')]), []);
  // coverage alone: a settings change that names the turn as fresh is still not covered by it.
  const handMade = { kind: 'settings', where: 'wideawake.yaml', needsTurn: { kinds: ['piece'], fresh: true }, freshTurns: ['order-form#T1'] };
  assert.deepEqual(coverage([handMade], [named('order-form', 1, 'yes')], a, [], WCTX).uncovered, [handMade]);
});

test('with no project file on main every change is uncovered', () => {
  const noProject = tree({
    [P]: topPage(),
    [ST]: stream(),
    [B('order-form')]: brief('order-form'),
  });
  const a = answered(noProject);
  assert.deepEqual(principalChanges(noProject, a), [{ kind: 'no-project', where: 'wideawake.yaml' }]);
  assert.equal(coverage(principalChanges(noProject, a), [], a, [], null).uncovered.length, 1);
});

test('a Live change is never covered in 0.1', () => {
  const b = base();
  const a = change(b, {
    [ST]: stream({ live: ans('Live it') }),
    [B('go-live-orders')]: brief('go-live-orders', { kind: 'go-live', turns: [turn(1, { answer: ans('Live it') })] }),
  });
  const cs = principalChanges(b, a).filter((c) => c.kind === 'live');
  assert.equal(cs.length, 1);
  const r = coverage(cs, [named('go-live-orders', 1, 'Live it')], a, [], WCTX);
  assert.equal(r.uncovered.length, 1);
  assert.deepEqual(r.unused, ['go-live-orders#T1: "Live it" (2026-11-22)']);
});

test('a trailer naming a brief of a kind 0.1 does not know covers nothing', () => {
  const b = base();
  const a = change(b, { [B('tea-prices')]: brief('tea-prices', { kind: 'matter', feature: '', turns: [turn(1, { answer: ans('x') })] }) });
  const cs = principalChanges(b, a);
  const r = coverage(cs, [named('tea-prices', 1, 'x')], a, [], WCTX);
  assert.deepEqual(r.unused, ['tea-prices#T1: "x" (2026-11-22)']);
});

// ---- removals by renaming or deleting, main's project file, odd trailer values ----

// A second feature, Receipts, on the stream PRD, with a landed row.
const receipts = (heading, live) => `
### ${heading}
Why: Receipts at the till.
State: Started, 2026-11-24
Live: ${live}

${HEADER}
${SEP}
| receipts-print | landed | lead | | lead, 2026-11-20, abcdef1 | | | |
`;
const withReceipts = (b) => change(b, { [ST]: stream() + receipts('Receipts', ans('Go live')) });

test('final F1: a Live value removed by renaming its feature is a live change, never covered', () => {
  const b = withReceipts(base());
  const a = change(b, { [ST]: stream() + receipts('Receipts and refunds', '') });
  const cs = principalChanges(b, a);
  assert.deepEqual(kinds(cs), ['live']);
  for (const tr of [plain('Go live'), named('go-live-orders', 1, 'Go live')]) {
    assert.equal(coverage(cs, [tr], a, [], WCTX).uncovered.length, 1);
  }
});

test('final F1: a Live value removed by deleting its feature is a live change', () => {
  const b = withReceipts(base());
  const a = change(b, { [ST]: stream() });
  assert.deepEqual(kinds(principalChanges(b, a)), ['live']);
});

test('final F1: a scope_agreed removed by deleting its stream is a scope change', () => {
  const rows = ['| order-form | next | lead | | | | | |'];
  const b = change(base(), { [ST]: stream({ scope: ans('start the tea stand'), rows }) });
  const a = change(b, { [ST]: null });
  assert.deepEqual(kinds(principalChanges(b, a)), ['scope']);
});

test('final F4: mainRecords reads a branch under main\'s project file', () => {
  const b = base();
  const a = change(b, {
    [S]: CARRIED_YAML().replace('  name: Marlo\n', '  name: Nell\n'),
    [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: 'Nell, "yes", 2026-11-22' })] }),
  });
  assert.equal(typeof wordsLib.mainRecords, 'function');
  const rec = wordsLib.mainRecords(b, a);
  const t1 = rec.briefs.find((x) => x.brief === 'order-form').turns.find((x) => x.n === 1);
  assert.notEqual(t1.answer.kind, 'principal');
});

test('final F6: a trailer whose value is not a string covers nothing and is not unused', () => {
  const b = base();
  const a = answered(b);
  const cs = principalChanges(b, a);
  const r = coverage(cs, [{ key: 'Principal-words', value: undefined }], a, [], WCTX);
  assert.equal(r.uncovered.length, cs.length);
  assert.deepEqual(r.unused, []);
});
