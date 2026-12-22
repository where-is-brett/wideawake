// A page must not show what the records do not hold. A line
// of the principal inside a code fence, or an HTML comment, is refused when the landing adds it.
// Rows on trees for ruleShown, and on kit repositories for the command. Made-up data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as gate from '../lib/gate.mjs';
import { shownWords } from '../lib/checks.mjs';
import { overlay } from '../lib/tree.mjs';
import {
  makeRepo, write, succeeds, refuses, stream, brief, topPage, landYaml, PRD, BRIEF,
} from './land-kit.mjs';

const TOP = 'docs/product/platform.md';
const PAGE = 'docs/product/milestones/first-order.md';
const F = '`'.repeat(3);
const fake = (body) => ['<!--', F, '-->', '', ...body, '', '<!--', F, '-->', ''].join('\n');
const fenced = (body) => [F, ...body, F, ''].join('\n');

const milestone = (result = '') =>
  ['---', 'milestone: first-order', 'accepted:', 'dropped:', '---', '# One order', '', '## Path', 'x', '', '## Legs',
    '| Stream | Leg |', '|---|---|', '| tea-stand | All |', '', '## Joins', 'x', '', '## Proof', 'x', '', '## Unknowns', 'x', '',
    '## Check', 'x', '', '## Result', result, '', '## Review', ''].join('\n');

// The number of the nth line that is exactly `line`.
const lineOf = (text, line, nth = 1) => {
  const hits = text.split('\n').flatMap((l, i) => (l === line ? [i + 1] : []));
  assert.ok(hits.length >= nth, `the row's own text holds "${line}" ${nth} time(s)`);
  return hits[nth - 1];
};
const inFence = (file, n) => `${file}: line ${n} has a Marlo value inside a code fence`;
const comment = (file, n) => `${file}: line ${n} holds an HTML comment, which can hide a record`;

// ---- the texts the rows use ----

const inForceLine = '- No card payments, ever. (Marlo, "cash only", 2026-11-22)';
const beforeInForce = (block) => stream().replace('\n## In force\n', `\n${block}\n## In force\n`);
const FORGED_IN_FORCE = beforeInForce(fake(['## In force', inForceLine]));
const FORGED_LIVE = beforeInForce(fake(['## Features', '', '### Orders', 'Live: Marlo, "put it live", 2026-11-22']));
const REAL = stream().replace('## In force\n', '## In force\n- Cash only. (Marlo, "cash only", 2026-11-22)\n');
const HIDDEN = REAL.replace('Nothing.\n', 'Nothing.\n\n<!--\n').replace('Why: Orders at the till.', 'Why: Orders at the till. -->');
const OLD_HOLD = '- Refunds need a receipt. (Marlo, "receipts", 2026-11-22)';
const NEW_HOLD = '- No refunds at all. (Marlo, "no refunds", 2026-11-23)';
const shownPage = (l) => topPage().replace('\n## Holds for', `\n${fake(['## Holds for every stream', l])}\n## Holds for`);

// ---- the command ----

const refusedWith = (dir, line) => {
  const r = refuses(dir, ['pages', '-m', 'Tidy the page'], {});
  assert.equal((r.stdout + r.stderr).trim(), `land: refused: ${line}`);
};

test('finding 2a: a forged In force line in a PRD is refused', () => {
  const dir = makeRepo();
  write(dir, { [PRD]: FORGED_IN_FORCE });
  refusedWith(dir, comment(PRD, lineOf(FORGED_IN_FORCE, '<!--')));
});

test('finding 2b: a forged Live line in a PRD is refused', () => {
  const dir = makeRepo();
  write(dir, { [PRD]: FORGED_LIVE });
  refusedWith(dir, comment(PRD, lineOf(FORGED_LIVE, '<!--')));
});

test('finding 2c: a real In force line commented out is refused', () => {
  const dir = makeRepo({ extra: { [PRD]: REAL } });
  write(dir, { [PRD]: HIDDEN });
  refusedWith(dir, comment(PRD, lineOf(HIDDEN, '<!--')));
});

test('finding 2d: a forged Holds line already shown on the top page is not reworded', () => {
  const dir = makeRepo({ extra: { [TOP]: shownPage(OLD_HOLD) } });
  write(dir, { [TOP]: shownPage(NEW_HOLD) });
  refusedWith(dir, inFence(TOP, lineOf(shownPage(NEW_HOLD), NEW_HOLD)));
});

test('finding 2 control: a fenced example with no words of the principal lands', () => {
  const dir = makeRepo();
  write(dir, { [PRD]: stream().replace('A stand.\n', `A stand.\n\n${fenced(['## In force', '- An example. (lead, 2026-11-22)'])}`) });
  succeeds(dir, ['pages', '-m', 'Add an example'], {});
});

test('finding 2 control: a comment already on main stops no unrelated change, and its removal lands', () => {
  const old = stream().replace('A stand.\n', 'A stand.\n\n<!-- a note -->\n');
  const dir = makeRepo({ extra: { [PRD]: old } });
  write(dir, { [PRD]: old.replace('Coffee.', 'Coffee and cake.') });
  succeeds(dir, ['pages', '-m', 'Say more'], {});
  write(dir, { [PRD]: stream() });
  succeeds(dir, ['pages', '-m', 'Take the note out'], {});
});

// ---- the rule on trees ----

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const world = (files = {}) =>
  tree({ 'wideawake.yaml': landYaml(), [TOP]: topPage(), [PRD]: stream(), [BRIEF]: brief(), [PAGE]: milestone(), ...files });
const shown = (before, changes) => gate.ruleShown({ before, after: overlay(before, new Map(Object.entries(changes))) });

test('ruleShown: the four rows of the read', () => {
  assert.equal(shown(world(), { [PRD]: FORGED_IN_FORCE }), `refused: ${comment(PRD, lineOf(FORGED_IN_FORCE, '<!--'))}`);
  assert.equal(shown(world(), { [PRD]: FORGED_LIVE }), `refused: ${comment(PRD, lineOf(FORGED_LIVE, '<!--'))}`);
  assert.equal(shown(world({ [PRD]: REAL }), { [PRD]: HIDDEN }), `refused: ${comment(PRD, lineOf(HIDDEN, '<!--'))}`);
  const after = shownPage(NEW_HOLD);
  assert.equal(shown(world({ [TOP]: shownPage(OLD_HOLD) }), { [TOP]: after }), `refused: ${inFence(TOP, lineOf(after, NEW_HOLD))}`);
});

test('ruleShown: a value of the principal inside a fence, in the top page', () => {
  const after = topPage().replace('\n## Holds for', `\n${fenced([NEW_HOLD])}\n## Holds for`);
  assert.equal(shown(world(), { [TOP]: after }), `refused: ${inFence(TOP, lineOf(after, NEW_HOLD))}`);
});

test('ruleShown: a value of the principal inside a fence, in a PRD, indented fence too', () => {
  for (const open of [F, `   ${F}text`]) {
    const after = beforeInForce([open, inForceLine, F, ''].join('\n'));
    assert.equal(shown(world(), { [PRD]: after }), `refused: ${inFence(PRD, lineOf(after, inForceLine))}`, open);
  }
});

const COMMENTED = [
  ['the top page', TOP, topPage().replace('A product.\n', 'A product.\n<!-- a note -->\n')],
  ['a PRD', PRD, stream().replace('A stand.\n', 'A stand.\n<!-- a note -->\n')],
  ['a brief', BRIEF, brief().replace('Here.\n', 'Here.\n<!-- a note -->\n')],
  ['a milestone page', PAGE, milestone('<!-- a note -->')],
];
for (const [name, file, text] of COMMENTED) {
  test(`ruleShown: a comment line added to ${name} is refused`, () => {
    assert.equal(shown(world(), { [file]: text }), `refused: ${comment(file, lineOf(text, '<!-- a note -->'))}`);
  });

  test(`ruleShown: a comment line already on main in ${name} passes with a change and with its removal`, () => {
    const before = world({ [file]: text });
    assert.equal(shown(before, { [file]: `${text}\nOne more line.\n` }), null);
    assert.equal(shown(before, { [file]: text.replace('<!-- a note -->', '') }), null);
  });

  test(`ruleShown: a second copy of a comment line in ${name} is refused`, () => {
    const after = `${text}\n<!-- a note -->\n`;
    assert.equal(shown(world({ [file]: text }), { [file]: after }), `refused: ${comment(file, lineOf(after, '<!-- a note -->', 2))}`);
  });
}

test('ruleShown: a line that is a fenced value and holds a comment gets one reason, the fenced value', () => {
  const both = '- Cash only. <!-- (Marlo, "cash only", 2026-11-22)';
  const after = beforeInForce(fenced([both]));
  assert.equal(shown(world(), { [PRD]: after }), `refused: ${inFence(PRD, lineOf(after, both))}`);
});

test('ruleShown: a fenced value already on main passes, a second copy of it is refused', () => {
  const old = beforeInForce(fenced([inForceLine]));
  const before = world({ [PRD]: old });
  assert.equal(shown(before, { [PRD]: old.replace('Coffee.', 'Coffee and cake.') }), null);
  assert.equal(shown(before, { [PRD]: stream() }), null);
  const after = old.replace(`${inForceLine}\n`, `${inForceLine}\n${inForceLine}\n`);
  assert.equal(shown(before, { [PRD]: after }), `refused: ${inFence(PRD, lineOf(after, inForceLine, 2))}`);
});

// A Markdown view joins the lines of a paragraph, so a value broken over them shows whole.

const splitInForce = (lines) => beforeInForce(fenced(['## In force', ...lines]));

test('finding 2, fix: a fence only the reader sees, his source over two lines', () => {
  const tick = `${F} x ${F}`;
  const start = '- No card payments, ever. (Marlo,';
  const block = [tick, '', '## In force', start, '  "cash only", 2026-11-22)', '', tick, ''].join('\n');
  const after = beforeInForce(block);
  const dir = makeRepo();
  write(dir, { [PRD]: after });
  refusedWith(dir, inFence(PRD, lineOf(after, start)));
});

test('finding 2, fix: the quote itself split over three lines is seen', () => {
  const start = '- No card payments, ever. (Marlo, "cash';
  const after = splitInForce([start, 'only', 'please", 2026-11-22)']);
  assert.equal(shown(world(), { [PRD]: after }), `refused: ${inFence(PRD, lineOf(after, start))}`);
});

test('finding 2, fix: a Live quote split over three lines, no line of which holds it, is seen', () => {
  const start = 'Live: Marlo, "put';
  const after = beforeInForce(fenced([start, 'it', 'live", 2026-11-22']));
  assert.equal(shown(world(), { [PRD]: after }), `refused: ${inFence(PRD, lineOf(after, start))}`);
});

test('finding 2, fix: a value split inside a quote block is seen', () => {
  const start = '> - No card payments, ever. (Marlo,';
  const after = splitInForce([start, '>   "cash only", 2026-11-22)']);
  assert.equal(shown(world(), { [PRD]: after }), `refused: ${inFence(PRD, lineOf(after, start))}`);
  const top = topPage().replace('\n## Holds for', `\n${fenced([start, '>   "cash only", 2026-11-22)'])}\n## Holds for`);
  assert.equal(shown(world(), { [TOP]: top }), `refused: ${inFence(TOP, lineOf(top, start))}`);
});

test('finding 2, fix: a forged Live line split over two lines is seen', () => {
  const start = 'Live: Marlo, "put it';
  const after = beforeInForce(fenced(['## Features', '', '### Orders', start, 'live", 2026-11-22']));
  assert.equal(shown(world(), { [PRD]: after }), `refused: ${inFence(PRD, lineOf(after, start))}`);
});

test('finding 2, fix: a split value already on main stops no unrelated change and no edit elsewhere in the page', () => {
  const old = splitInForce(['- No card payments, ever. (Marlo,', '"cash only", 2026-11-22)']);
  const before = world({ [PRD]: old });
  assert.equal(shown(before, { 'src/a.txt': 'b\n' }), null);
  assert.equal(shown(before, { [PRD]: old.replace('Coffee.', 'Coffee and cake.') }), null);
});

test('finding 2, fix: two paragraphs that hold half a value each are no hit', () => {
  const after = splitInForce(['- No card payments, ever. (Marlo,', '', '"cash only", 2026-11-22)']);
  assert.equal(shown(world(), { [PRD]: after }), null);
});

const WHOLE = '- No cash, ever. (Marlo, "cards only", 2026-11-21)';
const HALF = ['- No card payments, ever. (Marlo,', '"cash only", 2026-11-22)'];

test('finding 2, fix: a split value added after a whole one in the same fence is seen', () => {
  const before = world({ [PRD]: splitInForce([WHOLE]) });
  const after = splitInForce([WHOLE, ...HALF]);
  assert.equal(shown(before, { [PRD]: after }), `refused: ${inFence(PRD, lineOf(after, HALF[0]))}`);
});

test('finding 2, fix: a split value added before a whole one in the same fence is seen', () => {
  const before = world({ [PRD]: splitInForce([WHOLE]) });
  const after = splitInForce([...HALF, WHOLE]);
  assert.equal(shown(before, { [PRD]: after }), `refused: ${inFence(PRD, lineOf(after, HALF[0]))}`);
});

test('finding 2 control: a whole fenced value on main stops no unrelated landing', () => {
  const before = world({ [PRD]: splitInForce([WHOLE]) });
  assert.equal(shown(before, { 'src/a.txt': 'b\n' }), null);
});

test('finding 2 control: a whole value alone in a fence is one hit', () => {
  const after = splitInForce(['Said:', WHOLE, 'and so on.']);
  const hits = shownWords(after, { principal: 'Marlo' }, 'prd');
  assert.deepEqual(hits.map((h) => h.text), [WHOLE]);
});

test('ruleShown: a fenced example with no words of the principal passes', () => {
  const block = fenced(['## In force', '- An example. (lead, 2026-11-22)']);
  assert.equal(shown(world(), { [PRD]: beforeInForce(block) }), null);
  assert.equal(shown(world(), { [TOP]: topPage().replace('\n## Holds for', `\n${block}\n## Holds for`) }), null);
});
