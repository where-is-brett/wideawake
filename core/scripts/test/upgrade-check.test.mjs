// check says, in one information line, when the hand-over scripts on main are not those of the version
// main pins. An installed copy runs its own check.mjs against a project pinned to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { versionDir } from '../lib/version.mjs';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { mkTmp, sh, write, makeRepo } from './land-kit.mjs';
import { kitGit, tmpHome, versionCopy } from './install-kit.mjs';
import { PROJECT_CHECK, holdScripts } from './handover-kit.mjs';
import { OLD_HASH, pageFor, yamlOn } from './upgrade-carry-kit.mjs';
import { frozenProject, ran, runScript, today } from './frozen-kit.mjs';
import { LIMIT, HANDOVER, answered, nextVersion, upgrade, assertMoved } from './upgrade-frozen-kit.mjs';
import { briefPath } from './move-kit.mjs';
import { moveBrief } from '../lib/move-brief.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const VERSION = '0.1.1';
const PASSED = 'check: passed\n';
const SHORT = { timeout: 600_000 };
const planOf = (dir) => path.join(dir, 'core', 'scripts', 'plan-upgrade.mjs');

// One installed copy of this tree for the rows that only read it.
let shared = null;
function installed() {
  if (shared === null) {
    const home = tmpHome();
    shared = { home, copy: versionCopy(home, VERSION) };
  }
  return shared;
}

// A project on main, pinned to `version` and `hash`, that holds the three scripts as handed over.
function project({ version = VERSION, hash, from } = {}) {
  const { copy } = installed();
  let yaml = yamlOn(version, hash ?? copy.hash, PROJECT_CHECK);
  if (from !== undefined) yaml = `${yaml}core_from: ${from}\n`;
  const dir = makeRepo({ extra: { 'wideawake.yaml': yaml, 'CLAUDE.md': pageFor(yaml) } });
  holdScripts(dir);
  return dir;
}

const commitAll = (dir, message) => {
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', message);
};
const otherBytes = (dir, ...names) => {
  for (const n of names) fs.appendFileSync(path.join(dir, 'scripts', n), '# a tea stand note\n');
};

const envFor = (home) => ({
  ...cleanEnvCarryingNothing(), ...(home === null ? {} : { HOME: home }), TMPDIR: fs.realpathSync(mkTmp('tmp-')), ...DEV_TOOLS,
});

function check(dir, { home = installed().home, copy = installed().copy } = {}) {
  const env = envFor(home);
  if (home === null) delete env.HOME;
  return spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'check.mjs')], { cwd: dir, encoding: 'utf8', env, timeout: 300_000 });
}

const what = (names) => (names.length === 1
  ? `scripts/${names[0]} on main is not the file Wideawake ${VERSION} hands over; to take it`
  : `${names.map((n) => `scripts/${n}`).join(', ')} on main are not the files Wideawake ${VERSION} hands over; to take them`);
const lineFor = (names, shownPath = planOf(versionDir(installed().home, VERSION))) => `${what(names)}, run: node ${shownPath} --from <your Wideawake clone>`;
const bareLine = (names) => `${what(names)}, run its plan-upgrade`;

function says(r, expected, code = 0) {
  assert.equal(r.status, code, `${r.stdout}${r.stderr}`);
  assert.equal(r.stdout, expected, r.stderr);
}
const silent = (r) => assert.doesNotMatch(r.stdout, /hands over|plan-upgrade/, `${r.stdout}${r.stderr}`);

test('with all three scripts as handed over, check says nothing about them', SHORT, () => {
  says(check(project()), PASSED);
});

test('one script with other bytes gets the line, and check still passes', SHORT, () => {
  const dir = project();
  otherBytes(dir, 'land');
  commitAll(dir, 'another land');
  says(check(dir), `${lineFor(['land'])}\n${PASSED}`);
});

test('two such scripts are named in code order', SHORT, () => {
  const dir = project();
  otherBytes(dir, 'land', 'check');
  commitAll(dir, 'another land and check');
  says(check(dir), `${lineFor(['check', 'land'])}\n${PASSED}`);
});

test('a script that is not runnable counts', SHORT, () => {
  const dir = project();
  fs.chmodSync(path.join(dir, 'scripts/status'), 0o644);
  commitAll(dir, 'status is not runnable');
  assert.match(sh(dir, 'ls-tree', 'main', 'scripts/status'), /^100644 /);
  says(check(dir), `${lineFor(['status'])}\n${PASSED}`);
});

test('a script that is missing on main counts', SHORT, () => {
  const dir = project();
  fs.rmSync(path.join(dir, 'scripts/land'));
  commitAll(dir, 'no land');
  says(check(dir), `${lineFor(['land'])}\n${PASSED}`);
});

test('the line stands before a problem and is not counted', SHORT, () => {
  const dir = project();
  otherBytes(dir, 'land');
  commitAll(dir, 'another land');
  fs.rmSync(path.join(dir, PROJECT_CHECK));
  commitAll(dir, 'no project check');
  says(check(dir), `${lineFor(['land'])}\nthe check ${PROJECT_CHECK} is missing\ncheck: 1 problem(s)\n`, 1);
});

test('only main is read, whatever branch is checked out', SHORT, () => {
  const branchDiffers = project();
  sh(branchDiffers, 'checkout', '-q', '-b', 'piece/order-form');
  otherBytes(branchDiffers, 'land');
  commitAll(branchDiffers, 'another land');
  silent(check(branchDiffers));

  const mainDiffers = project();
  sh(mainDiffers, 'checkout', '-q', '-b', 'piece/order-form');
  sh(mainDiffers, 'checkout', '-q', 'main');
  otherBytes(mainDiffers, 'land');
  commitAll(mainDiffers, 'another land');
  sh(mainDiffers, 'checkout', '-q', 'piece/order-form');
  const r = check(mainDiffers);
  assert.ok(r.stdout.split('\n').includes(lineFor(['land'])), `${r.stdout}${r.stderr}`);
});

test('a copy that is not the pinned one, by version or by hash, says nothing', SHORT, () => {
  for (const pin of [{ version: '0.1.2' }, { hash: OLD_HASH }]) {
    const dir = project(pin);
    otherBytes(dir, 'land');
    commitAll(dir, 'another land');
    const r = check(dir);
    assert.ok(r.status === 0 || r.status === 1, `${r.stdout}${r.stderr}`);
    silent(r);
  }
});

test('a main whose project file does not read gets no line', SHORT, () => {
  const dir = project();
  otherBytes(dir, 'land');
  fs.appendFileSync(path.join(dir, 'wideawake.yaml'), 'no_such_key: 1\n');
  commitAll(dir, 'a project file that does not read');
  const r = check(dir);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  silent(r);
});

const objects = (dir) => fs.readdirSync(path.join(dir, '.git', 'objects'), { recursive: true }).sort();

test('check writes no git object', SHORT, () => {
  const dir = project();
  otherBytes(dir, ...HANDOVER);
  commitAll(dir, 'other scripts');
  const before = objects(dir);
  says(check(dir), `${lineFor(['check', 'land', 'status'])}\n${PASSED}`);
  assert.deepEqual(objects(dir), before);
});

test('a path that a shell would split is quoted', SHORT, () => {
  const home = path.join(mkTmp('home-'), 'tea stand');
  fs.mkdirSync(home);
  const copy = versionCopy(home, VERSION);
  const dir = project({ hash: copy.hash });
  otherBytes(dir, 'land');
  commitAll(dir, 'another land');
  says(check(dir, { home, copy }), `${lineFor(['land'], `'${planOf(versionDir(home, VERSION))}'`)}\n${PASSED}`);
});

test('with no HOME the line names no path', SHORT, () => {
  const dir = project();
  otherBytes(dir, 'land');
  commitAll(dir, 'another land');
  const r = check(dir, { home: null });
  assert.ok(r.stdout.split('\n').includes(bareLine(['land'])), `${r.stdout}${r.stderr}`);
});

// A project in the system form, checked by the shared copy run with a made-up system folder.
function inSystemForm(root) {
  const { home, copy } = installed();
  const dir = project({ from: 'system' });
  otherBytes(dir, 'land');
  commitAll(dir, 'another land');
  const child = path.join(mkTmp('system-'), 'check.mjs');
  const url = pathToFileURL(path.join(copy.dir, 'core', 'scripts', 'check.mjs')).href;
  fs.writeFileSync(child, `import { checkProject } from ${JSON.stringify(url)};\nprocess.exitCode = await checkProject([], { system: { root: process.argv[2] } });\n`);
  return spawnSync(process.execPath, [child, root], { cwd: dir, encoding: 'utf8', env: envFor(home), timeout: 300_000 });
}

test('in the system form the line names the system folder, where it has a record', SHORT, () => {
  const root = fs.realpathSync(mkTmp('sys-'));
  const without = inSystemForm(root);
  assert.ok(without.stdout.split('\n').includes(bareLine(['land'])), `${without.stdout}${without.stderr}`);

  write(root, { [`records/${VERSION}`]: 'a record\n' });
  const held = inSystemForm(root);
  assert.ok(held.stdout.split('\n').includes(lineFor(['land'], planOf(path.join(root, VERSION)))), `${held.stdout}${held.stderr}`);
});

// The second question, for the settle: the three scripts.
const SETTLE_BRIEF = briefPath('tea-stand-settle');
const settleBrief = ({ day, ...rest }) => moveBrief({
  move: 'settle', cur: VERSION, protectedPaths: HANDOVER.map((name) => `scripts/${name}`),
  name: 'tea-stand-settle', principal: 'Marlo', asked: day, updated: day, ...rest,
});

test('from 0.1.0, check says it between the move and the settle, and not after', LIMIT, () => {
  const p = frozenProject();
  const { copy, entries } = nextVersion(p, p.home);
  const message = answered(p);
  const from = p.clone(entries);
  upgrade(p, from, message);
  assertMoved(p, copy.hash);

  const between = ran(runScript(p, 'check', []), 'check between the two landings');
  const named = planOf(versionDir(p.home, VERSION));
  assert.ok(between.stdout.split('\n').includes(lineFor(['check', 'land', 'status'], named)), `${between.stdout}${between.stderr}`);
  // the hand-over ran a copy that is gone by now; the file the line names is not in it
  assert.ok(fs.statSync(named).isFile());

  const day = today();
  write(p.repo, { [SETTLE_BRIEF]: settleBrief({ day, hash: copy.hash }) });
  ran(runScript(p, 'land', ['pages', '-m', 'Ask about the files of the version']), 'land pages, on 0.1.1');
  write(p.repo, { [SETTLE_BRIEF]: settleBrief({ day, hash: copy.hash, answer: `Marlo, "yes", ${day}`, state: 'closed' }) });
  fs.writeFileSync(message, `Take the files of ${VERSION}\n\nPrincipal-words: tea-stand-settle#T1: "yes" (${day})\n`);
  upgrade(p, from, message);
  for (const name of HANDOVER) {
    assert.equal(kitGit(p.repo, 'show', `main:scripts/${name}`), fs.readFileSync(path.join(copy.dir, 'core', 'scripts', 'handover', name), 'utf8'), `scripts/${name} is ${VERSION}'s`);
  }
  silent(ran(runScript(p, 'check', []), 'check after the settle'));
});
