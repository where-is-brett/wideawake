import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { cleanEnvCarryingNothing, git, gitTry, fsTree, refTree, overlay, changedPaths, caseClashes } from '../lib/tree.mjs';

const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnvCarryingNothing(), stdio: ['ignore', 'pipe', 'pipe'] });
}
function write(dir, files) {
  for (const [p, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), c);
  }
}
function makeRepo(files) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'tree-'));
  made.push(dir);
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'gc.auto', '0');
  sh(dir, 'config', 'maintenance.auto', 'false');
  sh(dir, 'config', 'core.hooksPath', path.join(dir, '.git', 'hooks'));
  sh(dir, 'config', 'user.email', 't@example.test');
  sh(dir, 'config', 'user.name', 't');
  write(dir, files);
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
const mapTree = (files) => ({
  list: (prefix) => Object.keys(files).filter((p) => p.startsWith(prefix)).sort(),
  read: (p) => (p in files ? files[p] : null),
});

test('fsTree lists files under a prefix and reads them', () => {
  const dir = makeRepo({ 'docs/a.md': 'A\n', 'docs/sub/b.md': 'B\n', 'other.txt': 'o\n' });
  write(dir, { 'node_modules/x/index.js': 'x', 'docs/node_modules/y.js': 'y' });
  const t = fsTree(dir);
  assert.deepEqual(t.list('docs/'), ['docs/a.md', 'docs/sub/b.md']);
  assert.deepEqual(t.list(''), ['docs/a.md', 'docs/sub/b.md', 'other.txt']);
  assert.equal(t.read('docs/a.md'), 'A\n');
  assert.equal(t.read('nope.md'), null);
});

test('refTree reads a commit, not the working tree', () => {
  const dir = makeRepo({ 'docs/a.md': 'committed\n', 'keep.txt': 'k\n' });
  write(dir, { 'docs/a.md': 'edited\n', 'new.txt': 'n\n' });
  const t = refTree(dir, 'HEAD');
  assert.equal(t.read('docs/a.md'), 'committed\n');
  assert.equal(t.read('new.txt'), null);
  assert.deepEqual(t.list(''), ['docs/a.md', 'keep.txt']);
  assert.deepEqual(t.list('docs/'), ['docs/a.md']);
});

test('refTree resolves the ref once: a later commit does not change a read', () => {
  const dir = makeRepo({ 'a.txt': 'old\n' });
  const t = refTree(dir, 'main');
  write(dir, { 'a.txt': 'new\n' });
  sh(dir, 'commit', '-q', '-am', 'change');
  assert.equal(t.read('a.txt'), 'old\n');
  assert.equal(t.read('a.txt'), 'old\n');
  assert.equal(refTree(dir, 'main').read('a.txt'), 'new\n');
});

test('refTree: a failed read of a listed path throws, never null', () => {
  const dir = makeRepo({ 'a.txt': 'lost\n', 'b.txt': 'kept\n' });
  const t = refTree(dir, 'HEAD');
  const oid = t.oid('a.txt');
  assert.match(oid, /^[0-9a-f]{40,64}$/);
  fs.rmSync(path.join(dir, '.git', 'objects', oid.slice(0, 2), oid.slice(2)), { force: true });
  assert.throws(() => t.read('a.txt'));
  assert.equal(t.read('b.txt'), 'kept\n');
  assert.equal(t.read('absent.txt'), null);
  assert.equal(t.oid('absent.txt'), null);
});

test('fsTree in a git work tree lists tracked and untracked, not ignored or deleted files', () => {
  const dir = makeRepo({ '.gitignore': 'ignored.txt\nbuild/\n', 'a.txt': 'a\n', 'gone.txt': 'g\n' });
  write(dir, { 'ignored.txt': 'i', 'build/out/x.js': 'x', 'new.txt': 'n\n', 'sub/ignored.txt': 's' });
  fs.rmSync(path.join(dir, 'gone.txt'));
  const t = fsTree(dir);
  assert.deepEqual(t.list(''), ['.gitignore', 'a.txt', 'new.txt']);
  assert.equal(t.read('new.txt'), 'n\n');
  assert.equal(t.read('build/out/x.js'), null);
});

test('changedPaths between two refTrees finds a changed file', () => {
  const dir = makeRepo({ 'a.txt': '1\n', 'b.txt': 'b\n' });
  write(dir, { 'a.txt': '2\n', 'c.txt': 'c\n' });
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'two');
  assert.deepEqual(changedPaths(refTree(dir, 'HEAD~1'), refTree(dir, 'HEAD')), ['a.txt', 'c.txt']);
});

test('caseClashes treats NFC and NFD spellings of one name as a clash', () => {
  assert.equal(caseClashes(mapTree({ 'café.md': '', 'café.md': '' })).length, 1);
  assert.equal(caseClashes(mapTree({ 'É.md': '', 'é.md': '' })).length, 1);
});

test('overlay adds, changes and deletes', () => {
  const base = mapTree({ 'a.txt': '1', 'b.txt': '2', 'c/d.txt': '3' });
  const t = overlay(base, new Map([['a.txt', 'one'], ['b.txt', null], ['e.txt', 'new']]));
  assert.deepEqual(t.list(''), ['a.txt', 'c/d.txt', 'e.txt']);
  assert.equal(t.read('a.txt'), 'one');
  assert.equal(t.read('b.txt'), null);
  assert.equal(t.read('e.txt'), 'new');
  assert.equal(t.read('c/d.txt'), '3');
  assert.deepEqual(base.list(''), ['a.txt', 'b.txt', 'c/d.txt']);
});

test('changedPaths lists an added, a deleted and a changed file, not an equal one', () => {
  const a = mapTree({ 'same.txt': 's', 'gone.txt': 'g', 'diff.txt': '1' });
  const b = mapTree({ 'same.txt': 's', 'new.txt': 'n', 'diff.txt': '2' });
  assert.deepEqual(changedPaths(a, b), ['diff.txt', 'gone.txt', 'new.txt']);
  assert.deepEqual(changedPaths(a, b, 'n'), ['new.txt']);
});

test('caseClashes finds Scripts/a and scripts/b, and Docs/x.md beside docs/y.md', () => {
  const t = mapTree({ 'Scripts/a': '', 'scripts/b': '', 'Docs/x.md': '', 'docs/y.md': '', 'ok/z': '' });
  assert.deepEqual(caseClashes(t), ['Docs/x.md docs/y.md', 'Scripts/a scripts/b']);
  assert.deepEqual(caseClashes(mapTree({ 'A.md': '', 'a.md': '' })), ['A.md a.md']);
  assert.deepEqual(caseClashes(mapTree({ 'docs/a': '', 'docs/b': '' })), []);
});

test('git helpers ignore GIT_DIR in the environment', () => {
  const dir = makeRepo({ 'a.txt': 'a\n' });
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(dir, 'no-such-git-dir');
  try {
    assert.equal(gitTry(dir, 'rev-parse', '--show-toplevel').trim(), fs.realpathSync(dir));
    assert.equal(git(dir, 'log', '-1', '--format=%s').trim(), 'init');
    assert.equal(refTree(dir, 'HEAD').read('a.txt'), 'a\n');
    assert.equal('GIT_DIR' in cleanEnvCarryingNothing(), false);
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved;
  }
});

test('git throws a named error and gitTry returns null on failure', () => {
  const dir = makeRepo({ 'a.txt': 'a\n' });
  assert.throws(() => git(dir, 'rev-parse', '--verify', 'nope'), /^Error: git rev-parse --verify nope failed: /);
  assert.equal(gitTry(dir, 'rev-parse', '--verify', 'nope'), null);
});
