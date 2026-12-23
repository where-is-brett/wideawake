// The scope of a version: only core/ and VERSION are hashed and fetched.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as V from '../lib/version.mjs';
import { makeRepo, writeTree, gitIn } from './version-kit.mjs';
import { FIXTURE_YAML } from './fixture.mjs';
import { refetchLine } from '../lib/fetch-hint.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HANDOVER = path.join(HERE, '..', 'handover');
const REAL_NODE = fs.realpathSync(process.execPath);
const load = () => import('../fetch.mjs');

const made = [];
function tmp(label) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), `scope-${label}-`));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function listFiles(dir) {
  const out = [];
  const walk = (rel) => {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk('');
  return out.sort();
}

const MIXED = {
  'core/scripts/x.mjs': 'export const x = 1;\n',
  VERSION: '0.1.0\n',
  'site/b.txt': 'the tea stand page\n',
  'adapters/a/names.txt': 'Marlo\n',
  'CHANGELOG.md': 'Version 0.1.0.\n',
};

test('inVersion takes core/ and VERSION only', () => {
  for (const p of ['VERSION', 'core/a', 'core/scripts/x.mjs']) assert.equal(V.inVersion(p), true, p);
  for (const p of ['version', 'Core/a', 'core', 'corex/a', 'docs/VERSION', 'CHANGELOG.md', 'adapters/a/names.txt']) {
    assert.equal(V.inVersion(p), false, p);
  }
});

test('a scoped tree hash reads only core/ and VERSION', () => {
  const repo = tmp('repo');
  makeRepo(repo, { 'core/a.mjs': 'one\n', VERSION: '0.1.0\n', 'site/b.txt': 'b\n', 'CHANGELOG.md': 'c\n' }, 'v0.1.0');
  const scoped = V.treeHash(repo, 'v0.1.0', { scope: true });
  assert.deepEqual(scoped.problems, []);
  const out = tmp('out');
  writeTree(out, { 'core/a.mjs': 'one\n', VERSION: '0.1.0\n' });
  assert.equal(scoped.hash, V.dirHash(out).hash);
  assert.notEqual(scoped.hash, V.treeHash(repo, 'v0.1.0').hash);
  writeTree(repo, { 'site/b.txt': 'changed\n' });
  gitIn(repo, 'add', 'site/b.txt');
  gitIn(repo, 'commit', '-m', 'second');
  assert.equal(V.treeHash(repo, 'HEAD', { scope: true }).hash, scoped.hash);
});

test('a link outside scope does not stop a version; inside it does', () => {
  const repo = tmp('repo');
  makeRepo(repo, { 'core/a.mjs': 'one\n', VERSION: '0.1.0\n', 'site/b.txt': 'b\n' });
  fs.symlinkSync('b.txt', path.join(repo, 'site/l'));
  gitIn(repo, 'add', 'site/l');
  gitIn(repo, 'commit', '-m', 'outside link');
  const outside = V.treeHash(repo, 'HEAD', { scope: true });
  assert.deepEqual(outside.problems, []);
  assert.ok(outside.hash);
  fs.symlinkSync('a.mjs', path.join(repo, 'core/l'));
  gitIn(repo, 'add', 'core/l');
  gitIn(repo, 'commit', '-m', 'inside link');
  const inside = V.treeHash(repo, 'HEAD', { scope: true });
  assert.equal(inside.hash, null);
  assert.deepEqual(inside.problems, ['core/l: mode 120000 is not hashed (links and submodules are refused)']);
});

test('a submodule under core/ is refused; one outside scope is not read', () => {
  const repo = tmp('repo');
  makeRepo(repo, { 'core/a.mjs': 'one\n', VERSION: '0.1.0\n' });
  const head = gitIn(repo, 'rev-parse', 'HEAD').trim();
  gitIn(repo, 'update-index', '--add', '--cacheinfo', `160000,${head},site/sub`);
  gitIn(repo, 'commit', '-m', 'outside submodule');
  assert.deepEqual(V.treeHash(repo, 'HEAD', { scope: true }).problems, []);
  gitIn(repo, 'update-index', '--add', '--cacheinfo', `160000,${head},core/sub`);
  gitIn(repo, 'commit', '-m', 'inside submodule');
  const inside = V.treeHash(repo, 'HEAD', { scope: true });
  assert.equal(inside.hash, null);
  assert.deepEqual(inside.problems, ['core/sub: mode 160000 is not hashed (links and submodules are refused)']);
});

test('a version with no VERSION file is refused', () => {
  const repo = tmp('repo');
  makeRepo(repo, { 'core/a.mjs': 'one\n', 'site/b.txt': 'b\n' }, 'v0.1.0');
  const r = V.treeHash(repo, 'v0.1.0', { scope: true });
  assert.equal(r.hash, null);
  assert.deepEqual(r.problems, ['VERSION: missing from the version']);
});

// A tag with nothing under core/ installs nothing, not a lone VERSION.
test('a version with nothing under core/ is refused, and fetch installs nothing', async () => {
  const repo = tmp('repo');
  makeRepo(repo, { VERSION: '0.1.0\n', 'site/b.txt': 'b\n' }, 'v0.1.0');
  const r = V.treeHash(repo, 'v0.1.0', { scope: true });
  assert.equal(r.hash, null);
  assert.deepEqual(r.problems, ['core/: missing from the version']);
  const { fetchVersion } = await load();
  const home = tmp('home');
  const f = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(f.ok, false);
  assert.deepEqual(f.problems, ['core/: missing from the version']);
  assert.equal(fs.existsSync(path.join(home, '.wideawake', 'versions', '0.1.0')), false);
});

test('fetch installs only core/ and VERSION', async () => {
  const { fetchVersion } = await load();
  const repo = tmp('repo');
  const home = tmp('home');
  makeRepo(repo, MIXED, 'v0.1.0');
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(listFiles(r.dir), ['VERSION', 'core/scripts/x.mjs']);
  const want = V.treeHash(repo, 'v0.1.0', { scope: true }).hash;
  assert.ok(want);
  assert.equal(V.dirHash(r.dir).hash, want);
  assert.equal(r.hash, want);
});

test('nothing of this repository outside core/ and VERSION is in its own version', () => {
  const top = V.hardGit(HERE, ['rev-parse', '--show-toplevel']).replace(/\n$/, '');
  const { entries, problems } = V.treeEntries(top, 'HEAD', { scope: true });
  assert.deepEqual(problems, []);
  assert.ok(entries.length > 0);
  for (const e of entries) {
    assert.equal(V.inVersion(e.path), true, e.path);
    assert.equal(e.path.startsWith('adapters/'), false, e.path);
  }
  assert.ok(entries.some((e) => e.path === 'VERSION'));
});

test('an installed copy with an extra file is refused by the hand-over', async () => {
  const { fetchVersion } = await load();
  const repo = tmp('repo');
  const home = tmp('home');
  const tmpdir = tmp('tmpdir');
  const project = tmp('project');
  makeRepo(repo, MIXED, 'v0.1.0');
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, true, JSON.stringify(r));
  const tagHash = V.treeHash(repo, 'v0.1.0', { scope: true }).hash;
  assert.ok(tagHash);
  fs.writeFileSync(path.join(home, V.NODE_RECORD), REAL_NODE + '\n');
  const yaml = FIXTURE_YAML.replace(/^wideawake: .*$/m, 'wideawake: 0.1.0').replace(/^core_hash: .*$/m, `core_hash: ${tagHash}`);
  makeRepo(project, {
    'wideawake.yaml': yaml,
    'scripts/status': { text: fs.readFileSync(path.join(HANDOVER, 'status'), 'utf8'), mode: 0o755 },
  });
  const status = () => spawnSync(path.join(project, 'scripts', 'status'), [], {
    cwd: project,
    env: { HOME: home, TMPDIR: tmpdir, PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  // The control: the copy as fetched passes the hand-over's hash check.
  const before = status();
  assert.ok(!before.stderr.includes("the installed copy's hash differs"), before.stderr);
  writeTree(r.dir, { 'site/x': 'extra\n' });
  assert.notEqual(V.dirHash(r.dir).hash, tagHash);
  const run = status();
  assert.equal(run.status, 3, `exit ${run.status}, stderr ${run.stderr}`);
  assert.ok(run.stderr.includes("the installed copy's hash differs"), run.stderr);
});

// The installed copy holds nothing outside the version: a scoped hash of the folder names each
// stray file, and gives no hash.
async function fetchedCopy() {
  const { fetchVersion } = await load();
  const repo = tmp('repo');
  const home = tmp('home');
  makeRepo(repo, MIXED, 'v0.1.0');
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.dir;
}

const FIRST = 'CHANGELOG.md: not in the version';
const ALL = [FIRST, 'adapters/a/names.txt: not in the version', 'site/b.txt: not in the version'];
const NEW_TREE = { 'core/scripts/status.mjs': 'export const x = 1;\n', VERSION: '0.1.0\n' };
const STRAYS = { 'site/b.txt': 'the tea stand page\n', 'adapters/a/names.txt': 'Marlo\n', 'CHANGELOG.md': 'Version 0.1.0.\n' };
const OLD_TREE = { ...NEW_TREE, ...STRAYS };
const oldInstall = (dir) => writeTree(dir, STRAYS);
const FIRST_RE = FIRST.replace('.', '\\.');

test('a scoped hash of an installed copy refuses a change log in it', async () => {
  const dir = await fetchedCopy();
  assert.ok(V.dirHash(dir, { scope: true }).hash);
  writeTree(dir, { 'CHANGELOG.md': 'Version 0.1.0.\n' });
  const r = V.dirHash(dir, { scope: true });
  assert.equal(r.hash, null);
  assert.deepEqual(r.problems, [FIRST]);
});

test('a scoped hash of an installed copy refuses a file outside core/', async () => {
  const dir = await fetchedCopy();
  writeTree(dir, { 'site/x': 'extra\n' });
  const r = V.dirHash(dir, { scope: true });
  assert.equal(r.hash, null);
  assert.deepEqual(r.problems, ['site/x: not in the version']);
});

async function initOn(edit) {
  const { run } = await import('../init.mjs');
  const { initAnswers, projectRepo, tmpHome, versionCopy } = await import('./install-kit.mjs');
  const home = tmpHome();
  const copy = versionCopy(home, '0.1.0', { edit });
  const repo = projectRepo({ files: { 'src/a.txt': 'a\n' } });
  const err = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (err.push(String(s)), true);
  let code;
  try {
    code = await run(initAnswers(), { home, versionRoot: copy.dir, today: '2026-12-01', cwd: repo });
  } finally {
    process.stderr.write = write;
  }
  return { code, err: err.join(''), dir: copy.dir };
}

test('init refuses a running copy that holds a change log', async () => {
  const r = await initOn((dir) => fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), 'Version 0.1.0.\n'));
  assert.equal(r.code, 1);
  assert.equal(r.err, `init: refused: ${r.dir} does not hash: ${FIRST}; ${refetchLine('0.1.0')}\n`);
});

// The hand-over on a version folder written by hand, its core_hash taken by hashOf.
function handoverOn(files, hashOf) {
  const home = tmp('home');
  const tmpdir = tmp('tmpdir');
  const project = tmp('project');
  const vdir = V.versionDir(home, '0.1.0');
  writeTree(vdir, files);
  fs.writeFileSync(path.join(home, V.NODE_RECORD), REAL_NODE + '\n');
  const hash = hashOf(vdir);
  assert.ok(hash);
  const yaml = FIXTURE_YAML.replace(/^wideawake: .*$/m, 'wideawake: 0.1.0').replace(/^core_hash: .*$/m, `core_hash: ${hash}`);
  makeRepo(project, {
    'wideawake.yaml': yaml,
    'scripts/status': { text: fs.readFileSync(path.join(HANDOVER, 'status'), 'utf8'), mode: 0o755 },
  });
  const run = () => spawnSync(path.join(project, 'scripts', 'status'), [], {
    cwd: project,
    env: { HOME: home, TMPDIR: tmpdir, PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { vdir, run };
}

test('the hand-over refuses an installed copy holding a change log', () => {
  const h = handoverOn(NEW_TREE, (dir) => V.dirHash(dir, { scope: true }).hash);
  const before = h.run();
  assert.equal(before.status, 0, `exit ${before.status}, stderr ${before.stderr}`);
  assert.ok(!before.stderr.includes("the installed copy's hash differs"), before.stderr);
  writeTree(h.vdir, { 'CHANGELOG.md': 'Version 0.1.0.\n' });
  const run = h.run();
  assert.equal(run.status, 3, `exit ${run.status}, stderr ${run.stderr}`);
  assert.ok(run.stderr.includes("the installed copy's hash differs"), run.stderr);
  assert.ok(run.stderr.includes(refetchLine('0.1.0')), run.stderr);
});

// An install made by the code before this change holds the whole tree.
test('fetch over an old whole-tree install refuses and says to fetch again', async () => {
  const { fetchVersion } = await load();
  const repo = tmp('repo');
  const home = tmp('home');
  makeRepo(repo, MIXED, 'v0.1.0');
  const dir = V.versionDir(home, '0.1.0');
  writeTree(dir, MIXED);
  const tagHash = V.treeHash(repo, 'v0.1.0', { scope: true }).hash;
  const f = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(f.ok, false);
  assert.deepEqual(f.problems, [`${dir} holds a different copy (${ALL.join('; ')}; the tag is ${tagHash}); remove it yourself to fetch again`]);
});

test('init refuses an old whole-tree install and says to fetch again', async () => {
  const r = await initOn(oldInstall);
  assert.equal(r.code, 1);
  assert.equal(r.err, `init: refused: ${r.dir} does not hash: ${FIRST}; ${refetchLine('0.1.0')}\n`);
});

test('install refuses an old whole-tree install and says to fetch again', async () => {
  const { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } = await import('./install-kit.mjs');
  const home = tmpHome();
  const tmpdir = tmp('tmpdir');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({ files: { 'src/a.txt': 'a\n' } });
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmpdir, ...DEV_TOOLS };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  kitGit(repo, 'checkout', '-q', 'main');
  oldInstall(copy.dir);
  const yaml = kitGit(repo, 'show', 'piece/wideawake-install:wideawake.yaml');
  const file = path.join(tmpdir, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 1, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, new RegExp(`^land: refused: .* does not hash: ${FIRST_RE}; ${escape(refetchLine('0.1.0'))}\\n$`));
});

test('upgrade refuses an old whole-tree install and says to fetch again', async () => {
  const { tmpHome, versionCopy, wideawakeRepo } = await import('./install-kit.mjs');
  const { mkTmp, makeRepo: landRepo, landYaml, refuses, turn, brief, write, BRIEF, PRINCIPAL_ANSWER } = await import('./land-kit.mjs');
  const { readProject } = await import('../lib/project.mjs');
  const { placeRuleBlock } = await import('../lib/pages.mjs');
  const home = tmpHome();
  const tmpdir = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.1', { edit: oldInstall });
  const upstream = wideawakeRepo([{ version: '0.1.1', hash: copy.hash }]);
  const yaml = landYaml()
    .replace(/^wideawake: .*$/m, 'wideawake: 0.1.0   # pinned here')
    .replace(/^core_hash: .*$/m, `core_hash: sha256:${'a'.repeat(64)}  # of that version`);
  const page = placeRuleBlock('# Rules\n\nPlain text of the project.\n', readProject(yaml).value).value;
  const dir = landRepo({ turns: [turn(1, { needs: 'Marlo', answer: '' })], extra: { 'wideawake.yaml': yaml, 'CLAUDE.md': page } });
  write(dir, { [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER })], state: 'closed' }) });
  const msgs = mkTmp('msg-');
  const file = path.join(msgs, 'message.txt');
  fs.writeFileSync(file, 'Move to a new version\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)\n');
  refuses(dir, ['upgrade', '0.1.1', '--from', upstream, '-F', file], { HOME: home, TMPDIR: tmpdir },
    new RegExp(`^land: refused: the installed Wideawake 0\\.1\\.1 does not hash: ${FIRST_RE}; ${escape(refetchLine('0.1.1'))}$`));
});

// Pinned: the root CHANGELOG.md is what refuses an old whole-tree install, whose core_hash is its old whole-tree hash.
test('the hand-over refuses an old whole-tree install by its root change log, and says to fetch again', () => {
  const h = handoverOn(OLD_TREE, (dir) => V.dirHash(dir).hash);
  const run = h.run();
  assert.equal(run.status, 3, `exit ${run.status}, stderr ${run.stderr}`);
  assert.ok(run.stderr.includes("the installed copy's hash differs"), run.stderr);
  assert.ok(run.stderr.includes(refetchLine('0.1.0')), run.stderr);
});
