// check: the hand-over's `check` entry. The record checks, the version lines against main's, the rule
// block as this version generates it, then main's own check run on the checkout. Every repository is
// a temp folder; the command runs in-process with its cwd the repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run } from '../check.mjs';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { RULE_PAGE } from '../lib/rule-block.mjs';
import { NO_CHECK_LINE } from '../lib/landing.mjs';
import { linkReason } from '../lib/project-check.mjs';
import { branch, landYaml, makeRepo, mkTmp, row, sh, write, PRD, stream } from './land-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = (body) => `#!/bin/sh\n${body}\n`;

// Runs check in-process, catching what it writes to stdout and stderr.
async function call(argv, opts) {
  const out = [];
  const err = [];
  const o = process.stdout.write;
  const e = process.stderr.write;
  // The test runner's own events reach stdout as bytes while this runs; only the command's text is kept.
  process.stdout.write = (s, ...rest) => (typeof s === 'string' ? (out.push(s), true) : o.call(process.stdout, s, ...rest));
  process.stderr.write = (s, ...rest) => (typeof s === 'string' ? (err.push(s), true) : e.call(process.stderr, s, ...rest));
  let code;
  try {
    code = await run(argv, opts);
  } finally {
    process.stdout.write = o;
    process.stderr.write = e;
  }
  return { code, out: out.join(''), err: err.join('') };
}

const lines = (s) => s.split('\n').filter((l) => l !== '');
const blockPage = (yaml) => placeRuleBlock('intro\n', readProject(landYaml(yaml)).value).value;

// A sound project on main whose check is scripts/project-check (an executable file) running `body`;
// check: null sets none.
function repo({ body = 'printf "ran\\n"', yaml = { check: 'scripts/project-check' }, extra = {}, ...rest } = {}) {
  const dir = makeRepo({ ...rest, yaml, extra: { [RULE_PAGE]: blockPage(yaml), 'scripts/project-check': SCRIPT(body), ...extra } });
  fs.chmodSync(path.join(dir, 'scripts/project-check'), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '--amend', '--no-edit');
  return dir;
}

test('check passes a sound project and runs its check', async () => {
  // The check's own streams go to the process's stderr, as the landing's do, so the proof it ran
  // is a file it writes in the checkout.
  const dir = repo({ body: 'printf "ran\\n"\nprintf ran > ran.marker' });
  const r = await call([], { cwd: dir });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(fs.readFileSync(path.join(dir, 'ran.marker'), 'utf8'), 'ran');
  assert.equal(lines(r.out).at(-1), 'check: passed');
});

test('with no check set, check never says passed', async () => {
  const dir = repo({ yaml: { check: null } });
  const r = await call([], { cwd: dir });
  assert.equal(r.code, 0, r.out + r.err);
  const ls = lines(r.out);
  assert.deepEqual(ls.slice(-2), ['check: the records and the rule block pass', NO_CHECK_LINE]);
  assert.ok(!ls.includes('check: passed'), r.out);
});

test('check fails a stale block, a broken record, and changed version lines', async () => {
  // a word inside the block
  const a = repo();
  const page = fs.readFileSync(path.join(a, RULE_PAGE), 'utf8');
  write(a, { [RULE_PAGE]: page.replace(/(<!-- wideawake: begin generated block, do not edit -->\n)/, '$1extra ') });
  const ra = await call([], { cwd: a });
  assert.equal(ra.code, 1, ra.out + ra.err);
  assert.ok(lines(ra.out).some((l) => /^CLAUDE\.md: the Wideawake block is not what Wideawake \S+ generates$/.test(l)), ra.out);
  assert.equal(lines(ra.out).at(-1), 'check: 1 problem(s)');

  // a stream row with a status that is not one (off main, where the status files are not compared)
  const b = repo();
  sh(b, 'checkout', '-q', '-b', 'piece/order-form');
  write(b, { [PRD]: stream({ rows: [row('order-form', { status: 'nope' })] }) });
  const rb = await call([], { cwd: b });
  assert.equal(rb.code, 1, rb.out + rb.err);
  assert.ok(lines(rb.out).some((l) => l.includes('nope')), rb.out);
  assert.equal(lines(rb.out).at(-1), 'check: 1 problem(s)');

  // core_hash changed in the checkout
  const c = repo();
  const yaml = fs.readFileSync(path.join(c, 'wideawake.yaml'), 'utf8');
  write(c, { 'wideawake.yaml': yaml.replace(/^core_hash: sha256:([0-9a-f])/m, (m, d) => `core_hash: sha256:${d === '0' ? '1' : '0'}`) });
  const rc = await call([], { cwd: c });
  assert.equal(rc.code, 1, rc.out + rc.err);
  assert.ok(lines(rc.out).includes('wideawake.yaml: the version lines differ from main\'s; they change only by land upgrade'), rc.out);
  assert.equal(lines(rc.out).at(-1), 'check: 1 problem(s)');
});

test("check runs main's check, not the branch's", async () => {
  const dir = repo({ body: 'exit 1' });
  const yaml = { check: 'scripts/ok' };
  branch(dir, 'piece/x', [{ files: { 'wideawake.yaml': landYaml(yaml), 'scripts/ok': SCRIPT('exit 0'), [RULE_PAGE]: blockPage(yaml) }, msg: 'own check' }]);
  sh(dir, 'checkout', '-q', 'piece/x');
  fs.chmodSync(path.join(dir, 'scripts/ok'), 0o755);
  const r = await call([], { cwd: dir });
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(lines(r.out).includes('the check scripts/project-check failed (exit 1)'), r.out);
});

test('the check file must be a plain executable file', async () => {
  const p = 'scripts/project-check';
  // a link
  const a = repo();
  fs.rmSync(path.join(a, p));
  fs.writeFileSync(path.join(a, 'scripts/other'), SCRIPT('exit 0'), { mode: 0o755 });
  fs.symlinkSync('other', path.join(a, p));
  const ra = await call([], { cwd: a });
  assert.equal(ra.code, 1, ra.out + ra.err);
  assert.ok(lines(ra.out).includes(`the check ${p} is a link, and check runs no check through a link`), ra.out);

  // not executable
  const b = repo();
  fs.chmodSync(path.join(b, p), 0o644);
  const rb = await call([], { cwd: b });
  assert.equal(rb.code, 1, rb.out + rb.err);
  assert.ok(lines(rb.out).includes(`the check ${p} is not executable`), rb.out);

  // missing
  const c = repo();
  fs.rmSync(path.join(c, p));
  const rc = await call([], { cwd: c });
  assert.equal(rc.code, 1, rc.out + rc.err);
  assert.ok(lines(rc.out).includes(`the check ${p} is missing`), rc.out);
});

test('a check that leaves a background process running finishes promptly', async () => {
  const dir = repo({ body: 'sleep 30 &\nexit 0' });
  const t0 = Date.now();
  const r = await call([], { cwd: dir });
  assert.ok(Date.now() - t0 < 10_000, 'check waited for the background process');
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(lines(r.out).at(-1), 'check: passed');
});

test('a check with no #! line is refused', async () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'scripts/project-check'), 'exit 0\n', { mode: 0o755 });
  const r = await call([], { cwd: dir });
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(lines(r.out).includes('the check scripts/project-check could not be run: it has no #! line'), r.out);
  assert.equal(lines(r.out).at(-1), 'check: 1 problem(s)');
});

test('a check reached through a linked folder is refused and does not run', async () => {
  const dir = repo();
  const outside = mkTmp('check-outside-');
  const marker = path.join(outside, 'marker');
  fs.writeFileSync(path.join(outside, 'project-check'), SCRIPT(`printf x > "${marker}"`), { mode: 0o755 });
  fs.rmSync(path.join(dir, 'scripts'), { recursive: true });
  fs.symlinkSync(outside, path.join(dir, 'scripts'));
  const r = await call([], { cwd: dir });
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(lines(r.out).includes('the check scripts/project-check: scripts is a link in the checkout, and check runs no check through a link'), r.out);
  assert.equal(fs.existsSync(marker), false, 'the check ran');
  // the reason part is the shared function's, as a landing words it
  const why = linkReason(dir, 'scripts/project-check');
  assert.equal(why, 'scripts is a link in the checkout');
  assert.ok(lines(r.out).some((l) => l.startsWith(`the check scripts/project-check: ${why}, and `)), r.out);
});

test('a stage that throws becomes a problem line, and the run still ends with its count', async () => {
  // a damaged index makes `git ls-files` fail, which throws inside the records and the tree reads
  const dir = repo();
  fs.writeFileSync(path.join(dir, '.git', 'index'), 'not an index');
  const r = await call([], { cwd: dir });
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(lines(r.out).at(-1), /^check: \d+ problem\(s\)$/);
  assert.ok(lines(r.out).length >= 2, r.out);
  assert.ok(lines(r.out).some((l) => l.startsWith('check: the record checks could not be done: ')), r.out);
  assert.equal(r.err, '');
});

test('SIGTERM stops the project check and its whole process group, and check exits as land does', () => signalRow('SIGTERM', 143));
test('SIGHUP stops the project check and its whole process group, and check exits as land does', () => signalRow('SIGHUP', 143));

async function signalRow(signal, expected) {
  const dir = repo({ body: 'echo $$ > pid-file\nsleep 30' });
  const child = spawn(process.execPath, [path.join(here, '..', 'check.mjs')], { cwd: dir, stdio: 'ignore' });
  const exited = new Promise((resolve) => child.on('exit', (code, sig) => resolve({ code, sig, at: Date.now() })));
  const pidFile = path.join(dir, 'pid-file');
  let pgid = null;
  try {
    for (let i = 0; i < 1200 && pgid === null; i++) {
      const t = fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').trim() : '';
      if (/^\d+$/.test(t)) pgid = Number(t);
      else await new Promise((r) => setTimeout(r, 50));
    }
    assert.notEqual(pgid, null, 'the check did not start');
    const sent = Date.now();
    child.kill(signal);
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), 5000);
    });
    const done = await Promise.race([exited, late]);
    clearTimeout(timer);
    assert.notEqual(done, null, 'check did not exit within 5 s');
    assert.ok(done.at - sent < 5000, 'check did not exit promptly');
    assert.equal(done.code, expected, `exit ${done.code} ${done.sig}`);
    let gone = false;
    for (let i = 0; i < 100 && !gone; i++) {
      try {
        process.kill(-pgid, 0);
      } catch (e) {
        gone = e.code === 'ESRCH';
      }
      if (!gone) await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(gone, 'the check\'s process group is still running');
  } finally {
    child.kill('SIGKILL');
    if (pgid !== null) {
      try {
        process.kill(-pgid, 'SIGKILL');
      } catch {}
    }
  }
}

test('check takes no arguments and never exits 3', async () => {
  const r = await call(['x'], { cwd: mkTmp('check-args-') });
  assert.equal(r.code, 2);
  assert.match(r.err, /^usage: check$/m);
  const bare = mkTmp('check-none-');
  assert.throws(() => sh(bare, 'rev-parse', '--show-toplevel'), 'the folder is not in a repository');
  const none = await call([], { cwd: bare });
  assert.equal(none.code, 2, 'not in a repository');
  const src = fs.readFileSync(path.join(here, '..', 'check.mjs'), 'utf8');
  assert.doesNotMatch(src, /exit\(3\)|exitCode = 3|return 3/);
});
