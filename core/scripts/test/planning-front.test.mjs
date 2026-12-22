// Planning records: the optional front-matter keys, a brief's `milestone` line, the
// `plan` brief kind. Local helpers only; the landing kit is used as it stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { readFrontMatter, readBrief, loadRecords } from '../lib/records.mjs';
import { registryFor } from '../lib/kinds.mjs';
import { CTX, withProject } from './fixture.mjs';
import { makeRepo, write, succeeds, show, porcelain, BRIEF } from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const treeOf = (files) => overlay(NOTHING, new Map(Object.entries(withProject(files))));

const FILE = 'docs/product/briefs/order-form.md';
const PLAN_FILE = 'docs/product/briefs/tea-stand-roadmap.md';

const BODY = `# Order form

## Where this sits
Orders, first piece.

## What it is for
Taking an order.

## Turns

### T1: Which size first?
- Needs: Marlo
- Options: small; large
- Proposed: small
- Basis: guess
- If otherwise: change the default
- Meanwhile: build small
- Asked: 2026-11-21
- Answer:
`;

// A piece brief, with extra front-matter lines placed after `updated:`.
const pieceBrief = (extra = []) => ['---', 'brief: order-form', 'kind: piece', 'stream: tea-stand',
  'feature: orders', 'piece: order-form', 'state: open', 'updated: 2026-11-21', ...extra, '---', BODY].join('\n');
const scopeBrief = (extra = []) => ['---', 'brief: scope-tea-stand', 'kind: scope', 'stream: tea-stand',
  'feature:', 'piece:', 'state: open', 'updated: 2026-11-21', ...extra, '---', BODY].join('\n');
const planBrief = ({ stream = '', feature = '', piece = '', extra = [] } = {}) => ['---', 'brief: tea-stand-roadmap', 'kind: plan',
  `stream:${stream === '' ? '' : ` ${stream}`}`, `feature:${feature === '' ? '' : ` ${feature}`}`, `piece:${piece === '' ? '' : ` ${piece}`}`, 'state: open', 'updated: 2026-11-21', ...extra, '---', BODY].join('\n');

const read = (text, file = FILE) => readBrief(text, file, CTX);

test('a brief without milestone reads as before', () => {
  const r = read(pieceBrief());
  assert.deepEqual(r.problems, []);
  assert.equal(r.value.milestone, '');
});

test('a piece brief reads milestone first-order and milestone none', () => {
  const a = read(pieceBrief(['milestone: first-order']));
  assert.deepEqual(a.problems, []);
  assert.equal(a.value.milestone, 'first-order');
  const b = read(pieceBrief(['milestone: none']));
  assert.deepEqual(b.problems, []);
  assert.equal(b.value.milestone, 'none');
  const c = read(pieceBrief(['milestone: pay-online']));
  assert.deepEqual(c.problems, []);
});

test('a bad milestone value is a problem', () => {
  for (const bad of ['First-Order', 'first order', '']) {
    const r = read(pieceBrief([`milestone: ${bad}`]));
    assert.ok(
      r.problems.includes(`${FILE}: milestone "${bad}" is not none or a milestone id`),
      `${JSON.stringify(bad)}: ${JSON.stringify(r.problems)}`,
    );
  }
});

test('milestone on a scope or plan brief is a problem', () => {
  const s = readBrief(scopeBrief(['milestone: first-order']), 'docs/product/briefs/scope-tea-stand.md', CTX);
  assert.ok(s.problems.includes('docs/product/briefs/scope-tea-stand.md: only a piece brief names a milestone'), JSON.stringify(s.problems));
  const p = readBrief(planBrief({ extra: ['milestone: first-order'] }), PLAN_FILE, CTX);
  assert.ok(p.problems.includes(`${PLAN_FILE}: only a piece brief names a milestone`), JSON.stringify(p.problems));
});

test('an unknown front-matter key is still a problem, and a repeated milestone key is a problem', () => {
  const u = read(pieceBrief(['colour: red']));
  assert.ok(u.problems.includes(`${FILE}: front matter key "colour" is unknown`), JSON.stringify(u.problems));
  const d = read(pieceBrief(['milestone: first-order', 'milestone: pay-online']));
  assert.ok(d.problems.includes(`${FILE}: front matter key "milestone" is repeated`), JSON.stringify(d.problems));
});

test('the optional keys of the front-matter reader may be absent and are otherwise read as required ones', () => {
  const text = '---\na: 1\n---\nbody\n';
  const absent = readFrontMatter(text, ['a'], 'f.md', ['b']);
  assert.deepEqual(absent.problems, []);
  assert.equal(absent.value.fields.a, '1');
  assert.equal(Object.hasOwn(absent.value.fields, 'b'), false);
  const present = readFrontMatter('---\na: 1\nb: 2\n---\nbody\n', ['a'], 'f.md', ['b']);
  assert.deepEqual(present.problems, []);
  assert.equal(present.value.fields.b, '2');
  const repeated = readFrontMatter('---\na: 1\nb: 2\nb: 3\n---\n', ['a'], 'f.md', ['b']);
  assert.deepEqual(repeated.problems, ['f.md: front matter key "b" is repeated']);
  const missing = readFrontMatter('---\n---\n', ['a'], 'f.md', ['b']);
  assert.deepEqual(missing.problems, ['f.md: front matter key "a" is missing']);
});

test('a plan brief reads, and a plan brief with a stream is a problem', () => {
  const r = readBrief(planBrief(), PLAN_FILE, CTX);
  assert.deepEqual(r.problems, []);
  assert.equal(r.value.kind, 'plan');
  assert.equal(r.value.stream, '');
  assert.equal(r.value.feature, '');
  assert.equal(r.value.piece, '');
  const withStream = readBrief(planBrief({ stream: 'tea-stand' }), PLAN_FILE, CTX);
  assert.ok(
    withStream.problems.includes(`${PLAN_FILE}: a plan brief names no stream, feature or piece`),
    JSON.stringify(withStream.problems),
  );
  for (const [what, o] of [['feature', { feature: 'orders' }], ['piece', { piece: 'order-form' }]]) {
    const r2 = readBrief(planBrief(o), PLAN_FILE, CTX);
    assert.ok(
      r2.problems.includes(`${PLAN_FILE}: a plan brief names no stream, feature or piece`),
      `${what} only: ${JSON.stringify(r2.problems)}`,
    );
  }
});

test('a plan brief is loaded by loadRecords, not skipped', () => {
  // The row loads only the plan brief, under the fixture project file.
  const r = loadRecords(treeOf({
    'docs/product/briefs/tea-stand-roadmap.md': planBrief(),
  }));
  assert.equal(r.skipped.plan, undefined, JSON.stringify(r.skipped));
  const loaded = r.briefs.find((b) => b.brief === 'tea-stand-roadmap');
  assert.ok(loaded, 'the plan brief is in briefs');
  assert.equal(loaded.kind, 'plan');
  assert.equal(r.problems.some((p) => p.includes('tea-stand-roadmap.md')), false, JSON.stringify(r.problems));
});

test('the registry has piece, scope and plan', () => {
  assert.deepEqual(registryFor(null).briefKinds, ['piece', 'scope', 'plan']);
  assert.deepEqual(CTX.briefKinds, ['piece', 'scope', 'plan']);
});

test("a pages landing may change an open brief's milestone line", () => {
  const dir = makeRepo();
  write(dir, { [BRIEF]: show(dir, 'HEAD', BRIEF).replace('updated: 2026-11-21\n', 'updated: 2026-11-21\nmilestone: first-order\n') });
  succeeds(dir, ['pages', 'Name the milestone of the order form']);
  assert.match(show(dir, 'HEAD', BRIEF), /^milestone: first-order$/m);
  assert.equal(porcelain(dir), '');
  // And its change again, with no trailer, on a brief that already names one.
  write(dir, { [BRIEF]: show(dir, 'HEAD', BRIEF).replace('milestone: first-order', 'milestone: none') });
  succeeds(dir, ['pages', 'The order form belongs to no milestone']);
  assert.match(show(dir, 'HEAD', BRIEF), /^milestone: none$/m);
});
