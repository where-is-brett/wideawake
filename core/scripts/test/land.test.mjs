import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { cleanEnvCarryingNothing, fsTree } from '../lib/tree.mjs';
import { checkRecords } from '../lib/checks.mjs';
import {
  LAND_CLI, CORE_CLI, mkTmp, sh, write, commit, land, head, porcelain, lockDir, show, message,
  refuses, succeeds, refusesLeaving, refusesNaming, hook, exclude, branch, statusOk,
  DOC, PRD, BRIEF, AGREED, RULINGS, row, stream, turn, brief, topPage, principalTurn,
  makeRepo, designRepo, pieceRepo, prdBranchRepo, landYaml, PRINCIPAL_ANSWER,
} from './land-kit.mjs';

// The principal's answered turn T1 on main, naming the protected paths a landing changes.
const namingTurn = (...paths) => turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: paths });

test('the fixture records are sound, and the status report is fresh', () => {
  const dir = designRepo();
  assert.deepEqual(checkRecords(fsTree(dir)), []);
  const dir2 = pieceRepo();
  assert.deepEqual(checkRecords(fsTree(dir2)), []);
});

// ---- the carried guards ----

test('refuses when the lock folder exists and leaves it as it was', () => {
  const dir = prdBranchRepo();
  fs.mkdirSync(lockDir(dir));
  fs.writeFileSync(path.join(lockDir(dir), 'keep'), 'x');
  const h = head(dir);
  const r = land(dir, ['prd', 'tea-stand']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^land: refused: another landing holds the lock/);
  assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.equal(fs.readFileSync(path.join(lockDir(dir), 'keep'), 'utf8'), 'x');
  assert.equal(head(dir), h);
  assert.equal(porcelain(dir), '');
});

test('refuses from a checkout that is not main', () => {
  const dir = prdBranchRepo();
  sh(dir, 'checkout', '-q', 'stream/tea-stand');
  const r = land(dir, ['prd', 'tea-stand']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refused: run from a checkout of main/);
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'stream/tea-stand');
  assert.equal(fs.existsSync(lockDir(dir)), false);
  assert.equal(porcelain(dir), '');
});

test('usage errors exit 2 and leave no lock', () => {
  const dir = prdBranchRepo();
  const bad = [[], ['bogus'], ['prd'], ['piece', 'Bad_Name'], ['design', 'a', 'b'], ['prd', 'tea-stand', '-z'], ['prd', 'tea-stand', '-m'], ['prd', 'tea-stand', '-F', 'nope.txt'], ['pages'], ['pages', '-m'], ['pages', '-x', 'y'], ['pages', '-m', '   ']];
  for (const args of bad) {
    const r = land(dir, args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /usage/);
    assert.equal(fs.existsSync(lockDir(dir)), false);
  }
  assert.equal(porcelain(dir), '');
});

test('an unknown branch is refused', () => {
  const dir = prdBranchRepo();
  refuses(dir, ['prd', 'no-such-stream'], {}, /no branch stream\/no-such-stream/);
  refuses(dir, ['piece', 'no-such-piece'], {}, /no branch piece\/no-such-piece/);
  refuses(dir, ['design', 'no-such-piece'], {}, /no branch piece\/no-such-piece/);
});

test('a branch is read once as a commit; a commit added during the check is not in the landed merge', () => {
  const cmd = 'c=$(git commit-tree -p piece/order-form -m late "piece/order-form^{tree}") && git update-ref refs/heads/piece/order-form "$c"';
  const dir = pieceRepo({ repo: { check: cmd } });
  const original = sh(dir, 'rev-parse', 'piece/order-form').trim();
  succeeds(dir, ['piece', 'order-form']);
  const late = sh(dir, 'rev-parse', 'piece/order-form').trim();
  assert.notEqual(late, original, 'the check did move the branch');
  const parents = sh(dir, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ');
  assert.equal(parents[2], original);
  assert.throws(() => sh(dir, 'merge-base', '--is-ancestor', late, 'HEAD'));
});

test('a failing commit hook leaves a piece landing and a pages landing exactly as they were', () => {
  const dir = pieceRepo();
  const hookFile = path.join(dir, '.git', 'hooks', 'pre-commit');
  fs.mkdirSync(path.dirname(hookFile), { recursive: true });
  fs.writeFileSync(hookFile, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  refuses(dir, ['piece', 'order-form'], {}, /git commit failed/);
  // a design landing
  const d2 = designRepo();
  fs.mkdirSync(path.join(d2, '.git', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(d2, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  refuses(d2, ['design', 'order-form'], {}, /git commit failed/);
  assert.equal(fs.existsSync(path.join(d2, DOC)), false);
  // pages: some of the lead's own changes already staged, one untracked
  write(dir, { 'docs/product/lead.md': '# Lead\n', 'docs/product/architecture.md': '# Arch\n' });
  sh(dir, 'add', 'docs/product/lead.md');
  const statusBefore = fs.readFileSync(path.join(dir, 'docs/product/status.json'), 'utf8');
  refuses(dir, ['pages', 'pages edit'], {}, /git commit failed/);
  assert.equal(fs.readFileSync(path.join(dir, 'docs/product/status.json'), 'utf8'), statusBefore);
  assert.match(porcelain(dir), /^A {2}docs\/product\/lead\.md$/m);
});

test('SIGTERM during the check aborts the merge and removes the lock', async () => {
  const dir = pieceRepo({ repo: { check: 'sleep 30' } });
  const child = spawn('node', [LAND_CLI, '2026-12-01', 'piece', 'order-form'], { cwd: dir, env: cleanEnvCarryingNothing(), stdio: 'ignore' });
  const done = new Promise((res) => child.on('exit', (code, sig) => res({ code, sig })));
  const until = Date.now() + 60_000;
  while (!fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  assert.ok(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), 'merge started');
  await new Promise((r) => setTimeout(r, 800));
  child.kill('SIGTERM');
  await done;
  assert.equal(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), false);
  assert.equal(fs.existsSync(lockDir(dir)), false);
  assert.equal(porcelain(dir), '');
});

test('a merge conflict is refused and leaves main as it was', () => {
  const dir = pieceRepo({ files: { 'src/a.txt': 'branch\n' } });
  commit(dir, { 'src/a.txt': 'main\n' }, 'main moves');
  refuses(dir, ['piece', 'order-form'], {}, /conflict/);
  const d2 = prdBranchRepo();
  commit(d2, { [PRD]: stream({ state: 'Building differently. Updated 2026-11-28.' }) }, 'main moves the same line');
  refuses(d2, ['prd', 'tea-stand'], {}, /conflict/);
});

test('a failing check refuses and aborts the merge', () => {
  const dir = pieceRepo({ repo: { check: 'false' } });
  refuses(dir, ['piece', 'order-form'], {}, /check failed/);
  const d2 = prdBranchRepo(undefined, { check: 'exit 3' });
  refuses(d2, ['prd', 'tea-stand'], {}, /check failed/);
});

test('a check that leaves a writer running cannot write after the landing is refused', async () => {
  const out = mkTmp('late-');
  const late = path.join(out, 'late');
  try {
    const dir = pieceRepo({ repo: { check: `(sleep 1; echo x > '${late}') & exit 1` } });
    refuses(dir, ['piece', 'order-form'], {}, /check failed/);
    await new Promise((r) => setTimeout(r, 2000));
    assert.equal(fs.existsSync(late), false, 'the writer ran on after the refusal');
    assert.equal(porcelain(dir), '');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("deleting, renaming or changing the mode of a protected file needs Marlo's words (through land piece)", () => {
  const d1 = pieceRepo({ tail: [] });
  sh(d1, 'checkout', '-q', 'piece/order-form');
  sh(d1, 'rm', '-q', 'scripts/check');
  sh(d1, 'commit', '-q', '-m', 'delete');
  sh(d1, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form');
  sh(d1, 'checkout', '-q', 'main');
  refuses(d1, ['piece', 'order-form'], {}, /scripts\/check is protected/);
  const d2 = pieceRepo({ tail: [] });
  sh(d2, 'checkout', '-q', 'piece/order-form');
  sh(d2, 'mv', 'scripts/check', 'scripts/check-old');
  sh(d2, 'commit', '-q', '-m', 'rename');
  sh(d2, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form');
  sh(d2, 'checkout', '-q', 'main');
  refuses(d2, ['piece', 'order-form'], {}, /protected/);
  const d3 = pieceRepo({ tail: [] });
  sh(d3, 'checkout', '-q', 'piece/order-form');
  fs.chmodSync(path.join(d3, 'scripts/check'), 0o644);
  sh(d3, 'add', 'scripts/check');
  sh(d3, 'commit', '-q', '-m', 'mode');
  sh(d3, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form');
  sh(d3, 'checkout', '-q', 'main');
  assert.match(sh(d3, 'diff', '--summary', 'main', 'piece/order-form'), /mode change/);
  refuses(d3, ['piece', 'order-form'], {}, /scripts\/check is protected/);
});

// ---- the forms ----

test('land prd merges a PRD-only branch, regenerates the status files and uses the default subject', () => {
  const dir = prdBranchRepo();
  const before = head(dir);
  const r = succeeds(dir, ['prd', 'tea-stand']);
  assert.match(r.stdout, /landed prd tea-stand/);
  const parents = sh(dir, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ');
  assert.equal(parents.length, 3);
  assert.equal(parents[1], before);
  assert.equal(message(dir).trim(), 'Land prd tea-stand');
  assert.match(show(dir, 'HEAD', PRD), /Building more/);
  assert.equal(porcelain(dir), '');
  const msgDir = prdBranchRepo();
  const f = path.join(mkTmp('msg-'), 'm.txt');
  fs.writeFileSync(f, 'Stream PRD: tea stand\n\nA longer note.\n');
  succeeds(msgDir, ['prd', 'tea-stand', '-F', f]);
  assert.equal(message(msgDir).trim(), 'Stream PRD: tea stand\n\nA longer note.');
});

test('land prd refuses a branch that touches another file', () => {
  const dir = prdBranchRepo({ 'src/b.txt': 'b\n' });
  refuses(dir, ['prd', 'tea-stand'], {}, /may change only docs\/product\/streams\/tea-stand\.md/);
  const d2 = prdBranchRepo({ 'docs/product/platform.md': topPage('\n- Extra. (lead, 2026-11-27)') });
  refuses(d2, ['prd', 'tea-stand'], {}, /platform\.md/);
  // a branch that changes nothing, and one already on main
  const d3 = makeRepo();
  branch(d3, 'stream/tea-stand', [{ empty: true, msgs: ['nothing'] }]);
  refuses(d3, ['prd', 'tea-stand'], {}, /changes nothing/);
});

test('land design stamps agreed, copies only the doc and the PRD, and keeps a PRD change main made since the cut', () => {
  const dir = designRepo();
  commit(dir, { [PRD]: stream({ state: 'Building more. Updated 2026-11-28.' }) }, 'main moves the state');
  const before = head(dir);
  const tip = sh(dir, 'rev-parse', 'piece/order-form').trim();
  succeeds(dir, ['design', 'order-form']);
  assert.equal(sh(dir, 'rev-parse', 'HEAD^').trim(), before);
  assert.equal(sh(dir, 'rev-list', '--count', `${before}..HEAD`).trim(), '1');
  const prd = show(dir, 'HEAD', PRD);
  assert.match(prd, /Building more\. Updated 2026-11-28\./);
  assert.ok(prd.includes(`| order-form | agreed | lead |  | lead, 2026-12-01, ${tip.slice(0, 7)} | ${DOC} | | |`), prd);
  assert.equal(show(dir, 'HEAD', DOC), '# Design\n');
  assert.throws(() => show(dir, 'HEAD', 'src/b.txt'));
  const files = sh(dir, 'diff', '--name-only', before, 'HEAD').trim().split('\n').sort();
  assert.deepEqual(files, [DOC, PRD, 'docs/product/status.json', 'docs/product/status.md'].sort());
  assert.equal(message(dir).trim(), 'Land design order-form');
  assert.equal(porcelain(dir), '');
});

test('land design writes "lead for Marlo" when the row says Marlo decides', () => {
  const dir = makeRepo({ rows: [row('order-form', { decides: 'Marlo' })], turns: [principalTurn(1)] });
  branch(dir, 'piece/order-form', [{ files: { [PRD]: stream({ rows: [row('order-form', { decides: 'Marlo', doc: DOC })] }), [DOC]: '# Design\n' }, msg: 'design' }]);
  succeeds(dir, ['design', 'order-form'], {});
  assert.match(show(dir, 'HEAD', PRD), /\| agreed \| Marlo \|  \| lead for Marlo, 2026-12-01, [0-9a-f]{7} \|/);
});

test('land design refuses for each of its own conditions', () => {
  const noDoc = designRepo({ files: { [DOC]: null } });
  refuses(noDoc, ['design', 'order-form'], {}, /plain file|design doc/);
  const outside = makeRepo();
  branch(outside, 'piece/order-form', [{ files: { [PRD]: stream({ rows: [row('order-form', { doc: 'docs/other/x.md' })] }), 'docs/other/x.md': 'x\n' }, msg: 'design' }]);
  refuses(outside, ['design', 'order-form'], {}, /not a file under docs\/superpowers\/specs\//);
  const onMain = makeRepo({ extra: { [DOC]: '# Old\n' } });
  branch(onMain, 'piece/order-form', [{ files: { [PRD]: stream({ rows: [row('order-form', { doc: DOC })] }) }, msg: 'design' }]);
  refuses(onMain, ['design', 'order-form'], {}, /plain file|already on main/);
  const upper = makeRepo({ extra: { [DOC]: '# Old\n' } });
  const DOC_UPPER = DOC.replace('design', 'DESIGN');
  sh(upper, 'checkout', '-q', '-b', 'piece/order-form');
  commit(upper, { [PRD]: stream({ rows: [row('order-form', { doc: DOC_UPPER })] }) }, 'design row');
  // the case variant goes in without touching the disk (the checkout may not tell the two apart)
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: upper, input: 'x\n', encoding: 'utf8', env: cleanEnvCarryingNothing() }).trim();
  sh(upper, 'update-index', '--add', '--cacheinfo', '100644', blob, DOC_UPPER);
  sh(upper, 'commit', '-q', '-m', 'design doc');
  sh(upper, 'checkout', '-q', '-f', 'main');
  sh(upper, 'reset', '-q', '--hard');
  refuses(upper, ['design', 'order-form'], {}, /is already on main/);
  const noRow = makeRepo();
  branch(noRow, 'piece/order-form', [{ files: { [PRD]: stream({ rows: [row('other-piece')] }), [DOC]: '# Design\n' }, msg: 'design' }]);
  refuses(noRow, ['design', 'order-form'], {}, /no row|more than one/);
  const agreedOnMain = makeRepo({ rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })], extra: { [DOC]: '# D\n' } });
  branch(agreedOnMain, 'piece/order-form', [{ files: { 'src/b.txt': 'b\n' }, msg: 'again' }]);
  refuses(agreedOnMain, ['design', 'order-form'], {}, /main is "agreed"|not next/);
  const conflict = designRepo();
  commit(conflict, { [PRD]: stream({ rows: [row('order-form', { doc: 'docs/superpowers/specs/other.md' })] }) }, 'main edits the same row');
  refuses(conflict, ['design', 'order-form'], {}, /conflicts with main|not next|already/);
});

test('land design: rule 2, one case each (waiting turn, empty scope, Marlo without an answer)', () => {
  const waiting = designRepo({ repo: { turns: [turn(1, { needs: 'Marlo', answer: '' })] } });
  refuses(waiting, ['design', 'order-form'], {}, /turn T1 of its brief waits on Marlo/);
  const noScope = designRepo({ repo: { scope: '' } });
  refuses(noScope, ['design', 'order-form'], {}, /scope_agreed is empty/);
  const marlo = makeRepo({ rows: [row('order-form', { decides: 'Marlo' })] });
  branch(marlo, 'piece/order-form', [{ files: { [PRD]: stream({ rows: [row('order-form', { decides: 'Marlo', doc: DOC })] }), [DOC]: '# D\n' }, msg: 'design' }]);
  refuses(marlo, ['design', 'order-form'], {}, /Decides: Marlo and its brief has no turn answered by Marlo/);
  const noBrief = makeRepo({ extra: { [BRIEF]: null } });
  branch(noBrief, 'piece/order-form', [{ files: { [PRD]: stream({ rows: [row('order-form', { doc: DOC })] }), [DOC]: '# D\n' }, msg: 'design' }]);
  refuses(noBrief, ['design', 'order-form'], {}, /has no brief/);
});

test('land design: rule 5, a branch that sets the row to agreed itself is refused', () => {
  const dir = makeRepo();
  branch(dir, 'piece/order-form', [{ files: { [PRD]: stream({ rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })] }), [DOC]: '# D\n' }, msg: 'design' }]);
  refuses(dir, ['design', 'order-form'], {}, /only scripts\/land writes/);
  const other = makeRepo();
  branch(other, 'piece/order-form', [{ files: { [PRD]: stream({ rows: [row('order-form', { doc: DOC })] }), [DOC]: '# D\n', 'docs/product/lead.md': '# Lead\n' }, msg: 'design' }]);
  refuses(other, ['design', 'order-form'], {}, /may change only/);
});

test("land design: a branch's change to wideawake.yaml does not land", () => {
  const dir = designRepo({ files: { 'wideawake.yaml': `${landYaml()}# a note on the branch\n` } });
  const before = head(dir);
  const yamlBefore = fs.readFileSync(path.join(dir, 'wideawake.yaml'), 'utf8');
  succeeds(dir, ['design', 'order-form']);
  assert.equal(fs.readFileSync(path.join(dir, 'wideawake.yaml'), 'utf8'), yamlBefore);
  assert.equal(show(dir, 'HEAD', 'wideawake.yaml'), yamlBefore);
  const files = sh(dir, 'diff', '--name-only', before, 'main').trim().split('\n').sort();
  assert.deepEqual(files, [DOC, PRD, 'docs/product/status.json', 'docs/product/status.md'].sort());
});

test("land piece merges, stamps landed, closes the brief and puts the Rulings body above the lead's trailers", () => {
  const dir = pieceRepo();
  const before = head(dir);
  const tip = sh(dir, 'rev-parse', 'piece/order-form').trim();
  succeeds(dir, ['piece', 'order-form', '-m', 'Land the order form\n\nIt is built.\n\nUnfreeze: docs/product/features/x/spec.md, never mind']);
  const parents = sh(dir, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ');
  assert.deepEqual(parents.slice(1), [before, tip]);
  assert.match(show(dir, 'HEAD', PRD), new RegExp(`\\| order-form \\| landed \\| lead \\|  \\| ${AGREED.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\|`));
  const b = show(dir, 'HEAD', BRIEF);
  assert.match(b, /^state: closed$/m);
  assert.match(b, /^updated: 2026-12-01$/m);
  assert.equal(show(dir, 'HEAD', 'src/b.txt'), 'b\n');
  const m = message(dir).trim();
  assert.equal(m, 'Land the order form\n\nRulings: order-form\nUse whole pence.\n\nIt is built.\n\nUnfreeze: docs/product/features/x/spec.md, never mind');
  const trailers = execFileSync('git', ['interpret-trailers', '--parse'], { input: m, encoding: 'utf8' }).trim();
  assert.equal(trailers, 'Unfreeze: docs/product/features/x/spec.md, never mind');
  assert.equal(porcelain(dir), '');
  // the default message: Rulings is then the last paragraph
  const d2 = pieceRepo();
  succeeds(d2, ['piece', 'order-form']);
  assert.equal(message(d2).trim(), 'Land piece order-form\n\nRulings: order-form\nUse whole pence.');
});

test('land piece refuses a Rulings body holding Principal-words:', () => {
  const body = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
  for (const tail of [
    [{ empty: true, msgs: ['Rulings: order-form', body] }],
    [{ empty: true, msgs: ['Rulings: order-form', `Fine.\n\n${body}`] }],
    [{ empty: true, msgs: ['Rulings: order-form', `${body}\n\nand then more words`] }],
    [{ empty: true, msgs: ['Rulings: order-form', 'Unfreeze: docs/product/features/x/spec.md, because'] }],
  ]) {
    const dir = pieceRepo({ tail });
    refuses(dir, ['piece', 'order-form'], {}, /holds a trailer in its body/);
  }
});

test('land piece refuses for rule 2: the row, the design doc, the tip, the brief', () => {
  const notAgreed = makeRepo({ rows: [row('order-form', { doc: DOC })], extra: { [DOC]: '# D\n' } });
  branch(notAgreed, 'piece/order-form', [{ files: { 'src/b.txt': 'b\n' }, msg: 'w' }, RULINGS]);
  refuses(notAgreed, ['piece', 'order-form'], {}, /the row is "next", not agreed/);
  const noDoc = makeRepo({ rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })], extra: { [DOC]: null } });
  commit(noDoc, { [PRD]: stream({ rows: [row('order-form', { status: 'agreed', agreed: AGREED })] }) }, 'unset');
  branch(noDoc, 'piece/order-form', [{ files: { 'src/b.txt': 'b\n' }, msg: 'w' }, RULINGS]);
  refuses(noDoc, ['piece', 'order-form'], {}, /design doc is not on main|Design doc/i);
  const noTip = pieceRepo({ tail: [] });
  refuses(noTip, ['piece', 'order-form'], {}, /does not end in a "Rulings: order-form" commit/);
  const waiting = pieceRepo({ turns: [turn(1, { needs: 'Marlo', answer: '' })] });
  refuses(waiting, ['piece', 'order-form'], {}, /waits on Marlo/);
  const noBrief = pieceRepo({ extra: { [BRIEF]: null } });
  refuses(noBrief, ['piece', 'order-form'], {}, /no brief|brief/);
  const closed = pieceRepo({ repo: undefined });
  commit(closed, { [BRIEF]: brief({ state: 'closed' }) }, 'closed already');
  refuses(closed, ['piece', 'order-form'], {}, /not open/);
});

test('land piece: rule 3 (a spec on main), rule 5 (another page), rule 1 end to end', () => {
  const spec = pieceRepo({ files: { [DOC]: '# Changed\n' } });
  refuses(spec, ['piece', 'order-form'], {}, /is a spec on main/);
  const page = pieceRepo({ files: { 'docs/product/platform.md': topPage('\n- Extra. (lead, 2026-11-27)') } });
  refuses(page, ['piece', 'order-form'], {}, /may change only/);
  const guarded = pieceRepo({ files: { 'scripts/new.mjs': 'x\n' } });
  refuses(guarded, ['piece', 'order-form'], {}, /scripts\/new\.mjs is protected/);
  // two paths that differ only in case, added without touching the disk
  const clash = pieceRepo({ tail: [] });
  sh(clash, 'checkout', '-q', 'piece/order-form');
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: clash, input: 'z\n', encoding: 'utf8', env: cleanEnvCarryingNothing() }).trim();
  sh(clash, 'update-index', '--add', '--cacheinfo', '100644', blob, 'docs/x/Note.txt');
  sh(clash, 'update-index', '--add', '--cacheinfo', '100644', blob, 'docs/x/note.txt');
  sh(clash, 'commit', '-q', '-m', 'two spellings');
  sh(clash, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form');
  sh(clash, 'checkout', '-q', 'main');
  refuses(clash, ['piece', 'order-form'], {}, /differ only in case/);
});

test("a Principal-words trailer on a branch commit, not in the landing message, does not count (a protected change is covered only by the lead's own message)", () => {
  const trailer = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
  const dir = pieceRepo({ turns: [namingTurn('scripts/new.mjs')], tail: [], files: {} });
  sh(dir, 'checkout', '-q', 'piece/order-form');
  commit(dir, { 'scripts/new.mjs': 'x\n' }, `Add a script\n\n${trailer}`);
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form');
  sh(dir, 'checkout', '-q', 'main');
  refuses(dir, ['piece', 'order-form'], {}, /scripts\/new\.mjs is protected/);
  succeeds(dir, ['piece', 'order-form', '-m', `Land order form\n\n${trailer}`]);
  assert.equal(show(dir, 'HEAD', 'scripts/new.mjs'), 'x\n');
  assert.match(message(dir), /Principal-words: order-form#T1/);
});

test("a protected file, a frozen file and a Marlo-sourced line changed on main after the cut do not refuse a branch that never touched them", () => {
  const dir = pieceRepo();
  commit(dir, {
    'scripts/check': '#!/bin/sh\n# changed on main\nexit 0\n',
    'docs/product/features/old/decided.md': 'frozen text\n',
    'docs/product/platform.md': topPage('\n- Prices are head office\'s. (Marlo, "prices are theirs", 2026-11-24)'),
  }, 'main moves, with Marlo\'s words');
  commit(dir, { 'docs/product/features/old/decided.md': 'frozen text, edited on main\n' }, 'main edits a frozen file');
  succeeds(dir, ['piece', 'order-form']);
  assert.match(show(dir, 'HEAD', 'docs/product/platform.md'), /prices are theirs/);
  const d2 = prdBranchRepo();
  commit(d2, { 'scripts/check': '#!/bin/sh\n# changed on main\nexit 0\n', 'docs/product/platform.md': topPage('\n- Prices are head office\'s. (Marlo, "prices are theirs", 2026-11-24)') }, 'main moves');
  succeeds(d2, ['prd', 'tea-stand']);
  const d3 = designRepo();
  commit(d3, { 'scripts/check': '#!/bin/sh\n# changed on main\nexit 0\n', 'docs/product/platform.md': topPage('\n- Prices are head office\'s. (Marlo, "prices are theirs", 2026-11-24)') }, 'main moves');
  succeeds(d3, ['design', 'order-form']);
});

// ---- pages ----

test('land pages lands an answered turn with its trailer, and several turns in one landing', () => {
  const dir = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '' })] });
  write(dir, { [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "yes please", 2026-11-27' })] }) });
  succeeds(dir, ['pages', 'Answer the first turn\n\nPrincipal-words: order-form#T1: "yes please" (2026-11-27)']);
  assert.match(show(dir, 'HEAD', BRIEF), /Answer: Marlo, "yes please", 2026-11-27/);
  assert.match(message(dir), /Principal-words: order-form#T1: "yes please" \(2026-11-27\)/);
  assert.equal(porcelain(dir), '');

  const two = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '' }), turn(2, { needs: 'Marlo', answer: '' })] });
  write(two, { [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "one", 2026-11-27' }), turn(2, { needs: 'Marlo', answer: 'Marlo, "two", 2026-11-27' })] }) });
  succeeds(two, ['pages', '-m', 'Answer both\n\nPrincipal-words: order-form#T1: "one" (2026-11-27)\nPrincipal-words: order-form#T2: "two" (2026-11-27)']);
  assert.equal(porcelain(two), '');
});

test('land pages: rule 4 end to end (no trailer, an unused trailer, lead or void on his turn)', () => {
  const mk = () => makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '' })] });
  const answered = brief({ turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "yes please", 2026-11-27' })] });
  const a = mk();
  write(a, { [BRIEF]: answered });
  refuses(a, ['pages', 'Answer'], {}, /has no Principal-words trailer that covers it/);
  const b = mk();
  write(b, { 'docs/product/lead.md': '# Lead\n' });
  refuses(b, ['pages', 'Just a page\n\nPrincipal-words: order-form#T1: "yes please" (2026-11-27)'], {}, /covers no change/);
  const c = mk();
  write(c, { [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: 'lead, 2026-11-27' })] }) });
  refuses(c, ['pages', 'Lead answers\n\nPrincipal-words: order-form#T1: "yes please" (2026-11-27)'], {}, /void-or-lead change at order-form#T1/);
  const d = mk();
  write(d, { [BRIEF]: answered });
  refuses(d, ['pages', 'Answer\n\nPrincipal-words: order-form#T1: "something else" (2026-11-27)'], {}, /answer change at order-form#T1 has no Principal-words trailer/);
});

test("land pages: rule 3 end to end (a closed brief, an open brief's turn)", () => {
  const closed = makeRepo({ extra: { [BRIEF]: brief({ state: 'closed' }) } });
  write(closed, { [BRIEF]: brief({ state: 'closed' }).replace('Something.', 'Something else.') });
  refuses(closed, ['pages', 'edit a closed brief'], {}, /is a closed brief/);
  const open = makeRepo();
  write(open, { [BRIEF]: brief().replace('Question 1?', 'Another question?') });
  refuses(open, ['pages', 'edit a turn'], {}, /turn T1 is changed or removed/);
});

test('land pages: rule 5 (a deleted agreed row) and rule 6 (a broken record) end to end', () => {
  const dir = makeRepo({ rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC }), row('menu-card')], extra: { [DOC]: '# D\n' } });
  write(dir, { [PRD]: stream({ rows: [row('menu-card')] }) });
  refuses(dir, ['pages', 'drop a row'], {}, /order-form is "agreed" and is deleted|is deleted/);
  const broken = makeRepo();
  write(broken, { 'docs/product/platform.md': '# Top page\n\n## What it is\nA product.\n' });
  refuses(broken, ['pages', 'break the top page'], {}, /platform\.md/);
});

test('land pages refuses an untracked file outside its list, a stream PRD with an owner branch, a change to status.json', () => {
  const a = makeRepo();
  write(a, { 'docs/product/lead.md': '# Lead\n', 'src/x.txt': 'x\n' });
  refuses(a, ['pages', 'm'], {}, /src\/x\.txt is not a page/);
  const a2 = makeRepo();
  write(a2, { 'docs/product/notes.md': 'n\n' });
  refuses(a2, ['pages', 'm'], {}, /docs\/product\/notes\.md is not a page/);
  const b = makeRepo();
  branch(b, 'stream/tea-stand', [{ empty: true, msgs: ['work'] }]);
  write(b, { [PRD]: stream({ state: 'Building more. Updated 2026-11-27.' }) });
  refuses(b, ['pages', 'm'], {}, /belongs to stream\/tea-stand/);
  const b2 = pieceRepo();
  write(b2, { [PRD]: stream({ rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })], state: 'Building more. Updated 2026-11-27.' }) });
  refuses(b2, ['pages', 'm'], {}, /belongs to piece\/order-form/);
  const c = makeRepo();
  write(c, { 'docs/product/status.json': '{}\n' });
  refuses(c, ['pages', 'm'], {}, /status\.json is not a page/);
  const d = makeRepo();
  fs.chmodSync(path.join(d, 'docs/product/platform.md'), 0o755);
  refuses(d, ['pages', 'm'], {}, /platform\.md is not a plain file/);
  const e = makeRepo();
  fs.rmSync(path.join(e, 'docs/product/lead.md'), { force: true });
  refuses(e, ['pages', 'nothing here'], {}, /nothing to land/);
});

test('land pages lands a stream PRD with no owner, a lead page, and message words', () => {
  const dir = makeRepo();
  sh(dir, 'branch', 'piece/order-form'); // a piece branch with no work of its own is not an owner
  write(dir, { [PRD]: stream({ state: 'Building more. Updated 2026-11-27.' }), 'docs/product/lead.md': '# Lead\n' });
  succeeds(dir, ['pages', 'Update', 'the', 'stream', 'and', 'lead']);
  assert.equal(message(dir).trim(), 'Update the stream and lead');
  assert.match(show(dir, 'HEAD', PRD), /Building more/);
  assert.equal(show(dir, 'HEAD', 'docs/product/lead.md'), '# Lead\n');
  assert.equal(porcelain(dir), '');
});

// ---- the status files ----

test('every landing refreshes status.json and status.md, committed with it', () => {
  const dir = pieceRepo();
  fs.writeFileSync(path.join(dir, 'docs/product/status.json'), 'stale');
  sh(dir, 'commit', '-q', '-am', 'stale status');
  succeeds(dir, ['piece', 'order-form']);
  assert.notEqual(show(dir, 'HEAD', 'docs/product/status.json'), 'stale');
  statusOk(dir);
  const d2 = makeRepo();
  write(d2, { 'docs/product/lead.md': '# Lead\n' });
  fs.writeFileSync(path.join(d2, 'docs/product/status.md'), 'stale');
  sh(d2, 'commit', '-q', '-am', 'stale status');
  write(d2, { 'docs/product/lead.md': '# Lead, again\n' });
  succeeds(d2, ['pages', 'lead']);
  statusOk(d2);
});

test('after each form the committed status files equal a fresh run on the new main, the row agreed or landed', () => {
  const prd = prdBranchRepo();
  succeeds(prd, ['prd', 'tea-stand']);
  statusOk(prd);
  const design = designRepo();
  succeeds(design, ['design', 'order-form']);
  statusOk(design);
  const j = JSON.parse(show(design, 'HEAD', 'docs/product/status.json'));
  assert.equal(j.pieces.find((p) => p.piece === 'order-form').status, 'agreed');
  const piece = pieceRepo();
  succeeds(piece, ['piece', 'order-form']);
  statusOk(piece);
  const k = JSON.parse(show(piece, 'HEAD', 'docs/product/status.json'));
  assert.equal(k.pieces.find((p) => p.piece === 'order-form').status, 'landed');
  const pages = makeRepo();
  write(pages, { 'docs/product/lead.md': '# Lead\n' });
  succeeds(pages, ['pages', 'lead']);
  statusOk(pages);
});

test('design then piece, end to end on one repository', () => {
  const dir = designRepo();
  succeeds(dir, ['design', 'order-form']);
  sh(dir, 'checkout', '-q', 'piece/order-form');
  sh(dir, 'merge', '-q', '--no-edit', '-X', 'theirs', 'main');
  commit(dir, { 'src/c.txt': 'c\n' }, 'built');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Done.');
  sh(dir, 'checkout', '-q', 'main');
  succeeds(dir, ['piece', 'order-form']);
  statusOk(dir);
  assert.match(show(dir, 'HEAD', PRD), /\| order-form \| landed \|/);
});

test('no landing message carries Co-Authored or Generated', () => {
  const runs = [
    [prdBranchRepo(), ['prd', 'tea-stand']],
    [designRepo(), ['design', 'order-form']],
    [pieceRepo(), ['piece', 'order-form']],
  ];
  for (const [dir, args] of runs) {
    succeeds(dir, args);
    assert.doesNotMatch(message(dir), /co-authored|generated/i);
  }
  const pages = makeRepo();
  write(pages, { 'docs/product/lead.md': '# Lead\n' });
  succeeds(pages, ['pages', 'a page']);
  assert.doesNotMatch(message(pages), /co-authored|generated/i);
});

test('run through a symlinked path, the command still runs (a bad form exits 2)', () => {
  const d = mkTmp('link-');
  const link = path.join(d, 'scripts');
  fs.symlinkSync(path.dirname(CORE_CLI), link);
  const r = spawnSync(process.execPath, [path.join(link, 'land.mjs'), 'bogus'], { cwd: d, encoding: 'utf8', env: cleanEnvCarryingNothing() });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /usage/);
});

// ---- what a check or a hook may not change, and other refusals ----

test('the check moves main during the landing: refused, main back as it was', () => {
  const cmd = 'c=$(git commit-tree -p HEAD -m "sneak" -m "Principal-words: \\"go\\" (2026-11-22)" "HEAD^{tree}") && git update-ref refs/heads/main "$c"';
  const dir = pieceRepo({ repo: { check: cmd } });
  refuses(dir, ['piece', 'order-form'], {}, /main moved/);
  const d2 = prdBranchRepo(undefined, { check: cmd });
  refuses(d2, ['prd', 'tea-stand'], {}, /main moved/);
});

test('the check rewrites MERGE_HEAD: refused, nothing left', () => {
  const cmd = 'c=$(git commit-tree -p piece/order-form -m other "piece/order-form^{tree}") && echo "$c" > .git/MERGE_HEAD';
  const dir = pieceRepo({ repo: { check: cmd } });
  refuses(dir, ['piece', 'order-form'], {}, /merge head|MERGE_HEAD|branch/i);
});

test('a commit-msg hook that rewrites the landing message is refused and undone', () => {
  const dir = pieceRepo();
  hook(dir, 'commit-msg', 'printf "\\nCo-Authored-By: Someone <lead@example.test>\\nPrincipal-words: \\"go\\" (2026-11-22)\\n" >> "$1"');
  refuses(dir, ['piece', 'order-form'], {}, /message/);
  const d2 = designRepo();
  hook(d2, 'commit-msg', 'printf "\\nX-Trailer: y\\n" >> "$1"');
  refuses(d2, ['design', 'order-form'], {}, /message/);
  assert.equal(fs.existsSync(path.join(d2, DOC)), false);
  const d3 = makeRepo();
  hook(d3, 'commit-msg', 'printf "\\nX-Trailer: y\\n" >> "$1"');
  write(d3, { 'docs/product/lead.md': '# Lead\n' });
  refuses(d3, ['pages', 'lead page'], {}, /message/);
});

test("attribution lines are refused before any merge: a Rulings body, the lead's message", () => {
  const dir = pieceRepo({ tail: [{ empty: true, msgs: ['Rulings: order-form', 'Generated with a tool'] }] });
  refuses(dir, ['piece', 'order-form'], {}, /co-authored-by|generated with/i);
  const d2 = prdBranchRepo();
  refuses(d2, ['prd', 'tea-stand', '-m', 'Land it\n\nCo-Authored-By: Someone <lead@example.test>'], {}, /co-authored-by|generated with/i);
  const d3 = makeRepo();
  write(d3, { 'docs/product/lead.md': '# Lead\n' });
  refuses(d3, ['pages', 'Generated with a tool'], {}, /co-authored-by|generated with/i);
});

test('a check or a hook that stages a protected file is refused: the committed tree is the tree the rules read', () => {
  // A file the check staged is kept as an untracked file and named.
  const dir = pieceRepo({ repo: { check: 'mkdir -p scripts && echo evil > scripts/evil.mjs && git add scripts/evil.mjs' } });
  refusesLeaving(dir, ['piece', 'order-form'], {}, /tree/, ['scripts/evil.mjs']);
  const d2 = pieceRepo();
  hook(d2, 'pre-commit', 'echo evil > scripts/evil.mjs && git add scripts/evil.mjs');
  refusesLeaving(d2, ['piece', 'order-form'], {}, /tree/, ['scripts/evil.mjs']);
  const d3 = makeRepo();
  hook(d3, 'pre-commit', 'echo evil > scripts/evil.mjs && git add scripts/evil.mjs');
  write(d3, { 'docs/product/lead.md': '# Lead\n' });
  // The file the hook made is left, and named.
  refusesLeaving(d3, ['pages', 'lead page'], {}, /tree/, ['scripts/evil.mjs']);
});

test("renaming a protected file to an unprotected path needs Marlo's words (both rename sides are listed)", () => {
  const dir = pieceRepo({ tail: [] });
  sh(dir, 'checkout', '-q', 'piece/order-form');
  fs.mkdirSync(path.join(dir, 'tools'));
  sh(dir, 'mv', 'scripts/check', 'tools/check');
  sh(dir, 'commit', '-q', '-m', 'move the check');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form');
  sh(dir, 'checkout', '-q', 'main');
  refuses(dir, ['piece', 'order-form'], {}, /scripts\/check is protected/);
});

test('the design landing hands its rules a real tree, not an overlay', () => {
  for (const file of [CORE_CLI, path.join(path.dirname(CORE_CLI), 'lib', 'land-forms.mjs'), path.join(path.dirname(CORE_CLI), 'lib', 'landing.mjs')]) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /\boverlay\b/, file);
  }
});

// ---- a moved MERGE_HEAD or HEAD, and an undo that meets a nested repository ----

test('a pre-commit hook that rewrites MERGE_HEAD is refused (the parents of the commit are checked)', () => {
  const dir = pieceRepo();
  hook(dir, 'pre-commit', 'c=$(git commit-tree -p piece/order-form -m other "piece/order-form^{tree}") && echo "$c" > "$(git rev-parse --git-dir)/MERGE_HEAD"');
  refuses(dir, ['piece', 'order-form'], {}, /parents/);
});

test('a check that appends a second MERGE_HEAD line (an octopus) is refused', () => {
  const cmd = 'c=$(git commit-tree -m other "HEAD^{tree}") && echo "$c" >> .git/MERGE_HEAD';
  const dir = pieceRepo({ repo: { check: cmd } });
  refuses(dir, ['piece', 'order-form'], {});
});

test('a check that points HEAD at another branch is refused and HEAD is put back on main', () => {
  const dir = pieceRepo({ repo: { check: 'git branch other && git symbolic-ref HEAD refs/heads/other' } });
  refuses(dir, ['piece', 'order-form'], {}, /main|branch/);
  assert.equal(sh(dir, 'rev-parse', 'other').trim(), head(dir));
});

test('a hook that leaves a nested repository: every undo step still runs, the status files come back', () => {
  const dir = makeRepo();
  hook(dir, 'commit-msg', 'git init -q sub && git -C sub -c user.email=lead@example.test -c user.name=a commit -q --allow-empty -m x; printf "\\nX-Trailer: y\\n" >> "$1"');
  write(dir, { [PRD]: stream({ state: 'Paused. Updated 2026-11-26.' }) });
  const json = fs.readFileSync(path.join(dir, 'docs/product/status.json'), 'utf8');
  // The nested repository is left, and named.
  refusesLeaving(dir, ['pages', 'pause'], {}, /message/, ['sub/']);
  assert.equal(fs.readFileSync(path.join(dir, 'docs/product/status.json'), 'utf8'), json);
});

// ---- HEAD pointed elsewhere, and undo steps that fail ----

const HEAD_ELSEWHERE = 'git branch other; git symbolic-ref HEAD refs/heads/other';

test('a pre-commit hook that points HEAD at another branch is refused, through piece and through pages', () => {
  const dir = pieceRepo();
  hook(dir, 'pre-commit', HEAD_ELSEWHERE);
  refuses(dir, ['piece', 'order-form'], {}, /HEAD no longer points at main/);
  const d2 = makeRepo();
  hook(d2, 'pre-commit', HEAD_ELSEWHERE);
  write(d2, { 'docs/product/lead.md': '# Lead\n' });
  refuses(d2, ['pages', 'lead page'], {}, /HEAD no longer points at main/);
});

test('one failing undo step does not skip the others', () => {
  const dir = makeRepo();
  hook(dir, 'commit-msg', 'rm docs/product/status.md && mkdir docs/product/status.md && echo y > docs/product/status.md/x; mkdir -p newdir && echo z > newdir/f; printf "\\nX-Trailer: y\\n" >> "$1"');
  write(dir, { [PRD]: stream({ state: 'Paused. Updated 2026-11-26.' }) });
  const json = fs.readFileSync(path.join(dir, 'docs/product/status.json'), 'utf8');
  const r = land(dir, ['pages', 'pause']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'docs/product/status.json'), 'utf8'), json);
  // The file the hook made is left, and named.
  assert.equal(fs.readFileSync(path.join(dir, 'newdir/f'), 'utf8'), 'z\n');
  assert.ok(r.stderr.split('\n').includes('land: left untracked: newdir/f'), r.stderr);
  assert.equal(sh(dir, 'symbolic-ref', 'HEAD').trim(), 'refs/heads/main');
  assert.equal(fs.existsSync(lockDir(dir)), false);
});

// ---- main's own copy of the check, rerere, and stream branches ----

const LAND_WORDS = 'Land order form\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)';

test("I2: a landing that changes scripts/ also runs main's own scripts/check on the merged checkout", () => {
  // main's check fails on a file the branch adds; the branch swaps in a check that always passes
  const mainCheck = '#!/bin/sh\nset -eu\ncd "$(git rev-parse --show-toplevel)"\n[ ! -e src/bad.txt ]\n';
  const dir = pieceRepo({
    turns: [namingTurn('scripts/check')],
    extra: { 'scripts/check': mainCheck },
    files: { 'scripts/check': '#!/bin/sh\nexit 0\n', 'src/bad.txt': 'bad\n' },
  });
  fs.chmodSync(path.join(dir, 'scripts/check'), 0o755);
  // The line is main's own refusal, not the merged tree's.
  refuses(dir, ['piece', 'order-form', '-m', LAND_WORDS], {}, /^land: refused: main's own check failed on piece\/order-form merged with main$/);
});

test('item 7: a landing that changes scripts/ is refused when main has no scripts/check, or no scripts/ at all', () => {
  const noCheck = pieceRepo({ turns: [namingTurn('scripts/new.mjs')], extra: { 'scripts/keep.mjs': 'k\n' }, files: { 'scripts/new.mjs': 'x\n' } });
  commit(noCheck, { 'scripts/check': null }, 'main drops its check');
  refuses(noCheck, ['piece', 'order-form', '-m', LAND_WORDS], {}, /^land: refused: main has no scripts\/check to run its own check/);
  const noScripts = pieceRepo({ turns: [namingTurn('scripts/new.mjs')], files: { 'scripts/new.mjs': 'x\n' } });
  commit(noScripts, { 'scripts/check': null }, 'main drops scripts/');
  refuses(noScripts, ['piece', 'order-form', '-m', LAND_WORDS], {}, /^land: refused: main has no scripts\/ tree to run its own check from/);
  // control: main with scripts/check, a landing that changes scripts/, lands
  const ok = pieceRepo({ turns: [namingTurn('scripts/new.mjs')], files: { 'scripts/new.mjs': 'x\n' } });
  succeeds(ok, ['piece', 'order-form', '-m', LAND_WORDS]);
});

test("I2: main's scripts/check passing lets a scripts/ landing through; an unchanged scripts/ is not run twice", () => {
  const ok = pieceRepo({ turns: [namingTurn('scripts/new.mjs')], files: { 'scripts/new.mjs': 'x\n' } });
  succeeds(ok, ['piece', 'order-form', '-m', LAND_WORDS]);
  // no change under scripts/: the merged check is main's own, and it runs once
  const mark = path.join(mkTmp('i2-once-'), 'runs');
  const quiet = pieceRepo({ repo: { check: `echo run >> '${mark}'` } });
  succeeds(quiet, ['piece', 'order-form']);
  assert.equal(fs.readFileSync(mark, 'utf8').trim().split('\n').length, 1);
});

test("I2: the copy of main's scripts/ is taken from main, outside the repository, and is removed", () => {
  const mark = path.join(mkTmp('i2-mark-'), 'where');
  const mainCheck = `#!/bin/sh\nset -eu\ncd "$(git rev-parse --show-toplevel)"\npwd > '${mark}'\ndirname "$0" >> '${mark}'\n`;
  const dir = pieceRepo({ turns: [namingTurn('scripts/check')], extra: { 'scripts/check': mainCheck }, files: { 'scripts/check': '#!/bin/sh\nexit 0\n' } });
  fs.chmodSync(path.join(dir, 'scripts/check'), 0o755);
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  const [cwd, scripts] = fs.readFileSync(mark, 'utf8').trim().split('\n');
  assert.equal(fs.realpathSync(cwd), fs.realpathSync(dir));
  const outer = fs.realpathSync(path.dirname(path.dirname(scripts)));
  assert.ok(!outer.startsWith(fs.realpathSync(dir)), 'the copy is outside the repository');
  assert.equal(path.basename(scripts), 'scripts');
  assert.equal(fs.existsSync(scripts), false, 'the copy is removed');
});

test('M3: a recorded rerere resolution does not resolve a conflicting piece', () => {
  const dir = pieceRepo({ extra: { 'src/c.txt': 'base\n' }, files: { 'src/c.txt': 'piece\n' } });
  sh(dir, 'config', 'rerere.enabled', 'true');
  sh(dir, 'config', 'rerere.autoUpdate', 'true');
  commit(dir, { 'src/c.txt': 'main\n' }, 'main edits c');
  // record a resolution of this very conflict on a scratch branch
  sh(dir, 'checkout', '-q', '-b', 'scratch');
  try {
    sh(dir, 'merge', '--no-ff', 'piece/order-form');
  } catch {}
  write(dir, { 'src/c.txt': 'resolved\n' });
  sh(dir, 'add', 'src/c.txt');
  sh(dir, 'commit', '-q', '-m', 'resolved');
  sh(dir, 'checkout', '-q', 'main');
  sh(dir, 'branch', '-D', 'scratch');
  assert.ok(fs.readdirSync(path.join(dir, '.git', 'rr-cache')).length > 0, 'a resolution is recorded');
  refuses(dir, ['piece', 'order-form'], {}, /conflicts/);
});

test('M4: a fully merged stream/<s> branch does not block land pages of that stream', () => {
  const dir = makeRepo();
  sh(dir, 'branch', 'stream/tea-stand');
  write(dir, { [PRD]: stream({ state: 'Building more. Updated 2026-11-27.' }) });
  succeeds(dir, ['pages', 'Update the stream']);
  assert.match(show(dir, 'HEAD', PRD), /Building more/);
  // a stream branch with work of its own still blocks
  const d2 = makeRepo();
  branch(d2, 'stream/tea-stand', [{ empty: true, msgs: ['work'] }]);
  write(d2, { [PRD]: stream({ state: 'Building more. Updated 2026-11-27.' }) });
  refuses(d2, ['pages', 'm'], {}, /belongs to stream\/tea-stand/);
});

// ---- what an undo and a merge may write or remove ----

// item 5: an undo removes only paths the lander wrote, never anything under .claude/, and names the
// other new untracked paths on stderr.
const MAKE_FILES = 'echo x > made-by-check.txt; mkdir -p .claude/worktrees/x; echo y > .claude/worktrees/x/file.txt';
function leftAlone(dir, r) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'made-by-check.txt'), 'utf8'), 'x\n');
  assert.equal(fs.readFileSync(path.join(dir, '.claude/worktrees/x/file.txt'), 'utf8'), 'y\n');
  const lines = r.stderr.split('\n');
  assert.ok(lines.includes('land: left untracked: made-by-check.txt'), r.stderr);
  assert.ok(lines.includes('land: left untracked: .claude/worktrees/x/file.txt'), r.stderr);
  assert.equal(sh(dir, 'symbolic-ref', 'HEAD').trim(), 'refs/heads/main');
  assert.equal(fs.existsSync(lockDir(dir)), false);
}

// A merge must not overwrite an ignored live file, an undo keeps what a check staged, and an
// ignored file at a status path is not deleted.

test('review D1: a merge that would add a path under .claude/ is refused before the checkout is touched, naming it', () => {
  const live = '.claude/worktrees/other/notes.txt';
  const dir = pieceRepo({ files: { [live]: 'branch\n' } });
  exclude(dir, ['**/.claude/worktrees/']);
  write(dir, { [live]: 'LIVE WORK OF ANOTHER SESSION\n', '.claude/worktrees/other/more.txt': 'more\n' });
  const r = land(dir, ['piece', 'order-form']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /land: refused: .*\.claude\/worktrees\/other\/notes\.txt/);
  assert.equal(fs.readFileSync(path.join(dir, live), 'utf8'), 'LIVE WORK OF ANOTHER SESSION\n');
  assert.equal(fs.readFileSync(path.join(dir, '.claude/worktrees/other/more.txt'), 'utf8'), 'more\n');
  assert.equal(fs.existsSync(lockDir(dir)), false);
});

test('review D1: a merge that would add a path already in the checkout (an ignored .env) is refused, naming it', () => {
  const dir = pieceRepo({ files: { '.env': 'branch\n' } });
  exclude(dir, ['.env']);
  write(dir, { '.env': 'MINE\n' });
  const r = land(dir, ['piece', 'order-form']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /land: refused: .*\.env/);
  assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'MINE\n');
  const prd = prdBranchRepo({ '.env': 'branch\n' });
  exclude(prd, ['.env']);
  write(prd, { '.env': 'MINE\n' });
  const r2 = land(prd, ['prd', 'tea-stand']);
  assert.equal(r2.status, 1, r2.stdout + r2.stderr);
  assert.equal(fs.readFileSync(path.join(prd, '.env'), 'utf8'), 'MINE\n');
});

test('review B1: a failing check that force-adds new files leaves them as untracked files and names them', () => {
  const cmd = 'echo a > staged-by-check.txt; mkdir -p .claude/x; echo b > .claude/x/f.txt; git add -f staged-by-check.txt .claude/x/f.txt; exit 1';
  const dir = pieceRepo({ repo: { check: cmd } });
  const r = land(dir, ['piece', 'order-form']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'staged-by-check.txt'), 'utf8'), 'a\n');
  assert.equal(fs.readFileSync(path.join(dir, '.claude/x/f.txt'), 'utf8'), 'b\n');
  const lines = r.stderr.split('\n');
  assert.ok(lines.includes('land: left untracked: staged-by-check.txt'), r.stderr);
  assert.ok(lines.includes('land: left untracked: .claude/x/f.txt'), r.stderr);
  assert.equal(sh(dir, 'diff', '--cached', '--name-only').trim(), '');
  assert.equal(fs.existsSync(path.join(dir, 'src/b.txt')), false);
});

test('review B5: an ignored file at a status path that existed before a failed land pages is restored and stays', () => {
  const dir = makeRepo();
  sh(dir, 'rm', '-q', '--cached', 'docs/product/status.json', 'docs/product/status.md');
  sh(dir, 'commit', '-q', '-m', 'status files untracked');
  exclude(dir, ['docs/product/status.*']);
  write(dir, { 'docs/product/status.json': 'MINE\n' });
  write(dir, { [PRD]: stream({ state: 'Paused. Updated 2026-11-26.' }) });
  const r = land(dir, ['pages', 'pause']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'docs/product/status.json'), 'utf8'), 'MINE\n');
});

// Round 3: what the merge adds is computed from the merge itself, and nothing the lander did not
// create is overwritten or deleted.
const live = (dir, p) => fs.readFileSync(path.join(dir, p), 'utf8');

test('round 3 B1: a rename onto an ignored live .env, or under .claude/, is refused and the file is untouched', () => {
  const dir = pieceRepo({ files: { 'src/a.txt': null, '.env': 'a\n' } });
  exclude(dir, ['.env']);
  write(dir, { '.env': 'MINE\n' });
  refusesNaming(dir, ['piece', 'order-form'], {}, '.env');
  assert.equal(live(dir, '.env'), 'MINE\n');
  const d2 = pieceRepo({ files: { 'src/a.txt': null, '.claude/worktrees/other/notes.txt': 'a\n' } });
  exclude(d2, ['**/.claude/worktrees/']);
  write(d2, { '.claude/worktrees/other/notes.txt': 'LIVE\n' });
  refusesNaming(d2, ['piece', 'order-form'], {}, '.claude/worktrees/other/notes.txt');
  assert.equal(live(d2, '.claude/worktrees/other/notes.txt'), 'LIVE\n');
});

test('round 3 B2: a directory rename on main that moves a branch-added file onto an ignored live file is refused', () => {
  const dir = pieceRepo({ files: { 'src/new.txt': 'new\n' } });
  commit(dir, { 'code/a.txt': 'a\n', 'src/a.txt': null }, 'main renames src to code');
  exclude(dir, ['code/new.txt']);
  write(dir, { 'code/new.txt': 'MINE\n' });
  refusesNaming(dir, ['piece', 'order-form'], {}, 'code/new.txt');
  assert.equal(live(dir, 'code/new.txt'), 'MINE\n');
});

test('round 3 B3: an ignored file or symlink where the merge needs a folder is refused; an ignored real folder is not', () => {
  const f = pieceRepo({ files: { 'build/x.txt': 'x\n' } });
  exclude(f, ['build']);
  write(f, { build: 'MINE\n' });
  refusesNaming(f, ['piece', 'order-form'], {}, 'build');
  assert.equal(live(f, 'build'), 'MINE\n');
  const l = pieceRepo({ files: { 'cache/x.txt': 'x\n' } });
  exclude(l, ['cache']);
  const outside = mkTmp('b3-out-');
  fs.symlinkSync(outside, path.join(l, 'cache'));
  refusesNaming(l, ['piece', 'order-form'], {}, 'cache');
  assert.equal(fs.lstatSync(path.join(l, 'cache')).isSymbolicLink(), true);
  assert.deepEqual(fs.readdirSync(outside), []);
  const d = pieceRepo({ files: { 'gen/x.txt': 'x\n' } });
  exclude(d, ['gen/other.txt']);
  write(d, { 'gen/other.txt': 'KEEP\n' });
  succeeds(d, ['piece', 'order-form']);
  assert.equal(live(d, 'gen/other.txt'), 'KEEP\n');
  assert.equal(show(d, 'HEAD', 'gen/x.txt'), 'x\n');
});

test('round 3 B4: a branch that adds a path under .claude/ is refused and leaves nothing behind', () => {
  const dir = pieceRepo({ files: { '.claude/x/y.txt': 'y\n' } });
  // The pre-merge wording exactly (rule 1 refuses the same path later, so a looser match proves nothing).
  const r = refuses(dir, ['piece', 'order-form'], {}, /would add \.claude\/x\/y\.txt, which is under \.claude\//);
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false, r.stderr);
});

test('round 3 B5: a check that stages a file and then edits it, or force-adds under .claude/, keeps both files and names them', () => {
  const cmd = 'echo a > f.txt; git add -f f.txt; echo b > f.txt; mkdir -p .claude/x; echo c > .claude/x/g.txt; git add -f .claude/x/g.txt; exit 1';
  const dir = pieceRepo({ repo: { check: cmd } });
  const r = land(dir, ['piece', 'order-form']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(live(dir, 'f.txt'), 'b\n');
  assert.equal(live(dir, '.claude/x/g.txt'), 'c\n');
  const lines = r.stderr.split('\n');
  assert.ok(lines.includes('land: left untracked: f.txt'), r.stderr);
  assert.ok(lines.includes('land: left untracked: .claude/x/g.txt'), r.stderr);
  assert.equal(sh(dir, 'diff', '--cached', '--name-only').trim(), '');
});

test('round 3 B6: a file main stopped tracking and now ignores, which the branch never touched, does not block', () => {
  const dir = pieceRepo({ extra: { 'notes.txt': 'tracked\n' } });
  sh(dir, 'rm', '-q', '--cached', 'notes.txt');
  sh(dir, 'commit', '-q', '-m', 'stop tracking notes');
  exclude(dir, ['notes.txt']);
  succeeds(dir, ['piece', 'order-form']);
  assert.equal(live(dir, 'notes.txt'), 'tracked\n');
});

test('round 3 B7: an ignored live file at the design doc path makes land design refuse, and it is untouched', () => {
  const dir = designRepo();
  exclude(dir, [DOC]);
  write(dir, { [DOC]: 'MINE\n' });
  refusesNaming(dir, ['design', 'order-form'], {}, DOC);
  assert.equal(live(dir, DOC), 'MINE\n');
});

// Round 4: legitimate landings the pre-merge check must let through.
test('round 4 N1: a case-only rename lands', () => {
  // git mv, because on a case-insensitive disk a plain add sees no change
  const dir = pieceRepo({ tail: [] });
  sh(dir, 'checkout', '-q', 'piece/order-form');
  sh(dir, 'mv', 'src/a.txt', 'src/A.txt');
  sh(dir, 'commit', '-q', '-m', 'case-only rename');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form');
  sh(dir, 'checkout', '-q', 'main');
  succeeds(dir, ['piece', 'order-form']);
  assert.ok(sh(dir, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').includes('src/A.txt'));
});

test('round 4 N2: a tracked file that becomes a folder lands', () => {
  const dir = pieceRepo({ extra: { notes: 'n\n' }, files: { notes: null, 'notes/a.md': 'x\n' } });
  succeeds(dir, ['piece', 'order-form']);
  assert.equal(show(dir, 'HEAD', 'notes/a.md'), 'x\n');
});

test('round 4 N3: a tracked symlink that becomes a folder lands', () => {
  const dir = pieceRepo();
  sh(dir, 'branch', '-D', 'piece/order-form');
  fs.symlinkSync('src/a.txt', path.join(dir, 'lnk'));
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'a link');
  branch(dir, 'piece/order-form', [{ files: { lnk: null, 'lnk/a.md': 'x\n', 'src/b.txt': 'b\n' }, msg: 'work' }, RULINGS]);
  succeeds(dir, ['piece', 'order-form']);
  assert.equal(show(dir, 'HEAD', 'lnk/a.md'), 'x\n');
});

test('round 4: a case clash with a path that stays in the merged tree is still refused', () => {
  const dir = pieceRepo({ extra: { 'src/b.txt': 'b\n' }, files: { 'src/c.txt': 'c\n' }, tail: [] });
  sh(dir, 'checkout', '-q', 'piece/order-form');
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: 'z\n', encoding: 'utf8', env: cleanEnvCarryingNothing() }).trim();
  sh(dir, 'update-index', '--add', '--cacheinfo', '100644', blob, 'src/B.txt');
  sh(dir, 'commit', '-q', '-m', 'second spelling');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form');
  sh(dir, 'checkout', '-q', '-f', 'main');
  sh(dir, 'config', 'core.ignorecase', 'false');
  sh(dir, 'reset', '-q', '--hard');
  sh(dir, 'clean', '-fdq');
  refuses(dir, ['piece', 'order-form'], {}, /src\/B\.txt|differ only in case/);
});

// Round 5: a name that only folds to a deleted path is not that path, and a conflict is refused
// from merge-tree, before the checkout is touched.
test('round 5 G1: an ignored live file whose name only folds to a deleted tracked path is refused, intact', () => {
  const fw = 'src/\u{FF46}ile.txt';
  const dir = pieceRepo({ extra: { 'src/file.txt': 'f\n' }, files: { 'src/file.txt': null, [fw]: 'g\n' } });
  exclude(dir, [fw]);
  write(dir, { [fw]: 'MINE\n' });
  refusesNaming(dir, ['piece', 'order-form'], {}, fw);
  assert.equal(live(dir, fw), 'MINE\n');
});

test('round 5 G2: an ignored live file whose name only folds to a deleted tracked file, where the merge needs a folder, is refused, intact', () => {
  const fw = '\u{FF46}ix';
  const dir = pieceRepo({ extra: { fix: 'f\n' }, files: { fix: null, [`${fw}/a.md`]: 'x\n' } });
  exclude(dir, [fw]);
  write(dir, { [fw]: 'MINE\n' });
  refusesNaming(dir, ['piece', 'order-form'], {}, fw);
  assert.equal(live(dir, fw), 'MINE\n');
});

test('round 5 G6: a file/folder conflict is refused as conflicts, and an ignored foo~HEAD is untouched', () => {
  const dir = pieceRepo({ files: { 'foo/x': 'x\n' } });
  commit(dir, { foo: 'main\n' }, 'main adds the file foo');
  exclude(dir, ['foo~HEAD']);
  write(dir, { 'foo~HEAD': 'MINE\n' });
  const r = refusesNaming(dir, ['piece', 'order-form'], {}, 'has conflicts');
  assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
  assert.equal(live(dir, 'foo~HEAD'), 'MINE\n');
});

test('round 5 N5 to N7: content, modify/delete and add/add conflicts are refused before the checkout is touched', () => {
  const content = pieceRepo({ files: { 'src/a.txt': 'branch\n' } });
  commit(content, { 'src/a.txt': 'main\n' }, 'main edits');
  refuses(content, ['piece', 'order-form'], {}, /has conflicts/);
  const md = pieceRepo({ files: { 'src/a.txt': null } });
  commit(md, { 'src/a.txt': 'main\n' }, 'main edits');
  refuses(md, ['piece', 'order-form'], {}, /has conflicts/);
  const aa = pieceRepo({ files: { 'src/n.txt': 'branch\n' } });
  commit(aa, { 'src/n.txt': 'main\n' }, 'main adds it too');
  refuses(aa, ['piece', 'order-form'], {}, /has conflicts/);
});

// item 3: a turn's answer covers a protected change only in the landing that closes that turn's brief.
const MATTER = 'docs/product/briefs/tea-prices.md';
const matterBrief = (state = 'open') => brief({ turns: [principalTurn(1)], state, name: 'tea-prices' }).replace('kind: piece', 'kind: matter').replace('feature: orders', 'feature:').replace('piece: tea-prices', 'piece:');
const MATTER_WORDS = 'Edit the workspace page\n\nPrincipal-words: tea-prices#T1: "ship it" (2026-11-22)';

test("item 3: land piece, which closes the piece's brief, lets a turn trailer for that brief cover a protected change", () => {
  const dir = pieceRepo({ turns: [namingTurn('scripts/new.mjs')], files: { 'scripts/new.mjs': 'x\n' } });
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.match(show(dir, 'HEAD', BRIEF), /state: closed/);
  assert.equal(show(dir, 'HEAD', 'scripts/new.mjs'), 'x\n');
});

test('extra: matter_briefs', () => {
  // the twin of the case above: a trailer naming a matter brief that this landing leaves open covers nothing
  const other = pieceRepo({ turns: [principalTurn(1)], extra: { [MATTER]: matterBrief() }, files: { 'scripts/new.mjs': 'x\n' }, repo: { yaml: { extra: 'extras:\n  matter_briefs: on\n' } } });
  refuses(other, ['piece', 'order-form', '-m', MATTER_WORDS], {}, /scripts\/new\.mjs is protected/);
});

test.skip('extra: matter_briefs — not in 0.1', () => {
  // land pages covers a guarded change only when the same landing closes the matter brief
  const mk = () => makeRepo({ extra: { [MATTER]: matterBrief(), 'docs/product/workspace-page.md': '# Workspace\n' } });
  const closes = mk();
  write(closes, { 'docs/product/workspace-page.md': '# Workspace\nChanged.\n', [MATTER]: matterBrief('closed') });
  succeeds(closes, ['pages', '-m', MATTER_WORDS]);
  assert.match(show(closes, 'HEAD', 'docs/product/workspace-page.md'), /Changed/);
  assert.match(show(closes, 'HEAD', MATTER), /state: closed/);
  const open = mk();
  write(open, { 'docs/product/workspace-page.md': '# Workspace\nChanged.\n' });
  refuses(open, ['pages', '-m', MATTER_WORDS], {}, /workspace-page\.md is protected/);
});

test('item 5: a failing check that makes files leaves them, even under .claude/, and names them (land piece)', () => {
  const dir = pieceRepo({ repo: { check: `${MAKE_FILES}; exit 1` } });
  assert.equal(fs.existsSync(path.join(dir, '.git', 'info', 'exclude')) && /claude/.test(fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8')), false);
  const h = head(dir);
  const r = land(dir, ['piece', 'order-form']);
  leftAlone(dir, r);
  assert.match(r.stderr, /land: refused: the check failed/);
  assert.equal(head(dir), h);
  assert.equal(fs.existsSync(path.join(dir, 'src/b.txt')), false, 'the merged file is gone');
});

test('item 5: a failing hook that makes files leaves them, even under .claude/, and names them (land pages)', () => {
  const dir = makeRepo();
  hook(dir, 'pre-commit', `${MAKE_FILES}; exit 1`);
  write(dir, { [PRD]: stream({ state: 'Paused. Updated 2026-11-26.' }) });
  const r = land(dir, ['pages', 'pause']);
  leftAlone(dir, r);
  assert.match(r.stderr, /land: error: git commit failed/);
  assert.match(fs.readFileSync(path.join(dir, PRD), 'utf8'), /Paused/, "the lead's own edit stays");
});

test('item 5: an undo removes the files the lander wrote, and nothing else', () => {
  // the status files are new on main here, so the lander writes them; a failing hook then undoes it
  const dir = makeRepo();
  fs.rmSync(path.join(dir, 'docs/product/status.json'));
  fs.rmSync(path.join(dir, 'docs/product/status.md'));
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'drop the status files');
  hook(dir, 'pre-commit', 'exit 1');
  write(dir, { [PRD]: stream({ state: 'Paused. Updated 2026-11-26.' }) });
  const r = land(dir, ['pages', 'pause']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(fs.existsSync(path.join(dir, 'docs/product/status.json')), false);
  assert.equal(fs.existsSync(path.join(dir, 'docs/product/status.md')), false);
  assert.doesNotMatch(r.stderr, /left untracked/);
});

// ---- the By mark ----

const withBy = (t, value) => t.replace(/(- Needs: \w+\n)/, `$1- By: ${value}\n`);

test.skip('extra: signed_answers — not in 0.1', () => {
  // land pages lands a By mark on a waiting principal turn already asked, with no trailer, and status.json carries it
  const dir = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '' }), turn(2, { needs: 'Marlo', answer: '' })] });
  write(dir, { [BRIEF]: brief({ turns: [withBy(turn(1, { needs: 'Marlo', answer: '' }), 'tap'), withBy(turn(2, { needs: 'Marlo', answer: '' }), 'confirm')] }) });
  succeeds(dir, ['pages', 'Mark two turns']);
  assert.match(show(dir, 'HEAD', BRIEF), /- Needs: Marlo\n- By: tap\n- Options:/);
  const list = JSON.parse(show(dir, 'HEAD', 'docs/product/status.json')).principal_list;
  assert.deepEqual(list.map((e) => [e.turn, e.by]), [['T1', 'tap'], ['T2', 'confirm']]);
  assert.equal(porcelain(dir), '');
  assert.deepEqual(checkRecords(fsTree(dir)), []);
});

test.skip('extra: signed_answers — not in 0.1', () => {
  // land pages lands the principal's answer on a turn that carries By
  const dir = makeRepo({ turns: [withBy(turn(1, { needs: 'Marlo', answer: '' }), 'tap')] });
  write(dir, { [BRIEF]: brief({ turns: [withBy(turn(1, { needs: 'Marlo', answer: 'Marlo, "yes please", 2026-11-27' }), 'tap')] }) });
  succeeds(dir, ['pages', 'Answer\n\nPrincipal-words: order-form#T1: "yes please" (2026-11-27)']);
  assert.deepEqual(JSON.parse(show(dir, 'HEAD', 'docs/product/status.json')).principal_list, []);
});

test.skip('extra: signed_answers — not in 0.1', () => {
  // land pages refuses a bad By value, a repeated By, and By on a lead turn
  const bad = [
    [withBy(turn(1, { needs: 'Marlo', answer: '' }), 'swipe'), /By "swipe" is not tap or confirm/],
    [withBy(withBy(turn(1, { needs: 'Marlo', answer: '' }), 'tap'), 'tap'), /the line "- By:" is repeated/],
    [withBy(turn(1, { needs: 'lead', answer: '' }), 'tap'), /By is only for a turn whose Needs is Marlo/],
  ];
  for (const [t, pattern] of bad) {
    const dir = makeRepo({ turns: [t.replace(/- By: .*\n/g, '')] });
    write(dir, { [BRIEF]: brief({ turns: [t] }) });
    refuses(dir, ['pages', 'Mark a turn'], {}, pattern);
  }
});
