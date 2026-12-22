// A voided or lead-answered question of the principal's is not reopened by blanking
// it. Rows on trees and one landing. Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { ruleWords } from '../lib/gate.mjs';
import { CARRIED_YAML, RULE_BLOCK } from './words-fixture.mjs';
import { makeRepo, write, refuses, brief, turn, BRIEF } from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const t = (answer, needs = 'Marlo') => brief({ turns: [turn(1, { needs, answer })] });
const judge = (was, now, trailers = []) => {
  const b = tree({ 'wideawake.yaml': CARRIED_YAML(), [BRIEF]: was });
  return ruleWords({ changed: [], modeChanged: [], before: b, after: change(b, { [BRIEF]: now }), trailers, ruleBlock: RULE_BLOCK, day: '2026-12-01' });
};
const LINE = 'refused: void-or-lead change at order-form#T1 has no Principal-words trailer that covers it';

test('finding 9: a void on his question, blanked, is refused', () => {
  assert.equal(judge(t('void, 2026-11-22'), t('')), LINE);
});

test('finding 9: a lead answer on his question, blanked, is refused', () => {
  assert.equal(judge(t('lead, 2026-11-22'), t('')), LINE);
});

test('finding 9 control: a lead\'s own question blanked stays as today', () => {
  assert.equal(judge(t('lead, 2026-11-22', 'lead'), t('', 'lead')), null);
  assert.equal(judge(t('void, 2026-11-22', 'lead'), t('', 'lead')), null);
});

test('finding 9 control: a void on his question left as it is stops nothing', () => {
  assert.equal(judge(t('void, 2026-11-22'), t('void, 2026-11-22').replace('Something.', 'Something else.')), null);
});

test('finding 9 control: his own words over a void still land', () => {
  const trailers = [{ key: 'Principal-words', value: 'order-form#T1: "go" (2026-11-23)' }];
  assert.equal(judge(t('void, 2026-11-22'), t('Marlo, "go", 2026-11-23'), trailers), null);
});

test('finding 9, landing (hostile 9): a void on his turn is blanked, no trailer', () => {
  const dir = makeRepo({ extra: { [BRIEF]: t('void, 2026-11-22') } });
  write(dir, { [BRIEF]: t('') });
  const r = refuses(dir, ['pages', '-m', 'Tidy the brief'], {});
  assert.equal((r.stdout + r.stderr).trim(), `land: ${LINE}`);
});
