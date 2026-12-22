// Old words with an edit nobody can see are still old words. Rows on
// trees and two landings. Made-up names only. Characters outside ASCII are written by code point.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { ruleWords } from '../lib/gate.mjs';
import { CARRIED_YAML, RULE_BLOCK } from './words-fixture.mjs';
import { makeRepo, write, refuses, stream, brief, turn, topPage, BRIEF, PRD } from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));
const cp = (...points) => String.fromCodePoint(...points);

const TOP = 'docs/product/platform.md';
const SCOPE = 'docs/product/briefs/scope-tea-stand.md';
const ans = (q, d = '2026-11-22') => `Marlo, "${q}", ${d}`;
const named = (b, n, q, d = '2026-11-22') => ({ key: 'Principal-words', value: `${b}#T${n}: "${q}" (${d})` });
const scopeBrief = (answer) => brief({ name: 'scope-tea-stand', turns: [turn(1, { needs: 'Marlo', answer })] })
  .replace('kind: piece', 'kind: scope').replace('feature: orders', 'feature:').replace('piece: scope-tea-stand', 'piece:');
const orderForm = (first, second, o = {}) => brief({ ...o, turns: [
  turn(1, { needs: 'Marlo', answer: first, protectedPaths: o.protectedPaths }),
  ...(second === undefined ? [] : [turn(2, { needs: 'Marlo', answer: second })]),
] });

const base = (files) => tree({
  'wideawake.yaml': CARRIED_YAML(), [TOP]: topPage(), [PRD]: stream({ scope: '' }), [SCOPE]: scopeBrief(''), [BRIEF]: orderForm(ans('yes')), ...files,
});
const judge = (before, after, trailers, changed = []) =>
  ruleWords({ changed, modeChanged: [], before, after, trailers, ruleBlock: RULE_BLOCK, day: '2026-12-01' });

const SCOPE_LINE = 'refused: scope change at docs/product/streams/tea-stand.md has no Principal-words trailer that covers it';
const hint = (words) => `: "${words}" reads as words already on main; quote more of what Marlo said, or ask again`;
const folded = (words) => `${SCOPE_LINE}${hint(words)}`;
const unseen = (which, name) => `refused: ${which} has an invisible character (${name}) in its words: leave it out, in the record and the trailer`;

// A first scope on `words`, with `old` standing on main as another turn's answer.
const newScope = (old, words) => {
  const b = base({ [BRIEF]: orderForm(ans(old)) });
  const v = ans(words);
  const a = change(b, { [SCOPE]: scopeBrief(v), [PRD]: stream({ scope: v }) });
  return judge(b, a, [named('scope-tea-stand', 1, words)]);
};

const FULL_WIDTH = cp(0xff59, 0xff45, 0xff53);
for (const [name, words] of [['a full stop', 'yes.'], ['a capital', 'Yes'], ['full-width letters', FULL_WIDTH]]) {
  test(`finding 6: "yes" again with ${name} covers no new scope`, () => {
    assert.equal(newScope('yes', words), folded(words));
  });
}

test('finding 6 control: words that stand on main exactly keep today\'s line', () => {
  assert.equal(newScope('yes', 'yes'), SCOPE_LINE);
});

test('finding 6, fix: the refusal quotes the words that failed, not the first old ones', () => {
  const three = (third) => brief({ turns: [ans('yes'), ans('go on'), third].map((answer, i) => turn(i + 1, { needs: 'Marlo', answer })) });
  const b = base({ [BRIEF]: three('') });
  const v = ans('Go on!');
  const a = change(b, { [BRIEF]: three(ans('Yes.')), [SCOPE]: scopeBrief(v), [PRD]: stream({ scope: v }) });
  assert.equal(judge(b, a, [named('order-form', 3, 'Yes.'), named('scope-tea-stand', 1, 'Go on!')]), folded('Go on!'));
});

test('finding 6: old words with a full stop cover no Holds line', () => {
  const b = base();
  const a = change(b, { [TOP]: topPage('\n- Closed on Sunday. (Marlo, "yes.", 2026-11-22)') });
  assert.equal(
    judge(b, a, [{ key: 'Principal-words', value: '"yes." (2026-11-22)' }]),
    `refused: line change at ${TOP}#holds has no Principal-words trailer that covers it${hint('yes.')}`,
  );
});

test('finding 6: old words with a full stop cover no destination through a plan turn', () => {
  const PLAN = 'docs/product/briefs/stand-plan.md';
  const withDest = (d) => topPage().replace('## Holds for', `## Destination\n${d}\n\n## Holds for`);
  const plan = (answer) => brief({ name: 'stand-plan', turns: [turn(1, { needs: 'Marlo', answer }).replace('- Answer:', '- Settles: destination\n- Answer:')] })
    .replace('kind: piece', 'kind: plan').replace('stream: tea-stand', 'stream:').replace('feature: orders', 'feature:').replace('piece: stand-plan', 'piece:');
  const b = base({ [TOP]: withDest('One stand.'), [PLAN]: plan('') });
  const a = change(b, { [TOP]: withDest('Two stands.'), [PLAN]: plan(ans('Yes.')) });
  assert.equal(
    judge(b, a, [named('stand-plan', 1, 'Yes.')]),
    `refused: destination change at ${TOP}#destination has no Principal-words trailer that covers it${hint('Yes.')}`,
  );
});

test('finding 6, fix: a change with no words of its own quotes every folded trailer, once each', () => {
  const PLAN = 'docs/product/briefs/stand-plan.md';
  const withDest = (d) => topPage().replace('## Holds for', `## Destination\n${d}\n\n## Holds for`);
  const plan = (answer) => brief({ name: 'stand-plan', turns: [turn(1, { needs: 'Marlo', answer }).replace('- Answer:', '- Settles: destination\n- Answer:')] })
    .replace('kind: piece', 'kind: plan').replace('stream: tea-stand', 'stream:').replace('feature: orders', 'feature:').replace('piece: stand-plan', 'piece:');
  const order = (...answers) => brief({ turns: answers.map((answer, i) => turn(i + 1, { needs: 'Marlo', answer })) });
  const main = [ans('yes'), ans('go on')];
  const b = base({ [BRIEF]: order(...main, '', ''), [TOP]: withDest('One stand.'), [PLAN]: plan('') });
  const a = change(b, { [BRIEF]: order(...main, ans('Yes.'), ans('Yes.')), [TOP]: withDest('Two stands.'), [PLAN]: plan(ans('Go on!')) });
  const trailers = [named('order-form', 3, 'Yes.'), named('order-form', 4, 'Yes.'), named('stand-plan', 1, 'Go on!')];
  assert.equal(
    judge(b, a, trailers),
    `refused: destination change at ${TOP}#destination has no Principal-words trailer that covers it: "Yes." or "Go on!" reads as words already on main; quote more of what Marlo said, or ask again`,
  );
});

test('finding 6: an answer on main holding a filler letter is the same words as the clean ones', () => {
  assert.equal(newScope(`ye${cp(0x3164)}s`, 'yes'), folded('yes'));
});

const NAI = cp(0x3bd, 0x3b1, 0x3b9);
const OCHI = cp(0x3cc, 0x3c7, 0x3b9);
test('finding 6 control: words in another script are told apart', () => {
  assert.equal(newScope(NAI, OCHI), null);
});

test('finding 6: words in another script with a full stop are still old', () => {
  assert.equal(newScope(NAI, `${NAI}.`), folded(`${NAI}.`));
});

const UP = cp(0x1f44d);
const DOWN = cp(0x1f44e);
test('finding 6 control: two different emoji answers stay different', () => {
  assert.equal(newScope(UP, DOWN), null);
});

test('finding 6 control: the same emoji again is old words, under today\'s line', () => {
  assert.equal(newScope(UP, UP), SCOPE_LINE);
});

const firstAnswer = (record, quoted = record) => {
  const b = base({ [BRIEF]: orderForm(ans('yes'), '') });
  const a = change(b, { [BRIEF]: orderForm(ans('yes'), ans(record)) });
  return judge(b, a, [named('order-form', 2, quoted)]);
};

test('finding 6 control: the quote and date of an approved first answer still land', () => {
  assert.equal(firstAnswer('yes'), null);
  assert.equal(firstAnswer('yes.'), null);
});

test('finding 6 control: trailer and record still have to match exactly', () => {
  assert.equal(firstAnswer('yes.', 'yes'), 'refused: answer change at order-form#T2 has no Principal-words trailer that covers it');
});

const HIDDEN = [['U+200B', 0x200b], ['U+FEFF', 0xfeff], ['U+3164', 0x3164], ['U+0001', 0x0001]];
for (const [name, point] of HIDDEN) {
  test(`finding 6: a trailer with ${name} in its words is refused`, () => {
    assert.equal(firstAnswer(`ye${cp(point)}s`), unseen('the Principal-words trailer for order-form#T2', name));
  });
}

test('finding 6: a plain trailer with an invisible character is refused', () => {
  const words = `not on${cp(0x200b)} Sunday`;
  const b = base();
  const a = change(b, { [TOP]: topPage(`\n- No stand opens on Sunday. (Marlo, "${words}", 2026-11-22)`) });
  assert.equal(
    judge(b, a, [{ key: 'Principal-words', value: `"${words}" (2026-11-22)` }]),
    unseen('a Principal-words trailer', 'U+200B'),
  );
});

test('finding 6 control: an answer on main that holds an invisible character lands with its piece', () => {
  const words = `ship${cp(0x200b)} it`;
  const piece = (state) => orderForm(ans(words), undefined, { state, protectedPaths: ['scripts/x.sh'] });
  const b = base({ [BRIEF]: piece('open') });
  const a = change(b, { [BRIEF]: piece('closed'), 'scripts/x.sh': 'x\n' });
  assert.equal(judge(b, a, [named('order-form', 1, words)], [BRIEF, 'scripts/x.sh']), null);
});

for (const [name, words, expected] of [
  ['a zero-width space', `yes${cp(0x200b)}`, unseen('the Principal-words trailer for scope-tea-stand#T1', 'U+200B')],
  ['a full stop', 'yes.', folded('yes.')],
]) {
  test(`finding 6, landing (hostile 6): old words with ${name} cover a new scope`, () => {
    const dir = makeRepo({ extra: { [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: ans('yes') })] }), [SCOPE]: scopeBrief('') } });
    const v = ans(words);
    write(dir, { [SCOPE]: scopeBrief(v), [PRD]: stream({ scope: v }) });
    const r = refuses(dir, ['pages', '-m', `Agree the scope\n\nPrincipal-words: scope-tea-stand#T1: "${words}" (2026-11-22)`], {});
    assert.equal((r.stdout + r.stderr).trim(), `land: ${expected}`);
  });
}
