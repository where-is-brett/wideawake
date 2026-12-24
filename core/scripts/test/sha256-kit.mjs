// What the two SHA-256 runs share: which test files each one takes, and how a child run is started and
// judged. sha256-run.test.mjs holds the proof rows for all of it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkTmp } from './land-kit.mjs';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// The two runs themselves, and the files whose subject has SHA-256 rows of its own: sha256.test.mjs, and the
// upgrade-trial files, which take minutes and have theirs in upgrade-trial-repos.test.mjs.
export const EXCLUDED = [
  'sha256-run.test.mjs', 'sha256-upgrade-run.test.mjs', 'sha256.test.mjs',
  'upgrade-trial.test.mjs', 'upgrade-trial-repos.test.mjs', 'upgrade-trial-runs.test.mjs',
];
// The long files of the upgrade form, which would bring the other run near its limit of an hour. Every one
// of them lands an upgrade in at least one row, so each is expected in the form log.
const UPGRADES = [
  'upgrade-carry.test.mjs', 'upgrade-carry-again.test.mjs', 'upgrade-carry-check.test.mjs', 'upgrade-carry-trial.test.mjs',
  'upgrade-frozen.test.mjs', 'upgrade-frozen-back.test.mjs', 'upgrade-frozen-settle.test.mjs', 'upgrade-gate.test.mjs',
  'upgrade-plan-walk.test.mjs', 'upgrade-plan-walk-later.test.mjs', 'upgrade-plan-walk-back.test.mjs',
  'upgrade-check.test.mjs',
];

// Only the parent sets WIDEAWAKE_KIT_CHILD, in the child's environment alone; a format exported in a
// shell or CI does not make a run skip.
export const skipInChild = (env) => env.WIDEAWAKE_KIT_CHILD === '1';

// The test files that build repositories through the kits, by name, never one of EXCLUDED or
// UPGRADES.
export function kitTestFiles() {
  return fs.readdirSync(here)
    .filter((n) => n.endsWith('.test.mjs') && !EXCLUDED.includes(n) && !UPGRADES.includes(n))
    .filter((n) => /['"]\.\/([a-z-]*land-kit|install-kit)\.mjs['"]/.test(fs.readFileSync(path.join(here, n), 'utf8')))
    .sort()
    .map((n) => path.join(here, n));
}

export const upgradeTestFiles = () => UPGRADES.map((n) => path.join(here, n));
// What each of them writes into the form log.
export const upgradeForms = () => UPGRADES.map((n) => `upgrade in ${n}`);

// For a test file that lands with a version's own land.mjs, which keeps no form log: once an upgrade has
// landed, one line says so with the repository's object format, where the kit set a log (see land-at.mjs).
// node --test runs each file as a process of its own, so argv[1] is the test file, from a kit too.
export function logUpgrade(dir) {
  const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8', env: cleanEnvCarryingNothing() });
  const log = git('config', '--get', 'wideawake-kit.formlog');
  if (log.status !== 0) return;
  fs.appendFileSync(log.stdout.trim(), `upgrade in ${path.basename(process.argv[1])}\t${git('rev-parse', '--show-object-format').stdout.trim()}\n`);
}

export function cleanParentEnv() {
  const env = { ...process.env };
  delete env.WIDEAWAKE_KIT_FORMAT;
  delete env.WIDEAWAKE_KIT_CHILD;
  delete env.WIDEAWAKE_KIT_FORM_LOG;
  // a child node --test started with this set skips its files ("called recursively"), which would pass vacuously
  delete env.NODE_TEST_CONTEXT;
  return env;
}

// node --test on the files, the result as spawnSync gives it.
export function spawnNodeTest(files, env, timeout = 3_600_000) {
  return spawnSync(process.execPath, ['--test', ...files], { encoding: 'utf8', env, timeout, maxBuffer: 256 * 1024 * 1024 });
}

// A run passes only on exit status 0 and no signal; the message says which one failed.
export function judge(r) {
  if (r.error) return { ok: false, why: `the child did not run to its end: ${r.error.message}` };
  if (r.signal !== null) return { ok: false, why: `the child was killed by signal ${r.signal}` };
  if (r.status !== 0) return { ok: false, why: `the child exited with status ${r.status}` };
  return { ok: true, why: '' };
}

export const lastLines = (r, n = 40) => `${r.stdout ?? ''}${r.stderr ?? ''}`.split('\n').slice(-n).join('\n');

// Runs `files` in one child on SHA-256 repositories: they pass, each of `forms` ran on one, and none ran
// on SHA-1.
export function passOnSha256(files, forms) {
  assert.ok(files.length > 0, 'no test file was given');
  const log = path.join(mkTmp('formlog-'), 'forms.log');
  const r = spawnNodeTest(files, { ...cleanParentEnv(), WIDEAWAKE_KIT_FORMAT: 'sha256', WIDEAWAKE_KIT_CHILD: '1', WIDEAWAKE_KIT_FORM_LOG: log });
  const j = judge(r);
  assert.ok(j.ok, `${j.why}; the child's last 40 lines:\n${lastLines(r)}`);
  const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l !== '') : [];
  const sha1 = [...new Set(lines.filter((l) => l.split('\t')[1] === 'sha1'))];
  const missing = forms.filter((f) => !lines.includes(`${f}\tsha256`));
  assert.ok(missing.length === 0 && sha1.length === 0, `no SHA-256 run for: ${missing.join(', ') || 'none'}; forms that ran on a SHA-1 repository: ${sha1.map((l) => l.split('\t')[0]).join(', ') || 'none'}`);
}
