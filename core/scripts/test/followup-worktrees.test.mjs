// PATH is judged against every checkout of the repository (the one
// the command runs in, the main one and each linked worktree), read from the git folder without starting git.
// Made-up data only. Run with `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
// The helpers are reached as tree.<name> inside each row, so a missing export fails that row only. Helpers below
// are copied from followup-git.test.mjs, never imported from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as tree from '../lib/tree.mjs';
import { Refusal } from '../lib/refusal.mjs';
import { CORE_CLI, mkTmp, pieceRepo, sh, write, head, porcelain, makeRepo } from './land-kit.mjs';
import { initAnswers } from './install-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = (name) => path.join(here, '..', `${name}.mjs`);
const PIECE = ['piece', 'order-form'];
const D = path.delimiter;
const BASE = ['/usr/bin', '/bin'];
const real = fs.realpathSync;
const tmp = (prefix) => real(mkTmp(prefix));
const away = () => ({ HOME: mkTmp('fu-home-'), XDG_CONFIG_HOME: mkTmp('fu-xdg-') });
const marked = () => path.join(mkTmp('fu-mark-'), 'ran');
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => l !== '') : []);
const runCli = (script, cwd, args, entries) =>
  spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: { ...tree.cleanEnvCarryingNothing(), ...away(), PATH: entries.join(D) }, timeout: 120_000 });
const pathLines = (r) => r.stderr.split('\n').filter((l) => l.includes('PATH folders'));
const TAIL = 'a tool found only through them must be named by its path';
const worktreeLine = (who, list) => `${who}: these PATH folders are in another worktree of the project or reached through one and are not used: ${list.join(', ')}; ${TAIL}`;
const insideLine = (who, list) => `${who}: these PATH folders are inside the project and are not used: ${list.join(', ')}; ${TAIL}`;
const BROKEN = "refused: the project's worktree records cannot be read, so PATH cannot be judged; run git worktree repair or git worktree prune";

// A git that writes one line to `marker` for each call, then runs the real git.
const plantedGit = (marker) => `#!/bin/sh\necho "git $*" >> '${marker}'\nexec /usr/bin/git "$@"\n`;
// Commits an executable bin/git on the branch now checked out in `dir`.
function commitGit(dir, marker) {
  write(dir, { 'bin/git': plantedGit(marker) });
  fs.chmodSync(path.join(dir, 'bin', 'git'), 0o755);
  sh(dir, 'add', 'bin/git');
  sh(dir, 'commit', '-q', '-m', 'a git');
}
// A piece repository whose branch piece/order-form also holds the planted git.
function pieceWithGit(marker) {
  const dir = pieceRepo({ tail: [] });
  sh(dir, 'checkout', '-q', 'piece/order-form');
  commitGit(dir, marker);
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  return dir;
}
const withPath = (value, fn) => {
  const was = process.env.PATH;
  try {
    process.env.PATH = value;
    return fn();
  } finally {
    process.env.PATH = was;
  }
};
// A repository laid out by hand (no git run): <base>/main with a .git folder, and one worktree record named w.
function byHand({ gitdir }) {
  const base = tmp('fu-hand-');
  const main = path.join(base, 'main');
  const record = path.join(main, '.git', 'worktrees', 'w');
  const w = path.join(base, 'w');
  fs.mkdirSync(record, { recursive: true });
  fs.mkdirSync(path.join(w, 'bin'), { recursive: true });
  if (gitdir !== null) fs.writeFileSync(path.join(record, 'gitdir'), gitdir ?? `${w}/.git\n`);
  fs.writeFileSync(path.join(record, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(w, '.git'), `gitdir: ${record}\n`);
  return { base, main, record, w };
}
const isBroken = (e) => e instanceof Refusal && e.message === BROKEN;

// ---- the landings ----

function landsWithout(cwd, entry, marker) {
  const r = runCli(CORE_CLI, cwd, PIECE, [entry, ...BASE]);
  assert.deepEqual(lines(marker), [], 'the planted git ran');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(pathLines(r), [worktreeLine('land', [entry])], r.stderr);
}

test('landing: PATH holds the bin of a worktree on a branch other than the landed one: its git never runs, it lands, one worktree line', () => {
  const marker = marked();
  const dir = pieceRepo({});
  sh(dir, 'checkout', '-q', '-b', 'fu-other');
  commitGit(dir, marker);
  sh(dir, 'checkout', '-q', 'main');
  const wt = path.join(tmp('fu-wt-'), 'other');
  sh(dir, 'worktree', 'add', '-q', wt, 'fu-other');
  landsWithout(real(dir), path.join(wt, 'bin'), marker);
});

test('landing from the main checkout: PATH holds the bin of the landed branch\'s own worktree, which lies outside the project folder: its git never runs, it lands, one worktree line', () => {
  const marker = marked();
  const dir = pieceWithGit(marker);
  const wt = path.join(tmp('fu-wt-'), 'order-form');
  sh(dir, 'worktree', 'add', '-q', wt, 'piece/order-form');
  landsWithout(real(dir), path.join(wt, 'bin'), marker);
});

test('landing from a worktree nested in the outer checkout, the outer checkout on the branch: PATH holds <outer>/bin: its git never runs, it lands, one worktree line', () => {
  const marker = marked();
  const dir = pieceWithGit(marker);
  sh(dir, 'checkout', '-q', 'piece/order-form');
  const wt = path.join(real(dir), '.claude', 'worktrees', 'main');
  sh(dir, 'worktree', 'add', '-q', wt, 'main');
  landsWithout(wt, path.join(real(dir), 'bin'), marker);
});

test('landing: a removed worktree whose record is still there does not refuse the landing and prints no line; an entry under the missing folder is dropped', () => {
  const dir = pieceRepo({});
  const wt = path.join(tmp('fu-wt-'), 'gone');
  sh(dir, 'worktree', 'add', '-q', '-b', 'fu-gone', wt);
  fs.rmSync(wt, { recursive: true });
  assert.ok(fs.existsSync(path.join(dir, '.git', 'worktrees', 'gone', 'gitdir')), 'the record is gone');
  assert.equal(tree.narrowPath(real(dir), [path.join(wt, 'bin'), ...BASE].join(D)), BASE.join(D));
  const r = runCli(CORE_CLI, real(dir), PIECE, BASE);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(pathLines(r), [], r.stderr);
});

// ---- a record that cannot be read ----

// A repository with one real worktree whose record's gitdir file has been emptied.
function brokenRepo() {
  const dir = pieceRepo({});
  const wt = path.join(tmp('fu-wt-'), 'broken');
  sh(dir, 'worktree', 'add', '-q', '-b', 'fu-broken', wt);
  fs.writeFileSync(path.join(dir, '.git', 'worktrees', 'broken', 'gitdir'), '');
  return dir;
}

test('land and check: an empty worktree record is refused with exactly the fixed line, and nothing is changed', () => {
  const dir = brokenRepo();
  const was = [head(dir), porcelain(dir)];
  const l = runCli(CORE_CLI, real(dir), PIECE, BASE);
  assert.deepEqual([l.status, l.stdout, l.stderr], [1, '', `land: ${BROKEN}\n`]);
  const c = runCli(cli('check'), real(dir), [], BASE);
  assert.deepEqual([c.status, c.stdout, c.stderr], [2, '', `check: ${BROKEN}\n`]);
  assert.deepEqual([head(dir), porcelain(dir)], was);
  assert.equal(fs.existsSync(path.join(dir, '.git', 'land.lock')), false);
});

test('status and init: an empty worktree record gives the fixed line and no stack', () => {
  const dir = brokenRepo();
  const s = runCli(cli('status'), real(dir), [], BASE);
  assert.deepEqual([s.status, s.stdout, s.stderr], [2, '', `status: ${BROKEN}\n`]);
  const i = runCli(cli('init'), real(dir), initAnswers(), BASE);
  assert.deepEqual([i.status, i.stdout, i.stderr], [1, '', `init: ${BROKEN}\n`]);
});

test('checkoutsOf: a missing, an empty, an unreadable and an unparsable gitdir file, and a .git file with no gitdir: line, are refused with the fixed line', () => {
  for (const gitdir of [null, '', '\n', 'no path to a git file\n']) assert.throws(() => tree.checkoutsOf(byHand({ gitdir }).main), isBroken, JSON.stringify(gitdir));
  const { main, record, w } = byHand({});
  fs.chmodSync(path.join(record, 'gitdir'), 0o000);
  try {
    assert.throws(() => tree.checkoutsOf(main), isBroken);
  } finally {
    fs.chmodSync(path.join(record, 'gitdir'), 0o600);
  }
  fs.writeFileSync(path.join(w, '.git'), 'nothing\n');
  assert.throws(() => tree.checkoutsOf(w), isBroken);
});

test('narrowProcessPath: a broken record of the nearest repository is refused, one of another repository further up is not', () => {
  const { main } = byHand({ gitdir: '' });
  withPath(BASE.join(D), () => assert.throws(() => tree.narrowProcessPath(main), isBroken));
  const inner = path.join(main, 'inner');
  fs.mkdirSync(path.join(inner, '.git'), { recursive: true });
  withPath(BASE.join(D), () => {
    assert.deepEqual(tree.narrowProcessPath(inner).dropped, []);
    assert.equal(process.env.PATH, BASE.join(D));
  });
});

// ---- the units ----

test('checkoutsOf: no .git gives the root alone, also under a folder that has one', () => {
  const { main } = byHand({});
  const sub = path.join(main, 'sub');
  fs.mkdirSync(sub);
  assert.deepEqual(tree.checkoutsOf(sub), [sub]);
});

test('checkoutsOf: from the main checkout it gives the linked one, from the linked one the main; a .DS_Store file is skipped', () => {
  const { main, w } = byHand({});
  fs.writeFileSync(path.join(main, '.git', 'worktrees', '.DS_Store'), 'x');
  assert.deepEqual(tree.checkoutsOf(main), [main, w]);
  assert.deepEqual(tree.checkoutsOf(w), [w, main]);
});

test('checkoutsOf: a gitdir relative to the record\'s folder, and a .git file relative to the worktree, are followed', () => {
  const { main, w } = byHand({ gitdir: '../../../../w/.git\n' });
  fs.writeFileSync(path.join(w, '.git'), 'gitdir: ../main/.git/worktrees/w\n');
  assert.deepEqual(tree.checkoutsOf(main), [main, w]);
  assert.deepEqual(tree.checkoutsOf(w), [w, main]);
});

test('narrowProcessPath: the nearest repository\'s other worktrees are dropped before the first git call, from a subfolder too', () => {
  const { main, w } = byHand({});
  const sub = path.join(main, 'sub');
  fs.mkdirSync(sub);
  withPath([path.join(w, 'bin'), ...BASE].join(D), () => {
    assert.deepEqual(tree.narrowProcessPath(sub).dropped, [path.join(w, 'bin')]);
    assert.equal(process.env.PATH, BASE.join(D));
  });
});

test('narrowToTopLines: an outside link into a worktree, and one that leads through it elsewhere, get the worktree line, second after the inside line', () => {
  const { main, w } = byHand({});
  const u = tmp('fu-u-');
  const out = tmp('fu-out-');
  fs.symlinkSync(out, path.join(w, 'sub'));
  fs.symlinkSync(path.join(w, 'bin'), path.join(u, 'into'));
  fs.symlinkSync(path.join(w, 'sub'), path.join(u, 'through'));
  const [into, through, inside] = [path.join(u, 'into'), path.join(u, 'through'), path.join(main, 'bin')];
  const dotdot = `${out}/x/../bin`;
  withPath('', () => {
    const got = tree.narrowToTopLines('land', main, [dotdot, into, through, inside, ...BASE].join(D));
    assert.deepEqual(got.slice(0, 2), [insideLine('land', [inside]), worktreeLine('land', [into, through])]);
    assert.equal(got.length, 3);
    assert.match(got[2], /hold a \.\. part/);
    assert.equal(process.env.PATH, BASE.join(D));
  });
});

test('narrowAgain and runEnv: an entry in another worktree is dropped; placeByIdentity still calls it outside', () => {
  const { main, w } = byHand({});
  const entry = path.join(w, 'bin');
  withPath([entry, ...BASE].join(D), () => {
    assert.equal(tree.runEnv(main).PATH, BASE.join(D));
    tree.narrowAgain(main);
    assert.equal(process.env.PATH, BASE.join(D));
  });
  assert.deepEqual(tree.placeByIdentity(main, entry), { where: 'outside' });
});

test('control: the bin of a separate clone is kept, with no line (a named limit)', () => {
  const dir = makeRepo();
  const clone = path.join(tmp('fu-clone-'), 'clone');
  sh(dir, 'clone', '-q', real(dir), clone);
  fs.mkdirSync(path.join(clone, 'bin'));
  const value = [path.join(clone, 'bin'), ...BASE].join(D);
  withPath('', () => {
    assert.deepEqual(tree.narrowToTopLines('land', real(dir), value), []);
    assert.equal(process.env.PATH, value);
  });
});

test('the file holds no raw character outside printable ASCII', () => {
  const text = fs.readFileSync(new URL(import.meta.url), 'utf8');
  assert.equal(/[^\x09\x0a\x20-\x7e]/.test(text), false);
});
