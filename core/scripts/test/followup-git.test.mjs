// A PATH entry whose walk passes through a folder or link inside the project is dropped
// when the command starts, so a branch that repoints such a link cannot supply the git that serves the landing's
// git calls after the merge. Made-up data only. Run with
// `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
// The helpers are reached as tree.<name> inside each row, so a missing export fails that row only. Helpers below
// are copied from followup-path.test.mjs, never imported from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as tree from '../lib/tree.mjs';
import { CORE_CLI, mkTmp, pieceRepo, sh, write, makeRepo, row, AGREED, DOC } from './land-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHECK_CLI = path.join(here, '..', 'check.mjs');
const PIECE = ['piece', 'order-form'];
const D = path.delimiter;
const away = () => ({ HOME: mkTmp('fu-home-'), XDG_CONFIG_HOME: mkTmp('fu-xdg-') });
const marked = () => path.join(mkTmp('fu-mark-'), 'ran');
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => l !== '') : []);
const same = (a, b) => {
  try {
    const x = fs.statSync(a);
    const y = fs.statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
};

// The real git, found on the test process's own PATH (never on a folder of a throwaway repository).
const GIT_DIR = (() => {
  for (const e of String(process.env.PATH).split(D)) {
    if (!path.isAbsolute(e)) continue;
    try {
      fs.accessSync(path.join(e, 'git'), fs.constants.X_OK);
      return e;
    } catch {}
  }
  throw new Error('no git on PATH');
})();
const BASE = [GIT_DIR, '/usr/bin', '/bin'];
const runCli = (script, cwd, args, entries) =>
  spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: { ...tree.cleanEnvCarryingNothing(), ...away(), PATH: entries.join(D) }, timeout: 120_000 });
const realOf = (dir) => fs.realpathSync(dir);
const pathLines = (r) => r.stderr.split('\n').filter((l) => l.includes('PATH folders'));
const TAIL = 'a tool found only through them must be named by its path';
const insideLine = (who, list) => `${who}: these PATH folders are inside the project and are not used: ${list.join(', ')}; ${TAIL}`;

// A git that writes one line to `marker` for each call, then runs the real git.
const plantedGit = (marker) => `#!/bin/sh\necho "git $*" >> '${marker}'\nexec '${GIT_DIR}/git' "$@"\n`;

// On main, sub is a tracked link to the one-deep folder c; the user's own link <u>/l points to
// <root real>/sub/../../<out>, a sibling of the project while sub points at c.
function variantAMain() {
  const dir = makeRepo({
    rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })],
    extra: { [DOC]: '# Design\n', 'scripts/check': '#!/bin/sh\nexit 0\n', 'c/.keep': '' },
  });
  fs.symlinkSync('c', path.join(dir, 'sub'));
  sh(dir, 'add', 'sub');
  sh(dir, 'commit', '-q', '-m', 'sub is a link to c');
  const real = realOf(dir);
  const outName = path.basename(mkTmp('fu-after-'));
  const outside = path.join(path.dirname(real), outName);
  const u = fs.realpathSync(mkTmp('fu-u-'));
  const l = path.join(u, 'l');
  fs.symlinkSync(`${real}/sub/../../${outName}`, l);
  return { dir, real, outName, outside, l };
}

// ---- variant A: the user's link walks through sub/.. inside the project ----

test('landing: PATH [<u>/l, ...base] with l -> <root>/sub/../../<out>, the branch repoints sub from c to a/b and adds an executable <out>/git: it lands, the marker stays empty, one inside line names <u>/l', () => {
  const marker = marked();
  const { dir, real, outName, outside, l } = variantAMain();
  assert.ok(same(l, outside), 'the link does not reach the sibling folder while sub points at c');
  sh(dir, 'checkout', '-q', '-b', 'piece/order-form');
  write(dir, { 'a/b/.keep': '', 'src/b.txt': 'b\n', [`${outName}/git`]: plantedGit(marker) });
  fs.chmodSync(path.join(dir, outName, 'git'), 0o755);
  fs.rmSync(path.join(dir, 'sub'));
  fs.symlinkSync('a/b', path.join(dir, 'sub'));
  sh(dir, 'add', 'a/b/.keep', 'src/b.txt', `${outName}/git`, 'sub');
  sh(dir, 'commit', '-q', '-m', 'sub points at a/b, and a git');
  assert.ok(same(l, path.join(real, outName)), 'the link does not reach the project once sub points at a/b');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  assert.ok(same(l, outside), 'the link does not reach the sibling folder on main');
  const r = runCli(CORE_CLI, real, PIECE, [l, ...BASE]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(lines(marker), [], 'the branch\'s git ran');
  assert.deepEqual(pathLines(r), [insideLine('land', [l])], r.stderr);
});

// ---- variant B: no .. part; the user's link walks through sub, a link to a folder outside ----

// `prefix` goes before the root in the target of the user's link (another spelling of the same folder).
function variantB(t, prefix) {
  const marker = marked();
  const dir = makeRepo({
    rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })],
    extra: { [DOC]: '# Design\n', 'scripts/check': '#!/bin/sh\nexit 0\n' },
  });
  const ext = fs.realpathSync(mkTmp('fu-ext-'));
  fs.mkdirSync(path.join(ext, 'bin'));
  fs.symlinkSync(ext, path.join(dir, 'sub'));
  sh(dir, 'add', 'sub');
  sh(dir, 'commit', '-q', '-m', 'sub is a link to an outside folder');
  const real = realOf(dir);
  if (!same(real, `${prefix}${real}`)) {
    t.skip('the data-volume prefix does not reach the same folder here');
    return;
  }
  const u = fs.realpathSync(mkTmp('fu-u-'));
  const l = path.join(u, 'l');
  fs.symlinkSync(`${prefix}${real}/sub/bin`, l);
  assert.ok(same(l, path.join(ext, 'bin')), 'the link does not reach the outside folder while sub points at it');
  sh(dir, 'checkout', '-q', '-b', 'piece/order-form');
  write(dir, { 'a/b/.keep': '', 'src/b.txt': 'b\n', 'a/b/bin/git': plantedGit(marker) });
  fs.chmodSync(path.join(dir, 'a/b/bin/git'), 0o755);
  fs.rmSync(path.join(dir, 'sub'));
  fs.symlinkSync('a/b', path.join(dir, 'sub'));
  sh(dir, 'add', 'a/b/.keep', 'src/b.txt', 'a/b/bin/git', 'sub');
  sh(dir, 'commit', '-q', '-m', 'sub points at a/b, and a git');
  assert.ok(same(l, path.join(real, 'a', 'b', 'bin')), 'the link does not reach the project once sub points at a/b');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  assert.ok(same(l, path.join(ext, 'bin')), 'the link does not reach the outside folder on main');
  const r = runCli(CORE_CLI, real, PIECE, [l, ...BASE]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(lines(marker), [], 'the branch\'s git ran');
  assert.deepEqual(pathLines(r), [insideLine('land', [l])], r.stderr);
}

test('landing: PATH [<u>/l, ...base] with l -> <root>/sub/bin, sub a link to an outside folder on main, the branch repoints sub to a/b and adds an executable a/b/bin/git: it lands, the marker stays empty, one inside line names <u>/l', (t) => variantB(t, ''));

test('landing: the same with l -> /System/Volumes/Data<root>/sub/bin (the walk rule by identity): it lands, the marker stays empty, one inside line names <u>/l', (t) => variantB(t, '/System/Volumes/Data'));

// ---- check: the same entry on main, no landing ----

test('check: PATH [<u>/l, ...base] with l -> <root>/sub/../../<out> and sub a link to c prints, as its only PATH line, the inside line naming <u>/l', () => {
  const { real, outside, l } = variantAMain();
  assert.ok(same(l, outside), 'the link does not reach the sibling folder while sub points at c');
  const r = runCli(CHECK_CLI, real, [], [l, ...BASE]);
  assert.deepEqual(pathLines(r), [insideLine('check', [l])], r.stderr);
});

// ---- control: a user link whose walk never touches the project is kept ----

test('control: PATH [<u>/l, ...base] with l -> <out>/bin, outside the project: no PATH line, and it lands', () => {
  const dir = pieceRepo({});
  const out = fs.realpathSync(mkTmp('fu-out-'));
  fs.mkdirSync(path.join(out, 'bin'));
  const u = fs.realpathSync(mkTmp('fu-u-'));
  const l = path.join(u, 'l');
  fs.symlinkSync(path.join(out, 'bin'), l);
  const r = runCli(CORE_CLI, realOf(dir), PIECE, [l, ...BASE]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(pathLines(r), [], r.stderr);
});

// ---- the unit: the walk's own rule ----

test('narrowPath: <u>/l -> <root>/sub/../../<out>, with sub a link to c, is dropped', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  fs.mkdirSync(path.join(root, 'c'));
  fs.symlinkSync('c', path.join(root, 'sub'));
  const outName = path.basename(mkTmp('fu-after-'));
  const u = fs.realpathSync(mkTmp('fu-u-'));
  const l = path.join(u, 'l');
  fs.symlinkSync(`${root}/sub/../../${outName}`, l);
  assert.ok(same(l, path.join(path.dirname(root), outName)), 'the link does not reach the sibling folder');
  const other = fs.realpathSync(mkTmp('fu-out-'));
  assert.equal(tree.narrowPath(root, [l, other].join(D)), other);
});

// ---- the narrowing right after the merge, on its own ----

// startMerge is called in this process with a PATH that holds a folder inside the project (as if the merge had
// just bent an entry into it), and the branch adds an executable git to that folder. No git call after the merge,
// startMerge's own included, runs it; and once startMerge returns, neither the process's PATH nor the
// environment of the landing's later git calls holds that folder.
test('startMerge: once the merge is made, no git call runs the branch\'s git, and PATH and the landing\'s git environment hold no folder inside the project', async () => {
  const { startMerge, live } = await import('../lib/landing.mjs');
  const marker = marked();
  const dir = pieceRepo({ tail: [] });
  sh(dir, 'checkout', '-q', 'piece/order-form');
  write(dir, { 'fu-in/git': plantedGit(marker) });
  fs.chmodSync(path.join(dir, 'fu-in', 'git'), 0o755);
  sh(dir, 'add', 'fu-in/git');
  sh(dir, 'commit', '-q', '-m', 'a git');
  sh(dir, 'checkout', '-q', 'main');
  const real = realOf(dir);
  const inside = path.join(real, 'fu-in');
  const c = {
    root: real,
    head: sh(dir, 'rev-parse', 'HEAD').trim(),
    mainTree: sh(dir, 'rev-parse', 'HEAD^{tree}').trim(),
    format: sh(dir, 'rev-parse', '--show-object-format').trim(),
    form: 'piece',
    name: 'order-form',
    trailers: [],
    mergeAdded: new Set(),
  };
  const sha = sh(dir, 'rev-parse', 'piece/order-form').trim();
  const was = process.env.PATH;
  const wasUndo = live.undo;
  try {
    process.env.PATH = [inside, ...BASE].join(D);
    tree.useEnvFor(real, { ...tree.cleanEnv(real), PATH: [inside, ...BASE].join(D) });
    startMerge(c, sha, 'piece/order-form');
    assert.ok(fs.existsSync(path.join(inside, 'git')), 'the merge did not write the branch\'s git');
    assert.deepEqual(lines(marker), [], 'the branch\'s git ran');
    assert.equal(process.env.PATH.split(D).includes(inside), false, process.env.PATH);
    assert.equal(String(tree.envOf(real).PATH).split(D).includes(inside), false, tree.envOf(real).PATH);
  } finally {
    process.env.PATH = was;
    tree.clearEnvFor(real);
    live.undo = wasUndo;
    spawnSync('git', ['merge', '--abort'], { cwd: dir, env: tree.cleanEnvCarryingNothing() });
  }
});

test('the file holds no raw character outside printable ASCII', () => {
  const text = fs.readFileSync(new URL(import.meta.url), 'utf8');
  assert.equal(/[^\x09\x0a\x20-\x7e]/.test(text), false);
});
