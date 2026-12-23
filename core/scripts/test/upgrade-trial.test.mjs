// The trial: before main moves, the tree about to land is tried in a private temporary repository,
// with the project's real scripts and the new version. Each row runs the real hand-over scripts in a
// stand-in home, and ends with the project untouched and no trial folder left.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runTrial } from '../lib/trial.mjs';
import { gitIn, treeWith, writeBlob } from '../lib/land-git.mjs';
import { cleanup, live } from '../lib/landing.mjs';
import { BRIEF, PRD, brief, makeRepo, mkTmp, sh, stream } from './land-kit.mjs';
import { kitGit, tmpHome, versionCopy } from './install-kit.mjs';
import { today } from './frozen-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const HANDOVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'handover');
const VERSION = '0.1.1';
const JSON_FILE = 'docs/product/status.json';
const MD_FILE = 'docs/product/status.md';
const STATUS_PATHS = [JSON_FILE, MD_FILE];
const CANNOT = `Wideawake ${VERSION} cannot run this project: scripts/`;

// ---- the version and the project ----

// Changes one text in a file of the version copy; the text must be there.
const swap = (rel, from, to) => (dir) => {
  const file = path.join(dir, 'core', 'scripts', rel);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes(from), `${rel} holds: ${from}`);
  fs.writeFileSync(file, text.replace(from, () => to));
};

function version(edit) {
  const home = tmpHome();
  return { home, ...versionCopy(home, VERSION, { edit }) };
}

// A project on main, pinned to an older version, with the version copy's three scripts. `tree` is
// what would land: the version lines moved to the copy, and a stream page changed, so that the
// status files on main are not the ones the new tree asks for.
function project(v, { dir: to = null, briefState = 'open', format } = {}) {
  const scripts = Object.fromEntries(['status', 'land', 'check'].map((n) => [`scripts/${n}`, fs.readFileSync(path.join(HANDOVER, n), 'utf8')]));
  let root = makeRepo({
    yaml: { check: null },
    format,
    extra: { ...scripts, [BRIEF]: brief({ state: briefState }).replace('updated: 2026-11-21', `updated: ${today()}`) },
  });
  for (const p of Object.keys(scripts)) fs.chmodSync(path.join(root, p), 0o755);
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'the three scripts');
  if (to !== null) {
    fs.renameSync(root, to);
    root = to;
  }
  const yaml = fs.readFileSync(path.join(root, 'wideawake.yaml'), 'utf8');
  const moved = yaml.replace(/^wideawake: .*$/m, `wideawake: ${VERSION}`).replace(/^core_hash: .*$/m, `core_hash: ${v.hash}`);
  const tree = withEdits(root, sh(root, 'rev-parse', 'HEAD^{tree}').trim(), [
    ['wideawake.yaml', moved],
    [PRD, stream({ state: 'Building more. Updated 2026-11-27.' })],
  ]);
  return { root, tree };
}
const withEdits = (root, tree, edits) => treeWith(root, tree, new Map(edits));
const link = (root, target) => ({ oid: writeBlob(root, Buffer.from(target)), mode: '120000' });
const script = (root, body) => ({ oid: writeBlob(root, Buffer.from(`#!/bin/sh\n${body}\n`)), mode: '100755' });

// ---- the project is untouched ----

// Every entry under `dir` with its mode and bytes. `skip` leaves an entry out.
function walk(dir, skip, rel = '', out = []) {
  for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
    const p = rel === '' ? name : `${rel}/${name}`;
    if (skip(p, name)) continue;
    const full = path.join(dir, p);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) {
      out.push(`${p}/`);
      walk(dir, skip, p, out);
    } else {
      const bytes = st.isSymbolicLink() ? fs.readlinkSync(full) : fs.readFileSync(full);
      out.push(`${p} ${st.mode.toString(8)} ${crypto.createHash('sha256').update(bytes).digest('hex')}`);
    }
  }
  return out;
}

// HEAD, refs, index, config, hooks, packs and the files. Loose objects alone are left out. `status`
// may refresh the index, so it is read outside the two walks.
function statusOf(root) {
  return [sh(root, 'rev-parse', 'HEAD'), sh(root, 'status', '--porcelain', '-uall')];
}
function filesOf(root) {
  const common = sh(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  return {
    git: walk(common, (p) => /^objects\/[0-9a-f]{2}$/.test(p)),
    files: walk(root, (p, name) => name === '.git'),
  };
}

// Runs the trial and ends every row the same way: the project is as it was, and no trial folder, nor
// anything else, is left in the temp folder. `made` is each trial folder as `live` was told of it.
async function trial(v, p, { tree = p.tree, timeout } = {}) {
  const tmp = fs.realpathSync(mkTmp('trial-tmp-'));
  const made = [];
  const live = new Proxy(
    { child: null, pgid: null, trial: null },
    {
      set(o, key, value) {
        if (key === 'trial' && value !== null) made.push({ path: value, mode: fs.statSync(value).mode & 0o7777 });
        o[key] = value;
        return true;
      },
    },
  );
  const status = statusOf(p.root);
  const files = filesOf(p.root);
  const was = process.env.TMPDIR;
  let result;
  process.env.TMPDIR = tmp;
  try {
    result = await runTrial({ root: p.root, treeId: tree, version: VERSION, statusPaths: STATUS_PATHS, home: v.home, live, ...(timeout === undefined ? {} : { timeout }) });
  } finally {
    if (was === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = was;
  }
  assert.deepEqual(filesOf(p.root), files, 'the project is untouched');
  assert.deepEqual(statusOf(p.root), status, 'HEAD and the status are as they were');
  assert.deepEqual(fs.readdirSync(tmp), [], 'nothing is left in the temp folder');
  assert.deepEqual({ child: live.child, pgid: live.pgid, trial: live.trial }, { child: null, pgid: null, trial: null });
  for (const f of made) assert.equal(fs.existsSync(f.path), false, 'the trial folder is gone');
  return { ...result, made, tmp };
}

// A pass: no problem, and a final tree the project's own store holds, which is the tree tried with
// the two status files returned.
function passed(p, r, tree = p.tree) {
  assert.equal(r.problem, null);
  assert.deepEqual([...r.status.keys()].sort(), STATUS_PATHS);
  for (const [file, text] of r.status) assert.equal(sh(p.root, 'cat-file', 'blob', `${r.treeId}:${file}`), text);
  const changed = sh(p.root, 'diff-tree', '-r', '--name-only', '--no-renames', tree, r.treeId).split('\n').filter(Boolean);
  assert.deepEqual(changed.filter((f) => !STATUS_PATHS.includes(f)), []);
  return r;
}

function refused(r, problem) {
  if (problem instanceof RegExp) assert.match(String(r.problem), problem);
  else assert.equal(r.problem, problem);
  assert.equal(r.status, null);
  assert.equal(r.treeId, null);
}
const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const names = (name, rest = '') => new RegExp(`^${escaped(`${CANNOT}${name}: `)}${rest}`);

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

// ---- the rest of what a run promises ----

test('each run gets PATH, HOME and TMPDIR only, in the trial’s checkout', async () => {
  const v = version();
  const p = project(v);
  const probe = '/usr/bin/env > "$HOME/env.txt"\n/bin/pwd -P > "$HOME/cwd.txt"\necho "usage: check" >&2\nexit 2';
  const tree = withEdits(p.root, p.tree, [['scripts/check', script(p.root, probe)]]);
  process.env.TEA_STAND_EXTRA = 'kettle';
  let r;
  try {
    r = passed(p, await trial(v, p, { tree }), tree);
  } finally {
    delete process.env.TEA_STAND_EXTRA;
  }
  const lines = fs.readFileSync(path.join(v.home, 'env.txt'), 'utf8').split('\n').filter(Boolean);
  const env = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  // sh adds these three itself
  for (const k of ['PWD', 'SHLVL', '_']) delete env[k];
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'PATH', 'TMPDIR']);
  assert.equal(env.PATH, '/usr/bin:/bin');
  assert.equal(env.HOME, v.home);
  const folder = `${r.made[0].path}/`;
  assert.ok(env.TMPDIR.startsWith(folder), env.TMPDIR);
  const cwd = fs.readFileSync(path.join(v.home, 'cwd.txt'), 'utf8').trim();
  assert.ok(cwd.startsWith(folder), cwd);
  assert.equal(env.TMPDIR.startsWith(`${cwd}/`), false, 'TMPDIR is beside the checkout, not in it');
});

test('what a run leaves in its group is stopped before the next run', async (t) => {
  const v = version();
  const p = project(v);
  const leaves = '/bin/sleep 300 >/dev/null 2>&1 &\necho $! > "$HOME/left.pid"\necho "land: refused: nothing to land" >&2\nexit 1';
  const looks = 'if kill -0 "$(/bin/cat "$HOME/left.pid")" 2>/dev/null; then /bin/sleep 1; fi\nif kill -0 "$(/bin/cat "$HOME/left.pid")" 2>/dev/null; then echo "still running" >&2; exit 1; fi\necho "usage: check" >&2\nexit 2';
  const tree = withEdits(p.root, p.tree, [
    ['scripts/land', script(p.root, leaves)],
    ['scripts/check', script(p.root, looks)],
  ]);
  const seen = path.join(v.home, 'left.pid');
  // a sleeper that was not stopped is stopped here: it is this row's own
  t.after(() => {
    if (!fs.existsSync(seen)) return;
    try {
      process.kill(Number(fs.readFileSync(seen, 'utf8')), 'SIGKILL');
    } catch {}
  });
  passed(p, await trial(v, p, { tree }), tree);
  assert.ok(fs.existsSync(seen), 'the sleeper was started');
});

// A signal ends the process before any finally, so the landing's clean-up takes the folder away.
test('the landing’s clean-up removes a trial folder, a read-only folder in it included', () => {
  const dir = mkTmp('left-trial-');
  const locked = path.join(dir, 'tmp', 'copy.x', 'v');
  fs.mkdirSync(locked, { recursive: true });
  fs.writeFileSync(path.join(locked, 'file'), 'x\n');
  fs.chmodSync(locked, 0o500);
  live.trial = dir;
  try {
    cleanup();
    assert.equal(fs.existsSync(dir), false);
    assert.equal(live.trial, null);
  } finally {
    live.trial = null;
    if (fs.existsSync(locked)) fs.chmodSync(locked, 0o700);
  }
});

test('a run that answers wrongly is named by what it printed, else by its exit code', async () => {
  const v = version();
  const p = project(v);
  const answered = async (name, body) => trial(v, p, { tree: withEdits(p.root, p.tree, [[`scripts/${name}`, script(p.root, body)]]) });
  refused(await answered('check', 'exit 7'), `${CANNOT}check: it exited 7`);
  refused(await answered('check', "printf '\\n\\n' >&2\necho 'no usage here'\nexit 2"), `${CANNOT}check: no usage here`);
  refused(await answered('check', "echo 'on stdout'\necho 'on stderr' >&2\nexit 1"), `${CANNOT}check: on stderr`);
  refused(await answered('land', "echo 'land: refused: something else' >&2\nexit 1"), `${CANNOT}land: land: refused: something else`);
  // far more than is kept: not a crash, and the line stays within the bound
  const flood = await answered('check', "/usr/bin/head -c 3000000 /dev/zero | /usr/bin/tr '\\0' a\nexit 1");
  refused(flood, names('check', 'a{100}'));
  assert.ok(flood.problem.length <= `${CANNOT}check: `.length + 300, `${flood.problem.length}`);
});

// ---- more cases ----

test('a repository shared with a group gets objects the group can read', async () => {
  const v = version();
  const p = project(v);
  sh(p.root, 'config', 'core.sharedRepository', 'group');
  const objects = path.join(p.root, '.git', 'objects');
  const held = () => fs.readdirSync(objects).filter((d) => /^[0-9a-f]{2}$/.test(d)).flatMap((d) => fs.readdirSync(path.join(objects, d)).map((f) => `${d}/${f}`));
  const before = new Set(held());
  // the hand-over's own umask
  const was = process.umask(0o077);
  try {
    passed(p, await trial(v, p));
  } finally {
    process.umask(was);
  }
  const added = held().filter((o) => !before.has(o));
  assert.ok(added.length >= 3, `the status files and their trees: ${added.length}`);
  for (const o of added) {
    assert.equal(fs.statSync(path.join(objects, o)).mode & 0o040, 0o040, o);
    assert.equal(fs.statSync(path.join(objects, path.dirname(o))).mode & 0o050, 0o050, path.dirname(o));
  }
});

test('a file that git would store otherwise than the tree holds it does not stop the trial', async () => {
  const v = version();
  const p = project(v);
  const tree = withEdits(p.root, p.tree, [
    ['.gitattributes', '*.bat text\n'],
    ['open-the-stand.bat', { oid: writeBlob(p.root, Buffer.from('@echo off\r\necho tea\r\n')), mode: '100644' }],
  ]);
  passed(p, await trial(v, p, { tree }), tree);
});

test('a version that writes no status file is refused', async () => {
  const v = version(swap('status.mjs', '  fs.writeFileSync(path.join(root, mdFile), renderStatusMd(status));\n', ''));
  const p = project(v);
  // the tree holds the old file, which must not pass for the new version's
  assert.notEqual(sh(p.root, 'ls-tree', p.tree, '--', MD_FILE), '');
  refused(await trial(v, p), `${CANNOT}status: it wrote no ${MD_FILE}`);
});

// The tree's own scripts/status answers in these, so no hand-over runs.
test('a script that cannot be started is named with the error’s code', async () => {
  const v = version();
  const p = project(v);
  const tree = withEdits(p.root, p.tree, [['scripts/status', { oid: writeBlob(p.root, Buffer.from('#!/no/such/shell\n')), mode: '100755' }]]);
  refused(await trial(v, p, { tree }), `${CANNOT}status: it could not be started (ENOENT)`);
});

test('what a run printed is made safe to show', async () => {
  const v = version();
  const p = project(v);
  // ESC, a C1 control, DEL and a right-to-left override, as the bytes printf writes
  const tree = withEdits(p.root, p.tree, [['scripts/status', script(p.root, "printf 'tea\\033[31m \\302\\233 \\177 \\342\\200\\256stand\\n' >&2\nexit 1")]]);
  const slash = String.fromCharCode(92);
  const shownAs = `tea${slash}u001b[31m ${slash}u009b ${slash}x7f ${slash}u202estand`;
  refused(await trial(v, p, { tree }), `${CANNOT}status: ${shownAs}`);
});

test('a tree that cannot be checked out is refused, not thrown', async () => {
  const v = version();
  const p = project(v);
  // a blob the store does not hold, as a partial clone may lack one
  const absent = 'b'.repeat(p.tree.length);
  const entries = `${sh(p.root, 'ls-tree', p.tree)}100644 blob ${absent}\tghost.txt\n`;
  const tree = gitIn(p.root, ['mktree', '--missing'], { input: entries }).trim();
  refused(await trial(v, p, { tree }), new RegExp(`^Wideawake 0\\.1\\.1 could not be tried: .*${absent}`));
});

test('a SHA-256 project is tried the same way', async () => {
  const v = version();
  const p = project(v, { format: 'sha256' });
  assert.equal(p.tree.length, 64);
  passed(p, await trial(v, p));
});

test('a trial folder that cannot be removed is named, and nothing is thrown', () => {
  const parent = mkTmp('kept-');
  const dir = path.join(parent, 'trial');
  fs.mkdirSync(dir);
  fs.chmodSync(parent, 0o500);
  const said = [];
  const write = mock.method(process.stderr, 'write', (text) => {
    said.push(String(text));
    return true;
  });
  live.trial = dir;
  try {
    cleanup();
  } finally {
    write.mock.restore();
    live.trial = null;
    fs.chmodSync(parent, 0o700);
  }
  assert.deepEqual(said, [`left behind: ${dir}\n`]);
});
