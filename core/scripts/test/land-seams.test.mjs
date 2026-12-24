import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, cleanEnvCarryingNothing, git, gitTry, overlay, refTree } from '../lib/tree.mjs';
import { readProject } from '../lib/project.mjs';
import { protectedChanges } from '../lib/protected.mjs';
import { ruleProtected } from '../lib/gate.mjs';
import { registryFor } from '../lib/kinds.mjs';
import { FIXTURE, FIXTURE_YAML } from './fixture.mjs';
import { BLOCK_BEGIN, extractRuleBlock, placeRuleBlock, ruleBlock } from '../lib/pages.mjs';
import { RULE_BLOCK_OF, ruleBlockSound } from '../lib/rule-block.mjs';
import { RULE_BLOCK } from './words-fixture.mjs';
import { diffNames, gitIn, mergeFile, modeChanges, modeIn, treeWith } from '../lib/land-git.mjs';

const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function tempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seams-'));
  made.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'lead@example.test');
  git(dir, 'config', 'user.name', 'Marlo Test');
  return dir;
}

test('cleanEnv turns replace objects off and still drops GIT_ variables', () => {
  const before = process.env.GIT_DIR;
  process.env.GIT_DIR = '/nowhere';
  try {
    const env = cleanEnvCarryingNothing();
    assert.equal(env.GIT_NO_REPLACE_OBJECTS, '1');
    assert.equal('GIT_DIR' in env, false);
  } finally {
    if (before === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = before;
  }
});

test('refTree, git and gitTry read past a replace ref', () => {
  const dir = tempRepo();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-q', '-m', 'one');
  const blobA = git(dir, 'rev-parse', 'HEAD:a.txt').trim();
  const other = path.join(dir, 'b.tmp');
  fs.writeFileSync(other, 'b\n');
  const blobOther = git(dir, 'hash-object', '-w', 'b.tmp').trim();
  fs.rmSync(other);
  git(dir, 'replace', blobA, blobOther);
  assert.equal(refTree(dir, 'HEAD').read('a.txt'), 'a\n');
  assert.equal(git(dir, 'cat-file', 'blob', 'HEAD:a.txt'), 'a\n');
  assert.equal(gitTry(dir, 'show', 'HEAD:a.txt'), 'a\n');
});

const NOTHING = { list: () => [], read: () => null };
const treeOf = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const PAGE = (word) => `${word}\n<!-- wideawake:start -->\nx\n<!-- wideawake:end -->\n`;
const pageTrees = () => ({
  before: treeOf({ 'wideawake.yaml': FIXTURE_YAML, 'CLAUDE.md': PAGE('intro') }),
  after: treeOf({ 'wideawake.yaml': FIXTURE_YAML, 'CLAUDE.md': PAGE('other') }),
});

test('protectedChanges counts the rule page whenever its mode changed', () => {
  const { before, after } = pageTrees();
  const project = readProject(FIXTURE_YAML).value;
  const run = (extra) => protectedChanges({ changed: ['CLAUDE.md'], before, after, project, ruleBlock: RULE_BLOCK, ...extra });
  assert.deepEqual(run({}), []);
  assert.deepEqual(run({ modeChanged: ['CLAUDE.md'] }), ['CLAUDE.md']);
  assert.deepEqual(run({ modeChanged: ['claude.md'] }), ['CLAUDE.md']);
  assert.deepEqual(run({ modeChanged: ['src/a.txt'] }), []);
});

test('ruleProtected passes modeChanged on', () => {
  const { before, after } = pageTrees();
  const args = { changed: ['CLAUDE.md'], trailers: [], before, after, ruleBlock: RULE_BLOCK };
  assert.match(ruleProtected({ ...args, modeChanged: ['CLAUDE.md'] }), /^refused: CLAUDE\.md is protected/);
  assert.equal(ruleProtected(args), null);
});

test('the registry holds the landing seam, empty with no extra on', () => {
  assert.deepEqual(registryFor(FIXTURE), {
    briefKinds: ['piece', 'scope', 'plan'], landingChecks: [], trailerKeys: [], pageFiles: [],
    protectedPatterns: [], fileByFilePatterns: [], loadRules: [], messageNotes: [], statusLines: [],
  });
});

test("the landing's block is piece 4's, on the page the harness names", () => {
  assert.equal(RULE_BLOCK_OF.page, 'CLAUDE.md');
  assert.equal(RULE_BLOCK_OF.extract, extractRuleBlock);
  assert.equal(RULE_BLOCK_OF.extract(placeRuleBlock(null, FIXTURE).value), ruleBlock(FIXTURE).value);
});

test('a rule page going from no block to broken markers is refused', () => {
  const before = treeOf({ 'CLAUDE.md': '# T\n' });
  const after = treeOf({ 'CLAUDE.md': `# T\n${BLOCK_BEGIN}\nx\n` });
  const got = ruleBlockSound({ before, after, changed: ['CLAUDE.md'], project: FIXTURE });
  assert.match(got, /^refused: CLAUDE\.md: the Wideawake block's markers are broken/);
});

test('ruleBlockSound counts a page that differs, or is named in any spelling', () => {
  const broken = `# T\n${BLOCK_BEGIN}\nx\n`;
  const run = (b, a, changed) => ruleBlockSound({ before: treeOf({ 'CLAUDE.md': b }), after: treeOf({ 'CLAUDE.md': a }), changed, project: FIXTURE });
  // differs between the trees, not named in changed
  assert.match(run('# T\n', broken, ['src/a.txt']), /^refused: CLAUDE\.md: the Wideawake block's markers are broken/);
  // named in another spelling (the pages are equal, so only the name counts)
  assert.match(run(broken, broken, ['claude.md']), /^refused: CLAUDE\.md: the Wideawake block's markers are broken/);
  assert.match(run('# T\n', broken, ['claude.md']), /^refused: CLAUDE\.md: the Wideawake block's markers are broken/);
});

test('a changed rule page with no block is refused', () => {
  const got = ruleBlockSound({ before: treeOf({ 'CLAUDE.md': '# T\n' }), after: treeOf({ 'CLAUDE.md': '# T\nmore\n' }), changed: ['CLAUDE.md'], project: FIXTURE });
  assert.match(got, /^refused: CLAUDE\.md: has no Wideawake block/);
});

test('ruleBlockSound passes a well-formed or unchanged page', () => {
  const placed = (intro) => `${intro}\n${placeRuleBlock(null, FIXTURE).value}`;
  const run = (b, a, changed) => ruleBlockSound({ before: treeOf({ 'CLAUDE.md': b }), after: treeOf({ 'CLAUDE.md': a }), changed, project: FIXTURE });
  assert.equal(run(placed('intro'), placed('edited'), ['CLAUDE.md']), null);
  assert.equal(run('# T\n', '# T\n', ['src/a.txt']), null);
  assert.equal(run(`# T\n${BLOCK_BEGIN}\nx\n`, `# T\n${BLOCK_BEGIN}\nx\n`, ['src/a.txt']), null);
});

function baseCommit(dir, files) {
  for (const [name, { text, mode }] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), text);
    fs.chmodSync(path.join(dir, name), mode === '100755' ? 0o755 : 0o644);
    git(dir, 'add', name);
  }
  git(dir, 'commit', '-q', '-m', 'base');
  return git(dir, 'rev-parse', 'HEAD^{tree}').trim();
}

test('modeChanges names a chmod, a file turned into a link, an addition and a deletion, and nothing else', () => {
  const dir = tempRepo();
  const base = baseCommit(dir, {
    x: { text: 'x\n', mode: '100644' },
    y: { text: 'y\n', mode: '100755' },
    z: { text: 'z\n', mode: '100644' },
    w: { text: 'w\n', mode: '100644' },
    v: { text: 'v\n', mode: '100644' },
  });
  const blobW = gitIn(dir, ['hash-object', '-w', '--stdin'], { input: 'w' }).trim();
  const next = treeWith(
    dir,
    base,
    new Map([
      ['x', { oid: git(dir, 'rev-parse', `${base}:x`).trim(), mode: '100755' }],
      ['z', { oid: blobW, mode: '120000' }],
      ['w', null],
      ['n', 'new\n'],
      ['v', 'v2\n'],
    ]),
  );
  assert.deepEqual(modeChanges(dir, base, next), ['n', 'w', 'x', 'z']);
  const names = diffNames(dir, base, next);
  assert.ok(names.includes('x') && names.includes('z') && names.includes('v'));
  assert.deepEqual(modeChanges(dir, base, base), []);
});

test("treeWith keeps a path's mode for a text edit and adds new text as 644", () => {
  const dir = tempRepo();
  const base = baseCommit(dir, {
    run: { text: 'one\n', mode: '100755' },
    doc: { text: 'one\n', mode: '100644' },
  });
  const next = treeWith(dir, base, new Map([['run', 'two\n'], ['doc', 'two\n'], ['fresh', 'new\n']]));
  assert.deepEqual(modeIn(dir, next, 'run'), { mode: '100755', type: 'blob' });
  assert.deepEqual(modeIn(dir, next, 'doc'), { mode: '100644', type: 'blob' });
  assert.deepEqual(modeIn(dir, next, 'fresh'), { mode: '100644', type: 'blob' });
  assert.equal(modeIn(dir, next, 'absent'), null);
  assert.equal(git(dir, 'cat-file', 'blob', `${next}:run`), 'two\n');
});

test('mergeFile merges clean text and gives null on a conflict', () => {
  const base = 'a\nb\nc\nd\ne\n';
  assert.equal(mergeFile('A\nb\nc\nd\ne\n', base, 'a\nb\nc\nd\nE\n'), 'A\nb\nc\nd\nE\n');
  assert.equal(mergeFile('a\nONE\nc\nd\ne\n', base, 'a\nTWO\nc\nd\ne\n'), null);
});

test('the harness name sits in one place', () => {
  const coreDir = path.resolve(import.meta.dirname, '..', '..');
  const needles = ['CLAUDE', 'md'].map((_, i, a) => `${a[0]}.${a[1]}`).flatMap((n) => [`'${n}'`, `"${n}"`, `\`${n}\``]);
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.mjs') && !p.startsWith(path.join(coreDir, 'scripts', 'test') + path.sep)) {
        const text = fs.readFileSync(p, 'utf8');
        if (needles.some((n) => text.includes(n))) hits.push(path.relative(coreDir, p));
      }
    }
  };
  walk(coreDir);
  assert.deepEqual(hits, ['harness/claude.mjs']);
});

test("cleanEnv() with no root throws; cleanEnvCarryingNothing() leaves git's config to the core's own entries: fsmonitor off, no attributes file, no user or system config", () => {
  assert.throws(() => cleanEnv(), /needs the root/);
  const saved = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'].map((k) => [k, process.env[k]]);
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = 'core.hooksPath';
  process.env.GIT_CONFIG_VALUE_0 = '/hostile';
  try {
    const env = cleanEnvCarryingNothing();
    const config = Object.keys(env).filter((k) => k.startsWith('GIT_CONFIG')).sort();
    assert.deepEqual(config, ['GIT_CONFIG_COUNT', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_KEY_1', 'GIT_CONFIG_KEY_2', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_VALUE_1', 'GIT_CONFIG_VALUE_2']);
    assert.equal(env.GIT_CONFIG_COUNT, '3');
    assert.equal(env.GIT_CONFIG_KEY_0, 'core.fsmonitor');
    assert.equal(env.GIT_CONFIG_VALUE_0, 'false');
    assert.equal(env.GIT_CONFIG_KEY_1, 'core.attributesFile');
    assert.equal(env.GIT_CONFIG_VALUE_1, '/dev/null');
    assert.equal(env.GIT_CONFIG_KEY_2, 'core.commitGraph');
    assert.equal(env.GIT_CONFIG_VALUE_2, 'false');
    assert.equal(env.GIT_GRAFT_FILE, '/dev/null/none');
    assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null');
    assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
    assert.equal(env.GIT_ATTR_NOSYSTEM, '1');
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('a repository config that ignores submodules does not hide a gitlink change', () => {
  const dir = tempRepo();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-q', '-m', 'one');
  const base = git(dir, 'rev-parse', 'HEAD^{tree}').trim();
  const one = treeWith(dir, base, new Map([['sub', { oid: '1'.repeat(40), mode: '160000' }]]));
  const two = treeWith(dir, base, new Map([['sub', { oid: '2'.repeat(40), mode: '160000' }]]));
  git(dir, 'config', 'diff.ignoreSubmodules', 'all');
  assert.deepEqual(diffNames(dir, one, two), ['sub']);
  assert.deepEqual(diffNames(dir, base, one), ['sub']);
  assert.deepEqual(modeChanges(dir, base, one), ['sub']);
});
