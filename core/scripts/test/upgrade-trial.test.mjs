// The trial: before main moves, the tree about to land is tried in a private temporary repository,
// with the project's real scripts and the new version. Each row runs the real hand-over scripts in a
// stand-in home, and ends with the project untouched and no trial folder left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeBlob } from '../lib/land-git.mjs';
import { BRIEF, mkTmp, sh } from './land-kit.mjs';
import { kitGit } from './install-kit.mjs';
import {
  JSON_FILE, MD_FILE, STATUS_PATHS, CANNOT, swap, version, project, withEdits, script, trial, passed, refused, names,
} from './upgrade-trial-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const link = (root, target) => ({ oid: writeBlob(root, Buffer.from(target)), mode: '120000' });

// ---- the rig ----

// A clone of the project whose main is a commit of `tree`, checked out.
function cloneAt(root, tree) {
  const commit = kitGit(root, 'commit-tree', tree, '-m', 'the tree').trim();
  const dir = mkTmp('clone-');
  kitGit(dir, 'clone', '-q', '--no-checkout', '--shared', root, '.');
  kitGit(dir, 'checkout', '-q', '-B', 'main', commit);
  return dir;
}
const inClone = (v, dir, command, args) => spawnSync(command, args, { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: v.home, TMPDIR: mkTmp('tmp-'), ...DEV_TOOLS }, timeout: 600_000 });
// The version's own status, run in a clone of the tree: what it writes is what the trial must give.
function ownStatus(v, dir) {
  const r = inClone(v, dir, process.execPath, [path.join(v.dir, 'core', 'scripts', 'status.mjs')]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return new Map(STATUS_PATHS.map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
}

// Not a row of the trial: it proves the fixture, run by hand, gives the answers the trial asks for.
test('the rig: the real scripts in a clone of the tree give the answers the trial looks for', () => {
  const v = version();
  const p = project(v, { briefState: 'closed' });
  const dir = cloneAt(p.root, p.tree);
  const run = (name, ...args) => inClone(v, dir, path.join(dir, 'scripts', name), args);
  const status = run('status');
  assert.equal(status.status, 0, `${status.stdout}${status.stderr}`);
  assert.match(fs.readFileSync(path.join(dir, JSON_FILE), 'utf8'), /Building more/);
  assert.notEqual(sh(dir, 'status', '--porcelain'), '', 'the status files on main were not the new ones');
  sh(dir, 'config', 'user.name', 'Marlo Test');
  sh(dir, 'config', 'user.email', 'marlo');
  sh(dir, 'commit', '-q', '-a', '-m', 'the status files');
  const check = run('status', '--check');
  assert.equal(check.status, 0, `${check.stdout}${check.stderr}`);
  const land = run('land', 'pages', '-m', 'trial');
  assert.deepEqual([land.status, `${land.stdout}${land.stderr}`], [1, 'land: refused: nothing to land\n']);
  const usage = run('check', 'start-proof');
  assert.deepEqual([usage.status, usage.stderr], [2, 'usage: check\n']);
});

// ---- the rows ----

test('a sound move gives the status files the new version writes', async () => {
  const v = version();
  const p = project(v);
  const r = passed(p, await trial(v, p));
  assert.notEqual(r.treeId, p.tree);
  assert.match(r.status.get(JSON_FILE), /Building more/);
  assert.deepEqual(r.status, ownStatus(v, cloneAt(p.root, r.treeId)));
});

test('a new report format is the new version’s', async () => {
  const v = version(swap('lib/report.mjs', 'export function renderStatusMd(status) {', "export function renderStatusMd(status) {\n  return `${plainStatusMd(status)}Written by 0.1.1.\\n`;\n}\nfunction plainStatusMd(status) {"));
  const p = project(v);
  const r = passed(p, await trial(v, p));
  assert.ok(r.status.get(MD_FILE).endsWith('Written by 0.1.1.\n'), r.status.get(MD_FILE));
});

test('a version that refuses a record already on main is refused', async () => {
  const added = [
    'export function checkRecords(tree) {',
    "  const closed = tree.list('docs/product/briefs/').filter((p) => /^state: closed$/m.test(tree.read(p)));",
    '  return [...soundRecords(tree), ...closed.map((p) => `${p}: 0.1.1 takes no closed brief`)];',
    '}',
    'function soundRecords(tree) {',
  ].join('\n');
  const v = version(swap('lib/checks.mjs', 'export function checkRecords(tree) {', added));
  const p = project(v, { briefState: 'closed' });
  refused(await trial(v, p), `${CANNOT}status: ${BRIEF}: 0.1.1 takes no closed brief`);
});

test('a version whose land.mjs throws is refused', async () => {
  const from = 'export async function run(argv, { cwd = process.cwd(), today = null, now = null, readAfterHash = undefined, system = SYSTEM } = {}) {';
  const v = version(swap('land.mjs', from, `${from}\n  throw new Error('the kettle is off');`));
  const p = project(v);
  // Node's own first line for an error nothing caught names a file in the private copy, which is gone
  refused(await trial(v, p), `${CANNOT}land: Error: the kettle is off`);
});

test('a version that refuses at the start of every landing is refused', async () => {
  const from = 'export function refuseHooksPath(root, gitHooks) {';
  const v = version(swap('lib/hooks-path.mjs', from, `${from}\n  refuse('0.1.1 takes no hooks folder');`));
  const p = project(v);
  refused(await trial(v, p), `${CANNOT}land: land: refused: 0.1.1 takes no hooks folder`);
});

test('a recorded Node that is gone is refused', async () => {
  const v = version();
  const p = project(v);
  const gone = path.join(mkTmp('gone-'), 'node');
  fs.writeFileSync(path.join(v.home, '.wideawake', 'node'), `${gone}\n`);
  refused(await trial(v, p), `${CANNOT}status: Wideawake: the recorded Node is not an executable plain file: ${gone}`);
});

test('a script with a syntax error is refused, though sh exits 2', async () => {
  const v = version();
  const p = project(v);
  const tree = withEdits(p.root, p.tree, [['scripts/check', script(p.root, 'if then')]]);
  const by = inClone(v, cloneAt(p.root, tree), '/bin/sh', ['scripts/check', 'start-proof']);
  assert.equal(by.status, 2, 'the exit code is the one a usage answer has');
  refused(await trial(v, p, { tree }), names('check', '.*syntax error'));
});

test('a version that hangs is refused at the time limit', async (t) => {
  const from = 'export function run(argv, cwd = process.cwd()) {';
  const hang = "  fs.writeFileSync(`${process.env.HOME}/hang.json`, JSON.stringify({ pid: process.pid, tmp: process.env.TMPDIR, held: fs.readdirSync(process.env.TMPDIR) }));\n  for (;;) {}";
  const v = version(swap('status.mjs', from, `${from}\n${hang}`));
  const p = project(v);
  const seen = path.join(v.home, 'hang.json');
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return e.code !== 'ESRCH';
    }
  };
  // a run that was not stopped is stopped here: it is this row's own
  t.after(() => {
    if (!fs.existsSync(seen)) return;
    const { pid } = JSON.parse(fs.readFileSync(seen, 'utf8'));
    if (alive(pid)) process.kill(pid, 'SIGKILL');
  });
  const r = await trial(v, p, { timeout: 10_000 });
  refused(r, `${CANNOT}status: it did not finish in 10 seconds`);
  const { pid, tmp, held } = JSON.parse(fs.readFileSync(seen, 'utf8'));
  // the hand-over's private copy was inside the trial's folder, and went with it
  assert.ok(tmp.startsWith(`${r.made[0].path}/`), tmp);
  assert.ok(held.some((n) => n.startsWith('wideawake.')), held.join(' '));
  assert.equal(fs.existsSync(tmp), false);
  for (let i = 0; i < 100 && alive(pid); i++) await sleep(20);
  assert.equal(alive(pid), false, 'no process of the group is left');
});

test('with core.autocrlf true the scripts still start', async () => {
  const v = version();
  const p = project(v);
  sh(p.root, 'config', 'core.autocrlf', 'true');
  passed(p, await trial(v, p));
});

test('a git that warns on stderr changes nothing: an unset key is unset, a set one is carried', async () => {
  const v = version();
  const p = project(v);
  // as the system's git does where it may not write its own cache: a line on stderr at every call
  const real = process.env.PATH.split(path.delimiter).map((d) => path.join(d, 'git')).find((f) => fs.existsSync(f));
  const bin = mkTmp('warns-');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho 'a warning of its own' >&2\nexec '${real}' "$@"\n`, { mode: 0o755 });
  // the trial's repository says in $HOME what it was given of the line-ending setting
  const probe = '/usr/bin/git config --local --get core.autocrlf > "$HOME/autocrlf.txt" 2>/dev/null\necho "usage: check" >&2\nexit 2';
  const tree = withEdits(p.root, p.tree, [['scripts/check', script(p.root, probe)]]);
  const given = () => fs.readFileSync(path.join(v.home, 'autocrlf.txt'), 'utf8');
  const was = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${was}`;
  try {
    passed(p, await trial(v, p, { tree }), tree);
    assert.equal(given(), '');
    sh(p.root, 'config', 'core.autocrlf', 'true');
    passed(p, await trial(v, p, { tree }), tree);
    assert.equal(given(), 'true\n');
  } finally {
    process.env.PATH = was;
  }
});

test('a name in decomposed form reads the same in the trial as in the project', { skip: process.platform !== 'darwin' && 'core.precomposeunicode is read on macOS only' }, async () => {
  const v = version();
  const p = project(v);
  sh(p.root, 'config', 'core.precomposeunicode', 'false');
  // an e followed by a combining acute accent
  const name = `docs/cafe${String.fromCharCode(0x301)}.txt`;
  const tree = withEdits(p.root, p.tree, [[name, { oid: writeBlob(p.root, Buffer.from('tea\n')), mode: '100644' }]]);
  passed(p, await trial(v, p, { tree }), tree);
  // a project without the key, one brought over from another system for example, reads as if it were off
  sh(p.root, 'config', '--unset', 'core.precomposeunicode');
  passed(p, await trial(v, p, { tree }), tree);
});

test('a signal that ends git while the repository is made is not laid at the version', async () => {
  const v = version();
  const p = project(v);
  const real = process.env.PATH.split(path.delimiter).map((d) => path.join(d, 'git')).find((f) => fs.existsSync(f));
  const bin = mkTmp('stops-');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a; do [ "$a" = init ] && kill -INT $$; done\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const was = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${was}`;
  try {
    refused(await trial(v, p), 'the trial was stopped');
  } finally {
    process.env.PATH = was;
  }
});

test('a symbolic link in the tree is written as a link and not followed', async () => {
  const from = 'export async function run(argv, { cwd = process.cwd() } = {}) {';
  const probe = "  if (argv.length > 0) fs.writeFileSync(`${process.env.HOME}/link.txt`, fs.lstatSync(path.join(cwd, 'shelf-link')).isSymbolicLink() ? fs.readlinkSync(path.join(cwd, 'shelf-link')) : 'not a link');";
  const v = version(swap('check.mjs', from, `${from}\n${probe}`));
  const p = project(v);
  const outside = mkTmp('outside-');
  const victim = path.join(outside, 'victim');
  const marker = path.join(outside, 'ran');
  fs.writeFileSync(victim, `#!/bin/sh\n: > '${marker}'\n`);
  fs.chmodSync(victim, 0o755);
  const was = fs.readFileSync(victim, 'utf8');
  const plain = withEdits(p.root, p.tree, [['shelf-link', link(p.root, victim)]]);
  passed(p, await trial(v, p, { tree: plain }), plain);
  assert.equal(fs.readFileSync(path.join(v.home, 'link.txt'), 'utf8'), victim);
  // a status file that is a link: the new version's status would write through it
  refused(await trial(v, p, { tree: withEdits(p.root, plain, [[JSON_FILE, link(p.root, victim)]]) }), `${CANNOT}status: ${JSON_FILE} is a link in the tree`);
  // and one that lies behind a link
  const records = sh(p.root, 'ls-tree', '-r', '--name-only', plain, '--', 'docs/product').split('\n').filter(Boolean);
  const behind = withEdits(p.root, plain, [...records.map((f) => [f, null]), ['docs/product', link(p.root, outside)]]);
  refused(await trial(v, p, { tree: behind }), `${CANNOT}status: ${JSON_FILE} is a link in the tree`);
  // a script that is a link: the raw bytes are not written through it, and what it names does not run
  refused(await trial(v, p, { tree: withEdits(p.root, plain, [['scripts/land', link(p.root, victim)]]) }), `${CANNOT}land: it is not a file in the tree`);
  assert.deepEqual(fs.readdirSync(outside), ['victim'], 'nothing was written outside');
  assert.equal(fs.readFileSync(victim, 'utf8'), was);
  assert.equal(fs.existsSync(marker), false);
});

test('a project path with a space, and a linked worktree, work', async () => {
  const v = version();
  const p = project(v, { dir: path.join(mkTmp('tea stand '), 'main checkout') });
  passed(p, await trial(v, p));
  const linked = path.join(mkTmp('tea stand '), 'linked tree');
  sh(p.root, 'worktree', 'add', '-q', '-b', 'piece/order-form', linked);
  passed(p, await trial(v, { ...p, root: linked }));
});

test('the project is untouched and the trial folder is gone', async () => {
  const v = version();
  const p = project(v);
  // work of the user's own: a staged file, an unstaged change and an untracked file
  fs.writeFileSync(path.join(p.root, 'src/a.txt'), 'changed\n');
  fs.writeFileSync(path.join(p.root, 'staged.txt'), 'staged\n');
  sh(p.root, 'add', 'staged.txt');
  fs.writeFileSync(path.join(p.root, 'note.txt'), 'untracked\n');
  const sound = passed(p, await trial(v, p));
  const bad = await trial(v, p, { tree: withEdits(p.root, p.tree, [['scripts/check', script(p.root, 'exit 3')]]) });
  refused(bad, names('check'));
  for (const r of [sound, bad]) {
    assert.equal(r.made.length, 1, 'one trial folder was made');
    assert.equal(path.dirname(r.made[0].path), r.tmp);
    assert.equal(r.made[0].mode, 0o700);
  }
});
