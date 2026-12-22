// land install: lands the install branch init made, the first piece of a project's history. Each
// test runs init in a project from a copy of this checkout set up as the installed version, then
// runs the landing from the same copy through the dated entry land-at.mjs. Every repository and
// home here is a temp folder; nothing reads or writes the real home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock, BLOCK_BEGIN } from '../lib/pages.mjs';
import { dirHash } from '../lib/version.mjs';
import { mkTmp, write } from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';

const BRANCH = 'piece/wideawake-install';
const INSTALL_NOTE = "land install ran no project check: it lands only the method's own files.";
const OTHER = `sha256:${'b'.repeat(64)}`;
const BASE = { 'src/a.txt': 'a\n' };
const WORDS = 'Principal-words: "install it" (2026-12-01)';
const STATUS_FILES = ['docs/product/status.json', 'docs/product/status.md'];
const CHECK_FILE = { 'tools/check': '#!/bin/sh\necho ran > ran.marker\n' };

const wordsOf = (key) => `${key}: "install it" (2026-12-01)`;
function maybe(fn) {
  try {
    return fn();
  } catch {
    return null;
  }
}
const tipOf = (repo, ref) => maybe(() => kitGit(repo, 'rev-parse', '--verify', '-q', ref).trim());
const show = (repo, ref, p) => kitGit(repo, 'show', `${ref}:${p}`);
const listTree = (repo, ref) => kitGit(repo, 'ls-tree', '-r', ref).split('\n').filter(Boolean);
const porcelain = (repo) => kitGit(repo, 'status', '--porcelain', '-uall');

// A project with init run in it, a wideawake repository with the change log, the version copy.
// `files`, `claude`, `settings`: what main holds before init (none given: an empty repository,
// no main). `check`: the project file's check path. `changelog(hash)`: { entries } or { raw }.
// `exec`: a path of `files` made executable on main.
function scenario({ files, claude, settings, check, changelog, exec } = {}) {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const log = changelog ? changelog(copy.hash) : { entries: [{ version: '0.1.0', hash: copy.hash }] };
  const upstream = wideawakeRepo(log.entries ?? [], { raw: log.raw });
  const given = files !== undefined || claude !== undefined || settings !== undefined;
  const repo = exec ? execOnMain(files, exec) : projectRepo(given ? { files, claude, settings } : {});
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers(check ? { check } : {})], {
    cwd: repo, env, encoding: 'utf8', timeout: 120_000,
  });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  return { home, tmp, copy, upstream, repo, env, hasMain: given };
}

// The file that makes a path in the project executable on main, then the branch cut again from it.
function execOnMain(files, p) {
  const repo = projectRepo({ files });
  fs.chmodSync(path.join(repo, p), 0o755);
  kitGit(repo, 'checkout', '-q', 'main');
  kitGit(repo, 'add', '--', p);
  kitGit(repo, 'commit', '-q', '--amend', '--no-edit');
  kitGit(repo, 'branch', '-f', BRANCH, 'main');
  kitGit(repo, 'checkout', '-q', BRANCH);
  return repo;
}

const withCheck = () => scenario({ files: { ...BASE, ...CHECK_FILE }, check: 'tools/check', exec: 'tools/check' });

// Folds these files (null removes one) into init's one commit on the install branch, so the branch
// stays one commit as init makes it.
function commitOn(s, files, { chmod } = {}) {
  write(s.repo, files);
  kitGit(s.repo, 'add', '-A', '--', ...Object.keys(files));
  if (chmod) {
    for (const p of Object.keys(files)) fs.chmodSync(path.join(s.repo, p), chmod === '--chmod=+x' ? 0o755 : 0o644);
    kitGit(s.repo, 'update-index', chmod, '--', ...Object.keys(files));
  }
  kitGit(s.repo, 'commit', '-q', '--amend', '--no-edit');
}

// Rewrites the branch's wideawake.yaml and re-places the rule page's block for it; `extra` files
// go into the same commit.
function editYaml(s, fn, extra = {}) {
  const yaml = fn(fs.readFileSync(path.join(s.repo, 'wideawake.yaml'), 'utf8'));
  const project = readProject(yaml, 'wideawake.yaml').value;
  const files = { ...extra, 'wideawake.yaml': yaml };
  if (project !== null && project.core_from !== 'system') {
    files['CLAUDE.md'] = placeRuleBlock(fs.readFileSync(path.join(s.repo, 'CLAUDE.md'), 'utf8'), project).value;
  }
  commitOn(s, files);
}

// The message the principal's words make: the file as it was read to them, then the dated trailer.
function messageFor(s, { trailer = WORDS, file = true, edit } = {}) {
  let yaml = show(s.repo, BRANCH, 'wideawake.yaml');
  if (edit) yaml = edit(yaml);
  return `Install Wideawake 0.1.0\n\n${file ? `${yaml}\n` : ''}${trailer === null ? '' : `${trailer}\n`}`;
}

// Runs `land install` from the copy; on main when it exists, as a project is when it is installed.
function install(s, { msg = messageFor(s), from = s.upstream, copyDir = s.copy.dir, args, stayOn } = {}) {
  if (s.hasMain && stayOn === undefined) kitGit(s.repo, 'checkout', '-q', 'main');
  s.before = stateOf(s);
  s.mainBefore = tipOf(s.repo, 'refs/heads/main');
  s.tip = tipOf(s.repo, `refs/heads/${BRANCH}`);
  const file = path.join(s.tmp, 'message.txt');
  fs.writeFileSync(file, msg);
  const argv = args ?? ['install', ...(from === null ? [] : ['--from', from]), '-F', file];
  return spawnSync(process.execPath, [path.join(copyDir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', ...argv], {
    cwd: s.repo, env: s.env, encoding: 'utf8', timeout: 120_000,
  });
}

const stateOf = (s) => ({
  main: tipOf(s.repo, 'refs/heads/main'),
  branch: tipOf(s.repo, `refs/heads/${BRANCH}`),
  head: maybe(() => kitGit(s.repo, 'symbolic-ref', '--short', 'HEAD').trim()),
  porcelain: porcelain(s.repo),
});

// One `land: refused:` line matching the pattern, and the repository as it was.
function assertRefused(s, run, pattern) {
  const r = run();
  const before = s.before; // taken by install(), once the checkout is where the landing runs from
  assert.equal(r.status, 1, `exit ${r.status}, stdout ${r.stdout}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  const lines = r.stderr.trim().split('\n');
  assert.equal(lines.length, 1, r.stderr);
  assert.match(lines[0], /^land: refused: /);
  assert.match(lines[0], pattern);
  assert.deepEqual(stateOf(s), before, 'main, the branch, HEAD and the checkout are as they were');
  return lines[0];
}

function assertLanded(s, r) {
  assert.equal(r.status, 0, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stderr, '');
  const yaml = show(s.repo, BRANCH, 'wideawake.yaml');
  assert.ok(tipOf(s.repo, 'refs/heads/main') !== null, 'main exists');
  // the tree: the branch's, plus the two status files
  const onBranch = listTree(s.repo, BRANCH);
  const onMain = listTree(s.repo, 'main');
  const isStatus = (l) => STATUS_FILES.includes(l.split('\t')[1]);
  assert.deepEqual(onMain.filter((l) => !isStatus(l)), onBranch);
  assert.deepEqual(onMain.filter(isStatus).map((l) => l.split('\t')[1]).sort(), STATUS_FILES);
  // the message
  const message = kitGit(s.repo, 'log', '-1', '--format=%B', 'main');
  assert.ok(message.includes(yaml), 'the message holds wideawake.yaml');
  assert.ok(message.includes(INSTALL_NOTE), 'the message holds the note');
  assert.ok(r.stdout.includes(INSTALL_NOTE), 'stdout holds the note');
  // the parents
  const parents = kitGit(s.repo, 'rev-list', '--parents', '-n', '1', 'main').trim().split(' ').slice(1);
  assert.deepEqual(parents, s.hasMain ? [s.mainBefore, s.tip] : [s.tip]);
  // the checkout
  assert.equal(kitGit(s.repo, 'symbolic-ref', '--short', 'HEAD').trim(), 'main');
  assert.equal(porcelain(s.repo), '');
  // the hand-over, from this checkout
  const h = spawnSync(path.join(s.repo, 'scripts', 'status'), ['--check'], { cwd: s.repo, env: s.env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(h.status, 0, `scripts/status --check: exit ${h.status}, stderr ${h.stderr}`);
}

test("install lands an empty repository's first piece", () => {
  const s = scenario();
  assert.equal(tipOf(s.repo, 'refs/heads/main'), null, 'no main yet');
  assertLanded(s, install(s));
});

test('install lands into an existing repository', () => {
  const s = scenario({ files: BASE });
  assertLanded(s, install(s));
  assert.notEqual(tipOf(s.repo, 'refs/heads/main'), s.mainBefore);
});

test('an untracked rule page is refused at init, so install never meets it', () => {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({ files: BASE });
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp };
  const runInit = () =>
    spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], {
      cwd: repo, env, encoding: 'utf8', timeout: 120_000,
    });
  const page = '# Tea\nOur rules.\n';
  write(repo, { 'CLAUDE.md': page });
  const before = porcelain(repo);
  assert.equal(before, '?? CLAUDE.md\n');
  const refused = runInit();
  assert.equal(refused.status, 1, `exit ${refused.status}, stderr ${refused.stderr}`);
  assert.equal(refused.stdout, '');
  assert.equal(refused.stderr, 'init: refused: CLAUDE.md is not committed; commit it on main first, or remove it\n');
  assert.equal(porcelain(repo), before);
  assert.equal(tipOf(repo, `refs/heads/${BRANCH}`), tipOf(repo, 'refs/heads/main'));
  // the way out: commit the page on main, cut the branch again, and init and install go through
  kitGit(repo, 'checkout', '-q', 'main');
  kitGit(repo, 'add', '--', 'CLAUDE.md');
  kitGit(repo, 'commit', '-q', '-m', 'page');
  kitGit(repo, 'branch', '-f', BRANCH, 'main');
  kitGit(repo, 'checkout', '-q', BRANCH);
  const init = runInit();
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  const s = { home, tmp, copy, upstream, repo, env, hasMain: true };
  assertLanded(s, install(s));
  const project = readProject(show(repo, 'main', 'wideawake.yaml'), 'wideawake.yaml').value;
  assert.equal(show(repo, 'main', 'CLAUDE.md'), placeRuleBlock(page, project).value);
  assert.ok(show(repo, 'main', 'CLAUDE.md').startsWith(page));
});

// A rule page that is not UTF-8 is refused by init, and by land install.
const LATIN1_PAGE = Buffer.from('# Caf\xe9 rules\n', 'latin1');
const NOT_UTF8 = 'CLAUDE.md is not UTF-8; Wideawake places its block only in a UTF-8 page';
test('a rule page that is not UTF-8 is refused by init, and by land install on a branch built by hand', () => {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({ files: BASE, claude: LATIN1_PAGE });
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp };
  const runInit = () =>
    spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], {
      cwd: repo, env, encoding: 'utf8', timeout: 120_000,
    });
  const main = tipOf(repo, 'refs/heads/main');
  const refused = runInit();
  assert.equal(refused.status, 1, `exit ${refused.status}, stderr ${refused.stderr}`);
  assert.equal(refused.stdout, '');
  assert.equal(refused.stderr, `init: refused: ${NOT_UTF8}\n`);
  assert.equal(porcelain(repo), '');
  assert.equal(tipOf(repo, `refs/heads/${BRANCH}`), main);
  assert.equal(tipOf(repo, 'refs/heads/main'), main);
  assert.ok(fs.readFileSync(path.join(repo, 'CLAUDE.md')).equals(LATIN1_PAGE), 'the page keeps its bytes');
  // The branch by hand: init run with the page out of the way, then init's one commit made again
  // on main's head with the Latin-1 page and a block, whose lossy reading is main's page placed.
  kitGit(repo, 'rm', '-q', '--', 'CLAUDE.md');
  kitGit(repo, 'commit', '-q', '-m', 'page out of the way');
  const init = runInit();
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  const project = readProject(fs.readFileSync(path.join(repo, 'wideawake.yaml'), 'utf8'), 'wideawake.yaml').value;
  const lossy = LATIN1_PAGE.toString('utf8');
  const placed = placeRuleBlock(lossy, project).value;
  assert.ok(placed.startsWith(lossy));
  write(repo, { 'CLAUDE.md': Buffer.concat([LATIN1_PAGE, Buffer.from(placed.slice(lossy.length), 'utf8')]) });
  kitGit(repo, 'add', '--', 'CLAUDE.md');
  kitGit(repo, 'reset', '-q', '--soft', 'main');
  kitGit(repo, 'commit', '-q', '-m', 'Install Wideawake 0.1.0');
  assert.equal(porcelain(repo), '');
  const s = { home, tmp, copy, upstream, repo, env, hasMain: true };
  const line = assertRefused(s, () => install(s), /CLAUDE\.md/);
  assert.equal(line, `land: refused: ${NOT_UTF8}`);
  assert.equal(tipOf(repo, 'refs/heads/main'), main);
});

test("land install refuses a branch page that is not UTF-8, on a main whose page is UTF-8 holding U+FFFD", () => {
  // main's page is valid UTF-8 and holds a literal U+FFFD; the branch's page has a Latin-1 byte in
  // its place, so its lossy reading is main's page with the block placed
  const mainPage = '# Caf� rules\n';
  const s = scenario({ files: BASE, claude: mainPage });
  const placed = fs.readFileSync(path.join(s.repo, 'CLAUDE.md'), 'utf8');
  assert.ok(placed.startsWith(mainPage));
  commitOn(s, { 'CLAUDE.md': Buffer.concat([LATIN1_PAGE, Buffer.from(placed.slice(mainPage.length), 'utf8')]) });
  assert.equal(porcelain(s.repo), '');
  const main = tipOf(s.repo, 'refs/heads/main');
  const line = assertRefused(s, () => install(s), /CLAUDE\.md/);
  assert.equal(line, `land: refused: ${NOT_UTF8}`);
  assert.equal(tipOf(s.repo, 'refs/heads/main'), main);
});

test('install refuses unless three hashes agree', () => {
  // a byte changed in the installed copy after init
  let s = scenario({ files: BASE });
  fs.appendFileSync(path.join(s.copy.dir, 'core', 'scripts', 'lib', 'yaml.mjs'), '\n');
  const changed = dirHash(s.copy.dir).hash;
  assert.notEqual(changed, s.copy.hash);
  let line = assertRefused(s, () => install(s), /sha256:/);
  assert.ok(line.includes(changed) && line.includes(s.copy.hash), line);
  // the branch's core_hash edited
  s = scenario({ files: BASE });
  editYaml(s, (y) => y.replace(/^core_hash: .*$/m, `core_hash: ${OTHER}`));
  line = assertRefused(s, () => install(s), /sha256:/);
  assert.ok(line.includes(OTHER) && line.includes(s.copy.hash), line);
  // the change log entry names another hash
  s = scenario({ files: BASE, changelog: () => ({ entries: [{ version: '0.1.0', hash: OTHER }] }) });
  line = assertRefused(s, () => install(s), /sha256:/);
  assert.ok(line.includes(OTHER) && line.includes(s.copy.hash), line);
  // no entry
  s = scenario({ files: BASE, changelog: (hash) => ({ entries: [{ version: '0.0.9', hash }] }) });
  assertRefused(s, () => install(s), /no change log entry for 0\.1\.0/);
  // a repeated entry
  s = scenario({
    files: BASE,
    changelog: (hash) => {
      const entry = `## 0.1.0 (2026-12-01)\n\nHash: ${hash}\nApproved: Marlo, "go ahead", 2026-12-01\n\nWhat changed.\n`;
      return { raw: `# Changelog\n\n${entry}\n${entry}` };
    },
  });
  assertRefused(s, () => install(s), /listed twice/);
});

test('install runs only from the installed version it pins', () => {
  // the same files at another path
  let s = scenario({ files: BASE });
  const other = path.join(mkTmp('elsewhere-'), 'v');
  fs.cpSync(s.copy.dir, other, { recursive: true });
  assertRefused(s, () => install(s, { copyDir: other }), /installed/);
  // a branch pinning 0.1.1, with only 0.1.0 installed
  s = scenario({ files: BASE });
  editYaml(s, (y) => y.replace(/^wideawake: .*$/m, 'wideawake: 0.1.1'));
  assertRefused(s, () => install(s), /0\.1\.1/);
});

test("install takes the principal's words and the file he was read", async (t) => {
  const cases = [
    ['no trailer', { trailer: null }, /Principal-words/],
    ['a trailer under Lead-words', { trailer: wordsOf('Lead-words') }, /Principal-words/],
    ['a turn-named trailer', { trailer: 'Principal-words: tea-stand#T1: "install it" (2026-12-01)' }, /Principal-words/],
    ['the message without the file', { file: false }, /wideawake\.yaml/],
    ['the file with one line changed', { edit: (y) => y.replace(/^project: .*$/m, 'project: tea-shop') }, /wideawake\.yaml/],
  ];
  for (const [label, opts, pattern] of cases) {
    await t.test(label, () => {
      const s = scenario({ files: BASE });
      assertRefused(s, () => install(s, { msg: messageFor(s, opts) }), pattern);
    });
  }
});

test('install lands only what init writes', async (t) => {
  const block = (text) => text.replace(`${BLOCK_BEGIN}\n`, `${BLOCK_BEGIN}\nan extra line\n`);
  const cases = [
    ['adds src/x.js', {}, (s) => commitOn(s, { 'src/x.js': 'x\n' }), /src\/x\.js/],
    ['changes CLAUDE.md outside the block', { claude: '# Tea\nOur rules.\n' }, (s) => commitOn(s, { 'CLAUDE.md': fs.readFileSync(path.join(s.repo, 'CLAUDE.md'), 'utf8').replace('# Tea', '# Tee') }), /CLAUDE\.md/],
    ['changes CLAUDE.md inside the block', { claude: '# Tea\nOur rules.\n' }, (s) => commitOn(s, { 'CLAUDE.md': block(fs.readFileSync(path.join(s.repo, 'CLAUDE.md'), 'utf8')) }), /CLAUDE\.md/],
    ['changes .claude/settings.json', { settings: '{"permissions":{"deny":[]}}' }, (s) => commitOn(s, { '.claude/settings.json': '{"permissions":{"deny":["x"]}}' }), /\.claude\/settings\.json/],
    ['adds .mcp.json', {}, (s) => commitOn(s, { '.mcp.json': '{}\n' }), /\.mcp\.json/],
    ['replaces scripts/land', {}, (s) => commitOn(s, { 'scripts/land': '#!/bin/sh\nexit 0\n' }), /scripts\/land/],
    ['makes scripts/check 100644', {}, (s) => commitOn(s, { 'scripts/check': fs.readFileSync(path.join(s.repo, 'scripts', 'check'), 'utf8') }, { chmod: '--chmod=-x' }), /scripts\/check/],
    ['adds .claude/hooks/x', {}, (s) => commitOn(s, { '.claude/hooks/x': '#!/bin/sh\n' }), /\.claude\/hooks\/x/],
    ['leaves main\'s CLAUDE.md untouched, no block placed', { claude: '# Tea\nOur rules.\n' }, (s) => commitOn(s, { 'CLAUDE.md': '# Tea\nOur rules.\n' }), /CLAUDE\.md/],
    ['lacks scripts/status', {}, (s) => commitOn(s, { 'scripts/status': null }), /scripts\/status/],
  ];
  for (const [label, given, change, pattern] of cases) {
    await t.test(label, () => {
      const s = scenario({ files: BASE, ...given });
      change(s);
      assertRefused(s, () => install(s), pattern);
    });
  }
});

test('install cannot carry a project file through unchecked', () => {
  // main holds tools/check, the branch changes it
  let s = withCheck();
  commitOn(s, { 'tools/check': '#!/bin/sh\necho changed\n' }, { chmod: '--chmod=+x' });
  assertRefused(s, () => install(s), /tools\/check/);
  // main lacks it, the branch adds it (init refuses such a --check, so the branch names it after init)
  s = scenario({ files: BASE });
  editYaml(s, (y) => `${y}check: tools/check\n`, CHECK_FILE);
  assertRefused(s, () => install(s), /tools\/check/);
  // no main, the branch adds it
  s = scenario();
  editYaml(s, (y) => `${y}check: tools/check\n`, CHECK_FILE);
  assertRefused(s, () => install(s), /tools\/check/);
  // main holds it, the branch leaves it alone: it lands, and no check is run
  s = withCheck();
  assertLanded(s, install(s));
  assert.equal(fs.existsSync(path.join(s.repo, 'ran.marker')), false, 'the check did not run');
});

test('install refuses the system form and a second install', () => {
  let s = scenario({ files: BASE });
  editYaml(s, (y) => y.replace(/^core_from: .*$/m, 'core_from: system'));
  // the system line comes before the hashes: the branch's hash would not match either way
  assertRefused(s, () => install(s), /core_from: system is installed by the principal; land install lands only the user form/);
  s = scenario({ files: BASE });
  assertLanded(s, install(s));
  assertRefused(s, () => install(s), /already installed/);
});

test('install refuses a dirty checkout, a branch not from main, and no --from', () => {
  // an untracked file, with main and without
  let s = scenario({ files: BASE });
  kitGit(s.repo, 'checkout', '-q', 'main');
  write(s.repo, { 'stray.txt': 'x\n' });
  assertRefused(s, () => install(s, { stayOn: true }), /not clean/);
  s = scenario();
  write(s.repo, { 'stray.txt': 'x\n' });
  assertRefused(s, () => install(s), /not clean/);
  // the branch cut from an older main commit, then main moved
  s = scenario({ files: BASE });
  kitGit(s.repo, 'checkout', '-q', 'main');
  write(s.repo, { 'src/b.txt': 'b\n' });
  kitGit(s.repo, 'add', '--', 'src/b.txt');
  kitGit(s.repo, 'commit', '-q', '-m', 'moved');
  assertRefused(s, () => install(s), /descend/);
  // main present, the checkout on the branch
  s = scenario({ files: BASE });
  assertRefused(s, () => install(s, { stayOn: true }), /main/);
  // no --from: usage, exit 2
  s = scenario({ files: BASE });
  const r = install(s, { args: ['install', '-F', path.join(s.tmp, 'message.txt')] });
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.ok(r.stderr.includes('land install --from <wideawake repo> (-m <message> | -F <file>)'), r.stderr);
});

// Moves the records from the default root to `root` on the branch: the project file names it, the
// pages move (their text following), the rule block is re-placed; core_hash still matches.
function moveRoot(s, root) {
  const old = 'docs/product';
  const moved = {};
  for (const p of kitGit(s.repo, 'ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', `${old}/`).split('\0').filter(Boolean)) {
    moved[p] = null;
    moved[`${root}/${p.slice(old.length + 1)}`] = fs.readFileSync(path.join(s.repo, p), 'utf8').split(`${old}/`).join(`${root}/`);
  }
  assert.ok(Object.keys(moved).length > 0, 'the branch holds the records');
  editYaml(s, (y) => `${y}records:\n  root: ${root}\n`, moved);
  assert.equal(readProject(show(s.repo, BRANCH, 'wideawake.yaml'), 'wideawake.yaml').value?.records.root, root, 'the project file reads the root back');
}

test('install never lands under .claude/ or .git/, or .mcp.json, whatever the project file says', async (t) => {
  for (const root of ['.claude/commands', '.CLAUDE/commands', '．ｃｌａｕｄｅ/commands']) {
    await t.test(`records.root: ${root}`, () => {
      const s = scenario({ files: BASE });
      moveRoot(s, root);
      const line = assertRefused(s, () => install(s), /refused/);
      assert.ok(line.includes(`${root}/`), line);
    });
  }
});

test('install lists every path with no main, gitlinks included', () => {
  const s = scenario();
  const sha = tipOf(s.repo, 'HEAD');
  kitGit(s.repo, 'update-index', '--add', '--cacheinfo', `160000,${sha},vendor/lib`);
  kitGit(s.repo, 'commit', '-q', '--amend', '--no-edit');
  fs.mkdirSync(path.join(s.repo, 'vendor', 'lib'), { recursive: true });
  assert.equal(porcelain(s.repo), '', 'the checkout is clean with the gitlink');
  assertRefused(s, () => install(s), /vendor\/lib/);
});

test('install lands only init\'s one commit', async (t) => {
  for (const [label, given] of [['with main', { files: BASE }], ['with no main', {}]]) {
    await t.test(label, () => {
      const s = scenario(given);
      kitGit(s.repo, 'commit', '-q', '--allow-empty', '-m', 'more');
      assertRefused(s, () => install(s), /one commit/);
    });
  }
});

test("install refuses a main whose CLAUDE.md is a link", () => {
  const s = scenario({ files: BASE, claude: '# Tea\nOur rules.\n' });
  // main's CLAUDE.md made a link, and init's commit put on top of that main again
  const tree = kitGit(s.repo, 'rev-parse', `${BRANCH}^{tree}`).trim();
  kitGit(s.repo, 'checkout', '-q', 'main');
  const target = path.join(s.tmp, 'target');
  fs.writeFileSync(target, 'README.md');
  const blob = kitGit(s.repo, 'hash-object', '-w', target).trim();
  kitGit(s.repo, 'update-index', '--cacheinfo', `120000,${blob},CLAUDE.md`);
  kitGit(s.repo, 'commit', '-q', '--amend', '--no-edit');
  kitGit(s.repo, 'reset', '-q', '--hard');
  assert.ok(fs.lstatSync(path.join(s.repo, 'CLAUDE.md')).isSymbolicLink());
  const tip = kitGit(s.repo, 'commit-tree', tree, '-p', 'main', '-m', 'Install Wideawake 0.1.0').trim();
  kitGit(s.repo, 'update-ref', `refs/heads/${BRANCH}`, tip);
  assertRefused(s, () => install(s), /CLAUDE\.md is not a regular file on main/);
});

test('install finds the file he was read only on whole lines', () => {
  const s = scenario({ files: BASE });
  editYaml(s, (y) => y.replace(/\n$/, ''));
  const yaml = show(s.repo, BRANCH, 'wideawake.yaml');
  assert.ok(!yaml.endsWith('\n'));
  assertRefused(s, () => install(s, { msg: `Install Wideawake 0.1.0\n\n${yaml}e\n\n${WORDS}\n` }), /wideawake\.yaml/);
});

test('install refuses when the running version has no VERSION', () => {
  const s = scenario({ files: BASE });
  fs.rmSync(path.join(s.copy.dir, 'VERSION'));
  assertRefused(s, () => install(s), /VERSION/);
});

test('install writes nothing over an ignored file or through a link in the checkout', () => {
  // an ignored file where a status file would go
  let s = scenario({ files: BASE });
  kitGit(s.repo, 'checkout', '-q', 'main');
  fs.mkdirSync(path.join(s.repo, '.git', 'info'), { recursive: true });
  fs.appendFileSync(path.join(s.repo, '.git', 'info', 'exclude'), 'docs/product/status.json\n');
  write(s.repo, { 'docs/product/status.json': 'mine\n' });
  assertRefused(s, () => install(s, { stayOn: true }), /docs\/product\/status\.json exists in the checkout and is not tracked/);
  assert.equal(fs.readFileSync(path.join(s.repo, 'docs', 'product', 'status.json'), 'utf8'), 'mine\n');
  // an ignored link on the way to the records
  s = scenario({ files: BASE });
  kitGit(s.repo, 'checkout', '-q', 'main');
  fs.mkdirSync(path.join(s.repo, '.git', 'info'), { recursive: true });
  fs.appendFileSync(path.join(s.repo, '.git', 'info', 'exclude'), '/docs\n');
  const away = mkTmp('away-');
  fs.symlinkSync(away, path.join(s.repo, 'docs'));
  assertRefused(s, () => install(s, { stayOn: true }), /docs is a link in the checkout/);
  assert.deepEqual(fs.readdirSync(away), []);
  assert.ok(fs.lstatSync(path.join(s.repo, 'docs')).isSymbolicLink());
});

const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The landed records are the skeleton init writes, with no principal value.
test('install lands the records only as init writes them', async (t) => {
  const STREAM = 'docs/product/streams/tea-stand.md';
  const TOP = 'docs/product/product.md';
  const BULLET = '- Every cup is paid for at the gate. (Marlo, "pay first", 2026-12-01)';
  const cases = [
    ['state: agreed', STREAM, 'state: proposed\n', 'state: agreed\n'],
    ['state: active', STREAM, 'state: proposed\n', 'state: active\n'],
    ['a filled scope_agreed', STREAM, 'scope_agreed:\n', 'scope_agreed: Marlo, "go", 2026-12-01\n'],
    ['a Holds bullet', TOP, '## Holds for every stream\n', `## Holds for every stream\n${BULLET}\n`],
    ['an In force bullet', STREAM, '## In force\n', `## In force\n${BULLET}\n`],
  ];
  for (const [label, page, from, to] of cases) {
    await t.test(label, () => {
      const s = scenario({ files: BASE });
      const text = fs.readFileSync(path.join(s.repo, page), 'utf8');
      assert.ok(text.includes(from), `${page} holds ${JSON.stringify(from)}`);
      commitOn(s, { [page]: text.replace(from, to) });
      assertRefused(s, () => install(s), new RegExp(`${literal(page)} is not the page init writes`));
    });
  }
});

// Puts `files` on a new main commit and init's one commit back on top of it, with the files in its
// tree, so the branch is still one commit on main's head and changes only init's files.
function onMainFirst(s, files) {
  kitGit(s.repo, 'checkout', '-q', 'main');
  write(s.repo, files);
  kitGit(s.repo, 'add', '--', ...Object.keys(files));
  kitGit(s.repo, 'commit', '-q', '-m', 'status');
  kitGit(s.repo, 'checkout', '-q', BRANCH);
  kitGit(s.repo, 'checkout', 'main', '--', ...Object.keys(files));
  kitGit(s.repo, 'reset', '-q', '--soft', 'main');
  kitGit(s.repo, 'commit', '-q', '-m', 'Install Wideawake 0.1.0');
  assert.equal(porcelain(s.repo), '');
}

// The status files are land install's to write.
test('install refuses a main that holds a status file', async (t) => {
  for (const p of STATUS_FILES) {
    await t.test(p, () => {
      const s = scenario({ files: BASE });
      onMainFirst(s, { [p]: 'mine\n' });
      assertRefused(s, () => install(s), new RegExp(`^${literal(`land: refused: ${p} is on main already; land install writes the status files`)}$`));
      assert.equal(show(s.repo, 'main', p), 'mine\n');
    });
  }
});
