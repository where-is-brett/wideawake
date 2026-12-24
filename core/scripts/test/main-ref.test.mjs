// main is one plain branch: a tag named refs/heads/main, or a second branch `Main` on a disk that
// ignores case, is never read in its place. Every repository here is a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { entryOn } from '../lib/changelog.mjs';
import { commit, land, makeRepo, mkTmp, pieceRepo, sh } from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { BRANCH, assertRefused, install, scenario, tipOf } from './install-land-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const NOT_ONE_MAIN = 'main is not one plain branch: another branch or tag has its name, or it points elsewhere';
const NO_MAIN = 'there is no branch main';
const PIECE = ['piece', 'order-form', '-m', 'Land the order form'];

const rp = (d, r) => sh(d, 'rev-parse', r).trim();

// main renamed to `other`, and a tag named refs/heads/main at `older` in its place
const standIn = (d, older) => {
  sh(d, 'tag', 'refs/heads/main', older);
  sh(d, 'branch', '-m', 'main', 'other');
};
// main packed, and a loose second branch `Main` at `older`; where the disk ignores case git's
// lookup of refs/heads/main then gives `older`
const twin = (d, older) => {
  sh(d, 'pack-refs', '--all');
  fs.mkdirSync(path.join(d, '.git', 'refs', 'heads'), { recursive: true });
  fs.writeFileSync(path.join(d, '.git', 'refs', 'heads', 'Main'), `${older}\n`);
};
const CASE_FOLDS = fs.existsSync(here.toUpperCase());

// ---- the rule ----

const rule = () => import('../lib/main-ref.mjs');
const runIn = (d) => (args) => sh(d, ...args);

function twoCommits(o) {
  const d = makeRepo(o);
  const older = rp(d, 'main');
  commit(d, { 'src/z.txt': 'z\n' }, 'later');
  return { d, older, newer: rp(d, 'main') };
}

const TAKEN = [
  ['a plain main', () => {}],
  ['a packed main', ({ d }) => sh(d, 'pack-refs', '--all')],
  ['a tag main beside it', ({ d, older }) => sh(d, 'tag', 'main', older)],
];
for (const [what, bend] of TAKEN) {
  test(`the rule takes ${what}`, async () => {
    const { commitOfMain, mainOf } = await rule();
    const r = twoCommits();
    bend(r);
    assert.equal(commitOfMain(runIn(r.d)), r.newer);
    assert.equal(mainOf(runIn(r.d)), r.newer);
  });
}

test('the rule takes a SHA-256 main', async () => {
  const { commitOfMain } = await rule();
  const { d, newer } = twoCommits({ format: 'sha256' });
  assert.match(newer, /^[0-9a-f]{64}$/);
  assert.equal(commitOfMain(runIn(d)), newer);
});

const NONE = [
  ['no main', ({ d }) => sh(d, 'branch', '-m', 'main', 'other')],
  ['a tag in its place', ({ d, older }) => standIn(d, older)],
];
for (const [what, bend] of NONE) {
  test(`the rule finds no main with ${what}`, async () => {
    const { commitOfMain, mainOf } = await rule();
    const r = twoCommits();
    bend(r);
    assert.equal(commitOfMain(runIn(r.d)), null);
    assert.throws(() => mainOf(runIn(r.d)), { message: NO_MAIN });
  });
}

const REFUSED = [
  ['a symbolic main', ({ d }) => {
    sh(d, 'branch', 'other');
    sh(d, 'symbolic-ref', 'refs/heads/main', 'refs/heads/other');
  }],
  ['a second branch Main beside a packed main', ({ d, older }) => twin(d, older)],
  ['a branch main/deep and no main', ({ d }) => sh(d, 'branch', '-m', 'main', 'main/deep')],
];
for (const [what, bend] of REFUSED) {
  test(`the rule refuses ${what}`, async () => {
    const { commitOfMain, mainOf } = await rule();
    const r = twoCommits();
    bend(r);
    assert.throws(() => commitOfMain(runIn(r.d)), { message: NOT_ONE_MAIN });
    assert.throws(() => mainOf(runIn(r.d)), { message: NOT_ONE_MAIN });
  });
}

// git lists the packed main and looks up the broken file
test('the rule refuses a main that git lists and cannot look up', { skip: !CASE_FOLDS && 'the disk keeps case' }, async () => {
  const { commitOfMain } = await rule();
  const { d } = twoCommits();
  twin(d, 'not a commit');
  fs.renameSync(path.join(d, '.git', 'refs', 'heads', 'Main'), path.join(d, '.git', 'refs', 'heads', 'MAIN'));
  assert.throws(() => commitOfMain(runIn(d)), { message: NOT_ONE_MAIN });
});

test('the rule does not take a failed listing for no main', async () => {
  const { commitOfMain } = await rule();
  assert.throws(() => commitOfMain(() => { throw new Error('git broke'); }), { message: 'git broke' });
});

// ---- the readers ----

const PROTECTED = { files: { 'scripts/new.sh': 'echo\n' } };
const BENDS = [
  ['a tag in place of main', standIn, NO_MAIN],
  ['a second branch Main', twin, NOT_ONE_MAIN],
];

const core = (name, d, ...args) => spawnSync(process.execPath, [path.join(here, '..', name), ...args], {
  cwd: d, encoding: 'utf8', env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, HOME: mkTmp('home-') },
});

// main has moved on; the older commit is the branch's own, which already holds the protected file
function onPiece(bend) {
  const d = pieceRepo(PROTECTED);
  commit(d, { 'src/z.txt': 'z\n' }, 'main moves on');
  const older = rp(d, 'piece/order-form~1');
  sh(d, 'checkout', '-q', 'piece/order-form');
  bend(d, older);
  return d;
}

for (const [what, bend, why] of BENDS) {
  test(`check reads no main from ${what}`, () => {
    const r = core('check.mjs', onPiece(bend));
    const lines = r.stdout.split('\n');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(lines.includes(`wideawake.yaml on main: ${why}`), r.stdout);
    assert.ok(lines.includes(`check: the protected lines could not be done: ${why}`), r.stdout);
  });

  test(`status --live reads no main from ${what}`, () => {
    const r = core('status.mjs', onPiece(bend), '--live');
    assert.equal(r.stderr, `status: error: ${why}\n`, r.stdout);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
  });

  test(`the change log's reader finds no entry with ${what}`, () => {
    const hash = `sha256:${'a'.repeat(64)}`;
    const repo = wideawakeRepo([{ version: '0.1.0', hash }]);
    const older = rp(repo, 'main');
    kitGit(repo, 'commit', '-q', '--allow-empty', '-m', 'later');
    assert.equal(entryOn(repo, '0.1.0').entry.hash, hash);
    bend(repo, older);
    const got = entryOn(repo, '0.1.0');
    assert.equal(got.entry, null);
    const line = why === NO_MAIN ? `${repo} has no main to read the change log from; ` : `the change log on ${repo}'s main cannot be read: ${why}`;
    assert.equal(got.problems.length, 1);
    assert.ok(got.problems[0].startsWith(line), got.problems[0]);
  });
}

// ---- init ----

const BASE = { 'src/a.txt': 'a\n' };

function init(repo) {
  const home = tmpHome();
  const copy = versionCopy(home, '0.1.0');
  return spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], {
    cwd: repo, encoding: 'utf8', timeout: 120_000, env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: mkTmp('tmp-'), ...DEV_TOOLS },
  });
}

// the tag's commit holds a project file, so reading it as main would refuse the install
test('init takes a tag in place of main for no main', () => {
  const repo = projectRepo({ files: BASE });
  kitGit(repo, 'checkout', '-q', '-b', 'side');
  commit(repo, { 'wideawake.yaml': 'x\n' }, 'a project file');
  kitGit(repo, 'checkout', '-q', BRANCH);
  standIn(repo, rp(repo, 'side'));
  const r = init(repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('init refuses a second branch Main', () => {
  const repo = projectRepo({ files: BASE });
  const older = kitGit(repo, 'commit-tree', 'HEAD^{tree}', '-m', 'older').trim();
  twin(repo, older);
  const before = rp(repo, 'HEAD');
  const r = init(repo);
  assert.equal(r.stderr, `init: refused: ${NOT_ONE_MAIN}\n`, r.stdout);
  assert.equal(r.status, 1);
  assert.equal(rp(repo, 'HEAD'), before);
  assert.ok(!fs.existsSync(path.join(repo, 'wideawake.yaml')));
});

// the page is committed on the tag's commit and on the branch, and there is no main to hold it
test('init does not take a tag in place of main for the main that holds the rule page', () => {
  const repo = projectRepo({ claude: '# Tea\n', files: BASE });
  standIn(repo, rp(repo, 'main'));
  const r = init(repo);
  assert.equal(r.stderr, 'init: refused: CLAUDE.md is not committed; commit it on main first, or remove it\n', r.stdout);
  assert.equal(r.status, 1);
  assert.ok(!fs.existsSync(path.join(repo, 'wideawake.yaml')));
});

// ---- land install ----

test('land install with no main lands beside a tag in its place', () => {
  const s = scenario();
  const tag = kitGit(s.repo, 'commit-tree', 'HEAD^{tree}', '-m', 'a tag').trim();
  kitGit(s.repo, 'tag', 'refs/heads/main', tag);
  const r = install(s);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.notEqual(tipOf(s.repo, 'refs/heads/main'), tag);
  assert.equal(kitGit(s.repo, 'symbolic-ref', 'HEAD').trim(), 'refs/heads/main');
});

// init's commit sits on the tag's commit, which is no main to sit on
test('land install does not take a tag in place of main for main', () => {
  const s = scenario({ files: BASE });
  standIn(s.repo, rp(s.repo, 'main'));
  assertRefused(s, () => install(s, { stayOn: true }), new RegExp(`: ${BRANCH} must be one commit with no parent, as init makes it with no main$`));
});

test('land install refuses a second branch Main', () => {
  const s = scenario({ files: BASE });
  kitGit(s.repo, 'checkout', '-q', 'main');
  twin(s.repo, kitGit(s.repo, 'commit-tree', 'main^{tree}', '-m', 'older').trim());
  assertRefused(s, () => install(s, { stayOn: true }), new RegExp(`^land: refused: ${NOT_ONE_MAIN}$`));
});

// ---- land ----

// the refusal and nothing moved; `tip` names the ref that holds main's commit
function landRefuses(d, tip, line) {
  const was = rp(d, tip);
  const r = land(d, PIECE);
  assert.equal(r.stderr, `${line}\n`, r.stdout);
  assert.equal(r.status, 1);
  assert.equal(rp(d, tip), was);
}

function landRepo() {
  const d = pieceRepo();
  const older = rp(d, 'main');
  commit(d, { 'src/z.txt': 'z\n' }, 'main moves on');
  return { d, older };
}

test('land reads no main from a tag in its place', () => {
  const { d, older } = landRepo();
  standIn(d, older);
  sh(d, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  landRefuses(d, 'refs/heads/other', `land: refused: ${NO_MAIN}`);
});

test('land on another branch says so first, with a tag in place of main', () => {
  const { d, older } = landRepo();
  standIn(d, older);
  landRefuses(d, 'refs/heads/other', 'land: refused: run from a checkout of main (this is other)');
});

test('land refuses a second branch Main', () => {
  const { d, older } = landRepo();
  const was = rp(d, 'main');
  twin(d, older);
  const r = land(d, PIECE);
  assert.equal(r.stderr, `land: refused: ${NOT_ONE_MAIN}\n`, r.stdout);
  assert.equal(r.status, 1);
  assert.ok(fs.readFileSync(path.join(d, '.git', 'packed-refs'), 'utf8').includes(`${was} refs/heads/main\n`), 'main moved');
});

test('land lands with a tag main beside the branch', () => {
  const { d, older } = landRepo();
  sh(d, 'tag', 'main', older);
  const was = rp(d, 'refs/heads/main');
  const r = land(d, PIECE);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(rp(d, 'refs/heads/main^1'), was);
});

// a HEAD at refs/main shortens to `main`, and is no checkout of the branch
test('land refuses a HEAD at refs/main', () => {
  const { d, older } = landRepo();
  sh(d, 'update-ref', 'refs/main', older);
  sh(d, 'symbolic-ref', 'HEAD', 'refs/main');
  sh(d, 'reset', '-q', '--hard');
  landRefuses(d, 'refs/heads/main', 'land: refused: run from a checkout of main (this is refs/main)');
  assert.equal(rp(d, 'refs/main'), older);
});

// ---- status --check ----

test('status --check and check compare the status file on main with a tag main beside the branch', () => {
  const d = makeRepo();
  const file = sh(d, 'ls-files', '*status.json').trim();
  const text = fs.readFileSync(path.join(d, file), 'utf8');
  commit(d, { [file]: `${text}\n` }, 'a stale status file');
  const line = `${file}: differs from a fresh run`;
  const says = () => [core('status.mjs', d, '--check'), core('check.mjs', d)].map((r) => `${r.stdout}${r.stderr}`);
  for (const out of says()) assert.ok(out.includes(line), out);
  sh(d, 'tag', 'main');
  for (const out of says()) assert.ok(out.includes(line), out);
});
