// No landing moves the records: a change of records.root, records.top_page, records.specs or
// records.plans is refused. Rows on the rule itself, then through the landing. Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import * as landing from '../lib/landing.mjs';
import {
  makeRepo, pieceRepo, branch, write, succeeds, refuses, show, landYaml, topPage, stream, row, brief, turn,
  BRIEF, PRD, DOC, AGREED, PRINCIPAL_ANSWER,
} from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const project = (text) => overlay(NOTHING, new Map([['wideawake.yaml', text]]));

const moved = (key, from, to) => `refused: wideawake.yaml changes records.${key} from ${from} to ${to}: no landing moves the records`;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const whole = (line) => new RegExp(`^land: ${escape(line)}$`);

// The kit's project file with the records keys given.
const TOP_LINE = '  top_page: platform.md\n';
const withRecords = (keys, base = landYaml()) => {
  const { top_page: top = 'platform.md', ...rest } = keys;
  const lines = Object.entries(rest).map(([k, v]) => `  ${k}: ${v}\n`).join('');
  return base.replace(TOP_LINE, `  top_page: ${top}\n${lines}`);
};

// ---- the rule on two trees ----

const rule = (before, after) => landing.recordsMoveRefusal(project(before), project(after));

for (const [key, from, to] of [
  ['root', 'docs/product', 'docs/plan'],
  ['top_page', 'platform.md', 'plan.md'],
  ['specs', 'docs/superpowers/specs', 'docs/designs'],
  ['plans', 'docs/superpowers/plans', 'docs/builds'],
]) {
  test(`a changed records.${key} is refused`, () => {
    assert.equal(rule(landYaml(), withRecords({ [key]: to })), moved(key, from, to));
  });
}

test('when several keys differ the first of root, top_page, specs, plans is named', () => {
  const all = { plans: 'docs/builds', specs: 'docs/designs', top_page: 'plan.md', root: 'docs/plan' };
  assert.equal(rule(landYaml(), withRecords(all)), moved('root', 'docs/product', 'docs/plan'));
  assert.equal(rule(landYaml(), withRecords({ plans: 'docs/builds', specs: 'docs/designs', top_page: 'plan.md' })), moved('top_page', 'platform.md', 'plan.md'));
  assert.equal(rule(landYaml(), withRecords({ plans: 'docs/builds', specs: 'docs/designs' })), moved('specs', 'docs/superpowers/specs', 'docs/designs'));
});

test('a value holding a control character is shown quoted', () => {
  const to = `docs/a${String.fromCharCode(7)}b`;
  assert.equal(rule(landYaml(), withRecords({ specs: to })), moved('specs', 'docs/superpowers/specs', JSON.stringify(to)));
});

const DEFAULTS = { root: 'docs/product', specs: 'docs/superpowers/specs', plans: 'docs/superpowers/plans' };

test('writing out a default, or removing a written one, is no move', () => {
  assert.equal(rule(landYaml(), withRecords(DEFAULTS)), null);
  assert.equal(rule(withRecords(DEFAULTS), landYaml()), null);
  assert.equal(rule(landYaml(), withRecords({ root: './docs/product/' })), null);
});

test('the records keys in another order are no move', () => {
  const lines = (keys) => landYaml().replace(TOP_LINE, keys.map((k) => `  ${k}: ${{ ...DEFAULTS, top_page: 'platform.md' }[k]}\n`).join(''));
  const one = lines(['root', 'top_page', 'specs', 'plans']);
  const other = lines(['plans', 'specs', 'top_page', 'root']);
  assert.notEqual(one, other);
  assert.equal(rule(one, other), null);
});

test('with no project file on main, a first install, any place is allowed', () => {
  assert.equal(landing.recordsMoveRefusal(NOTHING, project(withRecords({ root: 'docs/plan', top_page: 'plan.md', specs: 'docs/designs', plans: 'docs/builds' }))), null);
});

test('with either project file unreadable the rule says nothing', () => {
  assert.equal(rule(landYaml(), 'records: [\n'), null);
  assert.equal(rule('records: [\n', withRecords({ root: 'docs/plan' })), null);
});

// ---- through the landing ----

const NEW = 'docs/plan';
const MATTER_ON = 'extras:\n  matter_briefs: on\n';
const PLANTED_SCOPE = 'Marlo, "sell coffee too", 2026-11-30';

const newTop = () => topPage().replace('docs/product/streams/', `${NEW}/streams/`);
const matter = () => brief({ turns: [turn(1, { needs: 'Marlo', answer: '' })], name: 'tea-prices' })
  .replace('kind: piece', 'kind: matter').replace('feature: orders', 'feature:').replace('piece: tea-prices', 'piece:');
// A copy of the records at the new place, holding what the case plants.
const copyAt = ({ rows, scope, extra = {} } = {}) => ({
  [`${NEW}/platform.md`]: newTop(),
  [`${NEW}/streams/tea-stand.md`]: stream({ rows, scope }),
  [`${NEW}/briefs/order-form.md`]: brief(),
  ...extra,
});
const PLANTS = [
  ['a planted scope', { scope: PLANTED_SCOPE }, ''],
  ['a brief of a kind whose extra is off', { extra: { [`${NEW}/briefs/tea-prices.md`]: matter() } }, MATTER_ON],
];

// land piece: the branch changes the project file and plants the copy; the piece's turn on main names it.
for (const [what, plant, extra] of PLANTS) {
  test(`land piece: a records.root change with ${what} at the new place is refused`, () => {
    const rows = [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })];
    const dir = pieceRepo({
      turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: ['wideawake.yaml'] })],
      files: { 'wideawake.yaml': `${withRecords({ root: NEW })}${extra}`, ...copyAt({ rows, ...plant }) },
    });
    const msg = 'Land order-form\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)';
    refuses(dir, ['piece', 'order-form', '-m', msg], {}, whole(moved('root', 'docs/product', NEW)));
  });
}

// land outside: a branch that changes the project file. land upgrade writes the file itself and refuses
// any other change of it (upgrade.test, 'an upgrade writes the project file and the rule page itself');
// land prd and land design take no such path.
test('land outside: a branch that changes records.root is refused', () => {
  const dir = makeRepo();
  branch(dir, 'outside/tweak', [{ files: { 'wideawake.yaml': withRecords({ root: NEW }) }, msg: 'outside work' }]);
  refuses(dir, ['outside', 'tweak'], {}, whole(moved('root', 'docs/product', NEW)));
});

// land pages: the pieces of an ordinary cover for a project file change.
const QUESTION = turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['wideawake.yaml'] });
const ANSWERED = brief({
  turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "do it", 2026-11-27', protectedPaths: ['wideawake.yaml'] })],
  state: 'closed',
});
const MESSAGE = 'Change the project file\n\nPrincipal-words: order-form#T1: "do it" (2026-11-27)';
const pagesRepo = (extra = {}) => makeRepo({ turns: [QUESTION], extra });
const pages = (dir, files) => {
  write(dir, { [BRIEF]: ANSWERED, ...files });
  return ['pages', MESSAGE];
};

// The copy is already on main (no rule guards it there), and the landing only points at it.
for (const [what, plant, extra] of PLANTS) {
  test(`land pages: pointing records.root at a copy with ${what} is refused`, () => {
    const dir = pagesRepo(copyAt(plant));
    const args = pages(dir, { 'wideawake.yaml': `${withRecords({ root: NEW })}${extra}` });
    refuses(dir, args, {}, whole(moved('root', 'docs/product', NEW)));
  });
}

// The old page stays, so no rule that reads the old place sees anything change.
test('land pages: pointing records.top_page at a copy of the top page is refused', () => {
  const dir = pagesRepo();
  const args = pages(dir, {
    'wideawake.yaml': withRecords({ top_page: 'architecture.md' }),
    'docs/product/architecture.md': topPage(),
  });
  refuses(dir, args, {}, whole(moved('top_page', 'platform.md', 'architecture.md')));
});

test('land pages: writing out the default root lands with its ordinary cover', () => {
  const dir = pagesRepo();
  const after = withRecords({ root: 'docs/product' });
  succeeds(dir, pages(dir, { 'wideawake.yaml': after }));
  assert.equal(show(dir, 'HEAD', 'wideawake.yaml'), after);
});

test('land pages: removing a written-out default root lands with its ordinary cover', () => {
  const dir = pagesRepo({ 'wideawake.yaml': withRecords({ root: 'docs/product' }) });
  succeeds(dir, pages(dir, { 'wideawake.yaml': landYaml() }));
  assert.equal(show(dir, 'HEAD', 'wideawake.yaml'), landYaml());
});

test('land pages: a change of another key still lands with its cover', () => {
  const dir = pagesRepo();
  const after = landYaml().replace('default: off\n', 'default: draft\n');
  assert.notEqual(after, landYaml());
  succeeds(dir, pages(dir, { 'wideawake.yaml': after }));
  assert.equal(show(dir, 'HEAD', 'wideawake.yaml'), after);
});

test('land pages: an unreadable project file is still refused', () => {
  const dir = pagesRepo();
  const args = pages(dir, { 'wideawake.yaml': 'records: [\n' });
  refuses(dir, args, {}, whole('refused: wideawake.yaml: line 1: empty item in a flow list'));
});
