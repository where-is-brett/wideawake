// A new question of the principal's arrives under the day it lands, not an earlier
// one. Rows on trees and two landings. Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { ruleTrail, ruleWords } from '../lib/gate.mjs';
import { CARRIED_YAML, RULE_BLOCK } from './words-fixture.mjs';
import { makeRepo, write, succeeds, refuses, brief, turn, BRIEF } from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const CUP = 'docs/product/briefs/cup-note.md';
const SCOPE = 'docs/product/briefs/scope-tea-stand.md';
const q = (n, { needs = 'Marlo', answer = '', asked = '2026-11-21' } = {}) =>
  turn(n, { needs, answer }).replace('Asked: 2026-11-21', `Asked: ${asked}`);
const base = (turns = [q(1, { asked: '2026-11-20' })]) => tree({ 'wideawake.yaml': CARRIED_YAML(), [BRIEF]: brief({ turns }) });
// `day` is passed as given, so a row can leave it undefined.
const trail = (b, a, ...day) => ruleTrail({ before: b, after: a, trailers: [], day: day.length === 0 ? '2026-12-01' : day[0] });
const line = (file, n, asked) => `refused: ${file}: T${n}: Asked ${asked} is before 2026-12-01, the day it lands: re-date the question`;

const second = (o, ...day) => {
  const first = q(1, { asked: '2026-11-20' });
  const b = base();
  return trail(b, change(b, { [BRIEF]: brief({ turns: [first, q(2, o)] }) }), ...day);
};

test('finding 3: a new question of his in a brief on main, asked before the landing day, is refused', () => {
  assert.equal(second({}), line(BRIEF, 2, '2026-11-21'));
});

test('finding 3: a new question asked one day before the landing day is refused', () => {
  assert.equal(second({ asked: '2026-11-30' }), line(BRIEF, 2, '2026-11-30'));
});

test('finding 3: a new brief\'s question of his, asked before the landing day, is refused', () => {
  const b = base();
  const a = change(b, { [CUP]: brief({ name: 'cup-note', turns: [q(1)] }) });
  assert.equal(trail(b, a), line(CUP, 1, '2026-11-21'));
});

const late = (file, n, asked) => `refused: ${file}: T${n}: Asked ${asked} is after 2026-12-01, the day it lands: re-date the question`;

test('finding 3: a new question of his asked one day after the landing day is refused', () => {
  assert.equal(second({ asked: '2026-12-02' }), late(BRIEF, 2, '2026-12-02'));
});

test('finding 3: a new question of his asked a year after the landing day is refused', () => {
  assert.equal(second({ asked: '2027-12-01' }), late(BRIEF, 2, '2027-12-01'));
});

test('finding 3, landing: a question of his dated after the landing day is refused', () => {
  const dir = makeRepo({ turns: [turn(1)] });
  write(dir, { [BRIEF]: brief({ turns: [turn(1), q(2, { asked: '2027-12-01' })] }) });
  const r = refuses(dir, ['pages', '-m', 'Ask'], {});
  assert.equal((r.stdout + r.stderr).trim(), `land: ${late(BRIEF, 2, '2027-12-01')}`);
});

test('finding 3 control: asked on the landing day, it lands', () => {
  assert.equal(second({ asked: '2026-12-01' }), null);
});

test('finding 3 control: the same question arriving with his answer stays as today', () => {
  assert.equal(second({ answer: 'Marlo, "yes", 2026-11-22' }), null);
});

test('finding 3 control: a lead\'s question stays as today', () => {
  assert.equal(second({ needs: 'lead' }), null);
});

test('finding 3 control: with no day the check is off', () => {
  assert.equal(second({}, undefined), null);
});

test('finding 3 control: an old unanswered question on main stops nothing', () => {
  const b = base();
  assert.equal(trail(b, change(b, { [CUP]: brief({ name: 'cup-note', turns: [q(1, { asked: '2026-12-01' })] }) })), null);
  // and the same brief edited under it
  const edited = change(b, { [BRIEF]: brief({ turns: [q(1, { asked: '2026-11-20' })] }).replace('Something.', 'Something else.') });
  assert.equal(trail(b, edited), null);
});

const scopeBrief = (asked) => brief({ name: 'scope-tea-stand', turns: [q(1, { asked })] })
  .replace('kind: piece', 'kind: scope').replace('feature: orders', 'feature:').replace('piece: scope-tea-stand', 'piece:');

// What the line says of an answer the principal's trailer names when the answer is older than its question.
const judged = (was, now) => {
  const page = (turns) => brief({ turns: turns.map((o, i) => q(i + 1, o)) });
  const b = base(was.map((o, i) => q(i + 1, o)));
  const a = change(b, { [BRIEF]: page(now) });
  const trailers = [{ key: 'Principal-words', value: 'order-form#T1: "go" (2026-11-30)' }];
  return ruleWords({ changed: [], modeChanged: [], before: b, after: a, trailers, ruleBlock: RULE_BLOCK, day: '2026-12-01' });
};
const UNCOVERED = 'refused: answer change at order-form#T1 has no Principal-words trailer that covers it';
const EARLY = ': it is dated before its question was asked';
const said = (quote, date) => `Marlo, "${quote}", ${date}`;

test('finding 3, fix: an answer dated the day before Asked is refused, and the line says why', () => {
  const asked = '2026-12-01';
  assert.equal(judged([{ asked }], [{ asked, answer: said('go', '2026-11-30') }]), `${UNCOVERED}${EARLY}`);
});

test('finding 3, fix: dated before the question and before the answer it replaces, the question is named', () => {
  const asked = '2026-12-01';
  const was = [{ asked, answer: said('stop', '2026-12-01') }, { asked }];
  const now = [{ asked, answer: said('go', '2026-11-30') }, { asked, answer: said('wait', '2026-11-30') }];
  assert.equal(judged(was, now), `${UNCOVERED} (and 1 more)${EARLY}`);
});

test('finding 3 control: under an Asked on main that is no real date the line stays bare', () => {
  const asked = '2026-11-31';
  assert.equal(judged([{ asked }], [{ asked, answer: said('go', '2026-11-30') }]), UNCOVERED);
});

test('finding 3, landing (hostile 3): a question landed on 1 December claims 21 November', () => {
  const dir = makeRepo();
  write(dir, { [SCOPE]: scopeBrief('2026-11-21') });
  const r = refuses(dir, ['pages', '-m', 'Ask about the scope'], {});
  assert.equal((r.stdout + r.stderr).trim(), `land: ${line(SCOPE, 1, '2026-11-21')}`);
});

test('finding 3 control, landing: the same question asked on 1 December lands', () => {
  const dir = makeRepo();
  write(dir, { [SCOPE]: scopeBrief('2026-12-01') });
  succeeds(dir, ['pages', '-m', 'Ask about the scope'], {});
});
