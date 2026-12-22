// Every commit a branch brings is read for attribution lines, not only the landing message.
// Kit repositories, made-up data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sh, head, porcelain, refuses, succeeds, makeRepo, pieceRepo, prdBranchRepo, branch, commit, stream, PRD, RULINGS,
} from './land-kit.mjs';

const LINE = 'carries an attribution line \\(Co-Authored-By or Generated with\\)';
const BAD_BODY = 'work\n\nCo-Authored-By: A <a@example.com>';
const PRD_MORE = stream({ state: 'Building more. Updated 2026-11-27.' });
const shortId = (dir, ref) => sh(dir, 'rev-parse', ref).trim().slice(0, 7);
const refusedNaming = (dir, args, id, name) => {
  const h = head(dir);
  const p = porcelain(dir);
  refuses(dir, args, {}, new RegExp(`^land: refused: commit ${id} on ${name} ${LINE}$`));
  assert.equal(head(dir), h);
  assert.equal(porcelain(dir), p);
};

test('land piece: an attribution line in the body of a branch commit before Rulings is refused', () => {
  const dir = pieceRepo({ msg: BAD_BODY });
  refusedNaming(dir, ['piece', 'order-form'], shortId(dir, 'piece/order-form~1'), 'piece/order-form');
});

test('land piece: generated with in lower case in a subject is refused', () => {
  const dir = pieceRepo({ msg: 'generated with a tool' });
  refusedNaming(dir, ['piece', 'order-form'], shortId(dir, 'piece/order-form~1'), 'piece/order-form');
});

test('land piece: a later commit that rewords nothing leaves the line in history, and it is refused', () => {
  const dir = pieceRepo({ msg: BAD_BODY, tail: [{ files: { 'src/c.txt': 'c\n' }, msg: 'more work' }, RULINGS] });
  refusedNaming(dir, ['piece', 'order-form'], shortId(dir, 'piece/order-form~2'), 'piece/order-form');
});

test('land piece: two attributed commits, the refusal names the older one', () => {
  const dir = pieceRepo({ msg: BAD_BODY, tail: [{ files: { 'src/c.txt': 'c\n' }, msg: 'Generated with a tool' }, RULINGS] });
  refusedNaming(dir, ['piece', 'order-form'], shortId(dir, 'piece/order-form~2'), 'piece/order-form');
});

test('land piece: the line only in a merge commit message on the branch is refused, naming the merge', () => {
  const dir = pieceRepo({ tail: [] });
  branch(dir, 'side', [{ files: { 'src/s.txt': 's\n' }, msg: 'side work' }]);
  sh(dir, 'checkout', '-q', 'piece/order-form');
  sh(dir, 'merge', '-q', '--no-ff', '-m', 'Merge side\n\nCo-Authored-By: A <a@example.com>', 'side');
  const id = shortId(dir, 'HEAD');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  refusedNaming(dir, ['piece', 'order-form'], id, 'piece/order-form');
});

test('land prd: a repository log output encoding does not blind the read of the branch commits', () => {
  const dir = makeRepo();
  branch(dir, 'stream/tea-stand', [{ files: { [PRD]: PRD_MORE }, msg: BAD_BODY }]);
  sh(dir, 'config', 'i18n.logOutputEncoding', 'UTF-16');
  refusedNaming(dir, ['prd', 'tea-stand'], shortId(dir, 'stream/tea-stand'), 'stream/tea-stand');
});

test('land piece: a repository with a UTF-16 log output encoding is refused, whatever the line (pinned as found)', () => {
  const dir = pieceRepo();
  sh(dir, 'config', 'i18n.logOutputEncoding', 'UTF-16');
  refuses(dir, ['piece', 'order-form'], {}, /^land: refused: land piece order-form: the branch does not end in a "Rulings: order-form" commit$/);
});

test('land prd: an attribution line on stream/tea-stand is refused, naming the branch', () => {
  const dir = makeRepo();
  branch(dir, 'stream/tea-stand', [{ files: { [PRD]: PRD_MORE }, msg: BAD_BODY }]);
  refusedNaming(dir, ['prd', 'tea-stand'], shortId(dir, 'stream/tea-stand'), 'stream/tea-stand');
});

test('land outside: an attribution line in a branch commit is refused', () => {
  const dir = makeRepo({ yaml: { extra: 'outside:\n  - poc/\n' } });
  branch(dir, 'outside/tweak', [{ files: { 'poc/a.js': 'a\n' }, msg: BAD_BODY }]);
  refusedNaming(dir, ['outside', 'tweak', '-m', 'Add the proof of concept'], shortId(dir, 'outside/tweak'), 'outside/tweak');
});

test('a commit that main carried before the branch was made is not the branch\'s: it lands', () => {
  const dir = makeRepo();
  commit(dir, { 'src/m.txt': 'm\n' }, BAD_BODY);
  branch(dir, 'stream/tea-stand', [{ files: { [PRD]: PRD_MORE }, msg: 'prd work' }]);
  succeeds(dir, ['prd', 'tea-stand'], {});
});

test('a branch that merged main after main took an attributed commit lands: main\'s commits are not the branch\'s', () => {
  const dir = makeRepo();
  branch(dir, 'stream/tea-stand', [{ files: { [PRD]: PRD_MORE }, msg: 'prd work' }]);
  commit(dir, { 'src/m.txt': 'm\n' }, BAD_BODY);
  sh(dir, 'checkout', '-q', 'stream/tea-stand');
  sh(dir, 'merge', '-q', '--no-ff', '-m', 'Merge main into the stream', 'main');
  sh(dir, 'checkout', '-q', 'main');
  succeeds(dir, ['prd', 'tea-stand'], {});
});

test('a clean branch lands (control)', () => {
  const dir = prdBranchRepo();
  succeeds(dir, ['prd', 'tea-stand'], {});
  const d2 = pieceRepo();
  succeeds(d2, ['piece', 'order-form'], {});
});
