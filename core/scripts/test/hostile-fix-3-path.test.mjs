// PATH judged by identity (Imp 1), and process.env.PATH narrowed
// once at every entry (Imp 3). Every row builds throwaway repositories with made-up data. Run with
// `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
//
// Parts:
//   Imp 1  narrowPath drops an entry that is the root, or whose deepest existing part (or any ancestor of it)
//          is the root, by device and inode: another letter case, an NFD spelling, the data-volume prefix, and an
//          entry that cannot be read. Unit rows, and landing rows on the harness of hostile-fix-2-path.test.mjs (the branch's bin/fakelfs
//          never runs in the undo).
//   Imp 3  narrowProcessPath(cwd) finds the root without git, narrows process.env.PATH, returns what it dropped;
//          land, check and status call it before their first spawn. Landing rows run the real entry
//          (core/scripts/land.mjs), never land-at.mjs: that test entry runs git itself before the command does.
// The helpers are reached as tree.<name> inside each row, so a missing export fails that row only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as tree from '../lib/tree.mjs';
import { CORE_CLI, land, mkTmp, pieceRepo, sh, write, makeRepo, turn, PRINCIPAL_ANSWER } from './land-kit.mjs';

import { tmpHome, versionCopy, projectRepo, initAnswers } from './install-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHECK_CLI = path.join(here, '..', 'check.mjs');
const STATUS_CLI = path.join(here, '..', 'status.mjs');
const PIECE = ['piece', 'order-form'];
const D = path.delimiter;
const away = () => ({ HOME: mkTmp('hf3-home-'), XDG_CONFIG_HOME: mkTmp('hf3-xdg-') });
const marked = () => path.join(mkTmp('hf3-mark-'), 'ran');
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
const REAL_GIT = path.join(GIT_DIR, 'git');
const BASE = [GIT_DIR, '/usr/bin', '/bin'];

// ---- Imp 1: identity, the unit rows ----

test('Imp 1: an entry spelled with another letter case than the root is dropped, also with a missing tail (the root is an ancestor of it)', (t) => {
  const root = fs.realpathSync(mkTmp('hf3-root-'));
  fs.mkdirSync(path.join(root, 'bin'));
  const out = fs.realpathSync(mkTmp('hf3-out-'));
  const alt = path.join(path.dirname(root), path.basename(root).toUpperCase());
  if (!same(root, alt)) {
    t.skip('the temp volume is case-sensitive: another case is another folder');
    return;
  }
  const got = tree.narrowPath(root, [path.join(alt, 'bin'), path.join(alt, 'no', 'such', 'bin'), alt, out].join(D));
  assert.equal(got, out);
});

test('Imp 1: an entry that spells the root\'s accented folder name in NFD, the root in NFC, is dropped', (t) => {
  const parent = fs.realpathSync(mkTmp('hf3-nfd-'));
  const root = path.join(parent, 'caf\u00e9-root');
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  const out = fs.realpathSync(mkTmp('hf3-out-'));
  const alt = path.join(parent, 'cafe\u0301-root');
  assert.notEqual(alt, root, 'the two spellings differ as text');
  if (!same(root, alt)) {
    t.skip('this volume does not fold NFC and NFD spellings to one folder');
    return;
  }
  const got = tree.narrowPath(root, [path.join(alt, 'bin'), path.join(alt, 'no', 'such'), out].join(D));
  assert.equal(got, out);
});

test('Imp 1: an entry under /System/Volumes/Data + the root\'s real path is dropped', (t) => {
  const root = fs.realpathSync(mkTmp('hf3-root-'));
  fs.mkdirSync(path.join(root, 'bin'));
  const out = fs.realpathSync(mkTmp('hf3-out-'));
  const alt = `/System/Volumes/Data${root}`;
  if (!same(root, alt)) {
    t.skip('the data-volume prefix does not reach the same folder here');
    return;
  }
  const got = tree.narrowPath(root, [`${alt}/bin`, `${alt}/no/such/bin`, out].join(D));
  assert.equal(got, out);
});

test('Imp 1: an entry that cannot be read to decide (under a folder with mode 000) is dropped; a readable outside entry is kept', () => {
  const root = fs.realpathSync(mkTmp('hf3-root-'));
  const out = fs.realpathSync(mkTmp('hf3-out-'));
  const locked = path.join(fs.realpathSync(mkTmp('hf3-lock-')), 'locked');
  fs.mkdirSync(path.join(locked, 'bin'), { recursive: true });
  fs.chmodSync(locked, 0o000);
  try {
    const got = tree.narrowPath(root, [path.join(locked, 'bin'), out].join(D));
    assert.equal(got, out);
  } finally {
    fs.chmodSync(locked, 0o700);
  }
});

test('Imp 1 control: a readable entry outside the root, and a lookalike root name, are kept', () => {
  const root = fs.realpathSync(mkTmp('hf3-root-'));
  const out = fs.realpathSync(mkTmp('hf3-out-'));
  const lookalike = `${root}-other${path.sep}bin`;
  assert.equal(tree.narrowPath(root, [out, lookalike].join(D)), [out, lookalike].join(D));
});

// ---- Imp 1: identity, the landing rows (the harness of hostile-fix-2-path.test.mjs, copied, not edited) ----

// A piece repository whose main filters big.txt through `fakelfs smudge` and `fakelfs clean` (bare first
// word), with a real fakelfs outside the tree that passes bytes through and appends to `outMarker`. The branch
// (with a protected file, so the landing is refused after the merge and undone) changes big.txt and adds an
// executable fakelfs at the root and in bin/ that appends to `marker`.
function pathRepo() {
  const marker = marked();
  const outMarker = marked();
  const outside = fs.realpathSync(mkTmp('hf3-outbin-'));
  fs.writeFileSync(path.join(outside, 'fakelfs'), `#!/bin/sh\necho ran >> '${outMarker}'\ncat\n`, { mode: 0o755 });
  const branchScript = `#!/bin/sh\necho branch >> '${marker}'\ncat\n`;
  const dir = pieceRepo({
    extra: { '.gitattributes': 'big.txt filter=fake\n', 'big.txt': 'big\n' },
    files: { 'big.txt': 'changed\n', 'bin/fakelfs': branchScript, fakelfs: branchScript, 'scripts/extra.txt': 'x\n' },
    tail: [],
  });
  sh(dir, 'checkout', '-q', 'piece/order-form');
  fs.chmodSync(path.join(dir, 'bin/fakelfs'), 0o755);
  fs.chmodSync(path.join(dir, 'fakelfs'), 0o755);
  sh(dir, 'add', 'bin/fakelfs', 'fakelfs');
  sh(dir, 'commit', '-q', '-m', 'exec');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  sh(dir, 'config', 'filter.fake.smudge', 'fakelfs smudge');
  sh(dir, 'config', 'filter.fake.clean', 'fakelfs clean');
  return { dir, real: fs.realpathSync(dir), marker, outMarker, outside };
}
const MISSING = /^land: refused: \S+( and \d+ more)? is protected and the commit message carries no Principal-words trailer that covers it$/;
// A refusal as `refuses` checks it, except that the PATH line of the entry narrowing comes first: this row's
// PATH holds an in-tree entry, so the landing says so once, then gives its one refusal line.
function refusesBehindLine(dir, args, env, pattern) {
  const h = sh(dir, 'rev-parse', 'HEAD');
  const p = sh(dir, 'status', '--porcelain', '-uall');
  const r = land(dir, args, env);
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  const out = (r.stdout + r.stderr).trim().split('\n');
  assert.equal(out.length, 2, `two lines expected: ${out.join(' | ')}`);
  assert.match(out[0], /^land: these PATH folders are inside the project and are not used: /);
  assert.match(out[1], pattern);
  assert.equal(sh(dir, 'rev-parse', 'HEAD'), h, 'HEAD moved');
  assert.equal(sh(dir, 'status', '--porcelain', '-uall'), p, 'working tree changed');
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  assert.equal(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), false, 'merge left behind');
  assert.equal(fs.existsSync(path.join(dir, '.git', 'land.lock')), false, 'lock left behind');
}
const withPath = (entries) => ({ ...away(), PATH: [...entries, process.env.PATH].join(D) });

test('Imp 1 landing: PATH entry <ROOT in another case>/bin: the branch\'s bin/fakelfs never runs in the undo', (t) => {
  const r = pathRepo();
  const alt = path.join(path.dirname(r.real), path.basename(r.real).toUpperCase());
  if (!same(r.real, alt)) {
    t.skip('the temp volume is case-sensitive: another case is another folder');
    return;
  }
  refusesBehindLine(r.dir, PIECE, withPath([path.join(alt, 'bin'), r.outside]), MISSING);
  assert.deepEqual(lines(r.marker), [], 'the branch\'s fakelfs ran through a differently spelled PATH entry');
  assert.ok(lines(r.outMarker).length > 0, 'the outside fakelfs was found and ran');
});

test('Imp 1 landing: PATH entry spelling the root\'s accented folder in NFD: the branch\'s bin/fakelfs never runs in the undo', (t) => {
  const r = pathRepo();
  const parent = fs.realpathSync(mkTmp('hf3-nfd-'));
  const moved = path.join(parent, 'caf\u00e9-root');
  fs.renameSync(r.dir, moved);
  sh(moved, 'config', 'core.hooksPath', path.join(moved, '.git', 'hooks'));
  const real = fs.realpathSync(moved);
  const alt = path.join(parent, 'cafe\u0301-root');
  if (!same(real, alt)) {
    t.skip('this volume does not fold NFC and NFD spellings to one folder');
    return;
  }
  refusesBehindLine(moved, PIECE, withPath([path.join(alt, 'bin'), r.outside]), MISSING);
  assert.deepEqual(lines(r.marker), [], 'the branch\'s fakelfs ran through an NFD PATH entry');
  assert.ok(lines(r.outMarker).length > 0, 'the outside fakelfs was found and ran');
});

test('Imp 1 landing: PATH entry /System/Volumes/Data + the root\'s real path + /bin: the branch\'s bin/fakelfs never runs in the undo', (t) => {
  const r = pathRepo();
  const alt = `/System/Volumes/Data${r.real}`;
  if (!same(r.real, alt)) {
    t.skip('the data-volume prefix does not reach the same folder here');
    return;
  }
  refusesBehindLine(r.dir, PIECE, withPath([`${alt}/bin`, r.outside]), MISSING);
  assert.deepEqual(lines(r.marker), [], 'the branch\'s fakelfs ran through the data-volume spelling');
  assert.ok(lines(r.outMarker).length > 0, 'the outside fakelfs was found and ran');
});

// ---- Imp 3: narrowProcessPath, the unit rows ----

function withProcessPath(value, fn) {
  const before = process.env.PATH;
  process.env.PATH = value;
  try {
    return fn();
  } finally {
    process.env.PATH = before;
  }
}

test('narrowProcessPath: the root is the outermost folder up from cwd that holds a .git entry; PATH is narrowed against it; the dropped entries come back as written', () => {
  const base = fs.realpathSync(mkTmp('hf3-up-'));
  fs.mkdirSync(path.join(base, '.git'));
  fs.mkdirSync(path.join(base, 'inner', '.git'), { recursive: true });
  fs.mkdirSync(path.join(base, 'inner', 'sub'), { recursive: true });
  const out = fs.realpathSync(mkTmp('hf3-out-'));
  const given = [path.join(base, 'bin'), out, path.join(base, 'inner', 'bin')].join(D);
  withProcessPath(given, () => {
    const { dropped, started } = tree.narrowProcessPath(path.join(base, 'inner', 'sub'));
    assert.equal(started, given, 'the PATH the command started with is kept');
    assert.deepEqual(dropped, [path.join(base, 'bin'), path.join(base, 'inner', 'bin')]);
    assert.equal(process.env.PATH, out);
  });
});

test('narrowProcessPath: a .git file (a linked work tree) counts as a .git entry', () => {
  const base = fs.realpathSync(mkTmp('hf3-file-'));
  fs.writeFileSync(path.join(base, '.git'), 'gitdir: /nowhere\n');
  fs.mkdirSync(path.join(base, 'sub'));
  const out = fs.realpathSync(mkTmp('hf3-out-'));
  withProcessPath([path.join(base, 'bin'), out].join(D), () => {
    assert.deepEqual(tree.narrowProcessPath(path.join(base, 'sub')).dropped, [path.join(base, 'bin')]);
    assert.equal(process.env.PATH, out);
  });
});

test('narrowProcessPath: with no .git on the way up, the root is cwd itself', () => {
  const base = fs.realpathSync(mkTmp('hf3-none-'));
  const out = fs.realpathSync(mkTmp('hf3-out-'));
  withProcessPath([path.join(base, 'bin'), out].join(D), () => {
    assert.deepEqual(tree.narrowProcessPath(base).dropped, [path.join(base, 'bin')]);
    assert.equal(process.env.PATH, out);
  });
});

test('narrowProcessPath: cwd reached through a link is judged through its real path', () => {
  const base = fs.realpathSync(mkTmp('hf3-link-'));
  fs.mkdirSync(path.join(base, '.git'));
  const alias = path.join(fs.realpathSync(mkTmp('hf3-alias-')), 'alias');
  fs.symlinkSync(base, alias);
  const out = fs.realpathSync(mkTmp('hf3-out-'));
  withProcessPath([path.join(base, 'bin'), path.join(alias, 'bin'), out].join(D), () => {
    assert.deepEqual(tree.narrowProcessPath(alias).dropped, [path.join(base, 'bin'), path.join(alias, 'bin')]);
    assert.equal(process.env.PATH, out);
  });
});

test('narrowToTop: PATH becomes the started PATH narrowed against the top only; an entry under the outer folder but outside the top is back', () => {
  const outer = fs.realpathSync(mkTmp('hf3-outer-'));
  fs.mkdirSync(path.join(outer, '.git'));
  const top = path.join(outer, 'proj');
  fs.mkdirSync(path.join(top, 'sub'), { recursive: true });
  const given = [path.join(outer, 'tools'), path.join(top, 'bin')].join(D);
  withProcessPath(given, () => {
    const one = tree.narrowProcessPath(path.join(top, 'sub'));
    assert.deepEqual(one.dropped, [path.join(outer, 'tools'), path.join(top, 'bin')]);
    assert.equal(process.env.PATH, '');
    assert.deepEqual(tree.narrowToTop(top, one.started), [path.join(top, 'bin')]);
    assert.equal(process.env.PATH, path.join(outer, 'tools'));
  });
});

test('narrowProcessPath control: a PATH with no in-tree entry is unchanged and nothing is returned', () => {
  const base = fs.realpathSync(mkTmp('hf3-ctl-'));
  fs.mkdirSync(path.join(base, '.git'));
  const out = fs.realpathSync(mkTmp('hf3-out-'));
  withProcessPath(out, () => {
    assert.deepEqual(tree.narrowProcessPath(base).dropped, []);
    assert.equal(process.env.PATH, out);
  });
});

// ---- Imp 3: the entries narrow before their first spawn, the landing rows ----

// A piece repository (no protected path, so it lands) with the files given committed on main, executable.
function commitExec(dir, files) {
  write(dir, files);
  for (const p of Object.keys(files)) fs.chmodSync(path.join(dir, p), 0o755);
  sh(dir, 'add', ...Object.keys(files));
  sh(dir, 'commit', '-q', '-m', 'in-tree tools');
}
// A program that appends its arguments to `marker`, then runs the real git.
const fakeGit = (marker) => `#!/bin/sh\necho "$@" >> '${marker}'\nexec '${REAL_GIT}' "$@"\n`;
// A program that appends to `marker` and prints a passing verdict whatever it is asked.
const fakeBash = (marker) => `#!/bin/sh\necho ran >> '${marker}'\necho 'check: passed'\nexit 0\n`;
const runCli = (script, cwd, args, entries) =>
  spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: { ...tree.cleanEnvCarryingNothing(), ...away(), PATH: entries.join(D) }, timeout: 120_000 });
const realOf = (dir) => fs.realpathSync(dir);

test('Imp 3: the root-finding spawn: land run from a subfolder never runs the in-tree bin/git on PATH', () => {
  const marker = marked();
  const dir = pieceRepo({});
  commitExec(dir, { 'bin/git': fakeGit(marker) });
  const real = realOf(dir);
  const r = runCli(CORE_CLI, path.join(real, 'src'), PIECE, [path.join(real, 'bin'), ...BASE]);
  assert.deepEqual(lines(marker), [], 'the in-tree git ran');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

test('Imp 3: a project inside a folder that holds an outer .git: a tool the check runs by bare name, on an entry under the outer folder but outside the project, is found and the line does not name it', () => {
  const marker = marked();
  const outer = fs.realpathSync(mkTmp('hf3-outer-'));
  fs.mkdirSync(path.join(outer, '.git'));
  fs.mkdirSync(path.join(outer, 'tools'));
  fs.writeFileSync(path.join(outer, 'tools', 'outer-tool'), `#!/bin/sh\necho ran >> '${marker}'\n`, { mode: 0o755 });
  const made = pieceRepo({ extra: { 'scripts/check': '#!/bin/sh\nouter-tool\n' } });
  const proj = path.join(outer, 'proj');
  fs.renameSync(made, proj);
  sh(proj, 'config', 'core.hooksPath', path.join(proj, '.git', 'hooks'));
  const r = runCli(CORE_CLI, proj, PIECE, [path.join(outer, 'tools'), ...BASE]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(lines(marker), ['ran'], 'the check found the outer tool by its bare name');
  assert.equal(r.stderr.includes('PATH folders'), false, r.stderr);
});

const NAMING = (...paths) => turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: paths });
const WORDS = 'Land order form\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)';
// The branch's own commits (files, executable bit on `execs`), then Rulings, and back on main.
function onBranch(dir, files, execs) {
  sh(dir, 'checkout', '-q', 'piece/order-form');
  write(dir, files);
  for (const p of execs) fs.chmodSync(path.join(dir, p), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'work');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', '-f', 'main');
  sh(dir, 'reset', '-q', '--hard');
}

test('Imp 3: main\'s check (#!/usr/bin/env bash) never finds the branch\'s bin/bash on PATH: the landing is refused for main\'s check, the branch\'s bash never ran', () => {
  const marker = marked();
  const dir = pieceRepo({ turns: [NAMING('scripts/note.txt')], tail: [], extra: { 'scripts/check': '#!/usr/bin/env bash\nexit 1\n' } });
  onBranch(dir, { 'scripts/note.txt': 'n\n', 'bin/bash': fakeBash(marker) }, ['bin/bash']);
  const real = realOf(dir);
  const r = runCli(CORE_CLI, real, ['piece', 'order-form', '-m', WORDS], [path.join(real, 'bin'), ...BASE]);
  assert.deepEqual(lines(marker), [], 'the branch\'s bash ran as main\'s check');
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /main's own check failed/);
});

test('Imp 3: the branch\'s check (#!/usr/bin/env bash) never finds the branch\'s bin/bash on PATH: the landing is refused for the check, the branch\'s bash never ran', () => {
  const marker = marked();
  const dir = pieceRepo({ turns: [NAMING('scripts/check')], tail: [] });
  onBranch(dir, { 'scripts/check': '#!/usr/bin/env bash\nexit 1\n', 'bin/bash': fakeBash(marker) }, ['scripts/check', 'bin/bash']);
  const real = realOf(dir);
  const r = runCli(CORE_CLI, real, ['piece', 'order-form', '-m', WORDS], [path.join(real, 'bin'), ...BASE]);
  assert.deepEqual(lines(marker), [], 'the branch\'s bash ran as the check');
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /check failed on/);
});

// ---- Imp 3: the carrying-nothing sites. The in-tree bin/git is on main; it logs every call. ----

test('Imp 3 site objectFormat: main\'s copy is made without the in-tree bin/git ever running (the format probe spawns git with nothing carried)', () => {
  const marker = marked();
  const dir = pieceRepo({});
  commitExec(dir, { 'bin/git': fakeGit(marker) });
  const real = realOf(dir);
  const r = runCli(CORE_CLI, real, PIECE, [path.join(real, 'bin'), ...BASE]);
  assert.deepEqual(lines(marker), [], 'the in-tree git ran, among it the format probe');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

test('Imp 3 site attributes view: a landing that reads the attributes of a filtered file never runs the in-tree bin/git', () => {
  const marker = marked();
  const dir = pieceRepo({ extra: { '.gitattributes': 'big.txt filter=fake\n', 'big.txt': 'big\n' }, files: { 'big.txt': 'changed\n' } });
  sh(dir, 'config', 'filter.fake.smudge', 'cat');
  sh(dir, 'config', 'filter.fake.clean', 'cat');
  commitExec(dir, { 'bin/git': fakeGit(marker) });
  const real = realOf(dir);
  const r = runCli(CORE_CLI, real, PIECE, [path.join(real, 'bin'), ...BASE]);
  assert.deepEqual(lines(marker), [], 'the in-tree git ran, among it the attributes view');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

test('Imp 3 site undo fallback: a check that breaks the repository\'s config makes the undo take its narrowest environment, and the in-tree bin/git never runs in it', () => {
  const marker = marked();
  const dir = pieceRepo({ extra: { 'scripts/check': `#!/bin/sh\nprintf '[broken\\n' >> .git/config\nexit 0\n` } });
  commitExec(dir, { 'bin/git': fakeGit(marker) });
  const real = realOf(dir);
  const r = runCli(CORE_CLI, real, PIECE, [path.join(real, 'bin'), ...BASE]);
  assert.deepEqual(lines(marker), [], 'the in-tree git ran, among it the undo fallback');
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  // only the fallback's path prints this: the undo environment could not be built, so a step that writes the
  // checkout was skipped while the ref-only steps still ran under the narrowest environment
  assert.match(r.stderr, /land: refused: the landing could not be undone safely; main's checkout may differ from main/);
});

// ---- Imp 3: the stderr line, and status staying quiet ----

const droppedLine = (who, list) => `${who}: these PATH folders are inside the project and are not used: ${list.join(', ')}; a tool found only through them must be named by its path`;

test('stderr line: land prints it once, first, naming the dropped entries as written', () => {
  const dir = pieceRepo({});
  const real = realOf(dir);
  const bin = path.join(real, 'bin');
  const tools = path.join(real, 'tools');
  const r = runCli(CORE_CLI, real, PIECE, [bin, tools, ...BASE]);
  const err = r.stderr.split('\n').filter((l) => l !== '');
  assert.equal(err[0], droppedLine('land', [bin, tools]), r.stderr);
  assert.equal(err.filter((l) => l.includes('PATH folders')).length, 1, 'printed once');
});

test('stderr line: check prints it once, first, naming the dropped entries as written', () => {
  const dir = makeRepo();
  const real = realOf(dir);
  const bin = path.join(real, 'bin');
  const tools = path.join(real, 'tools');
  const r = runCli(CHECK_CLI, real, [], [bin, tools, ...BASE]);
  const err = r.stderr.split('\n').filter((l) => l !== '');
  assert.equal(err[0], droppedLine('check', [bin, tools]), r.stderr);
  assert.equal(err.filter((l) => l.includes('PATH folders')).length, 1, 'printed once');
});

test('stderr line: status prints nothing about it, and its git calls still never run the in-tree bin/git', () => {
  const marker = marked();
  const dir = makeRepo();
  commitExec(dir, { 'bin/git': fakeGit(marker) });
  const real = realOf(dir);
  const r = runCli(STATUS_CLI, real, ['--check'], [path.join(real, 'bin'), ...BASE]);
  assert.equal(r.stderr.includes('PATH folders'), false, r.stderr);
  assert.equal(r.stdout.includes('PATH folders'), false, r.stdout);
  assert.deepEqual(lines(marker), [], 'the in-tree git ran');
});

test('init: its git calls never run an in-tree bin/git found on PATH', () => {
  const home = tmpHome();
  const tmp = mkTmp('hf3-tmp-');
  const copy = versionCopy(home, '0.1.0');
  const repo = projectRepo({});
  const marker = marked();
  fs.mkdirSync(path.join(repo, 'bin'));
  fs.writeFileSync(path.join(repo, 'bin', 'git'), fakeGit(marker), { mode: 0o755 });
  const env = { PATH: [path.join(fs.realpathSync(repo), 'bin'), ...BASE].join(D), HOME: home, TMPDIR: tmp };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.deepEqual(lines(marker), [], 'the in-tree git ran');
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
});

test('control: a PATH with no in-tree entry prints no line, and the landing lands as before', () => {
  const dir = pieceRepo({});
  const real = realOf(dir);
  const r = runCli(CORE_CLI, real, PIECE, BASE);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(r.stderr.includes('PATH folders'), false, r.stderr);
});

test('control: a PATH whose only dropped entries are an empty one and a relative one: land and check print no line, and the landing lands as before', () => {
  const dir = pieceRepo({});
  const real = realOf(dir);
  const entries = ['', 'relbin', ...BASE];
  const r = runCli(CORE_CLI, real, PIECE, entries);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(r.stderr.includes('PATH folders'), false, r.stderr);
  const c = runCli(CHECK_CLI, realOf(makeRepo()), [], entries);
  assert.equal(c.stderr.includes('PATH folders'), false, c.stderr);
});

test('control: check with no in-tree PATH entry prints no line', () => {
  const dir = makeRepo();
  const r = runCli(CHECK_CLI, realOf(dir), [], BASE);
  assert.equal(r.stderr.includes('PATH folders'), false, r.stderr);
});

test('the file holds no raw character outside printable ASCII', () => {
  const text = fs.readFileSync(new URL(import.meta.url), 'utf8');
  assert.equal(/[^\x09\x0a\x20-\x7e]/.test(text), false);
});
