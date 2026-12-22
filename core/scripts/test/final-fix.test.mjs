import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { overlay, caseClashes } from '../lib/tree.mjs';
import { principalChanges, protectedCovered, messageTrailers } from '../lib/words.mjs';
import { ruleWords, ruleProtected, ruleOneWriter } from '../lib/gate.mjs';
import { checkRecords } from '../lib/checks.mjs';
import { readProject } from '../lib/project.mjs';
import { protectedEntries, isProtected } from '../lib/protected.mjs';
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
const matter = (name, turns) => brief(name, { kind: 'matter', feature: '', turns });
// The piece-brief twin of `matter`: the same call, making a piece brief of feature orders.
const pieceMatter = (name, turns) => brief(name, { kind: 'piece', feature: 'orders', turns });

// ---- C1: the principal's old quotes on `before`, reused as answers ----

const holdQ = 'agreed';
const holdBefore = () => change(base(), { [P]: topPage({ holds: [`Owners pay monthly (Marlo, "${holdQ}", 2026-11-25)`] }) });
const reuse = (before, extra = {}) => change(before, { [B('m2')]: matter('m2', [turn(1, { answer: ans(holdQ, '2026-11-25') })]), ...extra });
const reusePiece = (before, extra = {}) => change(before, { [B('m2')]: pieceMatter('m2', [turn(1, { answer: ans(holdQ, '2026-11-25') })]), ...extra });

// The project file text with the named extras switched on, for the extra twins below.
const withOn = (yaml, ...names) => `${yaml}extras:\n${names.map((n) => `  ${n}: on\n`).join('')}`;

// item 4: a quote already on before can still be a fresh answer, for a
// turn whose Answer was empty or absent on before, so P1, P4 and the two like them land.
test('extra: matter_briefs', () => {
  const before = change(holdBefore(), { [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const after = reuse(before, { [S]: withOn(CARRIED_YAML('build'), 'matter_briefs') });
  const answer = principalChanges(before, after).find((c) => c.kind === 'answer');
  assert.equal(answer.stale, undefined);
  assert.equal(ruleWords({ changed: [S, B('m2')], before, after, trailers: [named('m2', 1, holdQ, '2026-11-25')], ruleBlock: RULE_BLOCK }), null);
});

test('C1 P1 (item 4): a quote from a Holds source reused as a new answer, named by its trailer, covers a settings change (piece brief)', () => {
  const before = holdBefore();
  const after = reusePiece(before, { [S]: CARRIED_YAML('build') });
  const answer = principalChanges(before, after).find((c) => c.kind === 'answer');
  assert.equal(answer.stale, undefined);
  assert.equal(ruleWords({ changed: [S, B('m2')], before, after, trailers: [named('m2', 1, holdQ, '2026-11-25')], ruleBlock: RULE_BLOCK }), null);
});

test('extra: matter_briefs', () => {
  const before = change(base(), { [ST]: stream({ scope: ans('Scope ok', '2026-11-21') }), [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const after = change(before, {
    [B('tea-prices')]: matter('tea-prices', [turn(1, { answer: ans('Scope ok', '2026-11-21') })]),
    [S]: withOn(CARRIED_YAML('build'), 'matter_briefs'),
  });
  assert.equal(ruleWords({ changed: [S, B('tea-prices')], before, after, trailers: [named('tea-prices', 1, 'Scope ok', '2026-11-21')], ruleBlock: RULE_BLOCK }), null);
});

test('C1 P4 (item 4): an old scope_agreed quote reused as a new answer, named by its trailer, covers a settings change (piece brief)', () => {
  const before = change(base(), { [ST]: stream({ scope: ans('Scope ok', '2026-11-21') }) });
  const after = change(before, {
    [B('tea-prices')]: pieceMatter('tea-prices', [turn(1, { answer: ans('Scope ok', '2026-11-21') })]),
    [S]: CARRIED_YAML('build'),
  });
  assert.equal(ruleWords({ changed: [S, B('tea-prices')], before, after, trailers: [named('tea-prices', 1, 'Scope ok', '2026-11-21')], ruleBlock: RULE_BLOCK }), null);
});

test('extra: matter_briefs', () => {
  const before = change(base(), { [ST]: stream({ live: ans('go', '2026-11-21') }), [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const after = change(before, {
    [B('tea-prices')]: matter('tea-prices', [turn(1, { answer: ans('go', '2026-11-21') })]),
    [S]: withOn(CARRIED_YAML('build'), 'matter_briefs'),
  });
  assert.equal(ruleWords({ changed: [S, B('tea-prices')], before, after, trailers: [named('tea-prices', 1, 'go', '2026-11-21')], ruleBlock: RULE_BLOCK }), null);
});

test('C1 (item 4): an old Live quote reused as a new answer, named by its trailer, covers a settings change (piece brief)', () => {
  const before = change(base(), { [ST]: stream({ live: ans('go', '2026-11-21') }) });
  const after = change(before, {
    [B('tea-prices')]: pieceMatter('tea-prices', [turn(1, { answer: ans('go', '2026-11-21') })]),
    [S]: CARRIED_YAML('build'),
  });
  assert.equal(ruleWords({ changed: [S, B('tea-prices')], before, after, trailers: [named('tea-prices', 1, 'go', '2026-11-21')], ruleBlock: RULE_BLOCK }), null);
});

test('extra: matter_briefs', () => {
  const before = change(holdBefore(), { [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const after = reuse(before, { 'scripts/check': 'evil' });
  assert.deepEqual(protectedCovered(before, after, [named('m2', 1, holdQ, '2026-11-25')]), []);
  refused(ruleProtected({ changed: ['scripts/check', B('m2')], trailers: [named('m2', 1, holdQ, '2026-11-25')], before, after, ruleBlock: RULE_BLOCK }));
});

test('C1 P5: the same trailer does not pass rule 1 for scripts/check (piece brief)', () => {
  const before = holdBefore();
  const after = reusePiece(before, { 'scripts/check': 'evil' });
  assert.deepEqual(protectedCovered(before, after, [named('m2', 1, holdQ, '2026-11-25')]), []);
  refused(ruleProtected({ changed: ['scripts/check', B('m2')], trailers: [named('m2', 1, holdQ, '2026-11-25')], before, after, ruleBlock: RULE_BLOCK }));
});

test('extra: matter_briefs', () => {
  const before = change(holdBefore(), { [S]: withOn(CARRIED_YAML(), 'matter_briefs'), [B('m2')]: brief('m2', { kind: 'matter', feature: '', turns: [turn(1, { answer: '', protectedPaths: ['scripts/check'] })] }) });
  const after = change(before, { [B('m2')]: brief('m2', { kind: 'matter', feature: '', state: 'closed', turns: [turn(1, { answer: ans('fresh words', '2026-11-26'), protectedPaths: ['scripts/check'] })] }), 'scripts/check': 'new' });
  const tr = [named('m2', 1, 'fresh words', '2026-11-26')];
  assert.deepEqual(protectedCovered(before, after, tr), [tr[0].value]);
  assert.equal(ruleProtected({ changed: ['scripts/check', B('m2')], trailers: tr, before, after, ruleBlock: RULE_BLOCK }), null);
  assert.equal(ruleWords({ changed: [B('m2'), 'scripts/check'], before, after, trailers: tr, ruleBlock: RULE_BLOCK }), null);
});

test('C1: a fresh answer still covers rule 1 and rule 4 (control) (piece brief)', () => {
  const before = change(holdBefore(), { [B('m2')]: brief('m2', { kind: 'piece', feature: 'orders', turns: [turn(1, { answer: '', protectedPaths: ['scripts/check'] })] }) });
  const after = change(before, { [B('m2')]: brief('m2', { kind: 'piece', feature: 'orders', state: 'closed', turns: [turn(1, { answer: ans('fresh words', '2026-11-26'), protectedPaths: ['scripts/check'] })] }), 'scripts/check': 'new' });
  const tr = [named('m2', 1, 'fresh words', '2026-11-26')];
  assert.deepEqual(protectedCovered(before, after, tr), [tr[0].value]);
  assert.equal(ruleProtected({ changed: ['scripts/check', B('m2')], trailers: tr, before, after, ruleBlock: RULE_BLOCK }), null);
  assert.equal(ruleWords({ changed: [B('m2'), 'scripts/check'], before, after, trailers: tr, ruleBlock: RULE_BLOCK }), null);
});

const malformed = '- 2026-11-20: changed the page (Marlo, "go on", 2026-11-20) and more';
// The same bullet dated on the fixture's Asked day, for the two rows whose answer reuses its words.
const malformedOnAsked = '- 2026-11-21: changed the page (Marlo, "go on", 2026-11-21) and more';

test('extra: matter_briefs', () => {
  const before = change(base(), { [LEAD]: lead([malformedOnAsked]), [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const after = change(before, {
    [B('tea-prices')]: matter('tea-prices', [turn(1, { answer: ans('go on', '2026-11-21') })]),
    [S]: withOn(CARRIED_YAML('build'), 'matter_briefs'),
  });
  assert.equal(ruleWords({ changed: [S, B('tea-prices')], before, after, trailers: [named('tea-prices', 1, 'go on', '2026-11-21')], ruleBlock: RULE_BLOCK }), null);
  assert.equal(principalChanges(before, after).find((c) => c.kind === 'answer').stale, undefined);
});

test('C1 (item 4): a malformed old Rule page bullet does not make a new answer on an empty turn stale (piece brief)', () => {
  const before = change(base(), { [LEAD]: lead([malformedOnAsked]) });
  const after = change(before, {
    [B('tea-prices')]: pieceMatter('tea-prices', [turn(1, { answer: ans('go on', '2026-11-21') })]),
    [S]: CARRIED_YAML('build'),
  });
  assert.equal(ruleWords({ changed: [S, B('tea-prices')], before, after, trailers: [named('tea-prices', 1, 'go on', '2026-11-21')], ruleBlock: RULE_BLOCK }), null);
  assert.equal(principalChanges(before, after).find((c) => c.kind === 'answer').stale, undefined);
});

test.skip('extra: consult — not in 0.1', () => {
  const before = change(base(), { [LEAD]: lead([malformed]) });
  const bullet = '- 2026-11-26: tightened; copied over ../CLAUDE.md: yes (Marlo, "go on", 2026-11-20)';
  const after = change(before, { [LEAD]: lead([malformed, bullet]), 'CLAUDE.md': 'x' });
  assert.deepEqual(protectedCovered(before, after, [plain('go on', '2026-11-20')]), []);
  const fresh = '- 2026-11-26: tightened; copied over ../CLAUDE.md: yes (Marlo, "new words", 2026-11-26)';
  const ok = change(before, { [LEAD]: lead([malformed, fresh]), 'CLAUDE.md': 'x' });
  assert.equal(protectedCovered(before, ok, [plain('new words', '2026-11-26')]).length, 1);
});

test.skip('extra: consult — not in 0.1', () => {
  const before = holdBefore();
  const bullet = `- 2026-11-26: tightened; copied over ../CLAUDE.md: yes (Marlo, "${holdQ}", 2026-11-25)`;
  const after = change(before, { [LEAD]: lead([bullet]), 'CLAUDE.md': 'x' });
  assert.deepEqual(protectedCovered(before, after, [plain(holdQ, '2026-11-25')]), []);
});

// ---- C2 ----

test('extra: matter_briefs', () => {
  const b1 = change(base(), { [B('tea-prices')]: matter('tea-prices', [turn(1), turn(2)]), [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const a1 = change(b1, { [B('tea-prices')]: matter('tea-prices', [turn(1, { answer: ans('yes', '2026-11-26') }), turn(2, { answer: 'lead, 2026-11-26' })]) });
  assert.ok(principalChanges(b1, a1).some((c) => c.kind === 'void-or-lead' && c.where === 'tea-prices#T2'));
  refused(ruleWords({ changed: [B('tea-prices')], before: b1, after: a1, trailers: [named('tea-prices', 1, 'yes', '2026-11-26')], ruleBlock: RULE_BLOCK }));
});

test('C2 Q1: his turn answered lead is void-or-lead even when an earlier turn of his is freshly answered (piece brief)', () => {
  const b1 = change(base(), { [B('tea-prices')]: pieceMatter('tea-prices', [turn(1), turn(2)]) });
  const a1 = change(b1, { [B('tea-prices')]: pieceMatter('tea-prices', [turn(1, { answer: ans('yes', '2026-11-26') }), turn(2, { answer: 'lead, 2026-11-26' })]) });
  assert.ok(principalChanges(b1, a1).some((c) => c.kind === 'void-or-lead' && c.where === 'tea-prices#T2'));
  refused(ruleWords({ changed: [B('tea-prices')], before: b1, after: a1, trailers: [named('tea-prices', 1, 'yes', '2026-11-26')], ruleBlock: RULE_BLOCK }));
});

test('extra: matter_briefs', () => {
  const b1 = change(base(), { [B('tea-prices')]: matter('tea-prices', [turn(1), turn(2)]), [S]: withOn(CARRIED_YAML(), 'matter_briefs') });
  const a1 = change(b1, { [B('tea-prices')]: matter('tea-prices', [turn(1, { answer: ans('yes', '2026-11-26') }), turn(2, { answer: 'void, 2026-11-26' })]) });
  assert.equal(principalChanges(b1, a1).some((c) => c.kind === 'void-or-lead'), false);
});

test('C2: a void after an earlier fresh answer of his is still exempt (piece brief)', () => {
  const b1 = change(base(), { [B('tea-prices')]: pieceMatter('tea-prices', [turn(1), turn(2)]) });
  const a1 = change(b1, { [B('tea-prices')]: pieceMatter('tea-prices', [turn(1, { answer: ans('yes', '2026-11-26') }), turn(2, { answer: 'void, 2026-11-26' })]) });
  assert.equal(principalChanges(b1, a1).some((c) => c.kind === 'void-or-lead'), false);
});

// ---- I1: an agreed row's design doc cannot be swapped, and a cited doc keeps exactly one row ----

const DOC1 = 'docs/superpowers/specs/2026-11-20-order-form-design.md';
const DOC2 = 'docs/superpowers/specs/2026-11-27-order-form-design.md';
const docRow = (doc, status = 'agreed', piece = 'order-form') => `| ${piece} | ${status} | lead | | ${status === 'next' ? '' : 'lead, 2026-11-21, abcdef1'} | ${doc} | | |`;
const withDocs = (rows, docs = [DOC1]) => change(base(), {
  [ST]: stream({ scope: ans('ok', '2026-11-20'), rows }),
  ...Object.fromEntries(docs.map((d) => [d, 'design'])),
});

test('I1 Q2: a piece branch that re-points an agreed row to a new doc is refused', () => {
  const mainT = withDocs([docRow(DOC1)]);
  const branchT = change(mainT, { [ST]: stream({ scope: ans('ok', '2026-11-20'), rows: [docRow(DOC2)] }), [DOC2]: 'design two, never agreed' });
  for (const form of ['piece', 'design', 'prd']) {
    refused(ruleOneWriter({ form, stream: 'tea-stand', base: mainT, branch: branchT, before: mainT, after: mainT }));
  }
});

test('I1: pages form refuses a changed design doc cell on an agreed, landed, stopped or replaced row', () => {
  for (const status of ['agreed', 'landed', 'stopped', 'replaced']) {
    const before = withDocs([docRow(DOC1, status)]);
    const after = change(before, { [ST]: stream({ scope: ans('ok', '2026-11-20'), rows: [docRow(DOC2, status)] }), [DOC2]: 'two' });
    refused(ruleOneWriter({ form: 'pages', stream: 'tea-stand', base: before, branch: before, before, after }));
  }
});

test('I1: a pages landing that drops the row of a cited doc is refused; an untouched cell is not', () => {
  const before = withDocs([docRow(DOC1, 'next')]);
  const dropped = change(before, { [ST]: stream({ scope: ans('ok', '2026-11-20'), rows: [] }) });
  refused(ruleOneWriter({ form: 'pages', stream: 'tea-stand', base: before, branch: before, before, after: dropped }));
  const same = change(before, { [ST]: stream({ scope: ans('ok', '2026-11-20'), rows: [docRow(DOC1, 'next')] }) });
  assert.equal(ruleOneWriter({ form: 'pages', stream: 'tea-stand', base: before, branch: before, before, after: same }), null);
});

test('I1: a doc cited by two rows on the to-tree is refused', () => {
  const before = withDocs([docRow(DOC1, 'next')]);
  const after = change(before, { [ST]: stream({ scope: ans('ok', '2026-11-20'), rows: [docRow(DOC1, 'next'), docRow(DOC1, 'next', 'menu')] }) });
  refused(ruleOneWriter({ form: 'prd', stream: 'tea-stand', base: before, branch: after, before, after }));
});

// ---- I4: the principal's words only in their places; nothing between "## Features" and the first feature ----

// The shared base without the briefs of the extras that are off (go-live, matter).
const coreBase = () => change(base(), { [B('go-live-orders')]: null, [B('tea-prices')]: null });

test('I4 P3: a Marlo source in What it is of a stream PRD is a problem', () => {
  assert.deepEqual(checkRecords(coreBase()), []);
  const bad = change(coreBase(), { [ST]: stream().replace('A stand.', 'A stand. Owners may see prices (Marlo, "yes", 2026-11-26)') });
  assert.ok(checkRecords(bad).some((p) => p.startsWith(ST) && /Marlo/.test(p) && /line \d+/.test(p)), checkRecords(bad).join('|'));
});

test('extra: matter_briefs and go_live', () => {
  const on = change(base(), { [S]: withOn(CARRIED_YAML(), 'matter_briefs', 'go_live') });
  assert.deepEqual(checkRecords(on), []);
  const bad = change(on, { [ST]: stream().replace('A stand.', 'A stand. Owners may see prices (Marlo, "yes", 2026-11-26)') });
  assert.ok(checkRecords(bad).some((p) => p.startsWith(ST) && /Marlo/.test(p) && /line \d+/.test(p)), checkRecords(bad).join('|'));
});

test('I4: a Marlo value in the top page outside Holds is a problem; inside Holds it is not', () => {
  const plat = topPage({ holds: ['Owners pay monthly (Marlo, "agreed", 2026-11-25)'] });
  assert.deepEqual(checkRecords(change(coreBase(), { [P]: plat })), []);
  const bad = change(coreBase(), { [P]: plat.replace('A product.', 'A product (Marlo, "go", 2026-11-26)') });
  assert.ok(checkRecords(bad).some((p) => p.startsWith(P) && /Marlo/.test(p)), checkRecords(bad).join('|'));
  const bare = change(coreBase(), { [P]: plat.replace('Going live.', 'Marlo, "go", 2026-11-26') });
  assert.ok(checkRecords(bare).some((p) => p.startsWith(P)), checkRecords(bare).join('|'));
});

test('extra: matter_briefs and go_live', () => {
  const on = change(base(), { [S]: withOn(CARRIED_YAML(), 'matter_briefs', 'go_live') });
  const plat = topPage({ holds: ['Owners pay monthly (Marlo, "agreed", 2026-11-25)'] });
  assert.deepEqual(checkRecords(change(on, { [P]: plat })), []);
  const bad = change(on, { [P]: plat.replace('A product.', 'A product (Marlo, "go", 2026-11-26)') });
  assert.ok(checkRecords(bad).some((p) => p.startsWith(P) && /Marlo/.test(p)), checkRecords(bad).join('|'));
  const bare = change(on, { [P]: plat.replace('Going live.', 'Marlo, "go", 2026-11-26') });
  assert.ok(checkRecords(bare).some((p) => p.startsWith(P)), checkRecords(bare).join('|'));
});

test('I4: scope_agreed, Live and In force sources are allowed places', () => {
  const ok = change(coreBase(), { [ST]: stream({ scope: ans('start', '2026-11-20'), live: ans('go', '2026-11-26'), lines: ['Orders are in pence (Marlo, "pence", 2026-11-24)'] }) });
  assert.deepEqual(checkRecords(ok), []);
});

test('extra: matter_briefs and go_live', () => {
  const ok = change(base(), { [S]: withOn(CARRIED_YAML(), 'matter_briefs', 'go_live'), [ST]: stream({ scope: ans('start', '2026-11-20'), live: ans('go', '2026-11-26'), lines: ['Orders are in pence (Marlo, "pence", 2026-11-24)'] }) });
  assert.deepEqual(checkRecords(ok), []);
});

test('I4 P7: a Live line between ## Features and the first ### is a problem, and so is any other text there', () => {
  const live = change(base(), { [ST]: stream().replace('## Features\n', '## Features\nLive: Marlo, "go", 2026-11-26\n') });
  assert.ok(checkRecords(live).some((p) => p.startsWith(ST) && /Features/.test(p)), checkRecords(live).join('|'));
  const text = change(base(), { [ST]: stream().replace('## Features\n', '## Features\nSome loose note.\n') });
  assert.ok(checkRecords(text).some((p) => p.startsWith(ST) && /Features/.test(p)), checkRecords(text).join('|'));
});

// ---- M1: case folding ----

test('M1: guardedPath folds compatibility characters', () => {
  const prot = (p) => isProtected(p, protectedEntries(readProject(CARRIED_YAML()).value));
  assert.equal(prot('ſcripts/check'), true);
  assert.equal(prot('scripts/ſtatus'), true);
  assert.equal(prot('docs/other.md'), false);
});

test('M1: caseClashes sees a compatibility-character spelling of an existing path', () => {
  const t1 = tree({ 'scripts/check': 'a', 'ſcripts/check': 'b' });
  assert.deepEqual(caseClashes(t1), ['scripts/check ſcripts/check'].sort());
  assert.deepEqual(caseClashes(tree({ 'scripts/check': 'a', 'scripts/other': 'b' })), []);
});

// ---- M2: a repository holding TMPDIR cannot bring its trailer config in ----

test('M2: messageTrailers ignores the trailer config of a repository that holds TMPDIR', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'm2-repo-'));
  const saved = process.env.TMPDIR;
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    // With this separator list a ":" line is no trailer to that repository's git.
    execFileSync('git', ['config', 'trailer.separators', '='], { cwd: repo });
    process.env.TMPDIR = repo;
    assert.deepEqual(messageTrailers('Subject\n\nPrincipal-words: "x" (2026-11-20)\nUnfreeze: a.md, why\n'), [
      { key: 'Principal-words', value: '"x" (2026-11-20)' },
      { key: 'Unfreeze', value: 'a.md, why' },
    ]);
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
