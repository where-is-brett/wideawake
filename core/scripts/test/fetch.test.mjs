// fetch: unpack a tagged version into <home>/.wideawake/versions/<v>.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { treeHash, dirHash, NODE_RECORD } from '../lib/version.mjs';
import { makeRepo, writeTree, gitIn } from './version-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const FETCH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fetch.mjs');
const load = () => import('../fetch.mjs');

const FILES = {
  'core/pages/method.md': 'How the tea stand keeps its books.\n',
  'core/scripts/status.mjs': 'export const x = 1;\n',
  'core/bin/run': { text: '#!/bin/sh\necho hi\n', mode: 0o755 },
  VERSION: '0.1.0\n',
  'CHANGELOG.md': 'Version 0.1.0.\n',
};

const made = [];
function tmp(label) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), `fetch-${label}-`));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function setup(files = FILES, tag = 'v0.1.0') {
  const repo = tmp('repo');
  const home = tmp('home');
  makeRepo(repo, files, tag);
  return { repo, home };
}

function listFiles(dir) {
  const out = {};
  const walk = (rel) => {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(p);
      else out[p] = fs.readFileSync(path.join(dir, p), 'utf8');
    }
  };
  walk('');
  return out;
}

function versionsEmpty(home) {
  const v = path.join(home, '.wideawake', 'versions');
  return !fs.existsSync(v) || fs.readdirSync(v).length === 0;
}

function spawnFetch(args, home) {
  return spawnSync(process.execPath, [FETCH, ...args], {
    encoding: 'utf8',
    env: { HOME: home, PATH: '/usr/bin:/bin', ...DEV_TOOLS },
  });
}

test('fetch unpacks the tag into <home>/.wideawake/versions/<v>, repository layout kept', async () => {
  const { fetchVersion } = await load();
  const { repo, home } = setup();
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, true, JSON.stringify(r));
  const dir = path.join(home, '.wideawake', 'versions', '0.1.0');
  assert.equal(r.dir, dir);
  assert.equal(r.already, false);
  assert.equal(fs.readFileSync(path.join(dir, 'core/pages/method.md'), 'utf8'), FILES['core/pages/method.md']);
  assert.equal(fs.statSync(path.join(dir, 'core/bin/run')).mode & 0o100, 0o100);
  const want = treeHash(repo, 'v0.1.0', { scope: true }).hash;
  assert.equal(r.hash, want);
  assert.equal(dirHash(dir).hash, want);
});

test('fetch reads the tag, not the working tree or a later commit', async () => {
  const { fetchVersion } = await load();
  const { repo, home } = setup();
  writeTree(repo, { 'core/pages/method.md': 'edited later\n' });
  gitIn(repo, 'add', 'core/pages/method.md');
  gitIn(repo, 'commit', '-m', 'second');
  writeTree(repo, { 'core/pages/method.md': 'edited again, not committed\n', 'core/pages/new.md': 'new\n' });
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, true, JSON.stringify(r));
  const dir = path.join(home, '.wideawake', 'versions', '0.1.0');
  assert.equal(fs.readFileSync(path.join(dir, 'core/pages/method.md'), 'utf8'), FILES['core/pages/method.md']);
  assert.equal(fs.existsSync(path.join(dir, 'core/pages/new.md')), false);
});

test('a second fetch of the same version is already there and changes nothing', async () => {
  const { fetchVersion } = await load();
  const { repo, home } = setup();
  const first = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(first.ok, true, JSON.stringify(first));
  const dir = path.join(home, '.wideawake', 'versions', '0.1.0');
  const before = listFiles(dir);
  const second = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.already, true);
  assert.equal(second.hash, first.hash);
  assert.deepEqual(listFiles(dir), before);
  assert.deepEqual(fs.readdirSync(path.join(home, '.wideawake', 'versions')), ['0.1.0']);
});

test('a folder that differs is refused and left as it was', async () => {
  const { fetchVersion } = await load();
  const { repo, home } = setup();
  const first = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(first.ok, true, JSON.stringify(first));
  const dir = path.join(home, '.wideawake', 'versions', '0.1.0');
  const file = path.join(dir, 'core/pages/method.md');
  fs.writeFileSync(file, 'How the tea stand keeps its books!\n');
  const changedHash = dirHash(dir).hash;
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, [
    `${dir} holds a different copy (${changedHash}; the tag is ${first.hash}); remove it yourself to fetch again`,
  ]);
  assert.equal(fs.readFileSync(file, 'utf8'), 'How the tea stand keeps its books!\n');
});

test('a missing tag, a bad version, a relative home: refused, nothing written', async () => {
  const { fetchVersion } = await load();
  const { repo, home } = setup();
  const cases = [
    [{ version: '0.1', from: repo, home }, 'version "0.1" is not MAJOR.MINOR.PATCH'],
    [{ version: '../0.1.0', from: repo, home }, 'version "../0.1.0" is not MAJOR.MINOR.PATCH'],
    [{ version: 'v0.1.0', from: repo, home }, 'version "v0.1.0" is not MAJOR.MINOR.PATCH'],
    [{ version: '0.1.0', from: repo, home: 'rel/home' }, 'home "rel/home" is not an absolute folder'],
    [{ version: '0.1.0', from: repo, home: path.join(home, 'no-such-folder') }, `home "${path.join(home, 'no-such-folder')}" is not an absolute folder`],
    [{ version: '0.9.9', from: repo, home }, `no tag v0.9.9 in ${repo}`],
  ];
  for (const [args, line] of cases) {
    const r = await fetchVersion(args);
    assert.equal(r.ok, false, line);
    assert.deepEqual(r.problems, [line]);
    assert.equal(versionsEmpty(home), true, line);
  }
  assert.equal(fs.existsSync(path.join(process.cwd(), 'rel')), false);
});

test('a tag holding a link is refused and leaves no partial folder', async () => {
  const { fetchVersion } = await load();
  const repo = tmp('repo');
  const home = tmp('home');
  writeTree(repo, FILES);
  fs.symlinkSync('core/pages/method.md', path.join(repo, 'core/pages/alias.md'));
  gitIn(repo, 'init');
  gitIn(repo, 'add', '.');
  gitIn(repo, 'commit', '-m', 'first');
  gitIn(repo, 'tag', 'v0.1.0');
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, false);
  assert.ok(r.problems.length > 0);
  assert.ok(r.problems.some((p) => p.startsWith('core/pages/alias.md: mode 120000 is not hashed')), r.problems.join('\n'));
  const v = path.join(home, '.wideawake', 'versions');
  const names = fs.existsSync(v) ? fs.readdirSync(v) : [];
  assert.deepEqual(names.filter((n) => n.startsWith('.0.1.0.partial-')), []);
  assert.equal(names.includes('0.1.0'), false);
});

test('a .wideawake or versions folder that is a link is refused', async () => {
  const { fetchVersion } = await load();
  const { repo, home } = setup();
  const elsewhere = tmp('elsewhere');

  // .wideawake is a link
  const ownFolder = path.join(home, '.wideawake');
  fs.symlinkSync(elsewhere, ownFolder);
  let r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, [`${ownFolder} is a link`]);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  fs.unlinkSync(ownFolder);

  // versions is a link
  fs.mkdirSync(ownFolder, { mode: 0o755 });
  const versions = path.join(ownFolder, 'versions');
  fs.symlinkSync(elsewhere, versions);
  r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, [`${versions} is a link`]);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  fs.unlinkSync(versions);

  // <v> is a link
  fs.mkdirSync(versions, { mode: 0o755 });
  const v = path.join(versions, '0.1.0');
  fs.symlinkSync(elsewhere, v);
  r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, [`${v} is a link`]);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test('the system form is refused in one line', () => {
  const { repo, home } = setup();
  const r = spawnFetch(['0.1.0', '--system', '--from', repo], home);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(
    r.stderr,
    'the system form is installed by the principal at the admin login with its own installer; fetch makes only the user form\n',
  );
  assert.equal(fs.existsSync(path.join(home, '.wideawake')), false);
});

test('fetch records the Node that ran it', async () => {
  const { fetchVersion } = await load();
  const { repo, home } = setup();
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, true, JSON.stringify(r));
  const want = fs.realpathSync(process.execPath) + '\n';
  assert.equal(r.node, fs.realpathSync(process.execPath));
  assert.equal(fs.readFileSync(path.join(home, '.wideawake', 'node'), 'utf8'), want);
  // a Node that moved is recorded again, also when the version is already there
  fs.writeFileSync(path.join(home, '.wideawake', 'node'), '/old/node\n');
  const again = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(again.already, true);
  assert.equal(fs.readFileSync(path.join(home, '.wideawake', 'node'), 'utf8'), want);
});

test('the command prints the folder, the hash and the Node, exit 0', () => {
  const { repo, home } = setup();
  const r = spawnFetch(['0.1.0', '--from', repo], home);
  assert.equal(r.status, 0, r.stderr);
  const dir = path.join(home, '.wideawake', 'versions', '0.1.0');
  assert.equal(
    r.stdout,
    `fetched Wideawake 0.1.0 into ${dir}\nhash ${treeHash(repo, 'v0.1.0', { scope: true }).hash}\nnode ${fs.realpathSync(process.execPath)} recorded\n`,
  );
  assert.equal(r.stderr, '');
  const again = spawnFetch(['0.1.0', '--from', repo], home);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout.split('\n')[0], `Wideawake 0.1.0 is already in ${dir}`);
});

// The Node record, and a failure after the partial folder is made.

const noPartialNode = (home) =>
  fs.readdirSync(path.join(home, '.wideawake')).filter((n) => n.startsWith('node.partial-'));

test('a link planted at node.partial-<pid> is not written through', async () => {
  const { fetchVersion } = await load();
  const { repo, home } = setup();
  const outside = path.join(tmp('outside'), 'target.txt');
  fs.writeFileSync(outside, 'untouched\n');
  fs.mkdirSync(path.join(home, '.wideawake'), { mode: 0o755 });
  fs.symlinkSync(outside, path.join(home, '.wideawake', `node.partial-${process.pid}`));
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fs.readFileSync(outside, 'utf8'), 'untouched\n');
  assert.equal(fs.readFileSync(path.join(home, NODE_RECORD), 'utf8'), fs.realpathSync(process.execPath) + '\n');
  assert.equal(fs.lstatSync(path.join(home, NODE_RECORD)).isFile(), true);
});

test('a Node record that cannot be written is refused in one line, on a fresh fetch', async () => {
  const { fetchVersion } = await load();
  const { repo, home } = setup();
  const record = path.join(home, NODE_RECORD);
  fs.mkdirSync(record, { recursive: true });
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, [`${record} cannot be recorded (EISDIR)`]);
  assert.deepEqual(noPartialNode(home), []);
  assert.equal(fs.existsSync(path.join(home, '.wideawake', 'versions', '0.1.0', 'core/pages/method.md')), true);
});

test('a Node record that cannot be written is refused in one line, when the version is already there', async () => {
  const { fetchVersion } = await load();
  const { repo, home } = setup();
  const first = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(first.ok, true, JSON.stringify(first));
  const record = path.join(home, NODE_RECORD);
  fs.rmSync(record);
  fs.mkdirSync(record);
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, [`${record} cannot be recorded (EISDIR)`]);
  assert.deepEqual(noPartialNode(home), []);
  assert.equal(fs.existsSync(path.join(home, '.wideawake', 'versions', '0.1.0')), true);
});

test('a Node record in a folder that cannot be written is refused in one line (EACCES)', async (t) => {
  const { fetchVersion } = await load();
  const { repo, home } = setup();
  const first = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(first.ok, true, JSON.stringify(first));
  const ownFolder = path.join(home, '.wideawake');
  fs.rmSync(path.join(home, NODE_RECORD));
  fs.chmodSync(ownFolder, 0o555);
  try {
    try {
      fs.writeFileSync(path.join(ownFolder, 'probe'), 'x');
      fs.rmSync(path.join(ownFolder, 'probe'));
      t.skip('the folder is writable at 0o555 here (running as an owner that ignores modes)');
      return;
    } catch {}
    const r = await fetchVersion({ version: '0.1.0', from: repo, home });
    assert.equal(r.ok, false);
    assert.deepEqual(r.problems, [`${path.join(home, NODE_RECORD)} cannot be recorded (EACCES)`]);
  } finally {
    fs.chmodSync(ownFolder, 0o755);
  }
  assert.deepEqual(noPartialNode(home), []);
});

test('a failure after the partial folder is made removes it and leaves no version', async (t) => {
  const { fetchVersion } = await load();
  const probe = tmp('case');
  fs.writeFileSync(path.join(probe, 'x'), '');
  if (!fs.existsSync(path.join(probe, 'X'))) {
    t.skip('case-sensitive disk');
    return;
  }
  // Two paths that differ only in case: the working tree folds them, so build the commit in the index.
  const repo = tmp('repo');
  const home = tmp('home');
  const scratch = tmp('scratch');
  gitIn(repo, 'init');
  const oids = [];
  for (const [i, text] of ['first\n', 'second\n', '0.1.0\n'].entries()) {
    const f = path.join(scratch, `f${i}`);
    fs.writeFileSync(f, text);
    oids.push(gitIn(repo, 'hash-object', '-w', f).trim());
  }
  gitIn(repo, 'update-index', '--add', '--cacheinfo', `100644,${oids[0]},core/a.md`);
  gitIn(repo, 'update-index', '--add', '--cacheinfo', `100644,${oids[1]},core/A.md`);
  gitIn(repo, 'update-index', '--add', '--cacheinfo', `100644,${oids[2]},VERSION`);
  gitIn(repo, 'commit', '-m', 'first');
  gitIn(repo, 'tag', 'v0.1.0');
  assert.equal(gitIn(repo, 'ls-tree', '-r', '--name-only', 'v0.1.0').trim().split('\n').length, 3);
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.problems.length, 1);
  const v = path.join(home, '.wideawake', 'versions');
  const names = fs.readdirSync(v);
  assert.deepEqual(names.filter((n) => n.startsWith('.0.1.0.partial-')), []);
  assert.equal(names.includes('0.1.0'), false);
});

// A Node path that is not recorded, and --from values that are a usage error.

test('a Node path holding "=" or a newline is not recorded', async () => {
  const { fetchVersion } = await load();
  for (const node of ['/opt/a=b/node', '/opt/a\nb/node']) {
    const { repo, home } = setup();
    const record = path.join(home, NODE_RECORD);
    const r = await fetchVersion({ version: '0.1.0', from: repo, home, node });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.deepEqual(r.problems, [`${record} cannot be recorded (the Node path holds "=" or a newline)`]);
    assert.equal(fs.existsSync(record), false, JSON.stringify(node));
    assert.deepEqual(noPartialNode(home), []);
  }
});

test('--from with an empty value, a value starting with a dash, or no value is a usage error', () => {
  for (const args of [['0.1.0', '--from', '--system'], ['0.1.0', '--from', ''], ['0.1.0', '--from', '-x'], ['0.1.0', '--from']]) {
    const home = tmp('home');
    const r = spawnFetch(args, home);
    assert.equal(r.status, 2, `${JSON.stringify(args)}: exit ${r.status}, stderr ${r.stderr}`);
    assert.equal(r.stdout, '', JSON.stringify(args));
    assert.equal(r.stderr, 'usage: fetch <version> --from <repo>\n', JSON.stringify(args));
    assert.equal(fs.existsSync(path.join(home, '.wideawake')), false, JSON.stringify(args));
  }
});

// The tag's VERSION file must be exactly "<version>\n".

async function refusedByVersion(versionText) {
  const { fetchVersion } = await load();
  const { repo, home } = setup({ ...FILES, VERSION: versionText });
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(fs.existsSync(path.join(home, '.wideawake')), false);
  return r;
}

test('a tag whose VERSION is not the version is refused before any folder exists', async () => {
  const r = await refusedByVersion('0.2.0\n');
  assert.deepEqual(r.problems, ['the tag v0.1.0 holds VERSION "0.2.0", not "0.1.0"']);
});

test('a tag whose VERSION is exactly the version and a newline is accepted', async () => {
  const { fetchVersion } = await load();
  const { repo, home } = setup({ ...FILES, VERSION: '0.1.0\n' });
  const r = await fetchVersion({ version: '0.1.0', from: repo, home });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fs.existsSync(path.join(home, '.wideawake', 'versions', '0.1.0')), true);
});

test('a VERSION holding control and format characters shows them as escapes', async () => {
  const r = await refusedByVersion('\u001b[31m\u007f\u0085\u{202e}\n');
  assert.deepEqual(r.problems, [
    'the tag v0.1.0 holds VERSION "\\u{001B}[31m\\u{007F}\\u{0085}\\u{202E}", not "0.1.0"',
  ]);
  assert.equal(/[\p{Cc}\p{Cf}]/u.test(r.problems[0]), false);
});

test('a VERSION whose escaped form is over 40 characters is cut at whole escaped units, within 40 characters', async () => {
  const r = await refusedByVersion('a'.repeat(38) + '\u001b' + 'tail\n');
  assert.deepEqual(r.problems, [
    `the tag v0.1.0 holds VERSION "${'a'.repeat(38)}", not "0.1.0"`,
  ]);
  const long = await refusedByVersion('b'.repeat(60) + '\n');
  assert.deepEqual(long.problems, [
    `the tag v0.1.0 holds VERSION "${'b'.repeat(40)}", not "0.1.0"`,
  ]);
});

test('a cut never leaves a dangling backslash', async () => {
  const r = await refusedByVersion('x'.repeat(39) + '\\' + '\n');
  assert.deepEqual(r.problems, [
    `the tag v0.1.0 holds VERSION "${'x'.repeat(39)}", not "0.1.0"`,
  ]);
});

test('a VERSION holding line and paragraph separators shows them as escapes', async () => {
  const r = await refusedByVersion('0.1.0\u{2028}the tag v0.1.0 is fine\u{2029}\n');
  assert.deepEqual(r.problems, [
    'the tag v0.1.0 holds VERSION "0.1.0\\u{2028}the tag v0.1.0 is fine", not "0.1.0"',
  ]);
  assert.equal(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(r.problems[0]), false);
  const short = await refusedByVersion('a\u{2028}b\u{2029}c\n');
  assert.deepEqual(short.problems, ['the tag v0.1.0 holds VERSION "a\\u{2028}b\\u{2029}c", not "0.1.0"']);
  assert.equal(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(short.problems[0]), false);
});

test('a VERSION holding a quote and a backslash shows them escaped', async () => {
  const r = await refusedByVersion('a"b\\c\n');
  assert.deepEqual(r.problems, ['the tag v0.1.0 holds VERSION "a\\"b\\\\c", not "0.1.0"']);
});

// Gives every folder under dir (dir included) owner read, write and search again, so it can be read and removed.
function reopen(dir) {
  if (!fs.existsSync(dir) || fs.lstatSync(dir).isSymbolicLink() || !fs.lstatSync(dir).isDirectory()) return;
  fs.chmodSync(dir, 0o755);
  for (const n of fs.readdirSync(dir)) reopen(path.join(dir, n));
}

test("an unpacked copy that cannot be hashed names the hash's problems after the differs line", async (t) => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    t.skip('running as an owner that ignores modes');
    return;
  }
  const { fetchVersion } = await load();
  const { repo, home } = setup();
  const versions = path.join(home, '.wideawake', 'versions');
  // Folders made under this mask can be written and entered but not listed, so the partial copy is written and cannot be hashed.
  const saved = process.umask(0o477);
  let r;
  try {
    r = await fetchVersion({ version: '0.1.0', from: repo, home });
  } finally {
    process.umask(saved);
    reopen(path.join(home, '.wideawake'));
  }
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.problems.length, 3, JSON.stringify(r.problems));
  assert.equal(r.problems[0], "the unpacked copy's hash differs from the tag's");
  const esc = versions.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(r.problems[1], new RegExp(`^${esc}/\\.0\\.1\\.0\\.partial-[^/]+: cannot be read \\(EACCES\\)$`));
  assert.equal(r.problems[2], 'no files to hash');
  assert.equal(fs.existsSync(path.join(versions, '0.1.0')), false);
});

test('under a umask of 077, every folder in the fetched copy is 0755', async () => {
  const { fetchVersion } = await load();
  const deep = { ...FILES, 'core/scripts/lib/deep/more/leaf.mjs': 'export const y = 2;\n' };
  const { repo, home } = setup(deep);
  const saved = process.umask(0o077);
  let r;
  try {
    r = await fetchVersion({ version: '0.1.0', from: repo, home });
  } finally {
    process.umask(saved);
  }
  assert.equal(r.ok, true, JSON.stringify(r));
  const dir = path.join(home, '.wideawake', 'versions', '0.1.0');
  const folders = [dir];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(d, e.name);
      folders.push(p);
      walk(p);
    }
  };
  walk(dir);
  assert.ok(folders.includes(path.join(dir, 'core/scripts/lib/deep/more')), 'the deep folder is in the copy');
  for (const f of folders) {
    assert.equal((fs.statSync(f).mode & 0o777).toString(8), '755', f);
  }
});
