// A yes to a move is good for that move and nothing else: the brief that asks it is the fixed text,
// the answer is a yes, and only land upgrade uses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as gate from '../lib/gate.mjs';
import { moveBrief } from '../lib/move-brief.mjs';
import { overlay } from '../lib/tree.mjs';
import { mkTmp, write, show, refuses, succeeds, makeRepo, landYaml, turn, brief } from './land-kit.mjs';
import { tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { PROJECT_CHECK, holdScripts, quickCommands } from './handover-kit.mjs';
import { OLD_HASH, yamlOn, pageFor } from './upgrade-carry-kit.mjs';
import { CARRIED_YAML } from './words-fixture.mjs';
import { askMove, briefPath } from './move-kit.mjs';

const LIMIT = { timeout: 600_000 };
const DAY = '2026-12-01';
const HASH = `sha256:${'ab'.repeat(32)}`;
const OTHER_HASH = `sha256:${'cd'.repeat(32)}`;

const NAME = 'upgrade-0-1-1';
const VERSION_PATHS = ['CLAUDE.md', 'wideawake.yaml'];
const SCRIPT_PATHS = ['scripts/check', 'scripts/land', 'scripts/status'];
const VERSION_ASK = {
  move: 'version', cur: '0.1.0', to: '0.1.1', hash: HASH, protectedPaths: VERSION_PATHS,
  name: NAME, asked: DAY, updated: DAY, principal: 'Marlo',
};
const SETTLE_ASK = { ...VERSION_ASK, move: 'settle', cur: '0.1.1', protectedPaths: SCRIPT_PATHS, name: 'settle-0-1-1' };
const VERSION_MOVE = { move: 'version', cur: '0.1.0', to: '0.1.1', hash: HASH, protectedPaths: VERSION_PATHS };
const SETTLE_MOVE = { move: 'settle', cur: '0.1.1', to: '0.1.1', hash: HASH, protectedPaths: SCRIPT_PATHS };

const NOT_THIS_MOVE = (name = NAME) => `refused: the brief ${name} does not ask this move; plan-upgrade prints it`;
const NOT_YES = `refused: ${NAME}#T1 is not answered yes, so nothing moves`;
const SPENT = (name = NAME) => `refused: ${name}#T1 was answered in an earlier landing, and a move takes only an answer that lands with it; plan-upgrade prints a new question`;
const ONLY_UPGRADE = (name = NAME) => `refused: ${name}#T1 asks a move, and only land upgrade uses its answer`;
const TWO_MOVES = `refused: a landing uses one move's answer, and this one names upgrade-0-1-1#T1 and upgrade-0-1-2#T1`;

const open = (ask = VERSION_ASK) => moveBrief(ask);
const closed = (ask = VERSION_ASK, quote = 'yes') => moveBrief({ ...ask, answer: `Marlo, "${quote}", ${DAY}`, state: 'closed' });
const words = (name, quote = 'yes') => ({ key: 'Principal-words', value: `${name}#T1: "${quote}" (${DAY})` });
const edited = (text, from, to) => {
  assert.ok(text.includes(from), `the text holds ${from}`);
  return text.replace(from, to);
};

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map([['wideawake.yaml', CARRIED_YAML()], ...Object.entries(files)]));
// [before, after] per brief name; null before means main has no such brief.
const sides = (briefs) => {
  const entries = Object.entries(briefs);
  return {
    before: tree(Object.fromEntries(entries.filter(([, [b]]) => b !== null).map(([n, [b]]) => [briefPath(n), b]))),
    after: tree(Object.fromEntries(entries.map(([n, [, a]]) => [briefPath(n), a]))),
  };
};

// ruleMove as land upgrade asks it: the move's files and the briefs changed.
function upgrade(briefs, { move = VERSION_MOVE, trailers } = {}) {
  const names = Object.keys(briefs);
  return gate.ruleMove({
    form: 'upgrade', changed: [...move.protectedPaths, ...names.map(briefPath)], ...sides(briefs),
    trailers: trailers ?? [words(names[0])], move,
  });
}
const judged = (before, after, o) => upgrade({ [NAME]: [before, after] }, o);
const bothSides = (from, to) => judged(edited(open(), from, to), edited(closed(), from, to));

// ---- the brief is the fixed text ----

test('the fixed brief answered yes is let through', () => {
  assert.equal(judged(open(), closed()), null);
});

test('the fixed brief of a settle answered yes is let through', () => {
  assert.equal(upgrade({ 'settle-0-1-1': [open(SETTLE_ASK), closed(SETTLE_ASK)] }, { move: SETTLE_MOVE }), null);
});

const CHANGED_FIELDS = [
  ['question', '### T1: Move this project from Wideawake 0.1.0 to 0.1.1?', '### T1: Move this project from Wideawake 0.1.0 to 0.1.1 today?'],
  ['options', '- Options: yes; no', '- Options: yes; no; later'],
  ['proposed answer', '- Proposed: yes', '- Proposed: no'],
  ['basis', `- Basis: sourced: change log entry 0.1.1, ${HASH}`, '- Basis: guess'],
  ['if otherwise', '- If otherwise: the project stays as it is', '- If otherwise: the project moves anyway'],
  ['meanwhile', '- Meanwhile: work goes on as it is', '- Meanwhile: work stops'],
  ['protected line', '- Protected: CLAUDE.md; wideawake.yaml', '- Protected: CLAUDE.md; scripts/land; wideawake.yaml'],
  ['first section', 'Between pieces.', 'After the next piece.'],
  ['second section', 'Read the change log entry first.', 'There is no need to read the change log.'],
  ['kind', 'kind: plan', 'kind: piece'],
];
for (const [what, from, to] of CHANGED_FIELDS) {
  test(`a brief whose ${what} differs is refused`, () => {
    assert.equal(bothSides(from, to), NOT_THIS_MOVE());
  });
}

test('a brief with a second turn is refused', () => {
  const second = `\n${turn(2, { needs: 'lead' })}`;
  assert.equal(judged(`${open()}${second}`, `${closed()}${second}`), NOT_THIS_MOVE());
});

for (const [what, over] of [['hash', { hash: OTHER_HASH }], ['version it moves from', { cur: '0.0.9' }], ['version it moves to', { to: '0.1.2' }]]) {
  test(`a brief whose ${what} is another's is refused`, () => {
    const ask = { ...VERSION_ASK, ...over };
    assert.equal(judged(open(ask), closed(ask)), NOT_THIS_MOVE());
  });
}

test('a brief that is not on main is refused', () => {
  assert.equal(judged(null, closed()), NOT_THIS_MOVE());
});

test('a brief on main whose front matter does not read is refused', () => {
  assert.equal(judged(edited(open(), '---\n', ''), closed()), NOT_THIS_MOVE());
});

test('a landing with no trailers, or none given, is let through', () => {
  const o = { form: 'upgrade', changed: VERSION_PATHS, ...sides({ [NAME]: [open(), closed()] }), move: VERSION_MOVE };
  assert.equal(gate.ruleMove({ ...o, trailers: [] }), null);
  assert.equal(gate.ruleMove(o), null);
});

for (const [what, from, to] of [
  ['title', '# Move this project from Wideawake 0.1.0 to 0.1.1?\n\n## Where', '# Tidy the pages\n\n## Where'],
  ['section', 'Between pieces.', 'Between pieces, and nothing else changes.'],
  ['asked date', `- Asked: ${DAY}`, '- Asked: 2026-12-02'],
]) {
  test(`a landing that rewords the brief's ${what} as it closes it is refused`, () => {
    assert.equal(judged(open(), edited(closed(), from, to)), NOT_THIS_MOVE());
  });
}

test('a brief answered and left open is left to the protected rule', () => {
  for (const quote of ['yes', 'no, not yet']) {
    assert.equal(judged(open(), moveBrief({ ...VERSION_ASK, answer: `Marlo, "${quote}", ${DAY}` })), null, quote);
  }
});

test('a "no" on main does not become a yes in the same brief', () => {
  assert.equal(judged(moveBrief({ ...VERSION_ASK, answer: `Marlo, "no, not yet", ${DAY}` }), closed()), NOT_YES);
});

test('a yes that is on main already moves nothing, a settle included', () => {
  assert.equal(judged(moveBrief({ ...VERSION_ASK, answer: `Marlo, "yes", ${DAY}` }), closed()), SPENT());
  assert.equal(judged(closed(), closed()), SPENT());
  const name = 'settle-0-1-1';
  const early = moveBrief({ ...SETTLE_ASK, answer: `Marlo, "yes", ${DAY}` });
  assert.equal(upgrade({ [name]: [early, closed(SETTLE_ASK)] }, { move: SETTLE_MOVE }), SPENT(name));
});

test('a brief that asks somebody other than the principal of main is refused', () => {
  const ask = { ...VERSION_ASK, principal: 'Robin' };
  assert.equal(judged(moveBrief(ask), moveBrief({ ...ask, answer: `Robin, "yes", ${DAY}`, state: 'closed' })), NOT_THIS_MOVE());
});

test("a settle's yes does not move a version", () => {
  assert.equal(upgrade({ 'settle-0-1-1': [open(SETTLE_ASK), closed(SETTLE_ASK)] }), NOT_THIS_MOVE('settle-0-1-1'));
});

test("a version move's yes does not settle", () => {
  assert.equal(judged(open(), closed(), { move: SETTLE_MOVE }), NOT_THIS_MOVE());
});

// The landing closes the brief, so a project that protects the folder of its briefs has the brief
// itself among the protected paths the landing changes.
test('a brief that lies in a protected folder is named in its own question', () => {
  const file = briefPath(NAME);
  const yaml = edited(CARRIED_YAML(), 'protected: [', 'protected: [docs/product/briefs/, ');
  const at = (text) => overlay(NOTHING, new Map([['wideawake.yaml', yaml], [file, text]]));
  const judge = (ask) => gate.ruleMove({
    form: 'upgrade', changed: [...VERSION_PATHS, file], before: at(open(ask)), after: at(closed(ask)), trailers: [words(NAME)], move: VERSION_MOVE,
  });
  assert.equal(judge({ ...VERSION_ASK, protectedPaths: [...VERSION_PATHS, file] }), null);
  assert.equal(judge(VERSION_ASK), NOT_THIS_MOVE());
  assert.equal(judged(open({ ...VERSION_ASK, protectedPaths: [...VERSION_PATHS, file] }), closed({ ...VERSION_ASK, protectedPaths: [...VERSION_PATHS, file] })), NOT_THIS_MOVE());
});

// ---- the answer is a yes ----

test('an answer of "Yes." is a yes', () => {
  assert.equal(judged(open(), closed(VERSION_ASK, 'Yes.'), { trailers: [words(NAME, 'Yes.')] }), null);
});

test('an answer of "no, not yet" moves nothing', () => {
  assert.equal(judged(open(), closed(VERSION_ASK, 'no, not yet'), { trailers: [words(NAME, 'no, not yet')] }), NOT_YES);
});

// ---- one move's answer, and no other brief over its paths ----

const NEXT = { ...VERSION_ASK, to: '0.1.2', name: 'upgrade-0-1-2' };
const ordinary = (protectedPaths, name = 'pay-online') => [
  brief({ name, turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths })] }),
  brief({ name, turns: [turn(1, { needs: 'Marlo', answer: `Marlo, "ship it", ${DAY}`, protectedPaths })], state: 'closed' }),
];

test("a second trailer that names another move's yes is refused", () => {
  const r = upgrade({ [NAME]: [open(), closed()], 'upgrade-0-1-2': [open(NEXT), closed(NEXT)] }, { trailers: [words(NAME), words('upgrade-0-1-2')] });
  assert.equal(r, TWO_MOVES);
});

test('the same turn named twice is one turn', () => {
  assert.equal(judged(open(), closed(), { trailers: [words(NAME), words(NAME)] }), null);
});

test('a landing whose trailers name no turn is left to the protected rule', () => {
  assert.equal(judged(open(), closed(), { trailers: [{ key: 'Principal-words', value: `"yes" (${DAY})` }] }), null);
});

test('a landing that names only the turn of a brief that asks no move is refused', () => {
  const r = upgrade({ 'pay-online': ordinary(VERSION_PATHS) }, { trailers: [words('pay-online', 'ship it')] });
  assert.equal(r, NOT_THIS_MOVE('pay-online'));
});

test("another brief's turn that also names a landed path is refused", () => {
  const r = upgrade({ [NAME]: [open(), closed()], 'pay-online': ordinary(['wideawake.yaml']) }, { trailers: [words(NAME), words('pay-online', 'ship it')] });
  assert.equal(r, NOT_THIS_MOVE('pay-online'));
});

// The three scripts are named one by one, so an entry for their folder covers none of them.
test("another brief's turn that names the scripts' folder covers no script, and the protected rule refuses it", () => {
  const briefs = { 'settle-0-1-1': [open(SETTLE_ASK), closed(SETTLE_ASK)], 'pay-online': ordinary(['scripts/']) };
  const trailers = [words('settle-0-1-1'), words('pay-online', 'ship it')];
  assert.equal(upgrade(briefs, { move: SETTLE_MOVE, trailers }), null);
  const r = gate.ruleProtected({ changed: SCRIPT_PATHS, modeChanged: [], trailers, ...sides(briefs), ruleBlock: () => null });
  assert.equal(r, 'refused: the turn pay-online#T1 names scripts/ and the landing does not change it');
});

test("another brief's turn that names no landed path is allowed", () => {
  const r = upgrade({ [NAME]: [open(), closed()], 'pay-online': ordinary(['docs/product/lead.md']) }, { trailers: [words(NAME), words('pay-online', 'ship it')] });
  assert.equal(r, null);
});

// ---- no other form uses the answer ----

function inForm(form, changed, { ask = VERSION_ASK, before = open(ask), after = closed(ask) } = {}) {
  return gate.ruleMove({ form, changed, ...sides({ [ask.name]: [before, after] }), trailers: [words(ask.name)], move: null });
}

for (const form of ['piece', 'outside', 'design', 'prd']) {
  test(`land ${form} with a settle's yes and a changed scripts/land is refused`, () => {
    assert.equal(inForm(form, [briefPath('settle-0-1-1'), 'scripts/land'], { ask: SETTLE_ASK }), ONLY_UPGRADE('settle-0-1-1'));
  });
  test(`land ${form} that changes only the brief is refused`, () => {
    assert.equal(inForm(form, [briefPath(NAME)]), ONLY_UPGRADE());
  });
}

test('land pages that records the answer and changes another page is refused', () => {
  assert.equal(inForm('pages', [briefPath(NAME), 'docs/product/lead.md']), ONLY_UPGRADE());
});

test('land pages that changes only briefs may record the answer', () => {
  assert.equal(inForm('pages', [briefPath(NAME), briefPath('pay-online')]), null);
});

test('land pages that changes a page in a folder under the briefs, or whose changes are not known, is refused', () => {
  assert.equal(inForm('pages', [briefPath(NAME), 'docs/product/briefs/old/pay-online.md']), ONLY_UPGRADE());
  assert.equal(inForm('pages', [briefPath(NAME), 'docs/product/briefs/pay-online.txt']), ONLY_UPGRADE());
  assert.equal(inForm('pages', undefined), ONLY_UPGRADE());
  assert.equal(inForm('pages', []), ONLY_UPGRADE());
});

test('a turn that asks a move on main alone is still one', () => {
  const after = edited(closed(), '### T1: Move this project from Wideawake 0.1.0 to 0.1.1?', '### T1: Tidy the pages?');
  assert.equal(inForm('piece', [briefPath(NAME)], { after }), ONLY_UPGRADE());
});

test('a turn that asks a move on the landed side alone is still one', () => {
  const before = edited(open(), '### T1: Move this project from Wideawake 0.1.0 to 0.1.1?', '### T1: Tidy the pages?');
  assert.equal(inForm('piece', [briefPath(NAME)], { before }), ONLY_UPGRADE());
});

test('the first trailer that names a move is the one refused, after one that names none', () => {
  const r = gate.ruleMove({
    form: 'piece', changed: [briefPath(NAME), briefPath('pay-online')], ...sides({ 'pay-online': ordinary(['docs/product/lead.md']), [NAME]: [open(), closed()] }),
    trailers: [words('pay-online', 'ship it'), words(NAME)], move: null,
  });
  assert.equal(r, ONLY_UPGRADE());
});

// ---- real landings: land pages ----

const messageFile = (trailer) => {
  const file = path.join(mkTmp('msg-'), 'message.txt');
  fs.writeFileSync(file, `Pages\n\n${trailer === null ? '' : `${trailer}\n`}`);
  return file;
};
const pages = (trailer = null) => ['pages', '-F', messageFile(trailer)];
const NO_WORDS = `Principal-words: ${NAME}#T1: "no, not yet" (${DAY})`;
const ASK = { cur: '0.1.0', to: '0.1.1', hash: HASH, protectedPaths: VERSION_PATHS, name: NAME };

function projectWithPage() {
  const yaml = landYaml();
  return { yaml, dir: makeRepo({ extra: { 'CLAUDE.md': pageFor(yaml) } }) };
}
const refusedExactly = (dir, args, why, env) => {
  const r = refuses(dir, args, env);
  assert.equal((r.stdout + r.stderr).trim(), `land: ${why}`);
};

test('land pages does not use a move\'s yes to take out the check and empty protected', () => {
  const { dir, yaml } = projectWithPage();
  const trailer = askMove(dir, ASK);
  write(dir, { 'wideawake.yaml': edited(edited(yaml, 'check: scripts/check\n', ''), 'protected: [scripts/, CLAUDE.md]', 'protected: []') });
  refusedExactly(dir, pages(trailer), ONLY_UPGRADE());
});

test('land pages puts the question on main, records a no, then closes the brief', () => {
  const { dir } = projectWithPage();
  const file = briefPath(NAME);
  write(dir, { [file]: open() });
  succeeds(dir, pages());
  assert.equal(show(dir, 'HEAD', file), open());

  const recorded = moveBrief({ ...VERSION_ASK, answer: `Marlo, "no, not yet", ${DAY}` });
  write(dir, { [file]: recorded });
  succeeds(dir, pages(NO_WORDS));
  assert.equal(show(dir, 'HEAD', file), recorded);

  write(dir, { [file]: closed(VERSION_ASK, 'no, not yet') });
  succeeds(dir, pages());
  assert.equal(show(dir, 'HEAD', file), closed(VERSION_ASK, 'no, not yet'));
});

test('recording a no and closing the brief in one landing is refused by the naming rule', () => {
  const { dir } = projectWithPage();
  const trailer = askMove(dir, { ...ASK, answer: 'no, not yet' });
  refusedExactly(dir, pages(trailer), `refused: the turn ${NAME}#T1 names CLAUDE.md and the landing does not change it`);
});

// ---- real landings: land upgrade ----

// A project on 0.1.0 and a stand-in home holding 0.1.1, whose commands answer the trial shortly.
function movable() {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.1', { edit: quickCommands });
  const upstream = wideawakeRepo([{ version: '0.1.1', hash: copy.hash }]);
  const yaml = yamlOn('0.1.0', OLD_HASH, PROJECT_CHECK);
  const dir = makeRepo({ extra: { 'CLAUDE.md': pageFor(yaml), 'wideawake.yaml': yaml } });
  holdScripts(dir);
  return { dir, copy, upstream, env: { HOME: home, TMPDIR: tmp }, ask: { ...ASK, hash: copy.hash } };
}
const move = (s, trailer) => ['upgrade', '0.1.1', '--from', s.upstream, '-F', messageFile(trailer)];

test('a move lands on a yes typed "Yes."', LIMIT, () => {
  const s = movable();
  const trailer = askMove(s.dir, { ...s.ask, answer: 'Yes.' });
  succeeds(s.dir, move(s, trailer), s.env);
  assert.match(show(s.dir, 'HEAD', 'wideawake.yaml'), /^wideawake: 0\.1\.1 /m);
  assert.equal(show(s.dir, 'HEAD', briefPath(NAME)), closed({ ...VERSION_ASK, hash: s.copy.hash }, 'Yes.'));
});

test('a move does not land on "no, not yet"', LIMIT, () => {
  const s = movable();
  const trailer = askMove(s.dir, { ...s.ask, answer: 'no, not yet' });
  refusedExactly(s.dir, move(s, trailer), NOT_YES, s.env);
});

test('a yes recorded before the move is spent', LIMIT, () => {
  const s = movable();
  const file = briefPath(NAME);
  const ask = { ...VERSION_ASK, hash: s.copy.hash };
  const trailer = askMove(s.dir, s.ask);
  write(s.dir, { [file]: moveBrief({ ...ask, answer: `Marlo, "yes", ${DAY}` }) });
  succeeds(s.dir, pages(trailer));
  write(s.dir, { [file]: closed(ask) });
  refusedExactly(s.dir, move(s, trailer), SPENT(), s.env);
});
