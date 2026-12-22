// The rows are judged from main to the merged tree too, so a
// row that stands only on an old branch commit is not landed. Kit repositories, made-up data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeRepo, branch, succeeds, refuses, commit, sh, head, message, show, stream, row, landYaml, writeStatus,
  PRD, DOC, AGREED, RULINGS,
} from './land-kit.mjs';

const CUPDOC = 'docs/superpowers/specs/2026-11-26-cup-note-design.md';
const ONEDOC = 'docs/superpowers/specs/2026-11-26-cup-one-design.md';
const LINE = 'land: refused: the row of cup-note is set to agreed, which only scripts/land writes';
const refusedWith = (dir, args, line) => {
  const r = refuses(dir, args, {});
  assert.equal((r.stdout + r.stderr).trim(), line);
};

const CUP = row('cup-note', { status: 'agreed', agreed: AGREED, doc: CUPDOC });
const [ONE, TWO, THREE, ORDER] = ['cup-one', 'cup-two', 'cup-three', 'order-form'].map((p) => row(p));
const ROWS = [ONE, TWO, THREE, ORDER];
const LATER = 'Building more. Updated 2026-11-27.';

// stream/tea-stand: a commit that adds the agreed row at the top, then one that takes it out; landed
// by land prd, so the first commit is in main's history. Returns that commit.
function hideByPrd(dir, rows) {
  sh(dir, 'checkout', '-q', '-b', 'stream/tea-stand');
  commit(dir, { [PRD]: stream({ rows: [CUP, ...rows] }) }, 'try');
  const middle = head(dir);
  commit(dir, { [PRD]: stream({ rows, state: LATER }) }, 'take it out');
  sh(dir, 'checkout', '-q', 'main');
  succeeds(dir, ['prd', 'tea-stand'], {});
  return middle;
}
// The second branch starts at that commit, so the merge base already holds the row.
function restart(dir, name, middle, files) {
  sh(dir, 'checkout', '-q', '-B', name, middle);
  commit(dir, files, 'move the row');
  sh(dir, 'checkout', '-q', 'main');
}

test('finding 5 (hostile 5): a row agreed only on an old branch commit does not land by land prd', () => {
  const dir = makeRepo({ rows: ROWS, extra: { [CUPDOC]: '# Design\n' } });
  const middle = hideByPrd(dir, ROWS);
  restart(dir, 'stream/tea-stand', middle, { [PRD]: stream({ rows: [...ROWS, CUP] }) });
  refusedWith(dir, ['prd', 'tea-stand'], LINE);
});

test('finding 5: a commit that land design put into main\'s history does not give an agreed row to land prd', () => {
  const dir = makeRepo({ rows: ROWS, extra: { [CUPDOC]: '# Design\n' } });
  sh(dir, 'checkout', '-q', '-b', 'piece/order-form');
  commit(dir, { [PRD]: stream({ rows: [CUP, ...ROWS] }) }, 'try');
  const middle = head(dir);
  commit(dir, { [PRD]: stream({ rows: [ONE, TWO, THREE, row('order-form', { doc: DOC })] }), [DOC]: '# Design\n' }, 'design');
  sh(dir, 'checkout', '-q', 'main');
  succeeds(dir, ['design', 'order-form'], {});
  restart(dir, 'stream/tea-stand', middle, { [PRD]: stream({ rows: [ONE, CUP, TWO, THREE, ORDER] }) });
  refusedWith(dir, ['prd', 'tea-stand'], LINE);
});

test('finding 5: the same trick does not land by land design', () => {
  const dir = makeRepo({ rows: ROWS, extra: { [CUPDOC]: '# Design\n' } });
  const middle = hideByPrd(dir, ROWS);
  restart(dir, 'piece/order-form', middle, { [PRD]: stream({ rows: [ONE, TWO, THREE, row('order-form', { doc: DOC }), CUP] }), [DOC]: '# Design\n' });
  refusedWith(dir, ['design', 'order-form'], LINE);
});

test('finding 5: the same trick does not land by land piece', () => {
  const order = row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC });
  const rows = [ONE, TWO, THREE, order];
  const dir = makeRepo({ rows, extra: { [CUPDOC]: '# Design\n', [DOC]: '# Design\n' } });
  const middle = hideByPrd(dir, rows);
  restart(dir, 'piece/order-form', middle, { [PRD]: stream({ rows: [ONE, CUP, TWO, THREE, order] }), 'src/b.txt': 'b\n' });
  sh(dir, 'checkout', '-q', 'piece/order-form');
  sh(dir, 'commit', '-q', '--allow-empty', ...RULINGS.msgs.flatMap((m) => ['-m', m]));
  sh(dir, 'checkout', '-q', 'main');
  refusedWith(dir, ['piece', 'order-form'], LINE);
});

// ---- controls: a branch cut before another piece was agreed on main still lands ----

// cup-one becomes agreed on main after the branch was cut.
function agreeOnMain(dir, rows) {
  const agreed = row('cup-one', { status: 'agreed', agreed: AGREED, doc: ONEDOC });
  const now = rows.map((r) => (r === ONE ? agreed : r));
  commit(dir, { [PRD]: stream({ rows: now }), [ONEDOC]: '# Design\n' }, 'agree cup-one');
  writeStatus(dir);
  commit(dir, {}, 'status');
}
const stillAgreed = (dir) => assert.match(show(dir, 'HEAD', PRD), /\| cup-one \| agreed \| lead \|  \| lead, 2026-11-26, abcdef1 \|/);

test('finding 5 control: an ordinary land prd cut before another piece was agreed still lands', () => {
  const dir = makeRepo({ rows: ROWS });
  branch(dir, 'stream/tea-stand', [{ files: { [PRD]: stream({ rows: ROWS, state: LATER }) }, msg: 'prd' }]);
  agreeOnMain(dir, ROWS);
  succeeds(dir, ['prd', 'tea-stand'], {});
  stillAgreed(dir);
  assert.ok(show(dir, 'HEAD', PRD).includes(LATER));
});

for (const [shape, more] of [['merged in', {}], ['copied in', { 'src/b.txt': 'b\n' }]]) {
  test(`finding 5 control: an ordinary land design (${shape}) cut before another piece was agreed still lands`, () => {
    const dir = makeRepo({ rows: ROWS });
    const mine = [ONE, TWO, THREE, row('order-form', { doc: DOC })];
    branch(dir, 'piece/order-form', [{ files: { [PRD]: stream({ rows: mine }), [DOC]: '# Design\n', ...more }, msg: 'design' }]);
    agreeOnMain(dir, ROWS);
    succeeds(dir, ['design', 'order-form'], {});
    stillAgreed(dir);
    assert.match(show(dir, 'HEAD', PRD), /\| order-form \| agreed \| lead \|  \| lead, 2026-12-01, /);
  });
}

test('finding 5 control: an ordinary land piece cut before another piece was agreed still lands', () => {
  const rows = [ONE, TWO, THREE, row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })];
  const dir = makeRepo({ rows, extra: { [DOC]: '# Design\n' } });
  branch(dir, 'piece/order-form', [{ files: { 'src/b.txt': 'b\n' }, msg: 'work' }, RULINGS]);
  agreeOnMain(dir, rows);
  succeeds(dir, ['piece', 'order-form'], {});
  stillAgreed(dir);
  assert.match(show(dir, 'HEAD', PRD), /\| order-form \| landed \|/);
});

test('finding 5 control: an ordinary land outside cut before another piece was agreed still lands', () => {
  const yaml = { extra: 'outside:\n  - poc/\n' };
  const dir = makeRepo({ yaml, rows: ROWS });
  assert.equal(show(dir, 'HEAD', 'wideawake.yaml'), landYaml(yaml));
  branch(dir, 'outside/tweak', [{ files: { 'poc/a.js': 'a\n' }, msg: 'outside work' }]);
  agreeOnMain(dir, ROWS);
  succeeds(dir, ['outside', 'tweak', '-m', 'Add the proof of concept\n\nReviewed-by: Test Lead'], {});
  stillAgreed(dir);
  assert.equal(show(dir, 'HEAD', 'poc/a.js'), 'a\n');
  assert.match(message(dir), /Add the proof of concept/);
});
