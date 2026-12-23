// The long test files of the upgrade form, run again with the kits making SHA-256 repositories, in a run
// of their own: with them in sha256-run.test.mjs that run came near its limit of an hour. Its helpers
// and both file lists are in sha256-kit.mjs, and their proof rows in sha256-run.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkTmp, sh } from './land-kit.mjs';
import { upgradeTestFiles, upgradeForms, logUpgrade, skipInChild, cleanParentEnv, judge, lastLines, passOnSha256 } from './sha256-kit.mjs';

const IN_CHILD = skipInChild(process.env);
const MAIN_ROW = 'the long upgrade test files pass with the kits making SHA-256 repositories';

test(MAIN_ROW, { skip: IN_CHILD ? 'WIDEAWAKE_KIT_CHILD is set: this is the child run' : false, timeout: 3_660_000 }, () => {
  passOnSha256(upgradeTestFiles(), upgradeForms());
});

test('a landed upgrade is logged with its file and object format, and only where the kit set a log', () => {
  const log = path.join(mkTmp('formlog-'), 'forms.log');
  for (const format of ['sha1', 'sha256']) {
    const dir = mkTmp('logged-');
    sh(dir, 'init', '-q', `--object-format=${format}`);
    logUpgrade(dir);
    assert.equal(fs.existsSync(log), format === 'sha256', `a ${format} repository without a log`);
    sh(dir, 'config', 'wideawake-kit.formlog', log);
    logUpgrade(dir);
  }
  assert.equal(fs.readFileSync(log, 'utf8'), 'upgrade in sha256-upgrade-run.test.mjs\tsha1\nupgrade in sha256-upgrade-run.test.mjs\tsha256\n');
});

test('with WIDEAWAKE_KIT_CHILD set, this file skips its run and starts nothing', { skip: IN_CHILD ? 'this is the child run' : false }, () => {
  const log = path.join(mkTmp('guard-'), 'forms.log');
  const r = spawnSync(process.execPath, ['--test', `--test-name-pattern=${MAIN_ROW}`, fileURLToPath(import.meta.url)], {
    encoding: 'utf8',
    env: { ...cleanParentEnv(), WIDEAWAKE_KIT_FORMAT: 'sha256', WIDEAWAKE_KIT_CHILD: '1', WIDEAWAKE_KIT_FORM_LOG: log },
    timeout: 120_000,
  });
  assert.deepEqual(judge(r), { ok: true, why: '' }, lastLines(r));
  assert.match(r.stdout, /skipped 1\b/, lastLines(r));
  assert.equal(fs.existsSync(log) && fs.readFileSync(log, 'utf8') !== '', false, 'the guarded run still started a child that logged a form');
});
