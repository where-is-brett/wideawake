// land upgrade carries the version's three scripts, tries the result before main moves, and settles
// when the version is already pinned. Each row installs this tree as a version in a stand-in home and
// runs that installed copy's own land.mjs on a throwaway project: this checkout's own folder does not
// hash as a version, so it can never settle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CORE_CLI, mkTmp, sh, write, commit, head, show, lockDir, stream, PRD, BRIEF } from './land-kit.mjs';
import { tmpHome, versionCopy } from './install-kit.mjs';
import { PROJECT_CHECK } from './handover-kit.mjs';
import {
  LIMIT, VERSION_PATHS, inVersion, edits, noted, notedText, quickCommands, yamlOn, pageFor, rig, settle, refused, lands,
  assertScripts, oneCommit, statusChecks, signalled, notRunnableStatus, failedCheck,
} from './upgrade-carry-kit.mjs';
const OTHER = `sha256:${'b'.repeat(64)}`;

// ---- the versions ----

const put = (rel, lines) => (dir) => fs.writeFileSync(inVersion(dir, rel), `${lines.join('\n')}\n`);

// ---- running ----

const messageOfHead = (s) => sh(s.dir, 'log', '-1', '--format=%B', 'HEAD');

// ---- the move ----

test('a move carries the three scripts, byte for byte and runnable, in the same commit', LIMIT, () => {
  const s = rig({ edit: noted });
  const before = head(s.dir);
  lands(s);
  oneCommit(s, before);
  assertScripts(s, s.copy);
  assert.equal(show(s.dir, 'HEAD', 'wideawake.yaml'), yamlOn('0.1.1', s.copy.hash, PROJECT_CHECK));
  assert.equal(sh(s.dir, 'status', '--porcelain', '-uall'), '');
  statusChecks(s);
});

test('a move carries the scripts in a linked worktree whose path has a space', LIMIT, () => {
  const flag = path.join(mkTmp('flag-'), 'pass');
  const s = rig({ edit: edits(quickCommands, noted), check: `test -e '${flag}'`, linked: true });
  // the lock of a linked worktree lies in the repository's own folder
  const noLock = () => assert.equal(fs.existsSync(lockDir(s.common)), false, 'lock left behind');
  notRunnableStatus(s);
  refused(s, failedCheck);
  noLock();
  fs.writeFileSync(flag, '');
  const before = head(s.dir);
  lands(s);
  noLock();
  oneCommit(s, before);
  assertScripts(s, s.copy);
  statusChecks(s);
});

test("the lead's own edit of a script is refused", LIMIT, () => {
  const s = rig({ protectedPaths: VERSION_PATHS });
  write(s.dir, { 'scripts/land': notedText('land') });
  refused(s, 'land upgrade writes scripts/land itself');
});

test('a .new file left beside a script is refused, tracked or not', LIMIT, () => {
  const line = 'scripts/.land.new exists in the checkout, and the landing would write over it; delete it and run this again';
  const s = rig({ edit: edits(quickCommands, noted) });
  write(s.dir, { 'scripts/.land.new': 'left\n' });
  refused(s, line);
  sh(s.dir, 'add', 'scripts/.land.new');
  sh(s.dir, 'commit', '-q', '-m', 'a file left behind');
  // on main, deleting it would be an edit the landing refuses
  refused(s, 'scripts/.land.new is tracked on main, and the landing would write over it; take it off main in a landing of its own and run this again');
});

test('a refused trial leaves HEAD, index, files, modes and lock as before', LIMIT, () => {
  const wrong = put('check.mjs', ["process.stderr.write('no tea\\n');", 'process.exitCode = 1;']);
  const s = rig({ edit: edits(quickCommands, noted, wrong) });
  fs.chmodSync(path.join(s.dir, 'scripts/status'), 0o644);
  sh(s.dir, 'commit', '-q', '-m', 'status is not runnable', '--', 'scripts/status');
  refused(s, 'Wideawake 0.1.1 cannot run this project: scripts/check: no tea');
});

test('SIGTERM to a landing in its trial leaves no trial folder, no process and no lock', LIMIT, async (t) => {
  const hang = put('status.mjs', [
    "import fs from 'node:fs';",
    'fs.writeFileSync(`${process.env.HOME}/hang.pid`, String(process.pid));',
    'for (;;) {}',
  ]);
  const s = rig({ edit: edits(quickCommands, noted, hang) });
  await signalled(t, s, path.join(s.home, 'hang.pid'));
});

// ---- the settle ----

test('the same version settles', LIMIT, () => {
  const s = settle();
  // a settle needs the principal's words too
  const message = fs.readFileSync(s.msg, 'utf8');
  fs.writeFileSync(s.msg, 'Move to a version\n');
  refused(s, "land upgrade needs the principal's dated words: a Principal-words trailer in the landing message");
  fs.writeFileSync(s.msg, message);
  const before = head(s.dir);
  const r = lands(s);
  oneCommit(s, before);
  assertScripts(s, s.copy);
  assert.equal(show(s.dir, 'HEAD', 'wideawake.yaml'), s.yaml);
  assert.equal(show(s.dir, 'HEAD', 'CLAUDE.md'), pageFor(s.yaml));
  const line = `Upgrade: settled on 0.1.1 (${s.copy.hash}), from the change log on ${s.upstream}'s main.`;
  assert.ok(messageOfHead(s).includes(line), messageOfHead(s));
  assert.ok(r.stdout.includes(`${line}\n`), r.stdout);
  assert.equal(sh(s.dir, 'status', '--porcelain', '-uall'), '');
});

const SETTLED = 'the project is on 0.1.1 and holds everything it hands over';

test('a settled project is refused', LIMIT, () => {
  const s = settle({ edit: quickCommands });
  refused(s, SETTLED);
  // said before the lead's edits are looked at
  write(s.dir, { 'src/a.txt': 'changed\n' });
  refused(s, SETTLED);
});

test('old status files alone are not a settle', LIMIT, () => {
  const s = settle({ edit: quickCommands });
  const brought = fs.readFileSync(path.join(s.dir, BRIEF), 'utf8');
  sh(s.dir, 'checkout', '-q', '--', BRIEF);
  commit(s.dir, { [PRD]: stream({ state: 'Building more. Updated 2026-11-27.' }) }, 'the report is old');
  write(s.dir, { [BRIEF]: brought });
  refused(s, SETTLED);
});

test('a settle needs three equal hashes: core_hash on main differs', LIMIT, () => {
  const s = settle({ pinned: OTHER });
  refused(s, `wideawake.yaml on main pins 0.1.1 as ${OTHER}, and its change log entry on ${s.upstream}'s main says ${s.copy.hash}`);
});

test("a settle needs three equal hashes: the change log's differs", LIMIT, () => {
  const home = tmpHome();
  const { hash } = versionCopy(home, '0.1.1', { edit: edits(quickCommands, noted) });
  const s = settle({ pinned: hash, logged: OTHER });
  assert.equal(s.copy.hash, hash);
  refused(s, `the installed Wideawake 0.1.1 hashes to ${hash}, and its change log entry on ${s.upstream}'s main says ${OTHER}`);
});

test("a settle needs three equal hashes: the running copy's differs", LIMIT, () => {
  const s = settle();
  const other = versionCopy(tmpHome(), '0.1.1', { edit: edits(quickCommands, noted, (dir) => fs.appendFileSync(inVersion(dir, 'block.mjs'), '\n')) });
  refused(s, `the running Wideawake hashes to ${other.hash}, and the change log entry of 0.1.1 on ${s.upstream}'s main says ${s.copy.hash}`, { copy: other });
});

test("a settle run by this checkout's own land.mjs, which does not hash, is refused", LIMIT, () => {
  // run by this checkout's own command: its folder holds more than a version does
  refused(settle(), /^land: refused: the running Wideawake does not hash: .+$/, { cli: CORE_CLI });
});
