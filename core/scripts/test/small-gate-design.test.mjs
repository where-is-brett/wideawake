// land design brings the branch in as a merge when the branch holds only its PRD and its design doc.
// Kit repositories, made-up data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  sh, head, porcelain, refuses, succeeds, designRepo, show, PRD, DOC, RULINGS, hook, mkTmp, land, lockDir, commit,
} from './land-kit.mjs';

const ONLY_TWO = { files: { 'src/b.txt': null } };
const parents = (dir) => sh(dir, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ').slice(1);
const tipOf = (dir, ref) => sh(dir, 'rev-parse', ref).trim();
const noMergeHead = (dir) => assert.throws(() => sh(dir, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'));
const stamped = (dir) => assert.match(show(dir, 'HEAD', PRD), /\| agreed \| lead \|  \| lead, 2026-12-01, [0-9a-f]{7} \|/);

test('land design: a branch with only its PRD and doc is a merge: parents are old main and the branch tip', () => {
  const dir = designRepo(ONLY_TWO);
  const oldMain = head(dir);
  const tip = tipOf(dir, 'piece/order-form');
  succeeds(dir, ['design', 'order-form'], {});
  assert.deepEqual(parents(dir), [oldMain, tip]);
  stamped(dir);
  assert.match(show(dir, 'HEAD', PRD), new RegExp(`lead, 2026-12-01, ${tip.slice(0, 7)}`));
  assert.equal(show(dir, 'HEAD', DOC), '# Design\n');
  assert.equal(porcelain(dir), '');
});

test('land design: bringing main into the piece branch afterwards is a clean merge', () => {
  const dir = designRepo(ONLY_TWO);
  succeeds(dir, ['design', 'order-form'], {});
  sh(dir, 'checkout', '-q', 'piece/order-form');
  sh(dir, 'merge', '-q', '--no-edit', 'main');
  assert.equal(sh(dir, 'diff', '--name-only', '--diff-filter=U'), '');
  noMergeHead(dir);
});

test('land design: after the merge a Rulings commit on the branch lands with land piece', () => {
  const dir = designRepo(ONLY_TWO);
  succeeds(dir, ['design', 'order-form'], {});
  sh(dir, 'checkout', '-q', 'piece/order-form');
  sh(dir, 'merge', '-q', '--no-edit', 'main');
  sh(dir, 'commit', '-q', '--allow-empty', ...RULINGS.msgs.flatMap((m) => ['-m', m]));
  sh(dir, 'checkout', '-q', 'main');
  succeeds(dir, ['piece', 'order-form'], {});
});

test('land design: a branch that also adds notes.txt keeps one parent, with the tree main plus the PRD and doc', () => {
  const dir = designRepo({ files: { 'notes.txt': 'n\n' } });
  const oldMain = head(dir);
  succeeds(dir, ['design', 'order-form'], {});
  assert.deepEqual(parents(dir), [oldMain]);
  stamped(dir);
  assert.equal(show(dir, 'HEAD', DOC), '# Design\n');
  assert.throws(() => sh(dir, 'cat-file', '-e', 'HEAD:notes.txt'));
  assert.throws(() => sh(dir, 'cat-file', '-e', 'HEAD:src/b.txt'));
});

test('land design: an attribution line on a commit of a PRD-and-doc branch is refused, main unchanged', () => {
  const dir = designRepo(ONLY_TWO);
  sh(dir, 'checkout', '-q', 'piece/order-form');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'more\n\nCo-Authored-By: A <a@example.com>');
  const id = tipOf(dir, 'HEAD').slice(0, 7);
  sh(dir, 'checkout', '-q', 'main');
  refuses(dir, ['design', 'order-form'], {}, new RegExp(`^land: refused: commit ${id} on piece/order-form carries an attribution line \\(Co-Authored-By or Generated with\\)$`));
});

test('land design: a refusal by the rules after the merge started leaves main, the checkout and the index as before', () => {
  const dir = designRepo(ONLY_TWO);
  const h = head(dir);
  const p = porcelain(dir);
  const idx = sh(dir, 'diff', '--cached');
  refuses(dir, ['design', 'order-form', '-m', 'Land design\n\nPrincipal-words: order-form#T1: "yes please" (2026-11-27)'], {}, /covers no change/);
  assert.equal(head(dir), h);
  assert.equal(porcelain(dir), p);
  assert.equal(sh(dir, 'diff', '--cached'), idx);
  noMergeHead(dir);
  // the merge had started, and the refusal undid it: only the undo writes this reflog entry
  assert.equal(sh(dir, 'reflog', '-1', '--format=%gs', 'HEAD').trim(), `reset: moving to ${h}`);
});

test('land design (merge path): a failing pre-commit hook is refused, and nothing is left of the merge', () => {
  const dir = designRepo(ONLY_TWO);
  hook(dir, 'pre-commit', 'exit 1');
  refuses(dir, ['design', 'order-form'], {}, /git commit failed/);
  assert.equal(fs.existsSync(path.join(dir, DOC)), false);
});

test('land design (merge path): a filter attribute on the design doc is refused with the exact line', () => {
  const dir = designRepo({ ...ONLY_TWO, repo: { extra: { '.gitattributes': 'docs/superpowers/specs/*.md filter=fake\n' } } });
  const env = { HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') };
  refuses(dir, ['design', 'order-form'], env, new RegExp(`^land: refused: ${DOC.replaceAll('.', '\\.')} has a filter attribute, and the landing does not write or read filtered files$`));
  assert.equal(fs.existsSync(path.join(dir, DOC)), false);
});

test('land design (merge path): a hook that puts a link where the specs folder was, then fails, leaves the file the link points at', () => {
  const outside = mkTmp('outside-');
  const file = path.join(outside, path.posix.basename(DOC));
  fs.writeFileSync(file, 'outside\n');
  fs.utimesSync(file, 1e9, 1e9);
  const stamp = fs.statSync(file).mtimeMs;
  const dir = designRepo(ONLY_TWO);
  hook(dir, 'pre-commit', `set -e\nrm -rf docs/superpowers/specs\nln -s '${outside}' docs/superpowers/specs\nexit 1`);
  const h = head(dir);
  const r = land(dir, ['design', 'order-form']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const rest = (r.stdout + r.stderr).trim().split('\n').filter((l) => !l.startsWith('land: left untracked: '));
  assert.equal(rest.length, 1, rest.join(' | '));
  assert.match(rest[0], /^land: error: git commit failed: exit status 1$/);
  assert.equal(head(dir), h);
  assert.equal(fs.readFileSync(file, 'utf8'), 'outside\n', 'the file outside survives');
  assert.equal(fs.statSync(file).mtimeMs, stamp);
  noMergeHead(dir);
  assert.equal(fs.existsSync(lockDir(dir)), false);
});

test('land design (merge path): a branch that changes only the PRD mode is refused by the tree check', () => {
  const dir = designRepo(ONLY_TWO);
  sh(dir, 'checkout', '-q', 'piece/order-form');
  sh(dir, 'update-index', '--chmod=+x', PRD);
  sh(dir, 'commit', '-q', '-m', 'make the PRD executable');
  sh(dir, 'checkout', '-q', '-f', 'main');
  sh(dir, 'reset', '-q', '--hard');
  refuses(dir, ['design', 'order-form'], {}, /does not give the tree land design reads/);
});

test('land design: a branch that moved on and then brings main in is a true three-way merge, and lands with land piece', () => {
  const dir = designRepo(ONLY_TWO);
  const pieceTip = tipOf(dir, 'piece/order-form');
  succeeds(dir, ['design', 'order-form'], {});
  const landing = sh(dir, 'rev-list', '--parents', '-n', '1', 'main').trim();
  commit(dir, { 'src/m.txt': 'm\n' }, 'main moves on');
  sh(dir, 'checkout', '-q', 'piece/order-form');
  commit(dir, { 'src/b.txt': 'b\n' }, 'build');
  sh(dir, 'merge', '-q', '--no-edit', 'main');
  assert.equal(sh(dir, 'diff', '--name-only', '--diff-filter=U'), '');
  noMergeHead(dir);
  assert.equal(parents(dir).length, 2, 'a merge commit, not a fast-forward');
  assert.equal(landing.split(' ')[2], pieceTip, 'the landing commit has the piece tip as its second parent');
  stamped(dir);
  sh(dir, 'commit', '-q', '--allow-empty', ...RULINGS.msgs.flatMap((m) => ['-m', m]));
  sh(dir, 'checkout', '-q', 'main');
  succeeds(dir, ['piece', 'order-form'], {});
});
