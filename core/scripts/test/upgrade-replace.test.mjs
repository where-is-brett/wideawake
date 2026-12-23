// A landing replaces the script that started it: a new file renamed over the old name, so the shell
// that is still reading the old one is not disturbed.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import * as landGit from '../lib/land-git.mjs';
import { materialize, removeWritten } from '../lib/landing.mjs';
import { KIT_FORMAT, mkTmp, sh, commit } from './land-kit.mjs';

const LANDING = pathToFileURL(path.resolve(import.meta.dirname, '..', 'lib', 'landing.mjs')).href;
const OLD = '#!/bin/sh\necho old\n';

// A repository on main holding scripts/land and one other file, and the landing's state for it.
function fixture() {
  const dir = mkTmp('replace-');
  sh(dir, 'init', '-q', '-b', 'main', `--object-format=${KIT_FORMAT}`);
  sh(dir, 'config', 'user.email', 'lead@example.test');
  sh(dir, 'config', 'user.name', 'Marlo Test');
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.writeFileSync(path.join(dir, 'scripts/land'), OLD);
  fs.chmodSync(path.join(dir, 'scripts/land'), 0o755);
  commit(dir, { 'a.txt': 'a\n' }, 'init');
  const c = { root: dir, mainTree: sh(dir, 'rev-parse', 'HEAD^{tree}').trim(), mergeAdded: new Set(), madeDirs: [], written: new Set(), created: new Set() };
  return { dir, c };
}
const at = (dir, p) => path.join(dir, p);
const inode = (dir, p) => fs.statSync(at(dir, p)).ino;
const blobOf = (dir, bytes) => {
  const f = path.join(mkTmp('blob-'), 'bytes');
  fs.writeFileSync(f, bytes);
  return sh(dir, 'hash-object', '-w', '--no-filters', f).trim();
};

test('a replaced file is a new file with the mode asked for', () => {
  const { dir, c } = fixture();
  sh(dir, 'config', 'core.autocrlf', 'true');
  // bytes that a filter, a line-ending conversion or a text decoding would change
  const bytes = Buffer.concat([Buffer.from('#!/bin/sh\r\necho new\n'), Buffer.from([0, 255, 13, 10])]);
  const oid = landGit.writeBlob(dir, bytes);
  const was = inode(dir, 'scripts/land');
  const plain = inode(dir, 'a.txt');
  const before = process.umask(0o077);
  try {
    materialize(c, new Map([['scripts/land', { oid, mode: '100755', replace: true }], ['a.txt', 'b\n']]));
  } finally {
    process.umask(before);
  }
  assert.notEqual(inode(dir, 'scripts/land'), was);
  assert.equal(fs.statSync(at(dir, 'scripts/land')).mode & 0o7777, 0o755);
  assert.deepEqual(fs.readFileSync(at(dir, 'scripts/land')), bytes);
  assert.equal(fs.existsSync(at(dir, 'scripts/.land.new')), false);
  // the .new file is replaceFile's own affair: an undo must never delete a file of that name
  assert.equal(c.created.has('scripts/.land.new'), false);
  // an edit without replace is written into the file that is there
  assert.equal(inode(dir, 'a.txt'), plain);
  assert.equal(fs.readFileSync(at(dir, 'a.txt'), 'utf8'), 'b\n');
});

// Runs a /bin/sh script that calls a Node child, which puts a longer text of `echo WRONG` lines in
// the script's place, by `how`. The script is far longer than a shell's read buffer and ends in
// `exit 7`; `exit 9` says the child failed.
function runWhileRewritten(how) {
  const dir = mkTmp('running-');
  const target = at(dir, 'scripts/land');
  const padding = '# the rest of the old script, which the shell has not read yet\n'.repeat(2000);
  const next = 'echo WRONG\n'.repeat(40000);
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.writeFileSync(target, `#!/bin/sh\n"$1" "$2" || exit 9\n${padding}exit 7\n`);
  fs.chmodSync(target, 0o755);
  fs.writeFileSync(at(dir, 'next'), next);
  const child = at(dir, 'child.mjs');
  fs.writeFileSync(child, [
    "import fs from 'node:fs';",
    `const root = ${JSON.stringify(dir)};`,
    "const bytes = fs.readFileSync(`${root}/next`);",
    how === 'replace'
      ? `import { replaceFile } from ${JSON.stringify(LANDING)};\nreplaceFile(root, 'scripts/land', bytes, 0o755);`
      : 'fs.writeFileSync(`${root}/scripts/land`, bytes);',
    '',
  ].join('\n'));
  const was = fs.statSync(target).ino;
  const r = spawnSync('/bin/sh', [target, process.execPath, child], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? '/tmp' }, maxBuffer: 1 << 26 });
  return { r, was, now: fs.statSync(target).ino, landed: fs.readFileSync(target, 'utf8') === next };
}

test('a shell reading the old file is not disturbed', () => {
  const { r, was, now, landed } = runWhileRewritten('replace');
  assert.equal(r.status, 7, r.stderr.slice(0, 2000));
  assert.equal(r.stdout.includes('WRONG'), false);
  assert.ok(landed, 'the script was replaced');
  assert.notEqual(now, was);
});

test('the same replacement written in place is seen by the shell', () => {
  const { r, was, now, landed } = runWhileRewritten('in place');
  assert.notEqual(r.status, 9, r.stderr.slice(0, 2000));
  assert.ok(landed, 'the script was written');
  assert.equal(now, was);
  assert.equal(r.status === 7 && !r.stdout.includes('WRONG'), false, 'the shell did not see the new text: the script is too short to prove anything');
  assert.ok(r.stdout.includes('WRONG'), 'the shell ran lines of the new text');
});

test('a .new file already there is refused, and left', () => {
  const { dir, c } = fixture();
  const oid = blobOf(dir, 'new\n');
  fs.writeFileSync(at(dir, 'scripts/.land.new'), 'someone else\n');
  const was = inode(dir, 'scripts/land');
  // the other edit comes first: nothing at all may be written
  const edits = new Map([['a.txt', 'b\n'], ['scripts/land', { oid, mode: '100755', replace: true }]]);
  assert.throws(() => materialize(c, edits), {
    message: 'refused: scripts/.land.new exists in the checkout, and the landing would write over it; delete it and run this again',
  });
  assert.equal(fs.readFileSync(at(dir, 'scripts/.land.new'), 'utf8'), 'someone else\n');
  assert.equal(fs.readFileSync(at(dir, 'scripts/land'), 'utf8'), OLD);
  assert.equal(inode(dir, 'scripts/land'), was);
  assert.equal(fs.readFileSync(at(dir, 'a.txt'), 'utf8'), 'a\n');
  assert.deepEqual([...c.created], []);
  assert.deepEqual([...c.written], []);
});

test('a stop between the write and the rename leaves nothing behind', () => {
  const { dir, c } = fixture();
  const oid = blobOf(dir, 'new\n');
  const was = inode(dir, 'scripts/land');
  let atTheStop = null;
  const rename = mock.method(fs, 'renameSync', () => {
    atTheStop = fs.existsSync(at(dir, 'scripts/.land.new'));
    throw new Error('stopped before the rename');
  });
  try {
    assert.throws(() => materialize(c, new Map([['scripts/land', { oid, mode: '100755', replace: true }]])), { message: 'stopped before the rename' });
  } finally {
    rename.mock.restore();
  }
  assert.equal(atTheStop, true, 'the .new file was written before the rename');
  assert.equal(fs.existsSync(at(dir, 'scripts/.land.new')), false, 'gone when materialize throws');
  removeWritten(c);
  assert.equal(fs.existsSync(at(dir, 'scripts/.land.new')), false);
  assert.equal(fs.readFileSync(at(dir, 'scripts/land'), 'utf8'), OLD);
  assert.equal(inode(dir, 'scripts/land'), was);
});

test('a .new file that appears after the check is refused, and left', () => {
  const { dir, c } = fixture();
  const oid = blobOf(dir, 'new\n');
  const was = inode(dir, 'scripts/land');
  const realMkdir = fs.mkdirSync;
  // materialize makes the folder after its checks and before it writes: another's file arrives there
  const mkdir = mock.method(fs, 'mkdirSync', (...args) => {
    fs.writeFileSync(at(dir, 'scripts/.land.new'), 'someone else\n');
    return realMkdir(...args);
  });
  try {
    assert.throws(() => materialize(c, new Map([['scripts/land', { oid, mode: '100755', replace: true }]])), { code: 'EEXIST' });
  } finally {
    mkdir.mock.restore();
  }
  removeWritten(c);
  assert.equal(fs.readFileSync(at(dir, 'scripts/.land.new'), 'utf8'), 'someone else\n');
  assert.equal(fs.readFileSync(at(dir, 'scripts/land'), 'utf8'), OLD);
  assert.equal(inode(dir, 'scripts/land'), was);
});
