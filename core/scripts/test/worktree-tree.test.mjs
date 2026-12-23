// The working tree read as a git tree with no filter driver and no write to
// the repository, and the git seam in readHookTree. Throwaway repositories and made-up data only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { cleanEnvCarryingNothing, git, refTree, treeOf } from '../lib/tree.mjs';
import { withWorktreeTree } from '../lib/worktree-tree.mjs';
import { readHookTree } from '../lib/hook-tree.mjs';
import { RULE_BLOCK } from './words-fixture.mjs';
import { makeRepo } from './land-kit.mjs';

const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnvCarryingNothing(), stdio: ['ignore', 'pipe', 'pipe'] });
}
function tmp(prefix) {
  const d = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), prefix));
  made.push(d);
  return d;
}
function write(dir, files) {
  for (const [p, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), c);
  }
}
function repo(files) {
  const dir = tmp('wt-');
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'gc.auto', '0');
  sh(dir, 'config', 'maintenance.auto', 'false');
  sh(dir, 'config', 'user.email', 't@example.test');
  sh(dir, 'config', 'user.name', 't');
  sh(dir, 'config', 'core.hooksPath', path.join(dir, '.git', 'hooks'));
  write(dir, files);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
const workId = (dir) => withWorktreeTree(dir, (v) => v.workId);
// What `git add -A && git write-tree` gives in a copy of the repository.
function expected(dir) {
  const copy = tmp('wt-copy-');
  fs.cpSync(dir, copy, { recursive: true, verbatimSymlinks: true });
  sh(copy, 'add', '-A');
  return sh(copy, 'write-tree').trim();
}
function looseObjects(dir) {
  let n = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'pack' || e.name === 'info') continue;
      if (e.isDirectory()) walk(path.join(d, e.name));
      else n++;
    }
  };
  walk(path.join(dir, '.git', 'objects'));
  return n;
}

const BASE = { 'a.txt': 'a\n', 'b.txt': 'b\n', 'docs/c.md': 'c\n', 'run.sh': '#!/bin/sh\n', '.gitignore': 'junk/\n' };

// ---- (a) the tree equals add -A in a copy ----

const CASES = [
  ['a clean tree', () => {}],
  ['an edit', (d) => write(d, { 'a.txt': 'edited\n' })],
  ['a staged edit', (d) => {
    write(d, { 'b.txt': 'staged\n' });
    sh(d, 'add', 'b.txt');
  }],
  ['a deletion', (d) => fs.rmSync(path.join(d, 'docs/c.md'))],
  ['an untracked file', (d) => write(d, { 'new/deep/n.txt': 'n\n' })],
  ['an ignored file (absent)', (d) => write(d, { 'junk/x.txt': 'x\n' })],
  ['a link', (d) => fs.symlinkSync('a.txt', path.join(d, 'lnk'))],
  ['a mode change', (d) => fs.chmodSync(path.join(d, 'run.sh'), 0o644)],
  ['a tracked file replaced by a folder', (d) => {
    fs.rmSync(path.join(d, 'b.txt'));
    write(d, { 'b.txt/y.txt': 'y\n' });
  }],
];
for (const [name, change] of CASES) {
  test(`workId equals add -A and write-tree in a copy: ${name}`, () => {
    const dir = repo(BASE);
    change(dir);
    assert.equal(workId(dir), expected(dir));
  });
}

test('workId: the tree of the working files, not of the index (a deletion in the index is unstaged back)', () => {
  const dir = repo(BASE);
  sh(dir, 'rm', '-q', '--cached', 'a.txt');
  assert.equal(workId(dir), expected(dir));
  assert.equal(workId(dir), sh(dir, 'rev-parse', 'HEAD^{tree}').trim());
});

// ---- (b) nothing is written to the repository ----

test('after the call the status, the refs and the loose objects are what they were', () => {
  const dir = repo(BASE);
  write(dir, { 'a.txt': 'brand new bytes\n', 'fresh.txt': 'fresh\n' });
  fs.rmSync(path.join(dir, 'b.txt'));
  const snap = () => [sh(dir, 'status', '--porcelain'), sh(dir, 'for-each-ref'), looseObjects(dir)];
  const was = snap();
  const ids = withWorktreeTree(dir, (v) => {
    assert.equal(v.work.read('fresh.txt'), 'fresh\n');
    return v.workId;
  });
  assert.deepEqual(snap(), was);
  // the new blob is in no object store of the repository
  const blob = withWorktreeTree(dir, (v) => v.git(['rev-parse', `${v.workId}:fresh.txt`]).trim());
  assert.throws(() => sh(dir, 'cat-file', '-e', blob));
  assert.match(ids, /^[0-9a-f]{40,64}$/);
});

// ---- (c) no filter driver runs ----

test('a filter=x path: no driver runs, and its blob is its raw bytes', () => {
  const dir = repo({ '.gitattributes': '*.dat filter=x\n', 'a.dat': 'old\n', 'plain.txt': 'p\n' });
  const log = path.join(tmp('wt-log-'), 'ran.log');
  sh(dir, 'config', 'filter.x.clean', `sh -c 'echo ran >> ${log}; tr a-z A-Z'`);
  sh(dir, 'config', 'filter.x.smudge', 'cat');
  write(dir, { 'a.dat': 'raw bytes\n', 'b.dat': 'more raw\n' });
  const out = withWorktreeTree(dir, (v) => ({
    id: v.workId,
    a: v.git(['cat-file', 'blob', `${v.workId}:a.dat`]),
    b: v.work.read('b.dat'),
  }));
  assert.equal(fs.existsSync(log), false);
  assert.equal(out.a, 'raw bytes\n');
  assert.equal(out.b, 'more raw\n');
});

// ---- (d) the merge base ----

test('baseId is the merge base tree on a branch', () => {
  const dir = repo(BASE);
  sh(dir, 'checkout', '-q', '-b', 'topic');
  write(dir, { 'topic.txt': 't\n' });
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'topic');
  sh(dir, 'checkout', '-q', 'main');
  const fork = sh(dir, 'rev-parse', 'HEAD^{tree}').trim();
  write(dir, { 'main-only.txt': 'm\n' });
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'main moves');
  sh(dir, 'checkout', '-q', 'topic');
  const mainTree = sh(dir, 'rev-parse', 'refs/heads/main^{tree}').trim();
  withWorktreeTree(dir, (v) => {
    assert.equal(v.baseId, fork);
    assert.equal(v.mainId, mainTree);
    assert.notEqual(v.baseId, v.mainId);
    assert.equal(v.base.read('main-only.txt'), null);
    assert.equal(v.main.read('main-only.txt'), 'm\n');
    assert.equal(v.work.read('topic.txt'), 't\n');
  });
});

test('baseId is main\'s tree on main', () => {
  const dir = repo(BASE);
  write(dir, { 'edit.txt': 'e\n' });
  withWorktreeTree(dir, (v) => {
    assert.equal(v.baseId, sh(dir, 'rev-parse', 'refs/heads/main^{tree}').trim());
    assert.equal(v.baseId, v.mainId);
  });
});

test('baseId is main\'s tree when the history is unrelated', () => {
  const dir = repo(BASE);
  sh(dir, 'checkout', '-q', '--orphan', 'other');
  write(dir, { 'solo.txt': 's\n' });
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'solo');
  withWorktreeTree(dir, (v) => {
    assert.equal(v.baseId, sh(dir, 'rev-parse', 'refs/heads/main^{tree}').trim());
    assert.equal(v.baseId, v.mainId);
  });
});

// ---- (e) treeOf and refTree read the same ----

test('refTree and treeOf over the real repository list and read the same, oid included', () => {
  const dir = repo({ ...BASE, 'sp ace/d.txt': 'd\n' });
  const id = sh(dir, 'rev-parse', 'HEAD^{tree}').trim();
  const a = refTree(dir, 'HEAD');
  const b = treeOf((args) => git(dir, ...args), id);
  assert.deepEqual(b.list(''), a.list(''));
  assert.deepEqual(b.list('docs/'), a.list('docs/'));
  for (const p of [...a.list(''), 'absent.txt']) {
    assert.equal(b.read(p), a.read(p), p);
    assert.equal(b.oid(p), a.oid(p), p);
  }
  assert.equal(b.oid('absent.txt'), null);
});

// ---- (f) readHookTree through c.git over the view equals the committed trees ----

const SET = '.claude/settings.json';
const hookSettings = (...cmds) => JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: cmds.map((command) => ({ type: 'command', command })) }] } });
const sorted = (xs) => [...xs].sort((p, q) => (p < q ? -1 : p > q ? 1 : 0));

function viaView(dir) {
  return withWorktreeTree(dir, (v) => readHookTree(
    { root: dir, ruleBlock: RULE_BLOCK, git: v.git },
    { beforeId: v.mainId, afterId: v.workId, before: v.main, after: v.work },
  ));
}
function committed(dir) {
  const t = refTree(dir, 'HEAD');
  return readHookTree({ root: dir, ruleBlock: RULE_BLOCK }, { beforeId: 'HEAD', afterId: 'HEAD', before: t, after: t });
}

test('readHookTree: through c.git over the view and over committed trees give the same object; two uncovered commands list both, sorted', () => {
  const dir = makeRepo({ extra: { [SET]: hookSettings('make first', 'make second') } });
  const r = committed(dir);
  assert.deepEqual(viaView(dir), r);
  assert.equal(r.lines.length, 2);
  assert.deepEqual(r.lines, sorted(r.lines));
  for (const l of r.lines) assert.match(l, /which no hook_scripts_cover: line covers$/);
  assert.ok(r.lines[0].includes('make first') || r.lines[1].includes('make first'));
  assert.ok(r.lines.some((l) => l.includes('make second')));
  assert.ok(r.refusal.startsWith('refused: '));
  assert.equal(r.refusal, `refused: ${r.lines[0]}`);
});

test('readHookTree: a clean rig has lines [] and no refusal, with or without c.git', () => {
  const dir = makeRepo({});
  const r = committed(dir);
  assert.equal(r.refusal, null);
  assert.deepEqual(r.lines, []);
  assert.deepEqual(viaView(dir), r);
});

test('readHookTree: check-attr over the view reads an uncommitted .gitattributes at a protected path', () => {
  const dir = makeRepo({});
  write(dir, { '.gitattributes': 'scripts/check eol=crlf\n' });
  const r = viaView(dir);
  assert.equal(r.refusal, null);
  assert.ok(r.attrChanged.includes('scripts/check'), JSON.stringify(r.attrChanged));
});

test('workId equals add -A in a copy: a tracked folder replaced by a file', () => {
  const dir = repo({ ...BASE, 'd/x.txt': 'x\n' });
  fs.rmSync(path.join(dir, 'd'), { recursive: true });
  write(dir, { d: 'now a file\n' });
  assert.equal(workId(dir), expected(dir));
});

// workId equals add -A in a copy, and the view's tree no longer holds the path.
function replacedRow(dir, p) {
  const out = withWorktreeTree(dir, (v) => ({ id: v.workId, listing: v.git(['ls-tree', v.workId, p]) }));
  assert.equal(out.id, expected(dir));
  assert.equal(out.listing, '');
}

test('a tracked file replaced by an empty folder is gone from the tree', () => {
  const dir = repo(BASE);
  fs.rmSync(path.join(dir, 'b.txt'));
  fs.mkdirSync(path.join(dir, 'b.txt'));
  replacedRow(dir, 'b.txt');
});

test('a tracked file replaced by a folder under an ignore rule is gone from the tree', () => {
  const dir = repo({ ...BASE, junk: 'j\n' });
  fs.rmSync(path.join(dir, 'junk'));
  write(dir, { 'junk/x.txt': 'x\n' });
  replacedRow(dir, 'junk');
});

test('an untracked folder holding an empty repository makes the call throw', () => {
  const dir = repo(BASE);
  const sub = path.join(dir, 'sub');
  fs.mkdirSync(sub);
  sh(sub, 'init', '-q', '-b', 'main');
  sh(sub, 'config', 'gc.auto', '0');
  sh(sub, 'config', 'maintenance.auto', 'false');
  assert.throws(() => workId(dir), (e) => e instanceof Error && e.message === 'git could not read the working tree');
});

test('a path that cannot be added on its own makes the call throw, never keeps HEAD\'s entry', () => {
  const dir = repo(BASE);
  // an unreadable file (a fifo is never listed by git, so it cannot be used); skipped when run as root
  const file = path.join(dir, 'a.txt');
  fs.chmodSync(file, 0o000);
  try {
    if (process.getuid?.() === 0) return;
    assert.throws(() => workId(dir), (e) => e instanceof Error && e.message === 'git could not read the working tree');
  } finally {
    fs.chmodSync(file, 0o644);
  }
});

test('readHookTree: the view reads an uncommitted settings file', () => {
  const dir = makeRepo({});
  write(dir, { [SET]: hookSettings('make later') });
  const r = viaView(dir);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /make later/);
});
