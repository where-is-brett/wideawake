// Every test file that builds its repositories through the kits, run again with the kits making
// SHA-256 repositories. The kits read WIDEAWAKE_KIT_FORMAT; the landing entry writes one line per
// run into the file named by WIDEAWAKE_KIT_FORM_LOG, so a form that never ran on SHA-256 is named.
// This file never runs itself: it skips its runs when the parent's marker WIDEAWAKE_KIT_CHILD is 1, and the
// file list leaves it out by name (sha256-kit.mjs). The long files of the upgrade form have a run of
// their own, sha256-upgrade-run.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkTmp, land, makeRepo } from './land-kit.mjs';
import { EXCLUDED, kitTestFiles, upgradeTestFiles, skipInChild, cleanParentEnv, spawnNodeTest, judge, lastLines, passOnSha256 } from './sha256-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SELF = path.basename(fileURLToPath(import.meta.url));
const FORMS = ['prd', 'design', 'piece', 'pages', 'outside', 'install', 'upgrade'];
const IN_CHILD = skipInChild(process.env);
const MAIN_ROW = 'every kit test file but the long upgrade ones passes with the kits making SHA-256 repositories, and every form ran on SHA-256';

test(MAIN_ROW, { skip: IN_CHILD ? 'WIDEAWAKE_KIT_CHILD is set: this is the child run' : false, timeout: 3_660_000 }, () => {
  passOnSha256(kitTestFiles(), FORMS);
});

// ---- the status check and its proof ----

test('judge fails a run that was killed, one that exited non-zero, and one that did not start, and says which', () => {
  assert.equal(judge({ status: 0, signal: null }).ok, true);
  const killed = judge({ status: null, signal: 'SIGKILL' });
  assert.equal(killed.ok, false);
  assert.match(killed.why, /signal SIGKILL/);
  const odd = judge({ status: 0, signal: 'SIGTERM' });
  assert.equal(odd.ok, false);
  assert.match(odd.why, /signal SIGTERM/);
  const failed = judge({ status: 1, signal: null });
  assert.equal(failed.ok, false);
  assert.match(failed.why, /status 1/);
  assert.equal(judge({ status: null, signal: null, error: new Error('ETIMEDOUT') }).ok, false);
});

test('the spawn helper reports failure for a throwaway test file that kills itself with SIGKILL', () => {
  const dir = mkTmp('killer-');
  const file = path.join(dir, 'killer.test.mjs');
  fs.writeFileSync(file, "process.kill(process.pid, 'SIGKILL');\n");
  const r = spawnNodeTest([file], cleanParentEnv(), 60_000);
  assert.equal(judge(r).ok, false, `the helper passed a run whose test file killed itself: status ${r.status}, signal ${r.signal}`);
});

test('the spawn helper reports success for a throwaway test file that passes', () => {
  const dir = mkTmp('passer-');
  const file = path.join(dir, 'passer.test.mjs');
  fs.writeFileSync(file, "import { test } from 'node:test';\ntest('ok', () => {});\n");
  const r = spawnNodeTest([file], cleanParentEnv(), 60_000);
  assert.deepEqual(judge(r), { ok: true, why: '' }, lastLines(r));
});

// ---- the two guards against the child running itself ----

test('the file list names the kit test files and leaves out the two SHA-256 runs, sha256.test.mjs and the upgrade-trial files', () => {
  const names = kitTestFiles().map((f) => path.basename(f));
  assert.ok(names.length > 0);
  for (const out of EXCLUDED) assert.ok(!names.includes(out), `${out} is in the list`);
  // the excluded files do import a kit, so the exclusion is by name and is what keeps them out
  for (const out of EXCLUDED) assert.match(fs.readFileSync(path.join(here, out), 'utf8'), /from '\.\/land-kit\.mjs'/);
  assert.ok(names.includes('land.test.mjs'));
});

test('every other test file that names a kit is in exactly one of the two lists', () => {
  const out = [
    'sha256-run.test.mjs', 'sha256-upgrade-run.test.mjs', 'sha256.test.mjs',
    'upgrade-trial.test.mjs', 'upgrade-trial-repos.test.mjs', 'upgrade-trial-runs.test.mjs',
  ];
  const naming = fs.readdirSync(here).filter((n) => {
    if (!n.endsWith('.test.mjs')) return false;
    const text = fs.readFileSync(path.join(here, n), 'utf8');
    return text.includes('land-kit.mjs') || text.includes('./install-kit.mjs');
  });
  for (const n of out) assert.ok(naming.includes(n), `${n} names no kit`);
  const [others, upgrades] = [kitTestFiles(), upgradeTestFiles()].map((l) => l.map((f) => path.basename(f)));
  assert.ok(upgrades.length > 0);
  // a name in both lists, or twice in one, makes the joined list longer than the files
  assert.deepEqual([...others, ...upgrades].sort(), naming.filter((n) => !out.includes(n)).sort());
});

test('skipInChild is false for a format set in the shell, however it is set, and true only for the child marker', () => {
  assert.equal(skipInChild({ WIDEAWAKE_KIT_FORMAT: 'sha1' }), false);
  assert.equal(skipInChild({ WIDEAWAKE_KIT_FORMAT: 'sha256' }), false);
  assert.equal(skipInChild({}), false);
  assert.equal(skipInChild({ WIDEAWAKE_KIT_CHILD: '1' }), true);
  assert.equal(skipInChild({ WIDEAWAKE_KIT_CHILD: '0' }), false);
});

test('the file list holds scope.test.mjs, which loads both kits with a dynamic import', () => {
  const names = kitTestFiles().map((f) => path.basename(f));
  assert.ok(names.includes('scope.test.mjs'), `scope.test.mjs is not in the list: ${names.join(', ')}`);
});

test('with WIDEAWAKE_KIT_CHILD set, this file skips its run and starts nothing', { skip: IN_CHILD ? 'this is the child run' : false }, () => {
  const log = path.join(mkTmp('guard-'), 'forms.log');
  const r = spawnSync(process.execPath, ['--test', `--test-name-pattern=${MAIN_ROW}`, path.join(here, SELF)], {
    encoding: 'utf8',
    env: { ...cleanParentEnv(), WIDEAWAKE_KIT_FORMAT: 'sha256', WIDEAWAKE_KIT_CHILD: '1', WIDEAWAKE_KIT_FORM_LOG: log },
    timeout: 120_000,
  });
  assert.deepEqual(judge(r), { ok: true, why: '' }, lastLines(r));
  assert.match(r.stdout, /skipped 1\b/, lastLines(r));
  assert.equal(fs.existsSync(log) && fs.readFileSync(log, 'utf8') !== '', false, 'the guarded run still started a child that logged a form');
});

// ---- KIT_FORMAT, read at import ----

const KIT_URL = pathToFileURL(path.join(here, 'land-kit.mjs')).href;
function importKit(value) {
  const dir = mkTmp('kitfmt-');
  const file = path.join(dir, 'probe.mjs');
  fs.writeFileSync(file, `import { KIT_FORMAT } from ${JSON.stringify(KIT_URL)};\nconsole.log(KIT_FORMAT);\n`);
  const env = cleanParentEnv();
  if (value !== undefined) env.WIDEAWAKE_KIT_FORMAT = value;
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8', env, timeout: 60_000 });
  // importing the kit loads node:test, which prints its summary at exit: the value is the first line
  return { ...r, stdout: (r.stdout ?? '').split('\n')[0] };
}

test('KIT_FORMAT is sha1 when the variable is unset and sha256 when it says so', () => {
  const unset = importKit(undefined);
  assert.equal(unset.status, 0, unset.stderr);
  assert.equal(unset.stdout.trim(), 'sha1');
  const set = importKit('sha256');
  assert.equal(set.status, 0, set.stderr);
  assert.equal(set.stdout.trim(), 'sha256');
  assert.equal(importKit('sha1').stdout.trim(), 'sha1');
});

test('any other value of WIDEAWAKE_KIT_FORMAT throws at import with the one message', () => {
  for (const bad of ['sha512', 'SHA256', 'sha-256', '256']) {
    const r = importKit(bad);
    assert.notEqual(r.status, 0, `${bad} was accepted`);
    assert.match(r.stderr, /WIDEAWAKE_KIT_FORMAT must be sha1 or sha256/, bad);
  }
});

// ---- the form log ----

function loggedLanding(format) {
  const log = path.join(mkTmp('formlog-row-'), 'forms.log');
  process.env.WIDEAWAKE_KIT_FORM_LOG = log;
  let dir;
  try {
    dir = makeRepo({ format });
  } finally {
    delete process.env.WIDEAWAKE_KIT_FORM_LOG;
  }
  land(dir, ['pages', 'Settings']);
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : null;
}

test('one pages landing on a SHA-256 repository logs one line: the form, a tab, sha256, a newline', () => {
  assert.equal(loggedLanding('sha256'), 'pages\tsha256\n');
});

test('one pages landing on a SHA-1 repository logs pages, a tab, sha1', () => {
  assert.equal(loggedLanding('sha1'), 'pages\tsha1\n');
});

test('with no form log set, a landing writes no log and the repository carries no formlog key', () => {
  const dir = makeRepo({ format: 'sha1' });
  land(dir, ['pages', 'Settings']);
  const r = spawnSync('git', ['config', '--get', 'wideawake-kit.formlog'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 1);
});
