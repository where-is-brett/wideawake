// A bent copy of the history (a grafts file, a changed commit-graph, a shallow clone) makes land and
// check accept nothing the whole history refuses. Every repository here is a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { hardGit } from '../lib/version.mjs';
import { FORMS } from '../lib/land-forms.mjs';
import { RULINGS, commit, makeRepo, mkTmp, pieceRepo, refuses, sh, succeeds } from './land-kit.mjs';
import { kitGit } from './install-kit.mjs';
import { BRANCH, install, scenario, stateOf } from './install-land-kit.mjs';

const CHECK_CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'check.mjs');
const BAD = 'work\n\nCo-Authored-By: A <a@example.invalid>';
const PIECE = ['piece', 'order-form', '-m', 'Land the order form'];
const MID = { tail: [{ files: { 'src/c.txt': 'c\n' }, msg: 'c' }, RULINGS] };
const LATER = 'a second line on main\n';

const rp = (d, r) => sh(d, 'rev-parse', r).trim();
// Git as a person runs it: the kit's own git reads the whole history, as the core does.
const plain = (d, ...args) => execFileSync('git', args, { cwd: d, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: mkTmp('plain-home-') } });

// git reads `child` as having only this parent
const graft = (d, child, parent) => {
  fs.mkdirSync(path.join(d, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(d, '.git', 'info', 'grafts'), `${child} ${parent}\n`);
};

// The same lie written into the commit-graph: the first parent of `child` in its commit data.
function graph(d, child, parent) {
  plain(d, 'commit-graph', 'write', '--reachable');
  const file = path.join(d, '.git', 'objects', 'info', 'commit-graph');
  const b = fs.readFileSync(file);
  const size = child.length / 2;
  const table = Array.from({ length: b[6] + 1 }, (_, i) => ({ id: b.toString('latin1', 8 + i * 12, 12 + i * 12), at: Number(b.readBigUInt64BE(12 + i * 12)) }));
  const at = (id) => table.find((c) => c.id === id).at;
  const count = (table[table.findIndex((c) => c.id === 'OIDL') + 1].at - at('OIDL')) / size;
  const ids = Array.from({ length: count }, (_, i) => b.toString('hex', at('OIDL') + i * size, at('OIDL') + (i + 1) * size));
  b.writeUInt32BE(ids.indexOf(parent), at('CDAT') + ids.indexOf(child) * (size + 16) + size);
  fs.rmSync(file);
  fs.writeFileSync(file, b);
}

// Each bend, and the check that plain git is taken in by it, so that no row passes for nothing.
const BENDS = [['a whole history', null], ['a grafts file', graft], ['a changed commit-graph', graph]];
function bent(d, bend, child, parent) {
  if (bend === null) return;
  bend(d, child, parent);
  assert.equal(plain(d, 'log', '-1', '--format=%P', child).split(/\s/)[0], parent, 'the bend does not reach git');
}

for (const [how, bend] of BENDS) {
  test(`land refuses an attribution line on the branch, with ${how}`, () => {
    const d = pieceRepo({ msg: BAD, ...MID });
    const bad = rp(d, 'piece/order-form~2');
    bent(d, bend, rp(d, 'piece/order-form~1'), rp(d, 'main'));
    refuses(d, PIECE, {}, new RegExp(`commit ${bad.slice(0, 7)} on piece/order-form carries an attribution line`));
  });

  test(`land keeps a line that main changed later, with ${how}`, () => {
    const d = pieceRepo(MID);
    commit(d, { 'src/a.txt': LATER }, 'main moves on');
    bent(d, bend, rp(d, 'piece/order-form~1'), rp(d, 'main'));
    succeeds(d, PIECE);
    assert.equal(sh(d, 'show', 'main:src/a.txt'), LATER);
  });

  test(`check names a protected file of the branch, with ${how}`, () => {
    const d = pieceRepo({ files: { 'scripts/new.sh': 'echo\n' }, ...MID });
    commit(d, { 'src/z.txt': 'z\n' }, 'main moves on');
    // main is read as a child of the branch's first commit, which holds the protected file
    bent(d, bend, rp(d, 'main'), rp(d, 'piece/order-form~2'));
    sh(d, 'checkout', '-q', 'piece/order-form');
    const r = spawnSync(process.execPath, [CHECK_CLI], { cwd: d, encoding: 'utf8', env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, HOME: mkTmp('check-home-') } });
    assert.match(r.stdout, /^protected: scripts\/new\.sh /m, r.stdout + r.stderr);
  });

  test(`the version reader's git reads the real parents, with ${how}`, () => {
    const d = pieceRepo(MID);
    const child = rp(d, 'piece/order-form~1');
    const real = rp(d, 'piece/order-form~2');
    bent(d, bend, child, rp(d, 'main'));
    assert.equal(hardGit(d, ['log', '-1', '--format=%P', child]).trim(), real);
  });
}

// ---- a shallow clone ----

const SHALLOW = 'the repository is shallow, so its history is cut short; run git fetch --unshallow first';
const SHALLOW_LAND = new RegExp(`^land: refused: ${SHALLOW}$`);
const SHALLOW_CHECK = 'the repository is shallow, so the merge with main cannot be judged; run git fetch --unshallow first';
const NOT_CLEAN = 'main and this branch do not merge cleanly; bring main into the branch first';

// A clone holding the last `depth` commits of main and of `branches`, set up as a person's own.
// Only a file:// address makes git honour --depth.
function shallowClone(d, depth, branches = []) {
  const c = path.join(mkTmp('shallow-'), 'repo');
  sh(d, 'clone', '-q', '--depth', String(depth), '--no-single-branch', `file://${d}`, c);
  for (const b of branches) sh(c, 'branch', b, `origin/${b}`);
  sh(c, 'config', 'user.name', 't');
  sh(c, 'config', 'user.email', 't@example.invalid');
  sh(c, 'config', 'core.hooksPath', path.join(c, '.git', 'hooks'));
  assert.equal(sh(c, 'rev-parse', '--is-shallow-repository').trim(), 'true', 'the clone is not shallow');
  return c;
}

// The branch starts with an attribution line and has since taken main in, so a clone of depth 3
// holds the branch and main and not that line.
function tookMain(files = {}) {
  const d = pieceRepo({ msg: BAD, files, tail: [{ files: { 'src/c.txt': 'c\n' }, msg: 'c' }, { files: { 'src/d.txt': 'd\n' }, msg: 'd' }] });
  const bad = rp(d, 'piece/order-form~2');
  commit(d, { 'src/a.txt': LATER }, 'main moves on');
  sh(d, 'checkout', '-q', 'piece/order-form');
  sh(d, 'merge', '-q', '--no-ff', '-m', 'take main', 'main');
  sh(d, 'commit', '-q', '--allow-empty', ...RULINGS.msgs.flatMap((m) => ['-m', m]));
  sh(d, 'checkout', '-q', 'main');
  return { d, bad };
}

// One row per form of the command; install needs a project of its own and has its rows below.
const FORM_ARGS = {
  prd: ['prd', 'tea-stand'],
  design: ['design', 'order-form'],
  piece: PIECE.slice(0, 2),
  outside: ['outside', 'order-form'],
  upgrade: ['upgrade', '9.9.9', '--from', '.'],
  pages: ['pages'],
};

test('every form of land has a shallow row here', () => {
  assert.deepEqual([...Object.keys(FORM_ARGS), 'install'].sort(), Object.keys(FORMS).sort());
});

for (const [form, args] of Object.entries(FORM_ARGS)) {
  test(`land ${form} in a shallow clone is refused and moves nothing`, () => {
    const { d } = tookMain();
    const c = shallowClone(d, 3, ['piece/order-form']);
    refuses(c, [...args, '-m', 'Land it'], {}, SHALLOW_LAND);
  });
}

test('after git fetch --unshallow the attribution line is refused by name', () => {
  const { d, bad } = tookMain();
  const c = shallowClone(d, 3, ['piece/order-form']);
  refuses(c, PIECE, {}, SHALLOW_LAND);
  sh(c, 'fetch', '-q', '--unshallow');
  refuses(c, PIECE, {}, new RegExp(`commit ${bad.slice(0, 7)} on piece/order-form carries an attribution line`));
});

test('a linked worktree of a shallow clone is refused like the clone', () => {
  const { d } = tookMain();
  const c = shallowClone(d, 3, ['piece/order-form']);
  sh(c, 'checkout', '-q', '--detach');
  const tree = path.join(mkTmp('linked-'), 'tree');
  sh(c, 'worktree', 'add', '-q', tree, 'main');
  refuses(tree, PIECE, {}, SHALLOW_LAND);
});

function assertInstallShallow(s) {
  const r = install(s);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.stderr, `land: refused: ${SHALLOW}\n`);
  assert.deepEqual(stateOf(s), s.before);
}

test('land install in a shallow clone is refused and moves nothing', () => {
  const s = scenario({ files: { 'src/a.txt': 'a\n' } });
  const c = shallowClone(s.repo, 1, ['main']);
  assertInstallShallow({ ...s, repo: c });
});

// with no main the clone is shallow through another branch, fetched with --depth
test('land install with no main in a shallow repository is refused too', () => {
  const s = scenario();
  const other = makeRepo();
  commit(other, { 'src/z.txt': 'z\n' }, 'later');
  kitGit(s.repo, 'fetch', '-q', '--depth', '1', `file://${other}`, 'main');
  assertInstallShallow(s);
});

const check = (d) => spawnSync(process.execPath, [CHECK_CLI], { cwd: d, encoding: 'utf8', env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, HOME: mkTmp('check-home-') } });

const shallowCheck = (depth) => {
  const { d } = tookMain({ 'scripts/new.sh': 'echo\n' });
  const c = shallowClone(d, depth, ['piece/order-form']);
  sh(c, 'checkout', '-q', 'piece/order-form');
  const r = check(c);
  assert.match(r.stdout, /^protected: scripts\/new\.sh /m, r.stdout + r.stderr);
  return r.stdout.split('\n');
};

test('check says the clone is shallow where the cut leaves no merge to judge', () => {
  const lines = shallowCheck(1);
  assert.ok(lines.includes(SHALLOW_CHECK), lines.join('\n'));
  assert.ok(!lines.includes(NOT_CLEAN), lines.join('\n'));
});

// at depth 3 the clone holds main's commit below the branch's merge of it, so the merge is judged
test('check says nothing of the cut where the branch took main in above it', () => {
  assert.doesNotMatch(shallowCheck(3).join('\n'), /shallow|do not merge cleanly/);
});

test('check in a shallow clone that merges cleanly says nothing of it', () => {
  const d = makeRepo();
  commit(d, { 'src/z.txt': 'z\n' }, 'later');
  const c = shallowClone(d, 1);
  sh(c, 'checkout', '-q', '-b', 'topic');
  commit(c, { 'scripts/new.sh': 'echo\n' }, 'work');
  const r = check(c);
  assert.match(r.stdout, /^protected: scripts\/new\.sh /m, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /shallow|do not merge cleanly/);
});

// main changes a protected file from a to b, the topic branches there and puts a back, and main goes
// on to c and takes in a side branch cut from the first commit. A clone of depth 4 holds that first
// commit through the side branch and not main's way down to b, so git merges from the older commit.
function olderBase() {
  const d = makeRepo({ extra: { 'scripts/new.sh': 'a\n' } });
  sh(d, 'branch', 'side');
  commit(d, { 'scripts/new.sh': 'b\n' }, 'main takes b');
  sh(d, 'checkout', '-q', '-b', 'topic');
  commit(d, { 'scripts/new.sh': 'a\n' }, 'topic puts a back');
  sh(d, 'checkout', '-q', 'side');
  commit(d, { 'src/side.txt': 's\n' }, 'side');
  sh(d, 'checkout', '-q', 'main');
  commit(d, { 'scripts/new.sh': 'c\n' }, 'main takes c');
  commit(d, { 'src/y.txt': 'y\n' }, 'main moves on');
  commit(d, { 'src/z.txt': 'z\n' }, 'and on');
  sh(d, 'merge', '-q', '--no-ff', '-m', 'take side', 'side');
  return shallowClone(d, 4, ['topic']);
}

const PROTECTED_NEW = /^protected: scripts\/new\.sh /m;

function assertCutThenWhole(clone, dir) {
  const cut = check(dir).stdout.split('\n');
  assert.equal(cut.filter((l) => l === SHALLOW_CHECK).length, 1, cut.join('\n'));
  assert.ok(!cut.includes(NOT_CLEAN), cut.join('\n'));
  sh(clone, 'fetch', '-q', '--unshallow');
  const whole = check(dir);
  assert.match(whole.stdout, PROTECTED_NEW, whole.stdout + whole.stderr);
  assert.ok(whole.stdout.split('\n').includes(NOT_CLEAN), whole.stdout);
  assert.doesNotMatch(whole.stdout, /shallow/);
}

test('check says the clone is shallow where the cut makes git merge from an older commit', () => {
  const c = olderBase();
  sh(c, 'checkout', '-q', 'topic');
  assertCutThenWhole(c, c);
});

test('check says the same from a linked worktree of that clone', () => {
  const c = olderBase();
  const tree = path.join(mkTmp('linked-'), 'tree');
  sh(c, 'worktree', 'add', '-q', tree, 'topic');
  assertCutThenWhole(c, tree);
});

// main's tip is the common commit, so nothing below a cut can be a better one
test('check says nothing of a cut elsewhere on a branch that holds main\'s tip', () => {
  const d = makeRepo();
  sh(d, 'branch', 'side');
  commit(d, { 'src/z.txt': 'z\n' }, 'main moves on');
  sh(d, 'checkout', '-q', 'side');
  commit(d, { 'src/side.txt': 's\n' }, 'side');
  commit(d, { 'src/side2.txt': 's\n' }, 'side again');
  sh(d, 'checkout', '-q', '-b', 'topic', 'main');
  sh(d, 'merge', '-q', '--no-ff', '-m', 'take side', 'side');
  sh(d, 'checkout', '-q', 'main');
  // with no ref of its own, the side branch is cut just below the merge
  sh(d, 'branch', '-q', '-D', 'side');
  const c = shallowClone(d, 2, ['topic']);
  sh(c, 'checkout', '-q', 'topic');
  const cut = fs.readFileSync(path.join(c, '.git', 'shallow'), 'utf8').split('\n');
  assert.ok(cut.includes(rp(c, 'HEAD^2')), 'no cut commit beside main\'s tip');
  const r = check(c);
  assert.doesNotMatch(r.stdout + r.stderr, /shallow|do not merge cleanly/);
});

// The first commit holds F and its child b2 deletes it. main and the topic each go on from b2 and take
// in a side branch cut from the first commit. A clone of depth 3 reaches both commits and not the step
// between them, so it sees two common commits where the whole history has one.
function twoBases(mainAlso) {
  const d = makeRepo({ extra: { 'scripts/new.sh': 'a\n' } });
  // fixed dates, b2 the older: git takes the newer common commit where it needs one
  const dated = (year, ...args) => execFileSync('git', args, { cwd: d, env: { ...cleanEnvCarryingNothing(), GIT_AUTHOR_DATE: `${year}-01-01T00:00:00Z`, GIT_COMMITTER_DATE: `${year}-01-01T00:00:00Z` } });
  dated(2020, 'commit', '-q', '--amend', '--no-edit', '--date=2020-01-01T00:00:00Z');
  for (const side of ['s1', 's2']) {
    sh(d, 'checkout', '-q', '-b', side, 'main');
    commit(d, { [`src/${side}.txt`]: 's\n' }, side);
  }
  sh(d, 'checkout', '-q', 'main');
  sh(d, 'rm', '-q', '--', 'scripts/new.sh');
  dated(2010, 'commit', '-q', '-m', 'b2 deletes F');
  sh(d, 'checkout', '-q', '-b', 'topic');
  commit(d, { 'scripts/new.sh': 'a\n' }, 'topic puts F back');
  sh(d, 'merge', '-q', '--no-ff', '-m', 'take s2', 's2');
  sh(d, 'checkout', '-q', 'main');
  commit(d, mainAlso, 'main moves on');
  sh(d, 'merge', '-q', '--no-ff', '-m', 'take s1', 's1');
  sh(d, 'branch', '-q', '-D', 's1', 's2');
  const c = shallowClone(d, 3, ['topic']);
  sh(c, 'checkout', '-q', 'topic');
  assert.equal(sh(c, 'merge-base', '--all', 'main', 'topic').trim().split('\n').length, 2, 'the clone does not see two common commits');
  return c;
}

for (const [what, mainAlso, conflicts] of [
  ['would merge cleanly though the whole history does not', { 'scripts/new.sh': 'other\n' }, true],
  ['would drop the protected file', { 'src/y.txt': 'y\n' }, false],
]) {
  test(`check says the clone is shallow where two common commits ${what}`, () => {
    const c = twoBases(mainAlso);
    const cut = check(c).stdout.split('\n');
    assert.equal(cut.filter((l) => l === SHALLOW_CHECK).length, 1, cut.join('\n'));
    sh(c, 'fetch', '-q', '--unshallow');
    const whole = check(c);
    assert.match(whole.stdout, PROTECTED_NEW, whole.stdout + whole.stderr);
    assert.equal(whole.stdout.split('\n').includes(NOT_CLEAN), conflicts, whole.stdout);
    assert.doesNotMatch(whole.stdout, /shallow/);
  });
}
