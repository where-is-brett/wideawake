import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { readBrief, readStream } from '../lib/records.mjs';
import {
  mainRefusal, ruleProtected, ruleAhead, ruleTrail, ruleWords, ruleOneWriter, ruleSound, ruleOutside,
} from '../lib/gate.mjs';
import { CTX, FIXTURE_YAML } from './fixture.mjs';
import { CARRIED_YAML, RULE_BLOCK } from './words-fixture.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const HEADER = '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |';
const SEP = '|---|---|---|---|---|---|---|---|';
const row = (piece, status = 'next', decides = 'lead', agreed = '') => `| ${piece} | ${status} | ${decides} | | ${agreed} | | | |`;

const stream = ({ scope = 'Marlo, "start the tea stand", 2026-11-20', rows = [row('order-form')] } = {}) => `---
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
Live:

${HEADER}
${SEP}
${rows.join('\n')}
`;

const turn = (n, { needs = 'Marlo', answer = '', q = `Question ${n}?`, protectedPaths } = {}) => `### T${n}: ${q}
- Needs: ${needs}
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: 2026-11-21
${protectedPaths === undefined ? '' : `- Protected: ${protectedPaths.join('; ')}\n`}- Answer: ${answer}
`;

const brief = (name, { state = 'open', turns = [turn(1)], feature = 'orders' } = {}) => `---
brief: ${name}
kind: piece
stream: tea-stand
feature: ${feature}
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

const topPage = () => `# Top page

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
const ans = (q, d = '2026-11-22') => `Marlo, "${q}", ${d}`;
const t = (key, value) => ({ key, value });

const base = () => tree({
  [P]: topPage(),
  'wideawake.yaml': CARRIED_YAML(),
  [ST]: stream(),
  [B('order-form')]: brief('order-form', { turns: [turn(1, { needs: 'lead', answer: 'lead, 2026-11-22' })] }),
});

const refused = (r) => {
  assert.equal(typeof r, 'string');
  assert.match(r, /^refused: /);
  assert.ok(!r.includes('\n'));
};

// ---- rule 1 ----

test('rule 1: a changed protected path without Marlo words is refused, and passes with a covering trailer', () => {
  const before = change(base(), { [B('order-form')]: brief('order-form', { turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['scripts/new'] })] }) });
  const after = change(before, { 'scripts/new': 'x' });
  refused(ruleProtected({ changed: ['scripts/new'], trailers: [], before, after, ruleBlock: RULE_BLOCK }));
  assert.equal(ruleProtected({ changed: ['docs/product/prd.md'], trailers: [], before, after: change(before, { 'docs/product/prd.md': 'y' }), ruleBlock: RULE_BLOCK }), null);
  const after2 = change(before, { [B('order-form')]: brief('order-form', { state: 'closed', turns: [turn(1, { answer: ans('yes'), protectedPaths: ['scripts/new'] })] }), 'scripts/new': 'x' });
  assert.equal(ruleProtected({ changed: ['scripts/new'], trailers: [t('Principal-words', 'order-form#T1: "yes" (2026-11-22)')], before, after: after2, ruleBlock: RULE_BLOCK }), null);
  refused(ruleProtected({ changed: ['scripts/new'], trailers: [t('Principal-words', '"yes" (2026-11-22)')], before, after: after2, ruleBlock: RULE_BLOCK }));
  refused(ruleProtected({ changed: ['scripts/new'], trailers: [t('Other', 'x')], before, after: after2, ruleBlock: RULE_BLOCK }));
});

test('a mode change of scripts/check is protected', () => {
  const before = base();
  refused(ruleProtected({ changed: ['scripts/check'], trailers: [], before, after: before, ruleBlock: RULE_BLOCK }));
});

test('rule 1: a case variant of a protected path is protected', () => {
  const before = base();
  refused(ruleProtected({ changed: ['Claude.md'], trailers: [], before, after: before, ruleBlock: RULE_BLOCK }));
  refused(ruleProtected({ changed: ['.CLAUDE/settings.json'], trailers: [], before, after: before, ruleBlock: RULE_BLOCK }));
});

test('rule 1: a plain trailer matching a new Rule page changes bullet covers it', () => {
  const before = change(base(), { 'docs/product/lead.md': '# Lead\n\n## Rule page changes\n' });
  const after = change(before, { 'docs/product/lead.md': '# Lead\n\n## Rule page changes\n- 2026-11-26: x; copied over ../CLAUDE.md: n/a (Marlo, "tighten it", 2026-11-26)\n', 'CLAUDE.md': 'x' });
  refused(ruleProtected({ changed: ['CLAUDE.md'], trailers: [], before, after, ruleBlock: RULE_BLOCK }));
});

test.skip('extra: consult — not in 0.1', () => {
  const before = change(base(), { 'docs/product/lead.md': '# Lead\n\n## Rule page changes\n' });
  const after = change(before, { 'docs/product/lead.md': '# Lead\n\n## Rule page changes\n- 2026-11-26: x; copied over ../CLAUDE.md: n/a (Marlo, "tighten it", 2026-11-26)\n', 'CLAUDE.md': 'x' });
  assert.equal(ruleProtected({ changed: ['CLAUDE.md'], trailers: [t('Principal-words', '"tighten it" (2026-11-26)')], before, after, ruleBlock: RULE_BLOCK }), null);
});

// ---- rule 2 ----

const rowOf = (over = {}) => ({ piece: 'order-form', status: 'agreed', decides: 'lead', ...over });
const briefOf = (turns = []) => readBrief(brief('order-form', { turns }), B('order-form'), CTX).value;
const streamOf = (opts) => readStream(stream(opts), ST, CTX).value;
const ahead = (over = {}) => ({
  form: 'piece', piece: 'order-form', row: rowOf(), brief: briefOf([turn(1, { needs: 'lead' })]), stream: streamOf(),
  branchTipSubject: 'Rulings: order-form', designOnMain: true, ctx: CTX, ...over,
});

test('rule 2: the sound case passes in both forms', () => {
  assert.equal(ruleAhead(ahead()), null);
  assert.equal(ruleAhead(ahead({ form: 'design', row: rowOf({ status: 'next' }), designOnMain: false, branchTipSubject: 'anything' })), null);
  assert.equal(ruleAhead(ahead({ form: 'prd' })), null);
  assert.equal(ruleAhead(ahead({ form: 'pages' })), null);
});

test('rule 2 refuses a piece whose stream has empty scope_agreed, a Decides Marlo design with no turn answered by Marlo, a piece whose branch tip is not Rulings: <piece>', () => {
  refused(ruleAhead(ahead({ stream: streamOf({ scope: '' }) })));
  refused(ruleAhead(ahead({ form: 'design', stream: streamOf({ scope: '' }) })));
  const deciding = { form: 'design', row: rowOf({ status: 'next', decides: 'Marlo' }) };
  refused(ruleAhead(ahead({ ...deciding, brief: briefOf([turn(1, { needs: 'lead' })]) })));
  refused(ruleAhead(ahead({ ...deciding, brief: briefOf([turn(1, { needs: 'Marlo', answer: 'lead, 2026-11-22' })]) })));
  assert.equal(ruleAhead(ahead({ ...deciding, brief: briefOf([turn(1, { needs: 'Marlo', answer: ans('yes') })]) })), null);
  refused(ruleAhead(ahead({ branchTipSubject: 'Rulings: other' })));
  refused(ruleAhead(ahead({ branchTipSubject: 'Rulings: order-form ' })));
  refused(ruleAhead(ahead({ branchTipSubject: null })));
  refused(ruleAhead(ahead({ designOnMain: false })));
  refused(ruleAhead(ahead({ row: rowOf({ status: 'next' }) })));
});

test('rule 2 refuses land piece for an agreed row whose brief has a turn waiting on Marlo', () => {
  const waiting = briefOf([turn(1, { needs: 'lead' }), turn(2, { needs: 'Marlo' })]);
  refused(ruleAhead(ahead({ brief: waiting })));
  refused(ruleAhead(ahead({ form: 'design', row: rowOf({ status: 'next' }), brief: waiting })));
  assert.equal(ruleAhead(ahead({ brief: briefOf([turn(1, { needs: 'Marlo', answer: 'void, 2026-11-22' })]) })), null);
  refused(ruleAhead(ahead({ brief: null })));
});

test('rule 2: a lead answer on a turn that needs Marlo is still waiting, for piece and design', () => {
  const led = briefOf([turn(1, { needs: 'lead' }), turn(2, { needs: 'Marlo', answer: 'lead, 2026-11-22' })]);
  refused(ruleAhead(ahead({ brief: led })));
  refused(ruleAhead(ahead({ form: 'design', row: rowOf({ status: 'next' }), brief: led })));
  const done = briefOf([turn(1, { needs: 'lead' }), turn(2, { needs: 'Marlo', answer: ans('yes') })]);
  assert.equal(ruleAhead(ahead({ brief: done })), null);
});

test('rule 2 refuses a blank or whitespace Status, and a PRD or row that does not parse, closed', () => {
  refused(ruleAhead(ahead({ row: rowOf({ status: '' }) })));
  refused(ruleAhead(ahead({ row: rowOf({ status: '  ' }) })));
  refused(ruleAhead(ahead({ form: 'design', row: rowOf({ status: ' ' }) })));
  refused(ruleAhead(ahead({ row: null })));
  refused(ruleAhead(ahead({ form: 'design', row: null })));
  refused(ruleAhead(ahead({ stream: null })));
  refused(ruleAhead(ahead({ row: rowOf({ status: 'bogus' }) })));
  refused(ruleAhead(ahead({ row: rowOf({ decides: '' }), form: 'design' })));
});

// ---- rule 3 ----

const SPEC = 'docs/superpowers/specs/2026-11-26-x.md';
const withTrail = () => change(base(), {
  [SPEC]: 'spec\n',
  [B('closed-one')]: brief('closed-one', { state: 'closed' }),
  'docs/product/features/tea/spec.md': 'old\n',
  'docs/product/history/h.md': 'h\n',
  'docs/product/features.md': 'index\n',
});

test('rule 3: a file under specs changed or gone is refused', () => {
  const before = withTrail();
  assert.equal(ruleTrail({ before, after: before, trailers: [] }), null);
  refused(ruleTrail({ before, after: change(before, { [SPEC]: 'new\n' }), trailers: [] }));
  refused(ruleTrail({ before, after: change(before, { [SPEC]: null }), trailers: [] }));
  assert.equal(ruleTrail({ before, after: change(before, { 'docs/superpowers/specs/new.md': 'n\n' }), trailers: [] }), null);
});

test('re-opening a closed brief is a change to a closed brief', () => {
  const before = withTrail();
  refused(ruleTrail({ before, after: change(before, { [B('closed-one')]: brief('closed-one', { state: 'open' }) }), trailers: [] }));
  refused(ruleTrail({ before, after: change(before, { [B('closed-one')]: null }), trailers: [] }));
});

test('deleting an open brief is refused', () => {
  const before = withTrail();
  refused(ruleTrail({ before, after: change(before, { [B('order-form')]: null }), trailers: [] }));
});

test('an open brief may take an answer, a new turn and be closed; nothing else of a turn changes', () => {
  const before = change(withTrail(), { [B('order-form')]: brief('order-form', { turns: [turn(1), turn(2, { needs: 'lead' })] }) });
  const okAfter = change(before, { [B('order-form')]: brief('order-form', { state: 'closed', turns: [turn(1, { answer: ans('yes') }), turn(2, { needs: 'lead' }), turn(3)] }) });
  assert.equal(ruleTrail({ before, after: okAfter, trailers: [] }), null);
  const edited = change(before, { [B('order-form')]: brief('order-form', { turns: [turn(1, { q: 'Another question?' }), turn(2, { needs: 'lead' })] }) });
  refused(ruleTrail({ before, after: edited, trailers: [] }));
  const dropped = change(before, { [B('order-form')]: brief('order-form', { turns: [turn(1)] }) });
  refused(ruleTrail({ before, after: dropped, trailers: [] }));
});

test('renumbering T2 to T3 in an open brief is a removed turn', () => {
  const before = change(withTrail(), { [B('order-form')]: brief('order-form', { turns: [turn(1), turn(2)] }) });
  const after = change(before, { [B('order-form')]: brief('order-form', { turns: [turn(1), turn(3, { q: 'Question 2?' })] }) });
  refused(ruleTrail({ before, after, trailers: [] }));
});

test('an open brief whose kind, stream, feature or piece changes is refused', () => {
  const before = withTrail();
  const text = before.read(B('order-form'));
  refused(ruleTrail({ before, after: change(before, { [B('order-form')]: text.replace('feature: orders', 'feature: other') }), trailers: [] }));
  refused(ruleTrail({ before, after: change(before, { [B('order-form')]: text.replace('kind: piece', 'kind: matter') }), trailers: [] }));
  refused(ruleTrail({ before, after: change(before, { [B('order-form')]: text.replace('stream: tea-stand', 'stream: other') }), trailers: [] }));
  refused(ruleTrail({ before, after: change(before, { [B('order-form')]: text.replace('piece: order-form', 'piece: other') }), trailers: [] }));
});

test('docs/product/features.md is not under docs/product/features/', () => {
  const before = withTrail();
  assert.equal(ruleTrail({ before, after: change(before, { 'docs/product/features.md': 'new\n' }), trailers: [] }), null);
  refused(ruleTrail({ before, after: change(before, { 'docs/product/features/tea/spec.md': 'new\n' }), trailers: [] }));
  refused(ruleTrail({ before, after: change(before, { 'docs/product/history/h.md': null }), trailers: [] }));
});

test('an Unfreeze for another path does not count', () => {
  const before = withTrail();
  const after = change(before, { 'docs/product/features/tea/spec.md': 'new\n' });
  refused(ruleTrail({ before, after, trailers: [t('Unfreeze', 'docs/product/features/tea/other.md, why')] }));
  refused(ruleTrail({ before, after, trailers: [t('Unfreeze', 'docs/product/features/, why')] }));
  refused(ruleTrail({ before, after, trailers: [t('Unfreeze', 'docs/product/features/tea/spec.md')] }));
  assert.equal(ruleTrail({ before, after, trailers: [t('Unfreeze', 'docs/product/features/tea/spec.md, fix a typo')] }), null);
  assert.equal(ruleTrail({ before, after, trailers: [t('Unfreeze', 'Docs/Product/Features/Tea/Spec.md, fix a typo')] }), null);
});

test('Scripts/Check beside scripts/check is a clash', () => {
  const before = withTrail();
  refused(ruleTrail({ before, after: change(before, { 'scripts/check': 'a', 'Scripts/Check': 'b' }), trailers: [] }));
  assert.equal(ruleTrail({ before, after: change(before, { 'scripts/check': 'a' }), trailers: [] }), null);
});

// ---- rule 4 ----

test('rule 4: Marlo changes need a covering trailer, and a trailer that covers nothing is refused', () => {
  const before = base();
  const after = change(before, { [B('order-form')]: brief('order-form', { turns: [turn(1, { needs: 'Marlo', answer: ans('yes') })] }) });
  const good = [t('Principal-words', 'order-form#T1: "yes" (2026-11-22)')];
  assert.equal(ruleWords({ changed: [B('order-form')], before, after, trailers: good, ruleBlock: RULE_BLOCK }), null);
  const r = ruleWords({ changed: [B('order-form')], before, after, trailers: [], ruleBlock: RULE_BLOCK });
  refused(r);
  assert.match(r, /order-form#T1/);
  refused(ruleWords({ changed: [], before, after: before, trailers: good, ruleBlock: RULE_BLOCK }));
  refused(ruleWords({ changed: [], before, after: before, trailers: [t('Principal-words', '"x" (2026-11-22)')], ruleBlock: RULE_BLOCK }));
  assert.equal(ruleWords({ changed: [], before, after: before, trailers: [], ruleBlock: RULE_BLOCK }), null);
});

test('rule 4: a trailer rule 1 used is a use', () => {
  const before = change(base(), { [B('order-form')]: brief('order-form', { turns: [turn(1)] }) });
  const after = change(before, { [B('order-form')]: brief('order-form', { turns: [turn(1, { answer: ans('yes') })] }), 'scripts/new': 'x' });
  const trailers = [t('Principal-words', 'order-form#T1: "yes" (2026-11-22)')];
  assert.equal(ruleWords({ changed: ['scripts/new', B('order-form')], before, after, trailers, ruleBlock: RULE_BLOCK }), null);
});

// ---- rule 5 ----

const prd = (rows) => change(base(), { [ST]: stream({ rows }) });

test('rule 5: a branch may change only its own PRD under docs/product', () => {
  const b = base();
  const own = change(b, { [ST]: stream({ rows: [row('order-form'), row('menu')] }) });
  for (const form of ['prd', 'design', 'piece']) {
    assert.equal(ruleOneWriter({ form, stream: 'tea-stand', base: b, branch: own, before: b, after: b }), null, form);
    refused(ruleOneWriter({ form, stream: 'tea-stand', base: b, branch: change(own, { 'docs/product/architecture.md': 'x' }), before: b, after: b }));
    refused(ruleOneWriter({ form, stream: 'tea-stand', base: b, branch: change(own, { 'docs/product/streams/other.md': 'x' }), before: b, after: b }));
    refused(ruleOneWriter({ form, stream: 'tea-stand', base: b, branch: change(own, { 'Docs/Product/Notes.md': 'x' }), before: b, after: b }));
    assert.equal(ruleOneWriter({ form, stream: 'tea-stand', base: b, branch: change(own, { 'apps/x/src/a.ts': 'x' }), before: b, after: b }), null);
  }
  const wide = change(own, { 'docs/product/architecture.md': 'x' });
  assert.equal(ruleOneWriter({ form: 'pages', stream: 'tea-stand', base: b, branch: wide, before: b, after: b }), null);
});

test('a piece branch writing its row agreed is refused', () => {
  const b = base();
  for (const status of ['agreed', 'landed']) {
    refused(ruleOneWriter({ form: 'piece', stream: 'tea-stand', base: b, branch: prd([row('order-form', status)]), before: b, after: b }));
  }
  refused(ruleOneWriter({ form: 'prd', stream: 'tea-stand', base: b, branch: prd([row('order-form'), row('menu', 'agreed')]), before: b, after: b }));
  assert.equal(ruleOneWriter({ form: 'piece', stream: 'tea-stand', base: b, branch: prd([row('order-form', 'stopped')]), before: b, after: b }), null);
});

test('a row already agreed on base may stay agreed; its Agreed cell may not change', () => {
  const agreed = 'lead, 2026-11-22, abc1234';
  const b = prd([row('order-form', 'agreed', 'lead', agreed)]);
  assert.equal(ruleOneWriter({ form: 'piece', stream: 'tea-stand', base: b, branch: prd([row('order-form', 'agreed', 'lead', agreed)]), before: b, after: b }), null);
  refused(ruleOneWriter({ form: 'piece', stream: 'tea-stand', base: b, branch: prd([row('order-form', 'agreed', 'lead', 'lead, 2026-11-23, abc1234')]), before: b, after: b }));
  refused(ruleOneWriter({ form: 'piece', stream: 'tea-stand', base: b, branch: prd([row('order-form', 'agreed', 'lead', '')]), before: b, after: b }));
  refused(ruleOneWriter({ form: 'piece', stream: 'tea-stand', base: prd([row('order-form')]), branch: prd([row('order-form', 'next', 'lead', agreed)]), before: b, after: b }));
});

test('a piece branch deleting a landed row is refused', () => {
  for (const status of ['agreed', 'landed', 'stopped', 'replaced']) {
    const b = prd([row('order-form', 'next'), row('menu', status, 'lead', 'lead, 2026-11-22, abc1234')]);
    refused(ruleOneWriter({ form: 'piece', stream: 'tea-stand', base: b, branch: prd([row('order-form', 'next')]), before: b, after: b }));
  }
  const b = prd([row('order-form', 'next'), row('menu', 'next')]);
  assert.equal(ruleOneWriter({ form: 'piece', stream: 'tea-stand', base: b, branch: prd([row('order-form', 'next')]), before: b, after: b }), null);
});

test("land pages changing a row's Agreed cell is refused", () => {
  const before = prd([row('order-form', 'agreed', 'lead', 'lead, 2026-11-22, abc1234')]);
  const after = prd([row('order-form', 'agreed', 'lead', 'lead, 2026-11-23, abc1234')]);
  refused(ruleOneWriter({ form: 'pages', stream: null, base: before, branch: before, before, after }));
  refused(ruleOneWriter({ form: 'pages', stream: null, base: before, branch: before, before, after: prd([row('order-form', 'landed', 'lead', 'lead, 2026-11-22, abc1234')]) }));
  refused(ruleOneWriter({ form: 'pages', stream: null, base: before, branch: before, before, after: prd([]) }));
  assert.equal(ruleOneWriter({ form: 'pages', stream: null, base: before, branch: before, before, after: before }), null);
});

// ---- rule 6 ----

test('rule 6: sound records pass, a broken tree is refused with the first problem and a count', () => {
  assert.equal(ruleSound({ after: base() }), null);
  const bad = change(base(), { [P]: null });
  const r = ruleSound({ after: bad });
  refused(r);
  assert.match(r, /platform\.md/);
  assert.match(r, /\(and \d+ more\)$/);
});

// ---- rules 5 and 3: more cases ----

test('rule 5: a kept row may only move agreed to stopped or replaced, landed to replaced', () => {
  const agreed = 'lead, 2026-11-22, abc1234';
  const moves = [
    ['landed', 'next', false], ['agreed', 'next', false], ['landed', 'stopped', false], ['stopped', 'next', false],
    ['replaced', 'stopped', false], ['stopped', 'replaced', false], ['landed', 'agreed', false],
    ['agreed', 'stopped', true], ['agreed', 'replaced', true], ['landed', 'replaced', true],
  ];
  for (const [from, to, ok] of moves) {
    const b = prd([row('order-form', from, 'lead', agreed)]);
    const branch = prd([row('order-form', to, 'lead', agreed)]);
    for (const form of ['prd', 'design', 'piece']) {
      const r = ruleOneWriter({ form, stream: 'tea-stand', base: b, branch, before: b, after: b });
      if (ok) assert.equal(r, null, `${from} to ${to} (${form})`);
      else {
        refused(r);
        assert.match(r, /order-form/);
        assert.match(r, new RegExp(`${from}.*${to}`));
      }
    }
    const rp = ruleOneWriter({ form: 'pages', stream: null, base: b, branch: b, before: b, after: branch });
    if (ok) assert.equal(rp, null, `${from} to ${to} (pages)`);
    else refused(rp);
  }
});

test('rule 3: a byte edit to a non-UTF-8 spec, features or history file is refused', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { git, refTree } = await import('../lib/tree.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-bytes-'));
  try {
    git(root, 'init', '-q');
    git(root, 'config', 'user.name', 'Test Person');
    git(root, 'config', 'user.email', 'test@example.invalid');
    git(root, 'config', 'core.hooksPath', path.join(root, '.git', 'hooks'));
    const files = ['docs/superpowers/specs/s.md', 'docs/product/features/tea/spec.md', 'docs/product/history/h.md'];
    for (const f of files) fs.mkdirSync(path.join(root, path.dirname(f)), { recursive: true });
    const write = (bytes, only = files) => { for (const f of only) fs.writeFileSync(path.join(root, f), Buffer.from(bytes)); };
    write([0x61, 0xff]);
    fs.writeFileSync(path.join(root, 'wideawake.yaml'), CARRIED_YAML());
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'one');
    const before = refTree(root, 'HEAD');
    assert.equal(ruleTrail({ before, after: before, trailers: [] }), null);
    for (const f of files) {
      write([0x61, 0xff]);
      write([0x61, 0xfe], [f]);
      git(root, 'add', '.');
      git(root, 'commit', '-q', '-m', `edit ${f}`);
      const after = refTree(root, 'HEAD');
      assert.equal(before.read(f), after.read(f));
      refused(ruleTrail({ before, after, trailers: [] }));
      git(root, 'reset', '-q', '--hard', 'HEAD~1');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---- main's project file, protected and outside paths, the refusal lines ----

test('every rule that reads main refuses when main has no project file', () => {
  const before = change(base(), { [S]: null });
  const after = base();
  const lines = [
    ruleProtected({ changed: ['scripts/new'], trailers: [], before, after, ruleBlock: RULE_BLOCK }),
    ruleTrail({ before, after, trailers: [] }),
    ruleWords({ changed: [], before, after, trailers: [], ruleBlock: RULE_BLOCK }),
    ruleOneWriter({ form: 'piece', stream: 'tea-stand', base: before, branch: after, before, after }),
    ruleOutside({ form: 'piece', changed: [], before, after }),
  ];
  for (const r of lines) {
    refused(r);
    assert.match(r, /wideawake\.yaml/);
  }
});

test('mainRefusal: null on a sound main, one line naming wideawake.yaml when missing or broken', () => {
  assert.equal(mainRefusal(base()), null);
  for (const before of [change(base(), { [S]: null }), change(base(), { [S]: 'not: [yaml' })]) {
    const r = mainRefusal(before);
    refused(r);
    assert.match(r, /wideawake\.yaml/);
  }
});

test('ruleProtected: an entry the branch drops still protects its path', () => {
  const before = change(base(), { [S]: CARRIED_YAML().replace('protected: [scripts/, CLAUDE.md]', 'protected: [rules/]') });
  const after = change(before, { [S]: CARRIED_YAML().replace('protected: [scripts/, CLAUDE.md]\n', ''), 'rules/a.txt': 'x' });
  const r = ruleProtected({ changed: ['rules/a.txt'], trailers: [], before, after, ruleBlock: RULE_BLOCK });
  refused(r);
  // the refusal names the path that sorts first, and counts the other: both are protected
  const [first] = ['rules/a.txt', S].sort();
  assert.ok(r.startsWith(`refused: ${first} and 1 more is protected `), r);
});

test('ruleProtected: inside the rule page block needs the words, outside it does not', () => {
  const page = (intro, rule) => `${intro}\n\n<!-- wideawake:start -->\n${rule}\n<!-- wideawake:end -->\n`;
  const before = tree({ [S]: FIXTURE_YAML, 'CLAUDE.md': page('# Intro', 'Rule one.') });
  const intro = change(before, { 'CLAUDE.md': page('# A longer intro', 'Rule one.') });
  assert.equal(ruleProtected({ changed: ['CLAUDE.md'], trailers: [], before, after: intro, ruleBlock: RULE_BLOCK }), null);
  const inside = change(before, { 'CLAUDE.md': page('# Intro', 'Rule two.') });
  const r = ruleProtected({ changed: ['CLAUDE.md'], trailers: [], before, after: inside, ruleBlock: RULE_BLOCK });
  refused(r);
  assert.match(r, /CLAUDE\.md/);
  assert.match(r, /Principal-words/);
});

test('ruleOutside: a gated form refuses an outside path, land outside refuses any other', () => {
  const before = change(base(), { [S]: CARRIED_YAML().replace('protected: [scripts/, CLAUDE.md]', 'protected: [scripts/, CLAUDE.md]\noutside: [poc/]') });
  const after = change(before, { 'poc/a.js': 'x' });
  const r = ruleOutside({ form: 'piece', changed: ['poc/a.js'], before, after });
  refused(r);
  assert.match(r, /poc\/a\.js/);
  assert.equal(ruleOutside({ form: 'outside', changed: ['poc/a.js'], before, after }), null);
  const both = change(before, { 'poc/a.js': 'x', 'src/b.js': 'y' });
  const mixed = ruleOutside({ form: 'outside', changed: ['poc/a.js', 'src/b.js'], before, after: both });
  refused(mixed);
  assert.match(mixed, /src\/b\.js/);
});

const withOutside = (entry) => change(base(), { [S]: CARRIED_YAML().replace('protected: [scripts/, CLAUDE.md]', `protected: [scripts/, CLAUDE.md]\noutside: [${entry}]`) });

test('ruleOutside: a glob outside entry counts as its folder for a gated form, and admits nothing to land outside', () => {
  const before = withOutside("'poc/*'");
  const after = change(before, { 'poc/a.js': 'x' });
  const r = ruleOutside({ form: 'piece', changed: ['poc/a.js'], before, after });
  refused(r);
  assert.match(r, /poc\/a\.js/);
  const o = ruleOutside({ form: 'outside', changed: ['poc/a.js'], before, after });
  refused(o);
  assert.match(o, /poc\/a\.js/);
});

test('ruleOutside: a case variant of an outside path is outside, and so is one the branch deletes', () => {
  const before = change(withOutside('poc/'), { 'poc/old.js': 'x' });
  const r = ruleOutside({ form: 'piece', changed: ['POC/a.js'], before, after: change(before, { 'POC/a.js': 'x' }) });
  refused(r);
  assert.match(r, /POC\/a\.js/);
  const gone = ruleOutside({ form: 'piece', changed: [], before, after: change(before, { 'poc/old.js': null }) });
  refused(gone);
  assert.match(gone, /poc\/old\.js/);
});

test('a refusal is one line even when a path holds a newline', () => {
  const before = base();
  const p = 'scripts/a\nrefused: x';
  const r = ruleProtected({ changed: [p], trailers: [], before, after: before, ruleBlock: RULE_BLOCK });
  refused(r);
  const o = ruleOutside({ form: 'outside', changed: [p], before, after: before });
  refused(o);
});

test('ruleAhead names the principal from ctx', () => {
  const r = ruleAhead(ahead({ row: rowOf({ decides: 'Nell' }) }));
  refused(r);
  assert.match(r, /is not Marlo or lead/);
});

// ---- features, outside spellings, refusal lines and closed briefs ----

test('final F1: ruleWords refuses a feature rename that drops its Live value', () => {
  const receipts = (heading, live) => `
### ${heading}
Why: Receipts at the till.
State: Started, 2026-11-24
Live: ${live}

${HEADER}
${SEP}
| receipts-print | landed | lead | | lead, 2026-11-20, abcdef1 | | | |
`;
  const before = change(base(), { [ST]: stream() + receipts('Receipts', ans('Go live')) });
  const after = change(before, { [ST]: stream() + receipts('Receipts and refunds', '') });
  const r = ruleWords({ changed: [ST], before, after, trailers: [], ruleBlock: RULE_BLOCK });
  refused(r);
  assert.match(r, /live change/);
});

test('final F3: land outside refuses a records or protected path named by outside in another spelling', () => {
  const docs = withOutside('Docs/Product/');
  const r = ruleOutside({ form: 'outside', changed: [P], before: docs, after: change(docs, { [P]: 'x' }) });
  refused(r);
  assert.match(r, /kept by the method/);
  const scripts = withOutside('Scripts/');
  const s = ruleOutside({ form: 'outside', changed: ['scripts/land'], before: scripts, after: change(scripts, { 'scripts/land': 'x' }) });
  refused(s);
  assert.match(s, /scripts\/land/);
  assert.match(s, /kept by the method/);
});

test('final F4: ruleAhead without a records context refuses in one line naming the project file', () => {
  const r = ruleAhead(ahead({ ctx: null }));
  refused(r);
  assert.match(r, /wideawake\.yaml/);
});

test('final F5: a refusal carries no control or line-separator character', () => {
  const before = base();
  const p = 'src/a\u0085b\u001b[2Kc.js'.replace('c.js', `${String.fromCharCode(0x2028)}c${String.fromCharCode(0x2029)}d.js`);
  const r = ruleOutside({ form: 'outside', changed: [p], before, after: before });
  refused(r);
  assert.doesNotMatch(r, /[\p{Cc}\u0085]/u);
  for (const ch of [0x2028, 0x2029]) assert.ok(!r.includes(String.fromCharCode(ch)));
});

test('final F7: ruleOutside with no form names no form', () => {
  const before = base();
  for (const form of [undefined, null, '']) {
    assert.equal(ruleOutside({ form, changed: ['src/a.js'], before, after: before }), 'refused: no landing form given');
  }
});

test('final F8: a closed brief whose path folds to the briefs folder is still a closed brief', () => {
  const p = '\u{1D41D}ocs/product/briefs/menu-board.md';
  // no other docs/ folder, so no case clash refuses first
  const before = tree({ [S]: CARRIED_YAML(), [p]: brief('menu-board', { state: 'closed', turns: [turn(1, { needs: 'lead', answer: 'lead, 2026-11-22' })] }) });
  const after = change(before, { [p]: brief('menu-board', { state: 'closed', turns: [turn(1, { needs: 'lead', answer: 'lead, 2026-11-23' })] }) });
  const r = ruleTrail({ before, after, trailers: [] });
  refused(r);
  assert.match(r, /closed brief/);
});
