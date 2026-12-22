import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listText, hashEntries, dirHash, treeHash, hardGit, PATH_RE } from '../lib/version.mjs';
import * as versionLib from '../lib/version.mjs';
import { gitIn, writeTree, makeRepo, sha } from './version-kit.mjs';

const made = [];
function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wideawake-version-'));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

const S1 = sha('one');
const S2 = sha('two');
const entry = (p, mode = '100644', s = S1) => ({ path: p, mode, sha256: s });

test('listText is one sorted line per file: mode, sha256, path', () => {
  const entries = [entry('b/x', '100755', S2), entry('a.txt', '100644', S1)];
  assert.equal(listText(entries), `100644 ${S1} a.txt\n100755 ${S2} b/x\n`);
});

test('hashEntries is sha256 over listText', () => {
  const entries = [entry('b/x', '100755', S2), entry('a.txt', '100644', S1)];
  const { hash, problems } = hashEntries(entries);
  assert.deepEqual(problems, []);
  assert.equal(hash, 'sha256:' + createHash('sha256').update(listText(entries)).digest('hex'));
});

test('CHANGELOG.md at the root is not hashed; anywhere else it is', () => {
  const base = [entry('a.txt'), entry('b.txt', '100755', S2)];
  const before = hashEntries(base).hash;
  assert.ok(before);
  assert.equal(hashEntries([...base, entry('CHANGELOG.md', '100644', S2)]).hash, before);
  assert.notEqual(hashEntries([...base, entry('core/CHANGELOG.md', '100644', S2)]).hash, before);
});

const BAD_NAME = 'a file name the hash does not take';
const BAD_CASES = [
  ['a space in a name', [entry('a b')], ['a b: ' + BAD_NAME]],
  ['a parent segment first', [entry('../x')], ['../x: ' + BAD_NAME]],
  ['a parent segment inside', [entry('x/../y')], ['x/../y: ' + BAD_NAME]],
  ['an absolute path', [entry('/abs')], ['/abs: ' + BAD_NAME]],
  ['an empty segment', [entry('a//b')], ['a//b: ' + BAD_NAME]],
  ['a dot segment', [entry('./a')], ['./a: ' + BAD_NAME]],
  ['the link mode', [entry('x', '120000')], ['x: mode 120000 is not hashed (links and submodules are refused)']],
  ['a mode with group write', [entry('x', '100664')], ['x: mode 100664 is not hashed (links and submodules are refused)']],
  ['a path given twice', [entry('x'), entry('x', '100644', S2)], ['x: listed twice']],
  ['an empty list', [], ['no files to hash']],
];
test('a bad path, mode, duplicate or empty list is a problem and no hash', () => {
  for (const [name, entries, expected] of BAD_CASES) {
    const result = hashEntries(entries);
    assert.equal(result.hash, null, name);
    assert.deepEqual(result.problems, expected, name);
  }
});

test('a segment starting with a dash is hashed', () => {
  const entries = [entry('-sx'), entry('a/-q')];
  const result = hashEntries(entries);
  assert.deepEqual(result.problems, []);
  assert.match(result.hash ?? '', /^sha256:[0-9a-f]{64}$/);
  const dir = tmp();
  writeTree(dir, { '-sx': 'one', 'a/-q': 'one' });
  const fromDir = dirHash(dir);
  assert.deepEqual(fromDir.problems, []);
  assert.equal(fromDir.hash, result.hash);
});

test('every path this repository tracks is a name the hash takes', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const top = hardGit(here, ['rev-parse', '--show-toplevel']).replace(/\n$/, '');
  const paths = hardGit(top, ['ls-files', '-z']).split('\0').filter((p) => p !== '');
  assert.ok(paths.length > 0, 'no tracked paths');
  for (const p of paths) {
    assert.ok(PATH_RE.test(p), `${JSON.stringify(p)} is not a name the hash takes`);
    assert.ok(!p.split('/').some((s) => s === '.' || s === '..'), `${JSON.stringify(p)} holds a . or .. segment`);
  }
});

test('dirHash: the same files give the same hash whatever order they were written in', () => {
  const one = tmp();
  const two = tmp();
  writeTree(one, { 'a.txt': 'alpha', 'z/b.txt': 'beta', 'm/c.txt': 'gamma' });
  writeTree(two, { 'm/c.txt': 'gamma', 'z/b.txt': 'beta', 'a.txt': 'alpha' });
  const first = dirHash(one);
  assert.deepEqual(first.problems, []);
  assert.match(first.hash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(dirHash(two).hash, first.hash);
});

test('dirHash: a changed byte, a renamed file, an added file, or the owner-execute bit each change the hash', () => {
  const files = { 'a.txt': 'alpha', 'b.txt': { text: 'beta', mode: 0o644 } };
  const base = tmp();
  writeTree(base, files);
  const baseHash = dirHash(base).hash;
  assert.ok(baseHash);

  const changed = tmp();
  writeTree(changed, { ...files, 'a.txt': 'alphb' });
  const renamed = tmp();
  writeTree(renamed, { 'a2.txt': 'alpha', 'b.txt': { text: 'beta', mode: 0o644 } });
  const added = tmp();
  writeTree(added, { ...files, 'c.txt': 'gamma' });
  const executable = tmp();
  writeTree(executable, { ...files, 'b.txt': { text: 'beta', mode: 0o755 } });

  const hashes = [changed, renamed, added, executable].map((d) => dirHash(d).hash);
  for (const h of hashes) {
    assert.ok(h);
    assert.notEqual(h, baseHash);
  }
  assert.equal(new Set(hashes).size, 4);
});

test('dirHash: group and other bits do not change the hash', () => {
  const hashWith = (mode) => {
    const dir = tmp();
    writeTree(dir, { 'a.txt': { text: 'alpha', mode } });
    return dirHash(dir).hash;
  };
  assert.ok(hashWith(0o644));
  assert.equal(hashWith(0o644), hashWith(0o664));
  assert.equal(hashWith(0o755), hashWith(0o700));
  assert.notEqual(hashWith(0o644), hashWith(0o755));
});

test('dirHash: a link to a file and a link to a folder are refused, naming the path', () => {
  const toFile = tmp();
  writeTree(toFile, { 'real.txt': 'alpha' });
  fs.symlinkSync('real.txt', path.join(toFile, 'ln'));
  const a = dirHash(toFile);
  assert.equal(a.hash, null);
  assert.deepEqual(a.problems, ['ln: is a link']);

  const toDir = tmp();
  writeTree(toDir, { 'real/inner.txt': 'alpha' });
  fs.symlinkSync('real', path.join(toDir, 'dl'));
  const b = dirHash(toDir);
  assert.equal(b.hash, null);
  assert.deepEqual(b.problems, ['dl: is a link']);
});

test('dirHash: empty folders are not hashed', () => {
  const plain = tmp();
  writeTree(plain, { 'a.txt': 'alpha' });
  const withEmpty = tmp();
  writeTree(withEmpty, { 'a.txt': 'alpha' });
  fs.mkdirSync(path.join(withEmpty, 'empty', 'deeper'), { recursive: true });
  assert.ok(dirHash(plain).hash);
  assert.equal(dirHash(withEmpty).hash, dirHash(plain).hash);
});

const TAG_FILES = {
  'core/pages/method.md': 'How the tea stand brews.\n',
  'core/scripts/status.mjs': 'export const status = 1;\n',
  'bin/run': { text: '#!/bin/sh\necho brew\n', mode: 0o755 },
  'CHANGELOG.md': '0.1.0: first\n',
};

test('treeHash of a tag equals dirHash of the same files written out', () => {
  const repo = tmp();
  makeRepo(repo, TAG_FILES, 'v0.1.0');
  const tree = treeHash(repo, 'v0.1.0');
  assert.deepEqual(tree.problems, []);
  assert.match(tree.commit, /^[0-9a-f]{40}$/);

  const out = tmp();
  writeTree(out, TAG_FILES);
  const dir = dirHash(out);
  assert.deepEqual(dir.problems, []);
  assert.equal(tree.hash, dir.hash);

  // The scoped pair: only core/ and VERSION. TAG_FILES itself is left alone.
  const scopedFiles = {
    'core/pages/method.md': TAG_FILES['core/pages/method.md'],
    'core/scripts/status.mjs': TAG_FILES['core/scripts/status.mjs'],
    VERSION: '0.1.0\n',
  };
  const scopedRepo = tmp();
  makeRepo(scopedRepo, { ...TAG_FILES, VERSION: '0.1.0\n' }, 'v0.1.0');
  const scopedTree = treeHash(scopedRepo, 'v0.1.0', { scope: true });
  assert.deepEqual(scopedTree.problems, []);
  const scopedOut = tmp();
  writeTree(scopedOut, scopedFiles);
  assert.equal(scopedTree.hash, dirHash(scopedOut).hash);
});

test('treeHash refuses a link in the tree', () => {
  const repo = tmp();
  makeRepo(repo, { 'a.txt': 'alpha' });
  fs.symlinkSync('a.txt', path.join(repo, 'lnk'));
  gitIn(repo, 'add', 'lnk');
  gitIn(repo, 'commit', '-m', 'a link');
  const result = treeHash(repo, 'HEAD');
  assert.equal(result.hash, null);
  assert.deepEqual(result.problems, ['lnk: mode 120000 is not hashed (links and submodules are refused)']);
});

test('treeHash names a rev that does not resolve', () => {
  const repo = tmp();
  makeRepo(repo, { 'a.txt': 'alpha' });
  const result = treeHash(repo, 'v9.9.9');
  assert.equal(result.hash, null);
  assert.equal(result.commit, null);
  assert.deepEqual(result.problems, ['no commit at v9.9.9']);
});

test('hardGit ignores GIT_DIR and replace refs', () => {
  const repo = tmp();
  makeRepo(repo, { 'a.txt': 'original\n', 'b.txt': 'other\n' });
  const before = treeHash(repo, 'HEAD');
  assert.deepEqual(before.problems, []);
  assert.ok(before.hash);

  const blobA = gitIn(repo, 'rev-parse', 'HEAD:a.txt').trim();
  const blobB = gitIn(repo, 'rev-parse', 'HEAD:b.txt').trim();
  gitIn(repo, 'replace', blobA, blobB);

  const second = tmp();
  makeRepo(second, { 'z.txt': 'zed\n' });

  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(second, '.git');
  try {
    const after = treeHash(repo, 'HEAD');
    assert.deepEqual(after.problems, []);
    assert.equal(after.hash, before.hash);
    assert.equal(after.commit, before.commit);
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved;
  }
});

// ---- readVersion: the one scoped read, whose hash and problems are those of dirHash(dir, { scope: true }) ----

const IN_VERSION = {
  VERSION: '0.1.0\n',
  'core/pages/method.md': 'How the tea stand brews.\n',
  'core/scripts/status.mjs': { text: '#!/usr/bin/env node\nexport const status = 1;\n', mode: 0o755 },
  'core/templates/a-b/c.txt': { text: Buffer.from([0x00, 0xff, 0x7f, 0x80, 0x0a]), mode: 0o644 },
};

function readerHere() {
  assert.equal(typeof versionLib.readVersion, 'function', 'version.mjs exports readVersion');
  return versionLib.readVersion;
}

// readVersion and the scoped dirHash agree row for row; returns what readVersion gave.
function sameAsScoped(dir, name) {
  const readVersion = readerHere();
  const got = readVersion(dir);
  const want = dirHash(dir, { scope: true });
  assert.equal(got.hash, want.hash, `${name}: the hash`);
  assert.deepEqual(got.problems, want.problems, `${name}: the problems`);
  return got;
}

test('readVersion: on a good version it gives the scoped hash and each in-scope file with its mode and exact bytes', () => {
  readerHere();
  const dir = tmp();
  writeTree(dir, IN_VERSION);
  fs.mkdirSync(path.join(dir, 'core', 'empty', 'deeper'), { recursive: true });
  const got = sameAsScoped(dir, 'a good version');
  assert.deepEqual(got.problems, []);
  assert.match(got.hash, /^sha256:[0-9a-f]{64}$/);
  assert.ok(got.files instanceof Map, 'files is a Map');
  assert.deepEqual([...got.files.keys()].sort(), ['VERSION', 'core/pages/method.md', 'core/scripts/status.mjs', 'core/templates/a-b/c.txt']);
  const modes = { VERSION: '100644', 'core/pages/method.md': '100644', 'core/scripts/status.mjs': '100755', 'core/templates/a-b/c.txt': '100644' };
  for (const [p, file] of got.files) {
    assert.equal(file.mode, modes[p], `${p}: mode`);
    assert.ok(Buffer.isBuffer(file.bytes), `${p}: bytes is a Buffer`);
    assert.ok(file.bytes.equals(fs.readFileSync(path.join(dir, p))), `${p}: the exact bytes`);
  }
});

test('readVersion: a file outside the version is a problem, as the scoped dirHash gives it', () => {
  readerHere();
  const dir = tmp();
  writeTree(dir, { ...IN_VERSION, 'other.txt': 'stray', 'CHANGELOG.md': '0.1.0: first\n', 'docs/note.md': 'note' });
  const got = sameAsScoped(dir, 'files outside the version');
  assert.equal(got.hash, null);
  assert.deepEqual(got.problems, ['CHANGELOG.md: not in the version', 'docs/note.md: not in the version', 'other.txt: not in the version']);
});

test('readVersion: a link, to a file or to a folder, is refused', () => {
  readerHere();
  const dir = tmp();
  writeTree(dir, IN_VERSION);
  fs.symlinkSync('method.md', path.join(dir, 'core', 'pages', 'ln'));
  fs.symlinkSync('pages', path.join(dir, 'core', 'dl'));
  const got = sameAsScoped(dir, 'links');
  assert.equal(got.hash, null);
  assert.deepEqual(got.problems, ['core/dl: is a link', 'core/pages/ln: is a link']);
});

test('readVersion: a missing VERSION and a missing core/ are refused', () => {
  readerHere();
  const noVersion = tmp();
  writeTree(noVersion, Object.fromEntries(Object.entries(IN_VERSION).filter(([p]) => p !== 'VERSION')));
  const a = sameAsScoped(noVersion, 'no VERSION');
  assert.equal(a.hash, null);
  assert.deepEqual(a.problems, ['VERSION: missing from the version']);

  const noCore = tmp();
  writeTree(noCore, { VERSION: '0.1.0\n' });
  const b = sameAsScoped(noCore, 'no core/');
  assert.equal(b.hash, null);
  assert.deepEqual(b.problems, ['core/: missing from the version']);

  const empty = tmp();
  const c = sameAsScoped(empty, 'an empty folder');
  assert.equal(c.hash, null);
  assert.ok(c.problems.length > 0);
});

test('readVersion: a folder that cannot be read, and a folder that is not there, are refused', { skip: process.getuid?.() === 0 }, () => {
  readerHere();
  const dir = tmp();
  writeTree(dir, IN_VERSION);
  const locked = path.join(dir, 'core', 'pages');
  fs.chmodSync(locked, 0o000);
  try {
    const got = sameAsScoped(dir, 'an unreadable folder');
    assert.equal(got.hash, null);
    assert.equal(got.problems.length, 1);
    assert.match(got.problems[0], /cannot be read/);
  } finally {
    fs.chmodSync(locked, 0o755);
  }
  const gone = sameAsScoped(path.join(dir, 'nothing-here'), 'a folder that is not there');
  assert.equal(gone.hash, null);
  assert.match(gone.problems[0], /cannot be read/);
});

test('readVersion: a file name the hash does not take, and a file that is not a regular file, are refused', () => {
  readerHere();
  const named = tmp();
  writeTree(named, { ...IN_VERSION, 'core/a b.txt': 'one' });
  const a = sameAsScoped(named, 'a name with a space');
  assert.equal(a.hash, null);
  assert.deepEqual(a.problems, ['core/a b.txt: a file name the hash does not take']);

  const fifo = tmp();
  writeTree(fifo, IN_VERSION);
  execFileSync('/usr/bin/mkfifo', [path.join(fifo, 'core', 'pipe')]);
  const b = sameAsScoped(fifo, 'a named pipe');
  assert.equal(b.hash, null);
  assert.deepEqual(b.problems, ['core/pipe: is not a regular file']);
});

test('readVersion: the group and other bits do not change its hash, and the owner-execute bit does', () => {
  const readVersion = readerHere();
  const hashWith = (mode) => {
    const dir = tmp();
    writeTree(dir, { ...IN_VERSION, 'core/scripts/status.mjs': { text: 'x\n', mode } });
    return readVersion(dir).hash;
  };
  assert.ok(hashWith(0o755));
  assert.equal(hashWith(0o755), hashWith(0o700));
  assert.equal(hashWith(0o644), hashWith(0o664));
  assert.notEqual(hashWith(0o644), hashWith(0o755));
});
