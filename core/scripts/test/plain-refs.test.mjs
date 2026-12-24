// A branch the core names is one plain branch: a tag of its whole name, a second spelling on a disk that
// ignores case, a symbolic ref or a broken ref file is never read in its place. Every repository here
// is a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  AGREED, DOC, PRD, branch, commit, designRepo, makeRepo, mkTmp, pieceRepo, prdBranchRepo, refuses, row, sh, show, stream, succeeds, write,
} from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy } from './install-kit.mjs';
import { BASE, BRANCH, assertRefused, install, messageFor, scenario, tipOf } from './install-land-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';
import { liveReport } from '../lib/live.mjs';
import { refuseHooksPath } from '../lib/hooks-path.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CASE_FOLDS = fs.existsSync(here.toUpperCase());
const B = 'piece/order-form';
const TWIN = 'piece/Order-Form';

const rp = (d, r) => sh(d, 'rev-parse', r).trim();
const refFile = (d, name) => path.join(d, '.git', 'refs', 'heads', ...name.split('/'));
const loose = (d, name, text) => {
  fs.mkdirSync(path.dirname(refFile(d, name)), { recursive: true });
  fs.writeFileSync(refFile(d, name), text);
};
// the branch gone, and a tag of its whole name at `at` in its place
const standIn = (d, at, name = B) => {
  sh(d, 'tag', `refs/heads/${name}`, at);
  sh(d, 'branch', '-q', '-D', name);
};
// the branch packed, and a loose second spelling at `at`
const twin = (d, at) => {
  sh(d, 'pack-refs', '--all');
  loose(d, TWIN, `${at}\n`);
};
// the second spelling alone
const spelled = (d, at, name = B, other = TWIN) => {
  sh(d, 'branch', '-q', '-D', name);
  loose(d, other, `${at}\n`);
};
const empty = (d, name = B) => {
  sh(d, 'branch', '-q', '-D', name);
  loose(d, name, '');
};
const symbolic = (d, name = B) => {
  sh(d, 'branch', '-q', 'elsewhere', name);
  sh(d, 'symbolic-ref', `refs/heads/${name}`, 'refs/heads/elsewhere');
};

const LINES = {
  points: `${B} only points at refs/heads/elsewhere`,
  letters: `another branch, ${TWIN}, has the name ${B} in other letters`,
  commit: `${B} is not a commit`,
  read: `${B} cannot be read`,
};

// ---- the rule ----

const rule = () => import('../lib/main-ref.mjs');
const runIn = (d) => (args) => sh(d, ...args);

function withBranch(o) {
  const d = makeRepo(o);
  const older = rp(d, 'main');
  commit(d, { 'src/z.txt': 'z\n' }, 'later');
  sh(d, 'branch', B);
  return { d, older, tip: rp(d, B) };
}

const TAKEN = [
  ['a plain branch', () => {}],
  ['a packed branch', ({ d }) => sh(d, 'pack-refs', '--all')],
  ['a tag of the same short name beside it', ({ d, older }) => sh(d, 'tag', B, older)],
  ['a tag of its whole name beside it', ({ d, older }) => sh(d, 'tag', `refs/heads/${B}`, older)],
];
for (const [what, bend] of TAKEN) {
  test(`the rule takes ${what}`, async () => {
    const { commitOfBranch } = await rule();
    const r = withBranch();
    bend(r);
    assert.equal(commitOfBranch(runIn(r.d), B), r.tip);
  });
}

test('the rule takes a SHA-256 branch', async () => {
  const { commitOfBranch } = await rule();
  const { d, tip } = withBranch({ format: 'sha256' });
  assert.match(tip, /^[0-9a-f]{64}$/);
  assert.equal(commitOfBranch(runIn(d), B), tip);
});

const NONE = [
  ['nothing there', ({ d }) => sh(d, 'branch', '-q', '-D', B)],
  ['a tag in its place', ({ d, older }) => standIn(d, older)],
  ['only a branch below the name', ({ d }) => sh(d, 'branch', '-q', '-m', B, `${B}/deep`)],
];
for (const [what, bend] of NONE) {
  test(`the rule finds no branch with ${what}`, async () => {
    const { commitOfBranch } = await rule();
    const r = withBranch();
    bend(r);
    assert.equal(commitOfBranch(runIn(r.d), B), null);
  });
}

// a row's piece cell may be empty or hold a pattern, and git lists by pattern
test('the rule finds no branch by a name no branch can have', async () => {
  const { commitOfBranch } = await rule();
  const { d } = withBranch();
  for (const name of ['piece/', 'piece/*', 'piece/order-for?']) assert.equal(commitOfBranch(runIn(d), name), null, name);
});

const REFUSED = [
  ['a symbolic branch', ({ d }) => symbolic(d), LINES.points],
  ['a second spelling alone', ({ d, older }) => spelled(d, older), LINES.letters],
  ['a second spelling beside a packed branch', ({ d, older }) => twin(d, older), LINES.letters],
  ['an empty ref file', ({ d }) => empty(d), LINES.read],
  ['an empty ref file over a packed branch', ({ d }) => {
    sh(d, 'pack-refs', '--all');
    loose(d, B, '');
  }, LINES.read],
  ['a symbolic ref to nothing', ({ d }) => sh(d, 'symbolic-ref', `refs/heads/${B}`, 'refs/heads/nothing'), LINES.read],
  ['a branch at a tag object', ({ d }) => {
    sh(d, 'tag', '-a', '-m', 'a tag', 'noted', B);
    loose(d, B, `${rp(d, 'refs/tags/noted')}\n`);
  }, LINES.commit],
];
for (const [what, bend, line] of REFUSED) {
  test(`the rule refuses ${what}`, async () => {
    const { commitOfBranch, NotPlain } = await rule();
    const r = withBranch();
    bend(r);
    assert.throws(() => commitOfBranch(runIn(r.d), B), (e) => e instanceof NotPlain && e.message === line);
  });
}

// git lists the packed branch and looks up the broken file
test('the rule refuses a branch that git lists and cannot look up', { skip: !CASE_FOLDS && 'the disk keeps case' }, async () => {
  const { commitOfBranch } = await rule();
  const { d } = withBranch();
  twin(d, 'not a commit');
  assert.throws(() => commitOfBranch(runIn(d), B), { message: LINES.read });
});

test('the rule does not take a failed listing for no branch', async () => {
  const { commitOfBranch, NotPlain } = await rule();
  assert.throws(() => commitOfBranch(() => { throw new Error('git broke'); }, B), (e) => !(e instanceof NotPlain) && e.message === 'git broke');
});

test('the line for no branch names a ref that has its whole name', async () => {
  const { noBranchLine } = await rule();
  const r = withBranch();
  sh(r.d, 'branch', '-q', '-D', B);
  assert.equal(noBranchLine(runIn(r.d), B), `no branch ${B}`);
  for (const ref of [`refs/refs/heads/${B}`, `refs/remotes/refs/heads/${B}`, `refs/heads/refs/heads/${B}`, `refs/tags/refs/heads/${B}`]) {
    sh(r.d, 'update-ref', ref, r.older);
    assert.equal(noBranchLine(runIn(r.d), B), `no branch ${B}: ${ref} is no branch`);
  }
});

// ---- where the refs folder is not as files keep it ----

const link = (d, name, to) => {
  fs.mkdirSync(path.dirname(refFile(d, name)), { recursive: true });
  fs.rmSync(refFile(d, name), { force: true });
  fs.symlinkSync(to, refFile(d, name));
};
const probe = mkTmp('reftable-');
const REFTABLE = spawnSync('git', ['init', '-q', '--ref-format=reftable', probe]).status === 0;
const NO_REFTABLE = !REFTABLE && 'this git makes no reftable repository';
const reftable = (d) => sh(d, 'refs', 'migrate', '--ref-format=reftable');

test('the rule finds no branch in a reftable repository with nothing there', { skip: NO_REFTABLE }, async () => {
  const { commitOfBranch } = await rule();
  const { d } = withBranch();
  sh(d, 'branch', '-q', '-D', B);
  reftable(d);
  assert.equal(commitOfBranch(runIn(d), B), null);
});

for (const [what, to] of [['a branch', 'refs/heads/elsewhere'], ['nothing', 'refs/heads/nothing']]) {
  test(`the rule refuses a ref file that is a symbolic link to ${what}`, async () => {
    const { commitOfBranch, NotPlain } = await rule();
    const { d } = withBranch();
    sh(d, 'branch', 'elsewhere');
    link(d, B, to);
    assert.throws(() => commitOfBranch(runIn(d), B), (e) => e instanceof NotPlain && e.message === LINES.read);
  });
}

test('the rule finds no branch by a name with an empty part or a part that begins with a dot, or a name too long', async () => {
  const { commitOfBranch } = await rule();
  const { d } = withBranch();
  for (const name of ['piece/../main', 'piece//order-form', 'piece/./order-form', `piece/${'x'.repeat(300)}`]) {
    assert.equal(commitOfBranch(runIn(d), name), null, name);
  }
});

test('the rule refuses a look-up that gives another commit', async () => {
  const { commitOfBranch } = await rule();
  const listed = `${'1'.repeat(40)} commit refs/heads/${B} \n`;
  const run = (args) => (args[0] === 'for-each-ref' ? listed : `${'2'.repeat(40)} refs/heads/${B}\n`);
  assert.throws(() => commitOfBranch(run, B), { message: LINES.read });
});

test('the rule finds no branch with only a branch below a second spelling of the name', async () => {
  const { commitOfBranch } = await rule();
  const { d } = withBranch();
  sh(d, 'branch', '-q', '-D', B);
  sh(d, 'branch', `${TWIN}/deep`);
  assert.equal(commitOfBranch(runIn(d), B), null);
});

// git 2.56 lists below a name only in the same letters, so the listing that does is made up here
test('the rule takes a listed branch below the name in other letters for nothing', async () => {
  const { commitOfBranch } = await rule();
  const none = mkTmp('common-');
  const listed = `${'1'.repeat(40)} commit refs/heads/${TWIN}/deep \n`;
  assert.equal(commitOfBranch((args) => (args[0] === 'for-each-ref' ? listed : `${none}\n`), B), null);
});

// ---- the landing forms ----

const exact = (line) => new RegExp(`^${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const noBranch = (name) => `no branch ${name}: refs/tags/refs/heads/${name} is no branch`;

const PIECE_BENDS = [
  ['a tag in the place of its deleted branch', (d) => standIn(d, rp(d, B)), noBranch(B)],
  ['a symbolic branch', (d) => symbolic(d), LINES.points],
  ['a second spelling beside its packed branch', (d) => twin(d, rp(d, B)), LINES.letters],
  ['an empty ref file', (d) => empty(d), LINES.read],
];
for (const [what, bend, line] of PIECE_BENDS) {
  test(`land piece refuses ${what}`, () => {
    const d = pieceRepo();
    bend(d);
    refuses(d, ['piece', 'order-form', '-m', 'Land the order form'], {}, exact(`land: refused: ${line}`));
  });
}

const OUTSIDE = 'outside/tweak';
function outsideRepo() {
  const d = makeRepo({ yaml: { extra: 'outside:\n  - poc/\n' } });
  branch(d, OUTSIDE, [{ files: { 'poc/a.js': 'a\n' }, msg: 'outside work' }]);
  return d;
}
const FORMS = [
  ['prd', () => prdBranchRepo(), 'stream/tea-stand', ['prd', 'tea-stand', '-m', 'Land the page']],
  ['design', () => designRepo(), B, ['design', 'order-form', '-m', 'Land the design']],
  ['outside', outsideRepo, OUTSIDE, ['outside', 'tweak', '-m', 'Add the proof\n\nReviewed-by: Test Lead']],
];
for (const [form, make, name, args] of FORMS) {
  test(`land ${form} refuses a tag in the place of its deleted branch`, () => {
    const d = make();
    standIn(d, rp(d, name), name);
    refuses(d, args, {}, exact(`land: refused: ${noBranch(name)}`));
  });
}

// ---- land pages: who owns a stream ----

const S = 'stream/tea-stand';
const EDIT = 'Building more. Updated 2026-11-27.';
const UNTOLD = (line) => `land: refused: ${PRD}: its owner cannot be told: ${line}`;

function streamRepo(name = S) {
  const d = makeRepo();
  branch(d, name, [{ empty: true, msgs: ['work'] }]);
  write(d, { [PRD]: stream({ state: EDIT }) });
  return d;
}

const OWNERS = [
  ['a second spelling of the stream branch, packed', () => {
    const d = streamRepo('stream/Tea-Stand');
    sh(d, 'pack-refs', '--all');
    return d;
  }, `another branch, stream/Tea-Stand, has the name ${S} in other letters`],
  ['an empty ref file for the stream branch', () => {
    const d = streamRepo();
    loose(d, S, '');
    return d;
  }, `${S} cannot be read`],
  ['a symbolic stream branch', () => {
    const d = streamRepo();
    symbolic(d, S);
      return d;
  }, `${S} only points at refs/heads/elsewhere`],
  ['an empty ref file for a piece branch of the stream', () => {
    const d = pieceRepo();
    write(d, { [PRD]: stream({ rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })], state: EDIT }) });
    loose(d, B, '');
    return d;
  }, LINES.read],
];
for (const [what, make, line] of OWNERS) {
  test(`land pages cannot tell the owner with ${what}`, () => {
    refuses(make(), ['pages', 'm'], {}, exact(UNTOLD(line)));
  });
}

test('land pages takes a tag in the place of the stream branch for no owner', () => {
  const d = streamRepo();
  standIn(d, rp(d, S), S);
  succeeds(d, ['pages', 'Update the stream']);
  assert.ok(show(d, 'HEAD', PRD).includes(EDIT));
});

test('land pages names a plain owner', () => {
  refuses(streamRepo(), ['pages', 'm'], {}, exact(`land: refused: ${PRD} belongs to ${S}, which has work that is not on main`));
});

test('land pages takes a branch below the stream branch for no owner', () => {
  const d = streamRepo(`${S}/deep`);
  succeeds(d, ['pages', 'Update the stream']);
  assert.ok(show(d, 'HEAD', PRD).includes(EDIT));
});

// ---- land install ----

test('land install refuses a tag in the place of its deleted branch', () => {
  const s = scenario({ files: BASE });
  const tip = tipOf(s.repo, `refs/heads/${BRANCH}`);
  const msg = messageFor(s); // read while the branch is there
  kitGit(s.repo, 'checkout', '-q', 'main');
  standIn(s.repo, tip, BRANCH);
  assertRefused(s, () => install(s, { msg }), exact(`land: refused: ${noBranch(BRANCH)}`));
});

test('land install with no main lands with a tag of the branch\'s short name beside it', () => {
  const s = scenario();
  kitGit(s.repo, 'tag', BRANCH);
  const r = install(s);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(kitGit(s.repo, 'symbolic-ref', 'HEAD').trim(), 'refs/heads/main');
});

// ---- the readers ----

test('init works with a tag of the short name of the branch HEAD is on', () => {
  const repo = projectRepo({ files: BASE });
  kitGit(repo, 'tag', BRANCH);
  const home = tmpHome();
  const copy = versionCopy(home, '0.1.0');
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], {
    cwd: repo, encoding: 'utf8', timeout: 120_000, env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: mkTmp('tmp-'), ...DEV_TOOLS },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

// the packed branch holds no work; git's lookup of its name gives the twin's commit
test('status --live reads each branch at its own commit', { skip: !CASE_FOLDS && 'the disk keeps case' }, () => {
  const d = makeRepo();
  sh(d, 'branch', B);
  sh(d, 'checkout', '-q', '-b', 'side');
  commit(d, { 'src/y.txt': 'y\n' }, 'work');
  const work = rp(d, 'side');
  sh(d, 'checkout', '-q', 'main');
  sh(d, 'branch', '-q', '-D', 'side');
  twin(d, work);
  assert.equal(liveReport(d), `${TWIN}: no row on main`);
});

// the packed branch alone holds the file the filter names; git's lookup of its name gives the twin's commit
test('a filter is judged by the top names of the commit each branch is listed at', { skip: !CASE_FOLDS && 'the disk keeps case' }, () => {
  const d = makeRepo();
  branch(d, 'spare/held', [{ files: { somefile: 'x\n' }, msg: 'held' }]);
  sh(d, 'pack-refs', '--all');
  loose(d, 'spare/Held', `${rp(d, 'main')}\n`);
  sh(d, 'config', 'filter.fake.smudge', 'cat somefile');
  assert.throws(() => refuseHooksPath(fs.realpathSync(d), []), { message: "refused: the repository's filter fake runs somefile, a file in the work tree" });
});

// ---- land, where the refs folder is not as files keep it ----

function quietRepo() {
  const d = makeRepo();
  write(d, { [PRD]: stream({ state: EDIT }) });
  return d;
}

test('land pages lands in a reftable repository whose stream has no branch', { skip: NO_REFTABLE }, () => {
  const d = quietRepo();
  reftable(d);
  succeeds(d, ['pages', 'Update the stream']);
  assert.ok(show(d, 'HEAD', PRD).includes(EDIT));
});

test('land piece in a reftable repository names a tag in the place of the deleted branch', { skip: NO_REFTABLE }, () => {
  const d = pieceRepo();
  standIn(d, rp(d, B));
  reftable(d);
  refuses(d, ['piece', 'order-form', '-m', 'Land the order form'], {}, exact(`land: refused: ${noBranch(B)}`));
});

test('land pages lands beside a branch called piece, the stream having a piece row', () => {
  const d = quietRepo();
  sh(d, 'branch', 'piece');
  succeeds(d, ['pages', 'Update the stream']);
});

test('land pages cannot tell the owner when the stream branch is a symbolic link', () => {
  const d = makeRepo();
  branch(d, 'elsewhere', [{ empty: true, msgs: ['work'] }]);
  link(d, S, 'refs/heads/elsewhere');
  write(d, { [PRD]: stream({ state: EDIT }) });
  refuses(d, ['pages', 'm'], {}, exact(UNTOLD(`${S} cannot be read`)));
});
