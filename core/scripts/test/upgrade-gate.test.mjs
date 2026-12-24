// The one change the landing gate does not count as a change to the project check's folder: a
// hand-over script that a move or a settle writes as the version holds it. Anything else in that
// folder, and every other form of landing, still runs main's own copy of the check too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { treeWith, writeBlob } from '../lib/land-git.mjs';
import * as landing from '../lib/landing.mjs';
import { HANDOVER } from '../lib/move.mjs';
import { statusJsonText, renderStatusMd, buildStatus } from '../lib/report.mjs';
import { fsTree } from '../lib/tree.mjs';
import {
  LAND_CLI, mkTmp, sh, write, head, show, lockDir, makeRepo, pieceRepo, branch, landYaml, stream, topPage, row, turn, brief,
  DOC, BRIEF, AGREED, RULINGS, PRINCIPAL_ANSWER,
} from './land-kit.mjs';
import { tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { PROJECT_CHECK, holdScripts, quickCommands as allQuick, shipped } from './handover-kit.mjs';
import { logUpgrade } from './sha256-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';
import { askMove } from './move-kit.mjs';

const LIMIT = { timeout: 600_000 };
const PAGE = '# Rules\n\nPlain text of the project.\n';
const OLD_HASH = `sha256:${'a'.repeat(64)}`;
const NOTE = '# a tea stand note\n';
const SCRIPT_PATHS = HANDOVER.map((n) => `scripts/${n}`);
const ALL_PATHS = ['CLAUDE.md', 'wideawake.yaml', ...SCRIPT_PATHS].sort();

const inVersion = (dir, ...rel) => path.join(dir, 'core', 'scripts', ...rel);
// The kit's short commands for the trial, but land.mjs, which these rows run, is left as it is, and
// each of the version's three scripts gets one comment line.
const noted = (dir) => {
  const land = inVersion(dir, 'land.mjs');
  const real = fs.readFileSync(land);
  allQuick(dir);
  fs.writeFileSync(land, real);
  for (const n of HANDOVER) fs.appendFileSync(inVersion(dir, 'handover', n), NOTE);
};
const notedText = (name) => `${shipped(name)}${NOTE}`;

const yamlOn = (version, hash, check, o = {}) => landYaml({ check, ...o })
  .replace(/^wideawake: .*$/m, `wideawake: ${version}`)
  .replace(/^core_hash: .*$/m, `core_hash: ${hash}`);
const pageFor = (yaml) => placeRuleBlock(PAGE, readProject(yaml).value).value;
const wordsFor = (name) => `Principal-words: ${name}#T1: "ship it" (2026-11-22)`;
const namingTurn = (paths, answer = PRINCIPAL_ANSWER) => turn(1, { needs: 'Marlo', answer, protectedPaths: paths });

// A check that appends one line to a file outside the project each time it runs.
function counter() {
  const file = path.join(mkTmp('ran-'), 'check');
  const runs = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length : 0);
  return { line: `echo ran >> '${file}'`, runs };
}
// Finds the project from its own path, so main's copy of it, outside the project, fails.
const fromOwnPath = (line) => `cd "$(dirname "$0")/.." || exit 1\ntest -f wideawake.yaml || exit 1\n${line}`;

// The version installed in a stand-in home, and where its own land.mjs is run from.
function installed(edit) {
  const home = tmpHome();
  const tmp = fs.realpathSync(mkTmp('tmp-'));
  const copy = versionCopy(home, '0.1.1', { edit });
  const msg = path.join(mkTmp('msg-'), 'message.txt');
  return { home, tmp, copy, msg, env: { ...cleanEnvCarryingNothing(), HOME: home, TMPDIR: tmp, ...DEV_TOOLS } };
}
const run = (s, args) => spawnSync(process.execPath, [inVersion(s.copy.dir, 'land.mjs'), ...args], { cwd: s.dir, encoding: 'utf8', env: s.env, timeout: 300_000 });
function upgrade(s) {
  const r = run(s, ['upgrade', '0.1.1', '--from', s.upstream, '-F', s.msg]);
  if (r.status === 0) logUpgrade(s.dir);
  return r;
}
function lands(s, r) {
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(fs.existsSync(lockDir(s.dir)), false, 'lock left behind');
}
function assertScripts(s) {
  for (const n of HANDOVER) assert.equal(show(s.dir, 'HEAD', `scripts/${n}`), notedText(n), `scripts/${n} on main`);
}

// A project on `from` with the principal's turn answered and uncommitted, and the version 0.1.1,
// whose three scripts differ from the ones it holds. `from` 0.1.1 is a settle.
function rig({ from = '0.1.0', check, protectedPaths = ALL_PATHS } = {}) {
  const s = installed(noted);
  const yaml = yamlOn(from, from === '0.1.1' ? s.copy.hash : OLD_HASH, PROJECT_CHECK);
  s.upstream = wideawakeRepo([{ version: '0.1.1', hash: s.copy.hash }]);
  s.dir = makeRepo({ turns: [namingTurn(protectedPaths, '')], extra: { 'wideawake.yaml': yaml, 'CLAUDE.md': pageFor(yaml) } });
  holdScripts(s.dir, { check });
  const words = askMove(s.dir, { move: from === '0.1.1' ? 'settle' : 'version', cur: from, to: '0.1.1', hash: s.copy.hash, protectedPaths, name: 'order-form', day: '2026-11-22' });
  fs.writeFileSync(s.msg, `Move to a version\n\n${words}\n`);
  return s;
}

test("a move that changes the three scripts does not count them as a change to the check's folder", LIMIT, () => {
  const c = counter();
  const s = rig({ check: fromOwnPath(c.line) });
  lands(s, upgrade(s));
  assertScripts(s);
  assert.equal(c.runs(), 1);
});

test("a settle that changes the three scripts does not count them as a change to the check's folder", LIMIT, () => {
  const c = counter();
  const s = rig({ from: '0.1.1', check: fromOwnPath(c.line), protectedPaths: SCRIPT_PATHS });
  lands(s, upgrade(s));
  assertScripts(s);
  assert.equal(c.runs(), 1);
});

test("an ordinary landing that writes the version's own three scripts still runs main's copy of the check", LIMIT, () => {
  const c = counter();
  const s = installed(noted);
  const yaml = yamlOn('0.1.1', s.copy.hash, PROJECT_CHECK);
  s.dir = makeRepo({
    rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })],
    turns: [namingTurn(SCRIPT_PATHS)],
    extra: { [DOC]: '# Design\n', 'wideawake.yaml': yaml, 'CLAUDE.md': pageFor(yaml) },
  });
  holdScripts(s.dir, { check: c.line });
  branch(s.dir, 'piece/order-form', [{ files: Object.fromEntries(HANDOVER.map((n) => [`scripts/${n}`, notedText(n)])), msg: 'the scripts of 0.1.1' }, RULINGS]);
  lands(s, run(s, ['piece', 'order-form', '-m', `Land order form\n\n${wordsFor('order-form')}`]));
  assertScripts(s);
  assert.equal(c.runs(), 2, "main's copy, then the branch's");
});

// The records lie under scripts/, the check's own folder, so the principal's answer is a change in it
// that no version wrote.
test("a move with another changed file in the check's folder runs main's copy of the check", LIMIT, () => {
  const c = counter();
  const s = installed((dir) => {
    noted(dir);
    const status = inVersion(dir, 'status.mjs');
    fs.writeFileSync(status, fs.readFileSync(status, 'utf8').replaceAll('docs/product/', 'scripts/'));
  });
  const yaml = yamlOn('0.1.0', OLD_HASH, PROJECT_CHECK, { extra: 'records:\n  root: scripts\n  top_page: platform.md\n' })
    .replace('records:\n  top_page: platform.md\n', '');
  const answered = 'scripts/briefs/order-form.md';
  // the check's folder is protected, so the turn names the records in it too
  const paths = [...ALL_PATHS, answered];
  s.upstream = wideawakeRepo([{ version: '0.1.1', hash: s.copy.hash }]);
  s.dir = makeRepo();
  fs.rmSync(path.join(s.dir, 'docs/product'), { recursive: true });
  write(s.dir, {
    'wideawake.yaml': yaml,
    'CLAUDE.md': pageFor(yaml),
    'scripts/platform.md': topPage().replaceAll('docs/product/', 'scripts/'),
    'scripts/streams/tea-stand.md': stream(),
    [answered]: brief({ turns: [namingTurn(paths, '')] }),
  });
  const tree = fsTree(s.dir);
  write(s.dir, { 'scripts/status.json': statusJsonText(tree), 'scripts/status.md': renderStatusMd(buildStatus(tree)) });
  holdScripts(s.dir, { check: c.line });
  const words = askMove(s.dir, { cur: '0.1.0', to: '0.1.1', hash: s.copy.hash, protectedPaths: ALL_PATHS, name: 'order-form', day: '2026-11-22' });
  fs.writeFileSync(s.msg, `Move to a version\n\n${words}\n`);
  lands(s, upgrade(s));
  assertScripts(s);
  assert.equal(c.runs(), 2, "main's copy, then the landing tree's");
});

test('a move whose turn leaves a changed script out is refused as not asking this move', LIMIT, () => {
  const s = rig({ check: 'exit 0', protectedPaths: ALL_PATHS.filter((p) => p !== 'scripts/check') });
  const was = head(s.dir);
  const r = upgrade(s);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /^land: refused: the brief order-form does not ask this move; plan-upgrade prints it$/m);
  assert.equal(head(s.dir), was);
});

// ---- the helper, one path at a time ----

test('only a runnable plain file with the bytes of a runnable script of the version is left out', () => {
  const dir = makeRepo();
  const bytes = Buffer.from('#!/bin/sh\nexit 0\n');
  const files = (mode = '100755') => new Map([['core/scripts/handover/land', { mode, bytes }]]);
  const oid = writeBlob(dir, bytes);
  const other = writeBlob(dir, Buffer.from('#!/bin/sh\nexit 1\n'));
  const tree = (p, entry) => treeWith(dir, sh(dir, 'rev-parse', 'HEAD^{tree}').trim(), new Map([[p, entry]]));
  const good = tree('scripts/land', { oid, mode: '100755' });
  const left = (treeId, { p = 'scripts/land', check = PROJECT_CHECK, given = files() } = {}) => landing.writtenByVersion(dir, treeId, check, p, given);

  assert.equal(left(good), true);
  assert.equal(left(tree('scripts/land', { oid: other, mode: '100755' })), false, 'one byte off');
  assert.equal(left(tree('scripts/land', { oid, mode: '100644' })), false, 'not runnable');
  assert.equal(left(tree('scripts/land', { oid, mode: '120000' })), false, 'a symbolic link with the right text');
  assert.equal(left(sh(dir, 'rev-parse', 'HEAD^{tree}').trim()), false, 'a missing file');
  assert.equal(left(tree('scripts/Land', { oid, mode: '100755' }), { p: 'scripts/Land' }), false, 'another case');
  assert.equal(left(tree('tools/land', { oid, mode: '100755' }), { p: 'tools/land' }), false, 'another folder');
  // the exception is the three scripts alone, whatever a file of the same folder holds
  for (const p of ['scripts/status.json', 'scripts/briefs/order-form.md']) {
    assert.equal(left(tree(p, { oid, mode: '100755' }), { p }), false, p);
  }
  assert.equal(left(good, { given: files('100644') }), false, "the version's file is not runnable");
  assert.equal(left(good, { given: new Map() }), false, 'the version holds no such file');
  assert.equal(left(good, { check: 'scripts/land' }), false, 'the check itself');
  assert.equal(left(good, { check: 'scripts/Land' }), false, 'the check, by another spelling');
  assert.equal(left(good, { given: null }), false, 'no files given');
});

// ---- a signal while main's copy of the check runs ----

test("a signal while main's copy of the check runs leaves no copy behind", LIMIT, async (t) => {
  const marker = path.join(mkTmp('saw-'), 'check.pid');
  const tmp = fs.realpathSync(mkTmp('tmp-'));
  // a file of the check's folder, which only an ordinary landing changes here
  const dir = pieceRepo({
    files: { 'scripts/helper.txt': 'a helper\n' },
    turns: [namingTurn(['scripts/helper.txt'])],
    repo: { check: `echo $$ > '${marker}'\nexec /bin/sleep 120` },
  });
  const copies = () => fs.readdirSync(tmp).filter((n) => n.startsWith('land-main-check-'));
  const was = head(dir);
  const child = spawn(process.execPath, [LAND_CLI, '2026-12-01', 'piece', 'order-form', '-m', `Land order form\n\n${wordsFor('order-form')}`],{ cwd: dir, env: { ...cleanEnvCarryingNothing(), TMPDIR: tmp }, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  child.stdout.on('data', (d) => (said += d));
  child.stderr.on('data', (d) => (said += d));
  const ended = new Promise((resolve) => child.on('close', (code, signal) => resolve(code ?? signal)));
  let pid = null;
  // what this row started is stopped here if the landing did not stop it
  t.after(() => {
    child.kill('SIGKILL');
    if (pid !== null) spawnSync('/bin/kill', ['-9', String(pid)]);
    spawnSync('/bin/chmod', ['-R', 'u+w', tmp]);
  });
  const written = () => fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() !== '';
  while (!written() && child.exitCode === null) await sleep(100);
  assert.ok(written(), `the landing ended before the check ran: ${said}`);
  pid = Number(fs.readFileSync(marker, 'utf8'));
  assert.equal(copies().length, 1, "main's copy is there while it runs");
  child.kill('SIGTERM');
  assert.equal(await ended, 143, said);
  pid = null;
  assert.deepEqual(copies(), [], "main's copy of the check is removed");
  assert.equal(head(dir), was);
  assert.equal(fs.existsSync(lockDir(dir)), false);
});
