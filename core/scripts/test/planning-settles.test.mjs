// Planning records: the optional `- Settles:` line on a brief's turn. Local helpers
// only; the landing kit is used as it stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { readBrief, settlesEntryProblem } from '../lib/records.mjs';
import { buildStatus } from '../lib/report.mjs';
import { CTX, withProject } from './fixture.mjs';
import { makeRepo, write, refuses, show } from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const treeOf = (files) => overlay(NOTHING, new Map(Object.entries(withProject(files))));

const FILE = 'docs/product/briefs/order-form.md';
const PLAN_FILE = 'docs/product/briefs/tea-stand-roadmap.md';

// One turn. `before` goes right after Needs, `between` after Asked and `after` after Answer; each is a list of lines.
const turnText = ({ needs = 'Marlo', before = [], between = [], after = [] } = {}) => [
  '### T1: Which size first?',
  `- Needs: ${needs}`,
  ...before,
  '- Options: small; large',
  '- Proposed: small',
  '- Basis: guess',
  '- If otherwise: change the default',
  '- Meanwhile: build small',
  '- Asked: 2026-11-21',
  ...between,
  '- Answer:',
  ...after,
  '',
].join('\n');

const wrap = (head, turns) => [...head, '---', '# Order form', '', '## Where this sits', 'Orders.', '', '## What it is for',
  'Taking an order.', '', '## Turns', '', turns].join('\n');
const PIECE = ['---', 'brief: order-form', 'kind: piece', 'stream: tea-stand', 'feature: orders', 'piece: order-form', 'state: open', 'updated: 2026-11-21'];
const PLAN = ['---', 'brief: tea-stand-roadmap', 'kind: plan', 'stream:', 'feature:', 'piece:', 'state: open', 'updated: 2026-11-21'];
const pieceBrief = (turns) => wrap(PIECE, turns);
const planBrief = (turns) => wrap(PLAN, turns);

const readPlan = (opts) => readBrief(planBrief(turnText(opts)), PLAN_FILE, CTX);
const withSettles = (field) => readPlan({ between: [`- Settles:${field}`] });

test('a turn without the line reads as before', () => {
  const r = readPlan();
  assert.deepEqual(r.problems, []);
  assert.equal(r.value.turns[0].settles, null);
  assert.equal(r.value.turns[0].identity, [
    '### T1: Which size first?', '- Needs: Marlo', '- Options: small; large', '- Proposed: small', '- Basis: guess',
    '- If otherwise: change the default', '- Meanwhile: build small', '- Asked: 2026-11-21',
  ].join('\n'));
});

test('the line reads its entries', () => {
  const r = withSettles(' destination, roadmap, scope shop-front, accept first-order');
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.turns[0].settles, ['destination', 'roadmap', 'scope shop-front', 'accept first-order']);
  const d = withSettles(' drop pay-online');
  assert.deepEqual(d.problems, []);
  assert.deepEqual(d.value.turns[0].settles, ['drop pay-online']);
});

test('the line joins the identity', () => {
  const a = withSettles(' destination').value.turns[0].identity;
  const b = withSettles(' roadmap').value.turns[0].identity;
  const none = readPlan().value.turns[0].identity;
  assert.notEqual(a, b);
  assert.notEqual(a, none);
  assert.ok(a.includes('- Settles: destination'));
});

test('its place', () => {
  const early = readPlan({ before: ['- Settles: roadmap'] });
  assert.ok(early.problems.includes(`${PLAN_FILE}: turn T1: its lines are out of order`), JSON.stringify(early.problems));
  const late = readPlan({ after: ['- Settles: roadmap'] });
  assert.ok(late.problems.includes(`${PLAN_FILE}: turn T1: its lines are out of order`), JSON.stringify(late.problems));
  // Before Asked is also out of place.
  const beforeAsked = readBrief(planBrief([
    '### T1: Which size first?', '- Needs: Marlo', '- Options: small; large', '- Proposed: small', '- Basis: guess',
    '- If otherwise: change the default', '- Meanwhile: build small', '- Settles: roadmap', '- Asked: 2026-11-21', '- Answer:', '',
  ].join('\n')), PLAN_FILE, CTX);
  assert.ok(beforeAsked.problems.includes(`${PLAN_FILE}: turn T1: its lines are out of order`), JSON.stringify(beforeAsked.problems));
  // After a Protected line it reads.
  const ok = readPlan({ between: ['- Protected: docs/product/platform.md', '- Settles: roadmap'] });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.value.turns[0].settles, ['roadmap']);
  // And before Protected is out of order.
  const swapped = readPlan({ between: ['- Settles: roadmap', '- Protected: docs/product/platform.md'] });
  assert.ok(swapped.problems.includes(`${PLAN_FILE}: turn T1: its lines are out of order`), JSON.stringify(swapped.problems));
});

const bad = (e) => `${PLAN_FILE}: turn T1: Settles entry "${e}" is not destination, roadmap, scope <stream>, accept <milestone> or drop <milestone>`;

test('bad entries, one row each', () => {
  const ZWSP = '\u200b';
  const WIDE_D = '\uff44';
  const BOM = '\ufeff';
  const NBSP = '\u00a0';
  const rows = [
    ['Destination', ' Destination', 'Destination'],
    ['scope', ' scope', 'scope'],
    ['scope Shop-front', ' scope Shop-front', 'scope Shop-front'],
    ['accept first_order', ' accept first_order', 'accept first_order'],
    ['drop  first-order (two spaces)', ' drop  first-order', 'drop  first-order'],
    ['a trailing space', ' roadmap ', 'roadmap '],
    ['a trailing byte-order mark', ` roadmap${BOM}`, `roadmap${BOM}`],
    ['a trailing no-break space', ` roadmap${NBSP}`, `roadmap${NBSP}`],
    ['a second leading space', '  roadmap', ' roadmap'],
    ['a space after the last comma', ' roadmap, ', ''],
    ['a zero-width space at the end', ` destination${ZWSP}`, `destination${ZWSP}`],
    ['a zero-width space at the start', ` ${ZWSP}destination`, `${ZWSP}destination`],
    ['a fullwidth letter', ` ${WIDE_D}estination`, `${WIDE_D}estination`],
  ];
  for (const [what, field, entry] of rows) {
    const r = withSettles(field);
    assert.ok(r.problems.includes(bad(entry)), `${what}: ${JSON.stringify(r.problems)}`);
  }
  // No space between entries: one entry that is not in the grammar.
  const nospace = withSettles(' roadmap,destination');
  assert.ok(nospace.problems.includes(bad('roadmap,destination')), JSON.stringify(nospace.problems));
  // An empty field: the one empty entry.
  const empty = withSettles('');
  assert.ok(empty.problems.includes(bad('')), JSON.stringify(empty.problems));
  const spaceOnly = withSettles(' ');
  assert.ok(spaceOnly.problems.includes(bad('')), JSON.stringify(spaceOnly.problems));
});

test('no space after the colon reads as it does for Protected', () => {
  const r = withSettles('roadmap');
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.turns[0].settles, ['roadmap']);
});

test('settlesEntryProblem is null for a good entry and a short reason for a bad one', () => {
  for (const e of ['destination', 'roadmap', 'scope shop-front', 'accept first-order', 'drop pay-online']) {
    assert.equal(settlesEntryProblem(e), null, e);
  }
  for (const e of ['', 'Destination', 'scope', 'scope Shop-front', 'accept first_order', 'drop  first-order', 'roadmap ']) {
    assert.equal(typeof settlesEntryProblem(e), 'string', JSON.stringify(e));
  }
});

test('a repeated entry', () => {
  const r = withSettles(' roadmap, roadmap');
  assert.ok(r.problems.includes(`${PLAN_FILE}: turn T1: Settles entry "roadmap" is repeated`), JSON.stringify(r.problems));
});

test('outside a plan brief', () => {
  const p = readBrief(pieceBrief(turnText({ between: ['- Settles: roadmap'] })), FILE, CTX);
  assert.ok(p.problems.includes(`${FILE}: turn T1: Settles is only for a turn in a plan brief`), JSON.stringify(p.problems));
  const lead = readBrief(planBrief(turnText({ needs: 'lead', between: ['- Settles: roadmap'] })), PLAN_FILE, CTX);
  assert.ok(lead.problems.includes(`${PLAN_FILE}: turn T1: Settles is only for a turn whose Needs is Marlo`), JSON.stringify(lead.problems));
  // A plan turn for Marlo with the line has neither problem.
  const ok = withSettles(' roadmap');
  assert.equal(ok.problems.some((x) => x.includes('Settles is only')), false, JSON.stringify(ok.problems));
});

test('status.json carries it', () => {
  const plan = (between) => planBrief(turnText({ between }));
  const withLine = buildStatus(treeOf({ [PLAN_FILE]: plan(['- Settles: destination, accept first-order']) }));
  const item = withLine.principal_list.find((e) => e.brief === 'tea-stand-roadmap');
  assert.ok(item, JSON.stringify(withLine.principal_list));
  assert.deepEqual(Object.keys(item), [
    'brief', 'turn', 'question', 'options', 'proposed', 'basis', 'if_otherwise', 'meanwhile', 'asked', 'settles',
    'where_this_sits', 'what_it_is_for', 'holds_up',
  ]);
  assert.deepEqual(item.settles, ['destination', 'accept first-order']);
  assert.equal(item.holds_up, 1);

  const both = buildStatus(treeOf({ [PLAN_FILE]: plan(['- Protected: docs/product/platform.md', '- Settles: roadmap']) }));
  const k = Object.keys(both.principal_list[0]);
  assert.equal(k.indexOf('settles'), k.indexOf('protected') + 1, JSON.stringify(k));
  assert.deepEqual(both.principal_list[0].settles, ['roadmap']);

  const without = buildStatus(treeOf({ [PLAN_FILE]: plan([]) }));
  const w = without.principal_list[0];
  assert.equal(Object.hasOwn(w, 'settles'), false);
  assert.equal(w.holds_up, 1);
});

test('the gate freezes it', () => {
  const settled = planBrief(turnText({ between: ['- Settles: roadmap'] }));
  const dir = makeRepo({ extra: { [PLAN_FILE]: settled } });
  write(dir, { [PLAN_FILE]: show(dir, 'HEAD', PLAN_FILE).replace('- Settles: roadmap', '- Settles: destination') });
  refuses(dir, ['pages', 'Change what the first turn settles'], {}, /turn T1 is changed or removed \(only its Answer may change\)/);
});
