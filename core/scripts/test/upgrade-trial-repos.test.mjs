// The rows of upgrade-trial.test.mjs about other repositories (shared with a group, with files git would
// store otherwise, on SHA-256), and about runs and folders that fail in rarer ways. A file of its own, so
// that the long rows run side by side.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gitIn, writeBlob } from '../lib/land-git.mjs';
import { cleanup, live } from '../lib/landing.mjs';
import { mkTmp, sh } from './land-kit.mjs';
import { MD_FILE, CANNOT, swap, version, project, withEdits, script, trial, passed, refused } from './upgrade-trial-kit.mjs';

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
