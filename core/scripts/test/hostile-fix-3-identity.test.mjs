// The one identity test (insideByIdentity, tree.mjs) wherever the core
// judges "inside the work tree" or "inside the git directory". Every row builds throwaway repositories with
// made-up data. The /System/Volumes/Data spelling of a place in the work tree reaches the same folder, so
// it must be judged inside. Run with `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkTmp, pieceRepo, refuses, succeeds, sh } from './land-kit.mjs';
import * as tree from '../lib/tree.mjs';

const PIECE = ['piece', 'order-form'];
const DATA = '/System/Volumes/Data';
const away = () => ({ HOME: mkTmp('hf3i-home-'), XDG_CONFIG_HOME: mkTmp('hf3i-xdg-') });
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const refusedLine = (text) => new RegExp(`^land: refused: ${esc(text)}$`);
const repo = (extra = {}, yamlExtra = '') =>
  pieceRepo({ extra: { 'tools/fmt.py': 'print("x")\n', ...extra }, repo: yamlExtra === '' ? undefined : { yaml: { extra: yamlExtra } } });
const hasData = fs.existsSync(DATA);

test('the helper: the data-volume spelling of the root and of a path under it are inside; an outside folder is not', () => {
  const root = fs.realpathSync(mkTmp('hf3i-root-'));
  const out = fs.realpathSync(mkTmp('hf3i-out-'));
  assert.equal(tree.insideByIdentity(root, `${DATA}${root}`), true);
  assert.equal(tree.insideByIdentity(root, `${DATA}${root}/a/b`), true);
  assert.equal(tree.insideByIdentity(root, out), false);
});

// ---- core.hooksPath ----

test('core.hooksPath in the data-volume spelling of an in-tree folder is refused', () => {
  const dir = repo();
  sh(dir, 'config', 'core.hooksPath', `${DATA}${fs.realpathSync(dir)}/.githooks`);
  refuses(dir, PIECE, away(), refusedLine('core.hooksPath names .githooks, a folder in the repository that no git_hooks: entry covers'));
});

test('control: the same spelling is covered by a git_hooks: entry and lands', () => {
  const dir = repo({}, "git_hooks: ['.githooks/']\n");
  sh(dir, 'config', 'core.hooksPath', `${DATA}${fs.realpathSync(dir)}/.githooks`);
  succeeds(dir, PIECE, away());
});

test('control: core.hooksPath genuinely outside the tree still lands', () => {
  const dir = repo();
  sh(dir, 'config', 'core.hooksPath', fs.realpathSync(mkTmp('hf3i-hooks-')));
  succeeds(dir, PIECE, away());
});

// ---- a hook's run file ----

test('a hook in an outside hooks folder that is a link to the data-volume spelling of an in-tree file is refused with the existing line', () => {
  const dir = repo();
  const hooks = fs.realpathSync(mkTmp('hf3i-hooks-'));
  fs.symlinkSync(`${DATA}${fs.realpathSync(dir)}/tools/fmt.py`, path.join(hooks, 'pre-commit'));
  sh(dir, 'config', 'core.hooksPath', hooks);
  refuses(dir, PIECE, away(), refusedLine('hook pre-commit runs tools/fmt.py, a file in the repository that no git_hooks: entry covers'));
});

test('control: a hook that is a link to an outside file still lands', () => {
  const dir = repo();
  const hooks = fs.realpathSync(mkTmp('hf3i-hooks-'));
  const script = path.join(fs.realpathSync(mkTmp('hf3i-run-')), 'run.sh');
  fs.writeFileSync(script, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.symlinkSync(script, path.join(hooks, 'pre-commit'));
  sh(dir, 'config', 'core.hooksPath', hooks);
  succeeds(dir, PIECE, away());
});

// ---- the git directory ----

test('a separate git directory <root>/gd named in the data-volume spelling is refused, naming gd', () => {
  const dir = repo();
  const real = fs.realpathSync(dir);
  const gd = path.join(real, 'gd');
  fs.renameSync(path.join(real, '.git'), gd);
  fs.writeFileSync(path.join(real, '.git'), `gitdir: ${DATA}${gd}\n`);
  sh(dir, 'config', 'core.hooksPath', fs.realpathSync(mkTmp('hf3i-hooks-')));
  refuses(dir, PIECE, away(), refusedLine('the git directory gd is inside the work tree; Wideawake lands only with it at .git or outside'));
});

// ---- check's hook tree: a tracked link whose absolute target is the data-volume spelling of a place in the checkout ----

function linkRepo(target) {
  const dir = repo();
  sh(dir, 'checkout', '-q', 'piece/order-form');
  fs.symlinkSync(target(fs.realpathSync(dir)), path.join(dir, 'x'));
  sh(dir, 'add', 'x');
  sh(dir, 'commit', '-q', '-m', 'a link');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  return dir;
}
const ABSOLUTE = /^land: refused: x is a link to an absolute path inside the repository, which no landing may add or change$/;

test('control: a new link with the plain absolute path of an in-tree file is refused', () => {
  const dir = linkRepo((real) => `${real}/tools/fmt.py`);
  refuses(dir, PIECE, away(), ABSOLUTE);
});

test('a new link with the data-volume spelling of an in-tree file is refused the same way', () => {
  const dir = linkRepo((real) => `${DATA}${real}/tools/fmt.py`);
  refuses(dir, PIECE, away(), ABSOLUTE);
});

test('the file holds no raw character outside printable ASCII, and the data volume exists here', () => {
  assert.equal(hasData, true, 'this disk has no /System/Volumes/Data');
  const text = fs.readFileSync(new URL(import.meta.url), 'utf8');
  assert.equal(/[^\x20-\x7e\n]/.test(text), false);
});
