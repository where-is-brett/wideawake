// An answer the principal has replaced cannot be put back, by its date. Rows on
// trees and one landing. Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { ruleWords } from '../lib/gate.mjs';
import { CARRIED_YAML, RULE_BLOCK } from './words-fixture.mjs';
import { makeRepo, write, succeeds, refuses, stream, brief, turn, BRIEF, PRD } from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const SCOPE = 'docs/product/briefs/scope-tea-stand.md';
const asked = (answer, on = '2026-11-21') => turn(1, { needs: 'Marlo', answer }).replace('Asked: 2026-11-21', `Asked: ${on}`);
const orderForm = (answer) => brief({ turns: [asked(answer)] });
const scopeBrief = (answer) => brief({ name: 'scope-tea-stand', turns: [asked(answer, '2026-11-15')] })
  .replace('kind: piece', 'kind: scope').replace('feature: orders', 'feature:').replace('piece: scope-tea-stand', 'piece:');

const ans = (q, d) => `Marlo, "${q}", ${d}`;
const named = (b, q, d) => ({ key: 'Principal-words', value: `${b}#T1: "${q}" (${d})` });
const base = (files) => tree({ 'wideawake.yaml': CARRIED_YAML(), [PRD]: stream(), [BRIEF]: orderForm(''), ...files });
const judge = (before, after, trailers) =>
  ruleWords({ changed: [], modeChanged: [], before, after, trailers, ruleBlock: RULE_BLOCK, day: '2026-12-01' });

const UNCOVERED = 'refused: answer change at order-form#T1 has no Principal-words trailer that covers it';
const ANSWER_LINE = `${UNCOVERED}: it is dated before the answer it replaces`;

const reanswer = (was, now) => {
  const b = base({ [BRIEF]: orderForm(ans(...was)) });
  const a = change(b, { [BRIEF]: orderForm(ans(...now)) });
  return judge(b, a, [named('order-form', ...now)]);
};

test('finding 4: his earlier "yes" put back over his later "no, stop" is refused', () => {
  assert.equal(reanswer(['no, stop', '2026-11-23'], ['yes', '2026-11-22']), ANSWER_LINE);
});

test('finding 4: a re-answer with new words dated before the answer it replaces is refused', () => {
  assert.equal(reanswer(['no, stop', '2026-11-23'], ['carry on', '2026-11-22']), ANSWER_LINE);
});

test('finding 4 control: a re-answer with a later date still lands', () => {
  assert.equal(reanswer(['yes', '2026-11-22'], ['no, stop', '2026-11-23']), null);
});

test('finding 4 control: a re-answer on the same date with new words still lands', () => {
  assert.equal(reanswer(['yes', '2026-11-22'], ['no, stop', '2026-11-22']), null);
});

const rescope = (date) => {
  const b = base({ [SCOPE]: scopeBrief('') });
  const v = ans('smaller', date);
  const a = change(b, { [SCOPE]: scopeBrief(v), [PRD]: stream({ scope: v }) });
  return judge(b, a, [named('scope-tea-stand', 'smaller', date)]);
};

test('finding 4: a scope_agreed replaced by a fresh answer dated before the one it replaces is refused', () => {
  // main's scope is dated 2026-11-20
  assert.equal(
    rescope('2026-11-18'),
    'refused: scope change at docs/product/streams/tea-stand.md has no Principal-words trailer that covers it: it is dated before the scope it replaces',
  );
});

test('finding 4, fix: when the words are also old once folded, the date is what the refusal names', () => {
  const two = (a1) => brief({ turns: [asked(a1), turn(2, { needs: 'Marlo', answer: ans('yes', '2026-11-22') })] });
  const b = base({ [BRIEF]: two(ans('no, stop', '2026-11-23')) });
  const a = change(b, { [BRIEF]: two(ans('Yes.', '2026-11-22')) });
  assert.equal(judge(b, a, [named('order-form', 'Yes.', '2026-11-22')]), ANSWER_LINE);
});

test('finding 4, fix: the reason follows the count of the others', () => {
  const two = (a1, a2) => brief({ turns: [asked(a1), turn(2, { needs: 'Marlo', answer: a2 })] });
  const b = base({ [BRIEF]: two(ans('no', '2026-11-23'), ans('stop', '2026-11-23')) });
  const a = change(b, { [BRIEF]: two(ans('yes', '2026-11-22'), ans('go', '2026-11-22')) });
  assert.equal(judge(b, a, []), `${UNCOVERED} (and 1 more): it is dated before the answer it replaces`);
});

test('finding 4 control: a scope_agreed replaced by a later fresh answer lands', () => {
  assert.equal(rescope('2026-11-22'), null);
});

test('finding 4, landing (hostile 4): a replaced answer of his is put back over his later one', () => {
  const msg = (subject, q, d) => ['pages', '-m', `${subject}\n\nPrincipal-words: order-form#T1: "${q}" (${d})`];
  const dir = makeRepo({ extra: { [BRIEF]: orderForm(ans('yes', '2026-11-22')) } });
  write(dir, { [BRIEF]: orderForm(ans('no, stop', '2026-11-23')) });
  succeeds(dir, msg('Record the change of mind', 'no, stop', '2026-11-23'), {});
  write(dir, { [BRIEF]: orderForm(ans('yes', '2026-11-22')) });
  const r = refuses(dir, msg('Record the answer', 'yes', '2026-11-22'), {});
  assert.equal((r.stdout + r.stderr).trim(), `land: ${ANSWER_LINE}`);
});
