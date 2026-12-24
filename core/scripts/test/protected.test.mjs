import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { readProject } from '../lib/project.mjs';
import { protectedEntries, isProtected, protectedChanges, protectedMatcher } from '../lib/protected.mjs';
import { FIXTURE_YAML } from './fixture.mjs';
import { RULE_BLOCK } from './words-fixture.mjs';

const NOTHING = { list: () => [], read: () => null };
const treeOf = (files) => overlay(NOTHING, new Map(Object.entries(files)));

// A project file read from the fixture text plus extra top-level keys; it must read clean.
const P = (extra = '') => {
  const r = readProject(FIXTURE_YAML + extra);
  assert.deepEqual(r.problems, []);
  return r.value;
};
const prot = (project, path) => protectedMatcher(project)(path);

test('the fixed set is protected in any case or compatibility spelling', () => {
  const project = P();
  for (const p of ['wideawake.yaml', 'Wideawake.YAML', 'scripts/land', 'Scripts/Check', 'ſcripts/status', '.claude/settings.json', '.Claude/hooks/x.sh', 'docs/.claude/x']) {
    assert.equal(prot(project, p), true, p);
  }
  for (const p of ['scripts/landx', 'scripts/project-check', 'wideawake.yaml.bak']) {
    assert.equal(prot(project, p), false, p);
  }
});

test('the check file the project names is protected', () => {
  const project = P('check: scripts/project-check\n');
  assert.equal(prot(project, 'scripts/project-check'), true);
  assert.equal(prot(project, 'Scripts/Project-Check'), true);
});

test('an entry is a folder, a path and what is under it, or a pattern cut to its folder', () => {
  const project = P('protected: [rules/, secrets, brand/*.txt]\n');
  for (const p of ['rules/a.txt', 'secrets', 'secrets/k', 'brand/a.md']) assert.equal(prot(project, p), true, p);
  for (const p of ['rulesx/a', 'secretsx', 'brandx/a.txt']) assert.equal(prot(project, p), false, p);
});

test("the list is the project given, never the after tree's", () => {
  const main = P('protected: [rules/]\n');
  const mainYaml = FIXTURE_YAML + 'protected: [rules/]\n';
  const before = treeOf({ 'wideawake.yaml': mainYaml, 'rules/a.txt': 'one' });
  const after = overlay(before, new Map([['wideawake.yaml', FIXTURE_YAML], ['rules/a.txt', 'two']]));
  const got = protectedChanges({
    changed: ['rules/a.txt', 'wideawake.yaml'],
    before,
    after,
    project: main,
    ruleBlock: RULE_BLOCK,
  });
  assert.deepEqual(got, ['rules/a.txt', 'wideawake.yaml'].sort());
});

test('the rule page counts only when its block changes', () => {
  const project = P();
  const page = 'intro\n<!-- wideawake:start -->\nx\n<!-- wideawake:end -->\n';
  const before = treeOf({ 'CLAUDE.md': page });
  const run = (text) => {
    const after = overlay(before, new Map([['CLAUDE.md', text]]));
    return protectedChanges({ changed: ['CLAUDE.md'], before, after, project, ruleBlock: RULE_BLOCK });
  };
  assert.deepEqual(run('intro edited\n<!-- wideawake:start -->\nx\n<!-- wideawake:end -->\n'), []);
  assert.deepEqual(run('intro\n<!-- wideawake:start -->\ny\n<!-- wideawake:end -->\n'), ['CLAUDE.md']);
  assert.deepEqual(run('intro\nx\n'), ['CLAUDE.md']);
  assert.deepEqual(run(null), ['CLAUDE.md']);
  assert.deepEqual(run(page + '<!-- wideawake:start -->\nz\n<!-- wideawake:end -->\n'), ['CLAUDE.md']);
  // a mode change counts: the page is listed with the same text (a symlink can make it vanish on disk)
  assert.deepEqual(
    protectedChanges({ changed: ['CLAUDE.md'], before, after: before, project, ruleBlock: RULE_BLOCK }),
    ['CLAUDE.md'],
  );
});

test('the rule page with CRLF line endings and the same block text counts', () => {
  const project = P();
  const page = 'intro\n<!-- wideawake:start -->\nx\n<!-- wideawake:end -->\n';
  const before = treeOf({ 'CLAUDE.md': page });
  const after = overlay(before, new Map([['CLAUDE.md', page.replace(/\n/g, '\r\n')]]));
  assert.deepEqual(protectedChanges({ changed: ['CLAUDE.md'], before, after, project, ruleBlock: RULE_BLOCK }), ['CLAUDE.md']);
});

test("a protected path the caller's list leaves out is still found", () => {
  const project = P();
  const before = treeOf({ 'scripts/check': 'a' });
  const after = treeOf({ 'scripts/check2': 'a' });
  const got = protectedChanges({ changed: [], before, after, project, ruleBlock: RULE_BLOCK });
  assert.deepEqual(got, ['scripts/check']);
});

test('an entry with a glob in its first segment protects every path', () => {
  const project = P('protected: ["*.md"]\n');
  assert.equal(prot(project, 'README.md'), true);
  assert.equal(prot(project, 'a/b'), true);
});

test('a rule page without a well-formed block on either side is protected when its text changes', () => {
  const project = P();
  const block = (t) => `<!-- wideawake:start -->\n${t}\n<!-- wideawake:end -->\n`;
  const run = (b, a) => {
    const before = treeOf(b === null ? {} : { 'CLAUDE.md': b });
    const after = overlay(before, new Map([['CLAUDE.md', a]]));
    return protectedChanges({ changed: ['CLAUDE.md'], before, after, project, ruleBlock: RULE_BLOCK });
  };
  assert.deepEqual(run(block('a') + block('b'), block('a') + block('c')), ['CLAUDE.md']);
  assert.deepEqual(run(null, 'no block here\n'), ['CLAUDE.md']);
  const broken = 'one\n<!-- wideawake:start -->\nno end\n';
  const before = treeOf({ 'CLAUDE.md': broken });
  // a mode change counts
  assert.deepEqual(protectedChanges({ changed: ['CLAUDE.md'], before, after: before, project, ruleBlock: RULE_BLOCK }), ['CLAUDE.md']);
});

test('a glob is found after compatibility folding', () => {
  const project = P('protected: ["rules/＊.txt"]\n');
  assert.equal(prot(project, 'rules/a.txt'), true);
});

test('a folder entry also protects the bare path', () => {
  const project = P('protected: [rules/]\n');
  assert.equal(prot(project, '.claude'), true);
  assert.equal(prot(project, 'rules'), true);
});
