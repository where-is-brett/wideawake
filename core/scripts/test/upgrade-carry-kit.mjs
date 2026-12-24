// What the upgrade-carry test files share: the versions, the project, and what a landing or a refusal
// leaves.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { mkTmp, sh, write, head, show, lockDir, makeRepo, landYaml, DOC, turn, brief } from './land-kit.mjs';
import { askMove } from './move-kit.mjs';
import { tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { PROJECT_CHECK, holdScripts, quickCommands as allQuick, shipped } from './handover-kit.mjs';
import { HANDOVER } from '../lib/move.mjs';
import { logUpgrade } from './sha256-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

export const LIMIT = { timeout: 600_000 };
export const PAGE = '# Rules\n\nPlain text of the project.\n';
export const OLD_HASH = `sha256:${'a'.repeat(64)}`;
export const PLAN = 'docs/superpowers/plans/p.md';
export const SECOND = 'docs/product/briefs/pay-online.md';
export const NOTE = '# a tea stand note\n';
export const SCRIPT_PATHS = HANDOVER.map((n) => `scripts/${n}`);
export const VERSION_PATHS = ['CLAUDE.md', 'wideawake.yaml'];
export const ALL_PATHS = [...VERSION_PATHS, ...SCRIPT_PATHS].sort();
export const SENTENCE = 'if the check runs scripts/status --check, take that line out first';

// ---- the versions ----

export const inVersion = (dir, ...rel) => path.join(dir, 'core', 'scripts', ...rel);
export const edits = (...fns) => (dir) => {
  for (const fn of fns) fn(dir);
};
// Each of the version's three scripts gets one comment line.
export const noted = (dir) => {
  for (const n of HANDOVER) fs.appendFileSync(inVersion(dir, 'handover', n), NOTE);
};
export const notedText = (name) => `${shipped(name)}${NOTE}`;
// The kit's short commands for the trial, but land.mjs, which these rows run, is left as it is.
export const quickCommands = (dir) => {
  const land = inVersion(dir, 'land.mjs');
  const real = fs.readFileSync(land);
  allQuick(dir);
  fs.writeFileSync(land, real);
};

// ---- the project ----

export const yamlOn = (version, hash, check) => landYaml({ check })
  .replace(/^wideawake: .*$/m, `wideawake: ${version}   # pinned here`)
  .replace(/^core_hash: .*$/m, `core_hash: ${hash}  # of that version`);
export const pageFor = (yaml) => placeRuleBlock(PAGE, readProject(yaml).value).value;
export const wordsFor = (name) => `Principal-words: ${name}#T1: "yes" (2026-11-22)`;

export function answer(s, name, protectedPaths, { cur, to, hash }) {
  askMove(s.dir, { move: cur === to ? 'settle' : 'version', cur, to, hash, protectedPaths, name, day: '2026-11-22' });
  fs.writeFileSync(s.msg, `Move to a version\n\n${wordsFor(name)}\n`);
}

// A project on `from` with the principal's turn T1 answered and uncommitted, `to` installed in a
// stand-in home, and a change log that names it. `from` equal to `to` is a settle, pinned to the
// installed copy's hash unless `pinned` says otherwise. With `old`, `from` is installed too, as this
// tree, and pinned by its hash.
export function rig({
  from = '0.1.0', to = '0.1.1', edit = quickCommands, old = false, pinned, logged, held = shipped, check = 'exit 0', checkPath = PROJECT_CHECK,
  protectedPaths = ALL_PATHS, rows, second, linked = false,
} = {}) {
  const home = tmpHome();
  const tmp = fs.realpathSync(mkTmp('tmp-'));
  const copy = versionCopy(home, to, { edit });
  const before = old ? versionCopy(home, from) : null;
  const hash = pinned ?? (from === to ? copy.hash : (before?.hash ?? OLD_HASH));
  const upstream = wideawakeRepo([{ version: to, hash: logged ?? copy.hash }]);
  const yaml = yamlOn(from, hash, checkPath);
  const asked = [turn(1, { needs: 'Marlo', answer: '', protectedPaths })];
  const dir = makeRepo({
    rows,
    turns: asked,
    extra: {
      'wideawake.yaml': yaml,
      'CLAUDE.md': pageFor(yaml),
      ...(rows ? { [DOC]: '# Design\n', [PLAN]: '# Plan\n' } : {}),
      ...(second ? { [SECOND]: brief({ name: 'pay-online', turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: second })] }) } : {}),
    },
  });
  holdScripts(dir, { text: held, check });
  // main checked out in a linked worktree whose path has a space, and in no other
  let at = dir;
  if (linked) {
    sh(dir, 'checkout', '-q', '--detach');
    const tree = path.join(fs.realpathSync(mkTmp('wt-')), 'tea stand');
    sh(dir, 'worktree', 'add', '-q', tree, 'main');
    at = tree;
  }
  const s = {
    home, tmp, copy, before, upstream, dir: at, common: dir, from, to, yaml, hash,
    env: { ...cleanEnvCarryingNothing(), HOME: home, TMPDIR: tmp, ...DEV_TOOLS },
    msg: path.join(mkTmp('msg-'), 'message.txt'),
  };
  answer(s, 'order-form', protectedPaths, { cur: from, to, hash: logged ?? copy.hash });
  return s;
}
export const settle = (o = {}) => rig({ from: '0.1.1', to: '0.1.1', edit: edits(quickCommands, noted), protectedPaths: SCRIPT_PATHS, ...o });

// ---- running ----

export const argv = (s, to = s.to) => ['upgrade', to, '--from', s.upstream, '-F', s.msg];
export const landOf = (copy) => inVersion(copy.dir, 'land.mjs');
export const run = (s, { copy = s.copy, cli = landOf(copy), to } = {}) => spawnSync(process.execPath, [cli, ...argv(s, to)], { cwd: s.dir, encoding: 'utf8', env: s.env, timeout: 300_000 });
export const shellEnv = (s) => ({ PATH: '/usr/bin:/bin', HOME: s.home, TMPDIR: s.tmp, ...DEV_TOOLS });
export const script = (s, name, args) => spawnSync(path.join(s.dir, 'scripts', name), args, { cwd: s.dir, encoding: 'utf8', env: shellEnv(s), timeout: 300_000 });

// Every file of the checkout with its mode and bytes.
export function files(dir, rel = '', out = []) {
  for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
    if (rel === '' && name === '.git') continue;
    const p = rel === '' ? name : `${rel}/${name}`;
    const st = fs.lstatSync(path.join(dir, p));
    if (st.isDirectory()) files(dir, p, out);
    else out.push(`${p} ${st.mode.toString(8)} ${crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, p))).digest('hex')}`);
  }
  return out;
}
export const state = (dir) => ({
  head: head(dir),
  index: sh(dir, 'ls-files', '-s'),
  status: sh(dir, 'status', '--porcelain', '-uall'),
  files: files(dir),
  lock: fs.existsSync(lockDir(dir)),
});
export const landLines = (r) => `${r.stdout}${r.stderr}`.split('\n').filter((l) => l.startsWith('land: '));
export const noTrialLeft = (s) => assert.deepEqual(fs.readdirSync(s.tmp).filter((n) => /^(land-trial-|wideawake-upgrade-)/.test(n)), []);

// Runs, and expects one refusal line with the project as it was.
export function refused(s, expected, opts) {
  const was = state(s.dir);
  const r = run(s, opts);
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  const lines = landLines(r);
  assert.equal(lines.length, 1, `${r.stdout}${r.stderr}`);
  if (expected instanceof RegExp) assert.match(lines[0], expected);
  else assert.equal(lines[0], `land: refused: ${expected}`);
  assert.deepEqual(state(s.dir), was, 'the project is as it was');
  noTrialLeft(s);
}
export function lands(s, r = run(s)) {
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(fs.existsSync(lockDir(s.dir)), false, 'lock left behind');
  noTrialLeft(s);
  logUpgrade(s.dir);
  return r;
}
// The three scripts on main and on disk are the version's, runnable.
export function assertScripts(s, copy) {
  for (const n of HANDOVER) {
    const want = fs.readFileSync(inVersion(copy.dir, 'handover', n), 'utf8');
    assert.equal(show(s.dir, 'HEAD', `scripts/${n}`), want, `scripts/${n} on main`);
    assert.equal(fs.readFileSync(path.join(s.dir, 'scripts', n), 'utf8'), want, `scripts/${n} on disk`);
    assert.match(sh(s.dir, 'ls-tree', 'HEAD', `scripts/${n}`), /^100755 /);
    assert.equal(fs.statSync(path.join(s.dir, 'scripts', n)).mode & 0o111, 0o111);
    assert.equal(fs.existsSync(path.join(s.dir, 'scripts', `.${n}.new`)), false);
  }
}
export const oneCommit = (s, before) => assert.equal(sh(s.dir, 'rev-list', '--parents', '-n', '1', 'HEAD').trim(), `${head(s.dir)} ${before}`);
export const statusChecks = (s) => {
  const r = script(s, 'status', ['--check']);
  assert.equal(r.status, 0, `scripts/status --check: ${r.stdout}${r.stderr}`);
};

// ---- the move ----

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== 'ESRCH';
  }
};

// Starts the landing, waits for `marker`, which holds the pid of what the landing is running, sends
// SIGTERM and expects the project as it was.
export async function signalled(t, s, marker) {
  const was = state(s.dir);
  const child = spawn(process.execPath, [landOf(s.copy), ...argv(s)], { cwd: s.dir, env: s.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  child.stdout.on('data', (d) => (said += d));
  child.stderr.on('data', (d) => (said += d));
  const ended = new Promise((resolve) => child.on('close', (code, signal) => resolve(code ?? signal)));
  let pid = null;
  // what this row started is stopped here if the landing did not stop it
  t.after(() => {
    child.kill('SIGKILL');
    if (pid !== null && alive(pid)) process.kill(pid, 'SIGKILL');
  });
  const written = () => fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() !== '';
  while (!written() && child.exitCode === null) await sleep(100);
  assert.ok(written(), `the landing ended before the run it should be stopped in: ${said}`);
  pid = Number(fs.readFileSync(marker, 'utf8'));
  child.kill('SIGTERM');
  assert.equal(await ended, 143, said);
  for (let i = 0; i < 100 && alive(pid); i++) await sleep(20);
  assert.equal(alive(pid), false, 'no process is left');
  assert.deepEqual(state(s.dir), was, 'the project is as it was');
  noTrialLeft(s);
}

// ---- the project check, after the scripts were replaced ----

export const notRunnableStatus = (s) => {
  fs.chmodSync(path.join(s.dir, 'scripts/status'), 0o644);
  sh(s.dir, 'commit', '-q', '-m', 'status is not runnable', '--', 'scripts/status');
};
// a move that writes only the three scripts in the check's folder runs no copy of main's check
export const failedCheck = new RegExp(`^land: refused: the check failed on the landing tree; ${SENTENCE}$`);
