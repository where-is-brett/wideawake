// A front matter line "--- " opens and closes as "---"
// does, for the check of where the principal's words stand, as for the reader. Made-up data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRecords } from '../lib/checks.mjs';
import { overlay } from '../lib/tree.mjs';
import { makeRepo, write, refuses, stream, brief, topPage, landYaml, PRD, BRIEF } from './land-kit.mjs';

const PAGE = 'docs/product/milestones/first-order.md';
const VALUE = 'Marlo, "yes, done", 2026-11-27';

const milestone = ({ open = '---', close = '---', accepted = '', result = '' } = {}) =>
  [open, 'milestone: first-order', `accepted:${accepted}`, 'dropped:', close, '# One order', '', '## Path', 'x', '', '## Legs',
    '| Stream | Leg |', '|---|---|', '| tea-stand | All |', '', '## Joins', 'x', '', '## Proof', 'x', '', '## Unknowns', 'x', '',
    '## Check', 'x', '', '## Result', result, '', '## Review', ''].join('\n');

const lineOf = (text, line) => {
  const i = text.split('\n').indexOf(line);
  assert.ok(i >= 0, `the row's own text holds "${line}"`);
  return i + 1;
};
const pageMsg = (n) => `${PAGE}: line ${n} has a Marlo value outside accepted and dropped`;
const prdMsg = (n) => `${PRD}: line ${n} has a Marlo value outside Holds or In force sources, scope_agreed and Live`;

const NOTHING = { list: () => [], read: () => null };
const check = (files = {}) =>
  checkRecords(overlay(NOTHING, new Map(Object.entries({ 'wideawake.yaml': landYaml(), 'docs/product/platform.md': topPage(), [PRD]: stream(), [BRIEF]: brief(), ...files }))));

// The closing line of the front matter (the second "---") or the opening one, given a trailing space.
const spacedClose = (t) => t.replace('\n---\n', '\n--- \n');
const spacedOpen = (t) => t.replace(/^---\n/, '--- \n');

test('finding 10 (hostile 10): an accepted line in the body of a milestone page is refused', () => {
  const dir = makeRepo();
  const page = milestone({ close: '--- ', result: `accepted: ${VALUE}` });
  write(dir, { [PAGE]: page });
  const r = refuses(dir, ['pages', '-m', 'Add a draft milestone'], {});
  assert.equal((r.stdout + r.stderr).trim(), `land: refused: ${pageMsg(lineOf(page, `accepted: ${VALUE}`))}`);
});

test('finding 10 control: the fixtures are sound', () => {
  assert.deepEqual(check({ [PAGE]: milestone() }), []);
});

test('finding 10: a milestone page with a spaced closing or opening line is judged as with "---"', () => {
  for (const spaced of [{ close: '--- ' }, { open: '--- ' }, { open: '--- ', close: '--- ' }]) {
    const label = JSON.stringify(spaced);
    assert.deepEqual(check({ [PAGE]: milestone({ ...spaced, accepted: ` ${VALUE}` }) }), [], label);
    const page = milestone({ ...spaced, result: `dropped: ${VALUE}` });
    assert.deepEqual(check({ [PAGE]: page }), [pageMsg(lineOf(page, `dropped: ${VALUE}`))], label);
  }
});

const LIVE = stream({ scope: VALUE })
  .replace('\nLive:\n', `\nLive: ${VALUE}\n`)
  .replace('## In force\n', `## In force\n- Cash only. (${VALUE})\n`);

test('finding 10: a PRD closed or opened with a spaced line, with scope, In force and Live words, is sound', () => {
  assert.deepEqual(check({ [PRD]: LIVE }), []);
  assert.deepEqual(check({ [PRD]: spacedClose(LIVE) }), [], 'closing');
  assert.deepEqual(check({ [PRD]: spacedOpen(LIVE) }), [], 'opening');
});

test('finding 10: a scope_agreed line in the body of a PRD closed with "--- " is refused', () => {
  const line = `scope_agreed: ${VALUE}`;
  const prd = stream().replace('A stand.\n', `A stand.\n${line}\n`);
  assert.deepEqual(check({ [PRD]: prd }), [prdMsg(lineOf(prd, line))]);
  assert.deepEqual(check({ [PRD]: spacedClose(prd) }), [prdMsg(lineOf(prd, line))]);
});

test('finding 10: text under "## Features" is refused in a PRD closed with "--- " too', () => {
  const prd = stream().replace('## Features\n', '## Features\nStray text.\n');
  const want = [`${PRD}: line ${lineOf(prd, 'Stray text.')} is text between "## Features" and the first "### " feature heading`];
  assert.deepEqual(check({ [PRD]: prd }), want);
  assert.deepEqual(check({ [PRD]: spacedClose(prd) }), want);
});
