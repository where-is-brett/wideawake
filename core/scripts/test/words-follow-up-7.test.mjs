// A words trailer dated after the day it lands is refused. Rows on trees
// and two landings. Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { ruleWords } from '../lib/gate.mjs';
import { CARRIED_YAML, RULE_BLOCK } from './words-fixture.mjs';
import { makeRepo, pieceRepo, write, succeeds, refuses, stream, brief, turn, topPage, BRIEF, PRD } from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const TOP = 'docs/product/platform.md';
const SCOPE = 'docs/product/briefs/scope-tea-stand.md';
const scopeBrief = (answer) => brief({ name: 'scope-tea-stand', turns: [turn(1, { needs: 'Marlo', answer })] })
  .replace('kind: piece', 'kind: scope').replace('feature: orders', 'feature:').replace('piece: scope-tea-stand', 'piece:');

const ans = (q, d) => `Marlo, "${q}", ${d}`;
const named = (b, q, d) => ({ key: 'Principal-words', value: `${b}#T1: "${q}" (${d})` });
const base = (files) => tree({ 'wideawake.yaml': CARRIED_YAML(), [TOP]: topPage(), [PRD]: stream({ scope: '' }), [SCOPE]: scopeBrief(''), ...files });
const judge = (before, after, trailers, o = {}) =>
  ruleWords({ changed: o.changed ?? [], modeChanged: [], before, after, trailers, ruleBlock: RULE_BLOCK, day: 'day' in o ? o.day : '2026-12-01' });
const late = (value) => `refused: the Principal-words trailer ${value} is dated after 2026-12-01, the day it lands`;

const firstScope = (date, o) => {
  const b = base();
  const v = ans('yes', date);
  const a = change(b, { [SCOPE]: scopeBrief(v), [PRD]: stream({ scope: v }) });
  return judge(b, a, [named('scope-tea-stand', 'yes', date)], o);
};

test('finding 7: an answer dated after the landing day is refused', () => {
  assert.equal(firstScope('2027-01-01'), late('scope-tea-stand#T1: "yes" (2027-01-01)'));
});

test('finding 7: an answer dated one day after the landing day is refused', () => {
  assert.equal(firstScope('2026-12-02'), late('scope-tea-stand#T1: "yes" (2026-12-02)'));
});

test('finding 7: a plain trailer dated after the landing day is refused', () => {
  const b = base();
  const a = change(b, { [TOP]: topPage('\n- No stand opens on Sunday. (Marlo, "not on Sunday", 2026-12-02)') });
  assert.equal(judge(b, a, [{ key: 'Principal-words', value: '"not on Sunday" (2026-12-02)' }]), late('"not on Sunday" (2026-12-02)'));
});

test('finding 7 control: an answer dated on the landing day lands', () => {
  assert.equal(firstScope('2026-12-01'), null);
});

test('finding 7 control: with no day the check is off', () => {
  assert.equal(firstScope('2027-01-01', { day: undefined }), null);
});

const HELD = ans('ship it', '2027-01-01');
const guarded = (state) => brief({ state, turns: [turn(1, { needs: 'Marlo', answer: HELD, protectedPaths: ['scripts/x.sh'] })] });

test('finding 7 control: an answer already on main under a later date lands with its piece\'s trailer', () => {
  const b = base({ [BRIEF]: guarded('open') });
  const a = change(b, { [BRIEF]: guarded('closed'), 'scripts/x.sh': 'x\n' });
  assert.equal(judge(b, a, [named('order-form', 'ship it', '2027-01-01')], { changed: [BRIEF, 'scripts/x.sh'] }), null);
});

test('finding 7, landing (hostile 7): an answer dated after the landing day', () => {
  const dir = makeRepo({ extra: { [SCOPE]: scopeBrief('') } });
  const v = ans('yes', '2027-01-01');
  write(dir, { [SCOPE]: scopeBrief(v), [PRD]: stream({ scope: v }) });
  const r = refuses(dir, ['pages', '-m', 'Agree the scope\n\nPrincipal-words: scope-tea-stand#T1: "yes" (2027-01-01)'], {});
  assert.equal((r.stdout + r.stderr).trim(), `land: ${late('scope-tea-stand#T1: "yes" (2027-01-01)')}`);
});

test('finding 7 control, landing: a piece lands on an answer main already holds under a later date', () => {
  const dir = pieceRepo({
    turns: [turn(1, { needs: 'Marlo', answer: HELD, protectedPaths: ['scripts/x.sh'] })],
    files: { 'scripts/x.sh': 'x\n' },
  });
  succeeds(dir, ['piece', 'order-form', '-m', 'Land order form\n\nPrincipal-words: order-form#T1: "ship it" (2027-01-01)']);
});
