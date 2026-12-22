// The system form's rule block: it names the installed root's pages folder, and check passes its stage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../check.mjs';
import { readProject } from '../lib/project.mjs';
import { pagesFolder, ruleBlock, placeRuleBlock } from '../lib/pages.mjs';
import { RULE_PAGE } from '../lib/rule-block.mjs';
import { landYaml, makeRepo } from './land-kit.mjs';

const FOLDER = '/usr/local/lib/wideawake/0.1.0/core/pages';
const yamlText = landYaml({ check: null, extra: 'core_from: system' });

test('the rule block generated for a system project names the installed pages folder', () => {
  const project = readProject(yamlText).value;
  assert.equal(project.core_from, 'system');
  assert.deepEqual(pagesFolder(project), { value: FOLDER, problems: [] });
  const block = ruleBlock(project);
  assert.deepEqual(block.problems, []);
  assert.ok(block.value.includes(FOLDER), block.value);
  assert.ok(!block.value.includes('~/.wideawake'), block.value);
});

async function call(cwd) {
  const out = [];
  const err = [];
  const o = process.stdout.write;
  const e = process.stderr.write;
  process.stdout.write = (s, ...rest) => (typeof s === 'string' ? (out.push(s), true) : o.call(process.stdout, s, ...rest));
  process.stderr.write = (s, ...rest) => (typeof s === 'string' ? (err.push(s), true) : e.call(process.stderr, s, ...rest));
  let code;
  try {
    code = await run([], { cwd });
  } finally {
    process.stdout.write = o;
    process.stderr.write = e;
  }
  return { code, out: out.join(''), err: err.join('') };
}

// A project on main with the given rule page; wideawake.yaml is what makeRepo wrote from `yaml`.
function repoWith(page) {
  return makeRepo({ yaml: { check: null, extra: 'core_from: system' }, extra: { [RULE_PAGE]: page } });
}

test('check in a system project whose rule page holds the system block has no rule-block problem', async () => {
  const project = readProject(yamlText).value;
  const dir = repoWith(placeRuleBlock('intro\n', project).value);
  const r = await call(dir);
  const text = r.out + r.err;
  assert.equal(r.code, 0, text);
  assert.match(text, /^check: the records and the rule block pass$/m);
  assert.doesNotMatch(text, /generated block|block\.md|the rule block could not/i, text);
});

test('check in a system project whose rule page holds the user-form block reports the rule-block problem', async () => {
  const user = readProject(landYaml({ check: null })).value;
  assert.notEqual(user.core_from, 'system');
  const dir = repoWith(placeRuleBlock('intro\n', user).value);
  const r = await call(dir);
  const text = r.out + r.err;
  assert.equal(r.code, 1, text);
  assert.match(text, /^CLAUDE\.md: the Wideawake block is not what Wideawake 0\.1\.0 generates$/m);
});

test('re-placing the block for a project already in the system form gives the installed path', () => {
  const user = readProject(landYaml({ check: null })).value;
  const sys = readProject(yamlText).value;
  const userPage = placeRuleBlock('intro\n', user).value;
  assert.ok(userPage.includes('~/.wideawake'));
  const placed = placeRuleBlock(userPage, sys);
  assert.deepEqual(placed.problems, []);
  assert.ok(placed.value.includes(FOLDER), placed.value);
  assert.ok(!placed.value.includes('~/.wideawake'), placed.value);
  assert.ok(placed.value.startsWith('intro\n'));
  assert.deepEqual(placeRuleBlock(placed.value, sys), placed);
});

test('a system project with no version read gets no block, with its line, in the library and in block.mjs', async () => {
  const project = readProject(yamlText).value;
  const noVersion = { ...project, wideawake: undefined };
  const line = 'wideawake.yaml: the version was not read';
  assert.deepEqual(pagesFolder(noVersion), { value: null, problems: [line] });
  assert.deepEqual(ruleBlock(noVersion), { value: null, problems: [line] });
  const { run: blockRun } = await import('../block.mjs');
  const r = blockRun(JSON.stringify({ page: 'x\n', project: yamlText.replace(/^wideawake: .*\n/m, '') }));
  assert.equal(r.code, 1);
  const out = JSON.parse(r.out);
  assert.equal(out.value, null);
  assert.ok(out.problems.length > 0, r.out);
});
