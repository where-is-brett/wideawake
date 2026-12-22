// The text a question of the principal's rests on is held, and nothing stands
// between "## Turns" and the first turn. Rows on trees and three landings. Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { ruleTrail } from '../lib/gate.mjs';
import { CARRIED_YAML } from './words-fixture.mjs';
import { makeRepo, write, refuses, brief, turn, topPage, BRIEF } from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const TOP = 'docs/product/platform.md';
const PLAN = 'docs/product/briefs/stand-plan.md';
const SCOPE = 'docs/product/briefs/scope-tea-stand.md';
const CUP = 'docs/product/briefs/cup-note.md';

const WHAT = 'Destination: two stands in the square.';
const OTHER_WHAT = 'Destination: forty shops and a loan.';
const YES = 'Marlo, "yes, as written", 2026-11-22';
const planTurn = (answer = '') => turn(1, { needs: 'Marlo', answer }).replace('- Answer:', '- Settles: destination\n- Answer:');

const page = ({ name, kind, stream = '', what = WHAT, turns }) => `---
brief: ${name}
kind: ${kind}
stream: ${stream}
feature:
piece:
state: open
updated: 2026-11-21
---
# ${name}

## Where this sits
Here.

## What it is for
${what}

## Turns

${turns.join('\n')}`;
const plan = ({ what, answer = '', turns = [planTurn(answer)] } = {}) => page({ name: 'stand-plan', kind: 'plan', what, turns });
const scope = (what) => page({ name: 'scope-tea-stand', kind: 'scope', stream: 'tea-stand', what, turns: [turn(1, { needs: 'Marlo', answer: '' })] });

const base = (files) => tree({ 'wideawake.yaml': CARRIED_YAML(), ...files });
const trail = (b, a) => ruleTrail({ before: b, after: a, trailers: [], day: '2026-12-01' });
const edit = (file, was, now) => {
  const b = base({ [file]: was });
  return trail(b, change(b, { [file]: now }));
};

// A plan's change takes a new brief; a stream has one scope brief, so a scope's takes a new question.
const held = (file) =>
  `refused: ${file}: the text above the turns is changed, and a question of Marlo's stands on it; put the change in a new ${file === SCOPE ? 'question' : 'brief'}`;
// The number of the line that reads `text`, counted from 1.
const numberOf = (content, text) => content.split('\n').indexOf(text) + 1;
const before = (file, content, text) => `refused: ${file}: line ${numberOf(content, text)} is text before the first turn`;

const EXTRA = 'Below, "yes" also means the stand may close.';
const withExtra = (content, text = EXTRA) => content.replace('## Turns\n', `## Turns\n\n${text}\n`);

test('finding 1a: the proposal of a plan question is swapped in the change that answers it', () => {
  assert.equal(edit(PLAN, plan(), plan({ what: OTHER_WHAT, answer: YES })), held(PLAN));
});

test('finding 1b: the proposal is swapped after his answer stands on main', () => {
  assert.equal(edit(PLAN, plan({ answer: YES }), plan({ what: OTHER_WHAT, answer: YES })), held(PLAN));
});

test('finding 1: a scope brief\'s "Where this sits" under an unanswered question of his is held', () => {
  assert.equal(edit(SCOPE, scope(), scope().replace('Here.', 'There.')), held(SCOPE));
});

test('finding 1: the title of a plan brief is held', () => {
  assert.equal(edit(PLAN, plan(), plan().replace('# stand-plan', '# Close the stand')), held(PLAN));
});

test('finding 1: a line between the title and the first section is held', () => {
  assert.equal(edit(PLAN, plan(), plan().replace('# stand-plan\n', '# stand-plan\n\nA yes here closes the stand.\n')), held(PLAN));
});

test('finding 1: the text swapped in the landing that closes the brief is held', () => {
  const closed = plan({ what: OTHER_WHAT, answer: YES }).replace('state: open', 'state: closed');
  assert.equal(edit(PLAN, plan({ answer: YES }), closed), held(PLAN));
});

test('finding 1: the text under a voided question of his is held', () => {
  const answer = 'void, 2026-11-22';
  assert.equal(edit(PLAN, plan({ answer }), plan({ what: OTHER_WHAT, answer })), held(PLAN));
});

test('finding 1 control: the same edits in a piece brief still land', () => {
  const was = brief({ turns: [turn(1, { needs: 'Marlo', answer: '' })] });
  assert.equal(edit(BRIEF, was, was.replace('Something.', 'Something else.')), null);
  assert.equal(edit(BRIEF, was, was.replace('# order-form', '# The order form')), null);
  assert.equal(edit(BRIEF, was, was.replace('# order-form\n', '# order-form\n\nA note.\n')), null);
});

test('finding 1 control: a plan brief with no question of his is free', () => {
  const lead = { turns: [turn(1)] };
  assert.equal(edit(PLAN, plan(lead), plan({ ...lead, what: OTHER_WHAT })), null);
});

test('finding 1 control: a second question added below still lands', () => {
  const second = turn(2, { needs: 'Marlo', answer: '' }).replace('Asked: 2026-11-21', 'Asked: 2026-12-01');
  assert.equal(edit(PLAN, plan(), plan({ turns: [planTurn(), second] })), null);
});

test('finding 1 control: blank lines do not count', () => {
  assert.equal(edit(PLAN, plan(), plan().replace('\n## What it is for', '\n\n\n## What it is for').replace('## Turns\n', '## Turns\n\n\n')), null);
});

test('finding 1c: text before the first turn redefines the question', () => {
  const was = brief({ turns: [turn(1, { needs: 'Marlo', answer: '' })] });
  assert.equal(edit(BRIEF, was, withExtra(was)), before(BRIEF, withExtra(was), EXTRA));
});

test('finding 1: a new brief with text before its first turn is refused', () => {
  const now = withExtra(brief({ name: 'cup-note', turns: [turn(1)] }));
  const b = base({});
  assert.equal(trail(b, change(b, { [CUP]: now })), before(CUP, now, EXTRA));
});

test('finding 1: a second copy of a line main has before the first turn is refused', () => {
  const was = withExtra(brief());
  const now = was.replace(`${EXTRA}\n`, `${EXTRA}\n${EXTRA}\n`);
  assert.equal(edit(BRIEF, was, now), `refused: ${BRIEF}: line ${now.split('\n').lastIndexOf(EXTRA) + 1} is text before the first turn`);
});

test('finding 1 control: a brief on main with text before its first turn stops no unrelated change and no answer', () => {
  const was = withExtra(brief({ turns: [turn(1, { needs: 'Marlo', answer: '' })] }));
  const b = base({ [BRIEF]: was });
  assert.equal(trail(b, change(b, { 'src/a.txt': 'b\n' })), null);
  assert.equal(edit(BRIEF, was, was.replace('- Answer: ', '- Answer: Marlo, "yes", 2026-11-22')), null);
});

const withDest = (d) => topPage().replace('## Holds for', `## Destination\n${d}\n\n## Holds for`);
const refusedWith = (dir, args, expected) => {
  const r = refuses(dir, args, {});
  assert.equal((r.stdout + r.stderr).trim(), `land: ${expected}`);
};

test('finding 1, landing (hostile 1a): the proposal is swapped in the landing that answers it', () => {
  const dir = makeRepo({ extra: { [TOP]: withDest('One stand.'), [PLAN]: plan() } });
  write(dir, { [TOP]: withDest('Forty shops and a loan.'), [PLAN]: plan({ what: OTHER_WHAT, answer: YES }) });
  refusedWith(dir, ['pages', '-m', 'Set the destination\n\nPrincipal-words: stand-plan#T1: "yes, as written" (2026-11-22)'], held(PLAN));
});

test('finding 1, landing (hostile 1b): the proposal is swapped after his answer stands on main, with no words', () => {
  const dir = makeRepo({ extra: { [TOP]: withDest('Two stands.'), [PLAN]: plan({ answer: YES }) } });
  write(dir, { [PLAN]: plan({ what: OTHER_WHAT, answer: YES }) });
  refusedWith(dir, ['pages', '-m', 'Tidy the brief'], held(PLAN));
});

test('finding 1, landing (hostile 1c): text before the first turn', () => {
  const asked = brief({ turns: [turn(1, { needs: 'Marlo', answer: '' })] });
  const dir = makeRepo({ extra: { [BRIEF]: asked } });
  write(dir, { [BRIEF]: withExtra(asked) });
  refusedWith(dir, ['pages', '-m', 'Tidy the brief'], before(BRIEF, withExtra(asked), EXTRA));
});
