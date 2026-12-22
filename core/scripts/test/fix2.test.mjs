import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { principalChanges, protectedCovered } from '../lib/words.mjs';
import { ruleWords, ruleProtected } from '../lib/gate.mjs';
import { checkRecords } from '../lib/checks.mjs';
import { CARRIED_YAML, RULE_BLOCK } from './words-fixture.mjs';

// Fixtures use made-up streams and businesses only.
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

const turn = (n, { needs = 'Marlo', answer = '', protectedPaths } = {}) => `### T${n}: Question ${n}?
- Needs: ${needs}
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: 2026-11-21
${protectedPaths === undefined ? '' : `- Protected: ${protectedPaths.join('; ')}\n`}- Answer: ${answer}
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

const lead = (bullets = []) => `# Lead

## Rule page changes
${bullets.join('\n')}

## Other
Nothing.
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
const refused = (r) => assert.match(String(r), /^refused: /, String(r));

const base = () => tree({
  [P]: topPage(),
  [S]: CARRIED_YAML(),
  [ST]: stream(),
  [B('order-form')]: brief('order-form'),
  [B('scope-tea-stand')]: brief('scope-tea-stand', { kind: 'scope', feature: '' }),
  [B('go-live-orders')]: brief('go-live-orders', { kind: 'go-live' }),
  [B('tea-prices')]: brief('tea-prices', { kind: 'matter', feature: '' }),
});
const matter = (name, turns, state = 'open') => brief(name, { kind: 'matter', feature: '', turns, state });
// The piece-brief twin of `matter`: the same call, making a piece brief of feature orders.
const pieceMatter = (name, turns, state = 'open') => brief(name, { kind: 'piece', feature: 'orders', turns, state });

const holdQ = 'agreed';
const holdBefore = () => change(base(), { [P]: topPage({ holds: [`Owners pay monthly (Marlo, "${holdQ}", 2026-11-25)`] }) });
const reuse = (before, extra = {}) => change(before, { [B('m2')]: matter('m2', [turn(1, { answer: ans(holdQ, '2026-11-25') })]), ...extra });
const reusePiece = (before, extra = {}) => change(before, { [B('m2')]: pieceMatter('m2', [turn(1, { answer: ans(holdQ, '2026-11-25') })]), ...extra });

const bulletOld2 = '- 2026-11-20: undid the change of (Marlo, "first", 2026-11-10); copied over ../CLAUDE.md: yes (Marlo, "undo it", 2026-11-20)';

// ---- every Marlo value on a Rule page changes line is stale ----

test.skip('extra: consult — not in 0.1', () => {
  const before = change(base(), { [LEAD]: lead([bulletOld2]) });
  for (const [q, d] of [['undo it', '2026-11-20'], ['first', '2026-11-10']]) {
    const fresh = `- 2026-11-26: tightened; copied over ../CLAUDE.md: yes (Marlo, "${q}", ${d})`;
    const after = change(before, { [LEAD]: lead([bulletOld2, fresh]), 'CLAUDE.md': 'x' });
    assert.deepEqual(protectedCovered(before, after, [plain(q, d)]), [], q);
    refused(ruleProtected({ changed: ['CLAUDE.md', LEAD], trailers: [plain(q, d)], before, after, ruleBlock: RULE_BLOCK }));
  }
  const ok = '- 2026-11-26: tightened; copied over ../CLAUDE.md: yes (Marlo, "new words", 2026-11-26)';
  const after = change(before, { [LEAD]: lead([bulletOld2, ok]), 'CLAUDE.md': 'x' });
  assert.equal(ruleProtected({ changed: ['CLAUDE.md', LEAD], trailers: [plain('new words', '2026-11-26')], before, after, ruleBlock: RULE_BLOCK }), null);
});

// ---- item 2: strip only the source the reader takes ----

// The shared base without the briefs of the extras that are off (go-live, matter).
const coreBase = () => change(base(), { [B('go-live-orders')]: null, [B('tea-prices')]: null });

test('item 2 R5: a second Marlo value in a Holds or In force bullet is a problem; sound lines are not', () => {
  const line = 'Tea is free on Sundays, as he said (Marlo, "free tea", 2026-11-26) (Marlo, "agreed", 2026-11-25)';
  const bad = change(coreBase(), { [ST]: stream({ lines: [line] }) });
  assert.ok(checkRecords(bad).some((p) => p.startsWith(ST) && /Marlo value/.test(p)), checkRecords(bad).join('|'));
  const badHolds = change(coreBase(), { [P]: topPage({ holds: [line] }) });
  assert.ok(checkRecords(badHolds).some((p) => p.startsWith(P) && /Marlo value/.test(p)), checkRecords(badHolds).join('|'));
  const ok = change(coreBase(), { [ST]: stream({ lines: ['Tea is free on Sundays (Marlo, "free tea", 2026-11-26)'] }), [P]: topPage({ holds: ['Owners pay monthly (Marlo, "agreed", 2026-11-25)'] }) });
  assert.deepEqual(checkRecords(ok), []);
});

// The project file text with the named extras switched on, for the extra twins below.
const withOn = (yaml, ...names) => `${yaml}extras:\n${names.map((n) => `  ${n}: on\n`).join('')}`;

test('extra: matter_briefs and go_live', () => {
  const on = change(base(), { [S]: withOn(CARRIED_YAML(), 'matter_briefs', 'go_live') });
  const line = 'Tea is free on Sundays, as he said (Marlo, "free tea", 2026-11-26) (Marlo, "agreed", 2026-11-25)';
  const bad = change(on, { [ST]: stream({ lines: [line] }) });
  assert.ok(checkRecords(bad).some((p) => p.startsWith(ST) && /Marlo value/.test(p)), checkRecords(bad).join('|'));
  const badHolds = change(on, { [P]: topPage({ holds: [line] }) });
  assert.ok(checkRecords(badHolds).some((p) => p.startsWith(P) && /Marlo value/.test(p)), checkRecords(badHolds).join('|'));
  const ok = change(on, { [ST]: stream({ lines: ['Tea is free on Sundays (Marlo, "free tea", 2026-11-26)'] }), [P]: topPage({ holds: ['Owners pay monthly (Marlo, "agreed", 2026-11-25)'] }) });
  assert.deepEqual(checkRecords(ok), []);
});

// ---- item 3: a turn's answer covers a protected change only in the landing that closes its brief ----

const matterOpen = () => change(base(), { [B('tea-prices')]: matter('tea-prices', [turn(1, { answer: ans('raise tea to 2', '2026-11-22') })]) });
const matterOpenPiece = () => change(base(), { [B('tea-prices')]: pieceMatter('tea-prices', [turn(1, { answer: ans('raise tea to 2', '2026-11-22') })]) });
const raise = [named('tea-prices', 1, 'raise tea to 2', '2026-11-22')];

test('extra: matter_briefs', () => {
  const before = change(matterOpen(), { [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  for (const f of ['scripts/check', 'scripts/lib/gate.mjs']) {
    const after = change(before, { [f]: 'new' });
    assert.deepEqual(protectedCovered(before, after, raise), [], f);
    refused(ruleProtected({ changed: [f], trailers: raise, before, after, ruleBlock: RULE_BLOCK }));
  }
});

test('item 3 R1: an open matter brief\'s answer covers no protected change while the brief stays open, however often it is used (piece brief)', () => {
  const before = matterOpenPiece();
  for (const f of ['scripts/check', 'scripts/lib/gate.mjs']) {
    const after = change(before, { [f]: 'new' });
    assert.deepEqual(protectedCovered(before, after, raise), [], f);
    refused(ruleProtected({ changed: [f], trailers: raise, before, after, ruleBlock: RULE_BLOCK }));
  }
});

test('extra: matter_briefs', () => {
  const named1 = [turn(1, { answer: ans('raise tea to 2', '2026-11-22'), protectedPaths: ['scripts/check'] })];
  const before = change(base(), { [B('tea-prices')]: matter('tea-prices', named1), [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const closed = matter('tea-prices', named1, 'closed');
  const after = change(before, { 'scripts/check': 'new', [B('tea-prices')]: closed });
  assert.deepEqual(protectedCovered(before, after, raise), [raise[0].value]);
  assert.equal(ruleProtected({ changed: ['scripts/check', B('tea-prices')], trailers: raise, before, after, ruleBlock: RULE_BLOCK }), null);
  // a brief already closed on before covers nothing
  const closedBefore = change(base(), { [B('tea-prices')]: closed, [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  assert.deepEqual(protectedCovered(closedBefore, change(closedBefore, { 'scripts/check': 'new' }), raise), []);
});

test('item 3: the same answer covers a protected change in the landing that closes the brief (piece brief)', () => {
  const named1 = [turn(1, { answer: ans('raise tea to 2', '2026-11-22'), protectedPaths: ['scripts/check'] })];
  const before = change(base(), { [B('tea-prices')]: pieceMatter('tea-prices', named1) });
  const closed = pieceMatter('tea-prices', named1, 'closed');
  const after = change(before, { 'scripts/check': 'new', [B('tea-prices')]: closed });
  assert.deepEqual(protectedCovered(before, after, raise), [raise[0].value]);
  assert.equal(ruleProtected({ changed: ['scripts/check', B('tea-prices')], trailers: raise, before, after, ruleBlock: RULE_BLOCK }), null);
  // a brief already closed on before covers nothing
  const closedBefore = change(base(), { [B('tea-prices')]: closed });
  assert.deepEqual(protectedCovered(closedBefore, change(closedBefore, { 'scripts/check': 'new' }), raise), []);
});

test('extra: matter_briefs', () => {
  const before = change(base(), { [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const tr = [named('tea-prices', 1, 'fresh words', '2026-11-26')];
  const turns = [turn(1, { answer: ans('fresh words', '2026-11-26') })];
  const answeredOpen = change(before, { 'scripts/check': 'new', [B('tea-prices')]: matter('tea-prices', turns) });
  assert.deepEqual(protectedCovered(before, answeredOpen, tr), []);
  const answeredClosed = change(before, { 'scripts/check': 'new', [B('tea-prices')]: matter('tea-prices', turns, 'closed') });
  assert.deepEqual(protectedCovered(before, answeredClosed, tr), [tr[0].value]);
});

test('item 3: an answer new in this landing covers a protected change only if the landing also closes the brief (piece brief)', () => {
  const before = base();
  const tr = [named('tea-prices', 1, 'fresh words', '2026-11-26')];
  const turns = [turn(1, { answer: ans('fresh words', '2026-11-26') })];
  const answeredOpen = change(before, { 'scripts/check': 'new', [B('tea-prices')]: pieceMatter('tea-prices', turns) });
  assert.deepEqual(protectedCovered(before, answeredOpen, tr), []);
  const answeredClosed = change(before, { 'scripts/check': 'new', [B('tea-prices')]: pieceMatter('tea-prices', turns, 'closed') });
  assert.deepEqual(protectedCovered(before, answeredClosed, tr), [tr[0].value]);
});

// ---- item 4: same-day answers ----

test('extra: matter_briefs', () => {
  const b0 = change(base(), { [B('tea-prices')]: matter('tea-prices', [turn(1)]), [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const a1 = change(b0, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('approve', '2026-11-26') })] }) });
  assert.equal(ruleWords({ changed: [B('order-form')], before: b0, after: a1, trailers: [named('order-form', 1, 'approve', '2026-11-26')], ruleBlock: RULE_BLOCK }), null);
  // landed one after the other: the second sees the first on `before`
  const a2 = change(a1, { [B('tea-prices')]: matter('tea-prices', [turn(1, { answer: ans('approve', '2026-11-26') })]) });
  assert.equal(ruleWords({ changed: [B('tea-prices')], before: a1, after: a2, trailers: [named('tea-prices', 1, 'approve', '2026-11-26')], ruleBlock: RULE_BLOCK }), null);
  assert.equal(principalChanges(a1, a2).find((c) => c.kind === 'answer').stale, undefined);
});

test('item 4: two turns in two briefs answered "approve" on one day each land with their own trailer (piece brief)', () => {
  const b0 = change(base(), { [B('tea-prices')]: pieceMatter('tea-prices', [turn(1)]) });
  const a1 = change(b0, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('approve', '2026-11-26') })] }) });
  assert.equal(ruleWords({ changed: [B('order-form')], before: b0, after: a1, trailers: [named('order-form', 1, 'approve', '2026-11-26')], ruleBlock: RULE_BLOCK }), null);
  // landed one after the other: the second sees the first on `before`
  const a2 = change(a1, { [B('tea-prices')]: pieceMatter('tea-prices', [turn(1, { answer: ans('approve', '2026-11-26') })]) });
  assert.equal(ruleWords({ changed: [B('tea-prices')], before: a1, after: a2, trailers: [named('tea-prices', 1, 'approve', '2026-11-26')], ruleBlock: RULE_BLOCK }), null);
  assert.equal(principalChanges(a1, a2).find((c) => c.kind === 'answer').stale, undefined);
});

test('extra: matter_briefs', () => {
  const before = change(holdBefore(), { [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const after = reuse(before, { [S]: withOn(CARRIED_YAML('build'), 'matter_briefs') });
  assert.equal(principalChanges(before, after).find((c) => c.kind === 'answer').stale, undefined);
  assert.equal(ruleWords({ changed: [S, B('m2')], before, after, trailers: [named('m2', 1, holdQ, '2026-11-25')], ruleBlock: RULE_BLOCK }), null);
});

test('item 4 P1: a new matter brief answered with a Holds quote and date, named by its trailer, covers a settings change (piece brief)', () => {
  const before = holdBefore();
  const after = reusePiece(before, { [S]: CARRIED_YAML('build') });
  assert.equal(principalChanges(before, after).find((c) => c.kind === 'answer').stale, undefined);
  assert.equal(ruleWords({ changed: [S, B('m2')], before, after, trailers: [named('m2', 1, holdQ, '2026-11-25')], ruleBlock: RULE_BLOCK }), null);
});

test('extra: matter_briefs', () => {
  const before = change(base(), { [ST]: stream({ scope: ans('Scope ok', '2026-11-21') }), [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const after = change(before, { [B('tea-prices')]: matter('tea-prices', [turn(1, { answer: ans('Scope ok', '2026-11-21') })]), [S]: withOn(CARRIED_YAML('build'), 'matter_briefs') });
  assert.equal(ruleWords({ changed: [S, B('tea-prices')], before, after, trailers: [named('tea-prices', 1, 'Scope ok', '2026-11-21')], ruleBlock: RULE_BLOCK }), null);
});

test('item 4 P4: a new answer reusing an old scope_agreed quote, named by its trailer, covers a settings change (piece brief)', () => {
  const before = change(base(), { [ST]: stream({ scope: ans('Scope ok', '2026-11-21') }) });
  const after = change(before, { [B('tea-prices')]: pieceMatter('tea-prices', [turn(1, { answer: ans('Scope ok', '2026-11-21') })]), [S]: CARRIED_YAML('build') });
  assert.equal(ruleWords({ changed: [S, B('tea-prices')], before, after, trailers: [named('tea-prices', 1, 'Scope ok', '2026-11-21')], ruleBlock: RULE_BLOCK }), null);
});

test('item 4 P5: a plain trailer with an old quote still covers nothing for scripts/check', () => {
  const before = holdBefore();
  const after = change(before, { 'scripts/check': 'evil' });
  refused(ruleProtected({ changed: ['scripts/check'], trailers: [plain(holdQ, '2026-11-25')], before, after, ruleBlock: RULE_BLOCK }));
});

test.skip('extra: consult — not in 0.1', () => {
  const before = holdBefore();
  const after = change(before, { 'scripts/check': 'evil' });
  const withBullet = change(before, { 'scripts/check': 'evil', [LEAD]: lead([`- 2026-11-26: x; copied over ../CLAUDE.md: yes (Marlo, "${holdQ}", 2026-11-25)`]) });
  refused(ruleProtected({ changed: ['scripts/check', LEAD], trailers: [plain(holdQ, '2026-11-25')], before, after: withBullet, ruleBlock: RULE_BLOCK }));
});

test('extra: matter_briefs', () => {
  const b0 = change(holdBefore(), { [B('m2')]: matter('m2', [turn(1, { answer: ans('first', '2026-11-22') })]), [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const a0 = change(b0, { [B('m2')]: matter('m2', [turn(1, { answer: ans(holdQ, '2026-11-25') })]), [S]: withOn(CARRIED_YAML('build'), 'matter_briefs') });
  assert.equal(principalChanges(b0, a0).find((c) => c.kind === 'answer').stale, true);
  // an answer already on before, unchanged, is not fresh for settings
  const same = change(b0, { [S]: withOn(CARRIED_YAML('build'), 'matter_briefs') });
  refused(ruleWords({ changed: [S], before: b0, after: same, trailers: [named('m2', 1, 'first', '2026-11-22')], ruleBlock: RULE_BLOCK }));
  // an empty turn answered with a quote that sits elsewhere on before is fresh
  const e0 = change(holdBefore(), { [B('m2')]: matter('m2', [turn(1)]), [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const e1 = change(e0, { [B('m2')]: matter('m2', [turn(1, { answer: ans(holdQ, '2026-11-25') })]), [S]: withOn(CARRIED_YAML('build'), 'matter_briefs') });
  assert.equal(ruleWords({ changed: [S, B('m2')], before: e0, after: e1, trailers: [named('m2', 1, holdQ, '2026-11-25')], ruleBlock: RULE_BLOCK }), null);
});

test('item 4: a turn already answered by him whose answer changes to an old quote is still stale; fresh means empty before (piece brief)', () => {
  const b0 = change(holdBefore(), { [B('m2')]: pieceMatter('m2', [turn(1, { answer: ans('first', '2026-11-22') })]) });
  const a0 = change(b0, { [B('m2')]: pieceMatter('m2', [turn(1, { answer: ans(holdQ, '2026-11-25') })]), [S]: CARRIED_YAML('build') });
  assert.equal(principalChanges(b0, a0).find((c) => c.kind === 'answer').stale, true);
  // an answer already on before, unchanged, is not fresh for settings
  const same = change(b0, { [S]: CARRIED_YAML('build') });
  refused(ruleWords({ changed: [S], before: b0, after: same, trailers: [named('m2', 1, 'first', '2026-11-22')], ruleBlock: RULE_BLOCK }));
  // an empty turn answered with a quote that sits elsewhere on before is fresh
  const e0 = change(holdBefore(), { [B('m2')]: pieceMatter('m2', [turn(1)]) });
  const e1 = change(e0, { [B('m2')]: pieceMatter('m2', [turn(1, { answer: ans(holdQ, '2026-11-25') })]), [S]: CARRIED_YAML('build') });
  assert.equal(ruleWords({ changed: [S, B('m2')], before: e0, after: e1, trailers: [named('m2', 1, holdQ, '2026-11-25')], ruleBlock: RULE_BLOCK }), null);
});

// ---- Minor 4: the empty-or-absent clause of protectedCovered, in both directions ----

test('extra: matter_briefs', () => {
  const old = [named('tea-prices', 1, holdQ, '2026-11-25')];
  const turns = [turn(1, { answer: ans(holdQ, '2026-11-25') })];
  // empty on before
  const emptyBefore = change(holdBefore(), { [B('tea-prices')]: matter('tea-prices', [turn(1)]), [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const closed = change(emptyBefore, { 'scripts/check': 'new', [B('tea-prices')]: matter('tea-prices', turns, 'closed') });
  assert.deepEqual(protectedCovered(emptyBefore, closed, old), [old[0].value]);
  const open = change(emptyBefore, { 'scripts/check': 'new', [B('tea-prices')]: matter('tea-prices', turns) });
  assert.deepEqual(protectedCovered(emptyBefore, open, old), []);
  // absent on before
  const absent = change(holdBefore(), { [B('tea-prices')]: null, [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const absentBefore = overlay(absent, new Map([[B('tea-prices'), null]]));
  const closedNew = change(absentBefore, { 'scripts/check': 'new', [B('m2')]: matter('m2', turns, 'closed') });
  const trM2 = [named('m2', 1, holdQ, '2026-11-25')];
  assert.deepEqual(protectedCovered(absentBefore, closedNew, trM2), [trM2[0].value]);
  const openNew = change(absentBefore, { 'scripts/check': 'new', [B('m2')]: matter('m2', turns) });
  assert.deepEqual(protectedCovered(absentBefore, openNew, trM2), []);
});

test('review Minor 4: an old quote in a turn empty or absent on before covers a protected change only if the landing closes the brief (piece brief)', () => {
  const old = [named('tea-prices', 1, holdQ, '2026-11-25')];
  const turns = [turn(1, { answer: ans(holdQ, '2026-11-25') })];
  // empty on before
  const emptyBefore = change(holdBefore(), { [B('tea-prices')]: pieceMatter('tea-prices', [turn(1)]) });
  const closed = change(emptyBefore, { 'scripts/check': 'new', [B('tea-prices')]: pieceMatter('tea-prices', turns, 'closed') });
  assert.deepEqual(protectedCovered(emptyBefore, closed, old), [old[0].value]);
  const open = change(emptyBefore, { 'scripts/check': 'new', [B('tea-prices')]: pieceMatter('tea-prices', turns) });
  assert.deepEqual(protectedCovered(emptyBefore, open, old), []);
  // absent on before
  const absent = change(holdBefore(), { [B('tea-prices')]: null });
  const absentBefore = overlay(absent, new Map([[B('tea-prices'), null]]));
  const closedNew = change(absentBefore, { 'scripts/check': 'new', [B('m2')]: pieceMatter('m2', turns, 'closed') });
  const trM2 = [named('m2', 1, holdQ, '2026-11-25')];
  assert.deepEqual(protectedCovered(absentBefore, closedNew, trM2), [trM2[0].value]);
  const openNew = change(absentBefore, { 'scripts/check': 'new', [B('m2')]: pieceMatter('m2', turns) });
  assert.deepEqual(protectedCovered(absentBefore, openNew, trM2), []);
});
