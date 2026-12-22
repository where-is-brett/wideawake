import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readProject } from '../lib/project.mjs';
import { recordsContext } from '../lib/records.mjs';
import { FIXTURE_YAML } from './fixture.mjs';

const FILE = 'wideawake.yaml';

const read = (extra) => readProject(`${FIXTURE_YAML}${extra}`);

const PATTERN = '^[1-9][0-9]?$';
const refusedWith = (extra, expected) => {
  const r = read(extra);
  assert.equal(r.value, null, 'value is null when there is a problem');
  assert.deepEqual(r.problems, expected.map((p) => `${FILE}: ${p}`));
};

test('a project file without planning has no planning key and designLimit 3', () => {
  const r = readProject(FIXTURE_YAML);
  assert.deepEqual(r.problems, []);
  assert.equal(Object.hasOwn(r.value, 'planning'), false);
  assert.equal(recordsContext(r.value).designLimit, 3);
});

test('planning in block form gives that designLimit', () => {
  const r = read('planning:\n  design_limit: 5\n');
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.planning, { design_limit: '5' });
  assert.equal(recordsContext(r.value).designLimit, 5);
});

test('planning in flow form gives that designLimit', () => {
  const r = read('planning: {design_limit: 5}\n');
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.planning, { design_limit: '5' });
  assert.equal(recordsContext(r.value).designLimit, 5);
});

test('an empty planning fills design_limit 3', () => {
  const r = read('planning: {}\n');
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.planning, { design_limit: '3' });
  assert.equal(recordsContext(r.value).designLimit, 3);
});

test('a quoted design_limit "5" reads as designLimit 5', () => {
  const r = read('planning:\n  design_limit: "5"\n');
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.planning, { design_limit: '5' });
  assert.equal(recordsContext(r.value).designLimit, 5);
});

test('the largest allowed value, 99, and the smallest, 1, are read', () => {
  for (const n of ['1', '99']) {
    const r = read(`planning: {design_limit: ${n}}\n`);
    assert.deepEqual(r.problems, [], n);
    assert.equal(recordsContext(r.value).designLimit, Number(n));
  }
});

const BAD_ROWS = [
  ['design_limit 0', 'planning:\n  design_limit: 0\n', [`planning.design_limit: "0" does not match ${PATTERN}`]],
  ['design_limit 100', 'planning:\n  design_limit: 100\n', [`planning.design_limit: "100" does not match ${PATTERN}`]],
  ['design_limit two', 'planning:\n  design_limit: two\n', [`planning.design_limit: "two" does not match ${PATTERN}`]],
  ['design_limit -1', 'planning:\n  design_limit: -1\n', [`planning.design_limit: "-1" does not match ${PATTERN}`]],
  ['design_limit a list', 'planning:\n  design_limit: [1, 2]\n', ['planning.design_limit: must be a single text value']],
  ['an unknown key', 'planning:\n  design_limit: 3\n  bogus: x\n', ['planning.bogus: unknown key']],
  ['planning with an empty value', 'planning:\n', ['planning: must be a mapping']],
  ['planning: 5', 'planning: 5\n', ['planning: must be a mapping']],
  ['design_limit quoted "05"', 'planning:\n  design_limit: "05"\n', [`planning.design_limit: "05" does not match ${PATTERN}`]],
];
for (const [label, extra, expected] of BAD_ROWS) {
  test(`a bad planning value is refused: ${label}`, () => refusedWith(extra, expected));
}

test('x-absent only changes absence: every other object key still gets its defaults', () => {
  const r = readProject(FIXTURE_YAML);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.tiers, { lead: 'top', owner: 'high', builder: 'mid', search: 'low' });
  assert.deepEqual(r.value.records, { root: 'docs/product', top_page: 'platform.md', specs: 'docs/superpowers/specs', plans: 'docs/superpowers/plans' });
  const small = readProject(`wideawake: 1.2.3\ncore_hash: sha256:${'a'.repeat(64)}\nproject: a-b\nprincipal: {name: Ann}\n`);
  assert.deepEqual(small.problems, []);
  assert.equal(Object.hasOwn(small.value, 'planning'), false);
  assert.deepEqual(small.value.tiers, { lead: 'top', owner: 'high', builder: 'mid', search: 'low' });
  assert.equal(small.value.records.top_page, 'product.md');
});
