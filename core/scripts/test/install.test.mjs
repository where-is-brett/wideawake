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
import {
  BRANCH, BASE, STATUS_FILES, tipOf, show, porcelain, scenario, commitOn, editYaml, messageFor, install, assertRefused,
} from './install-land-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';
const INSTALL_NOTE = "land install ran no project check: it lands only the method's own files.";
const OTHER = `sha256:${'b'.repeat(64)}`;
const CHECK_FILE = { 'tools/check': '#!/bin/sh\necho ran > ran.marker\n' };

const wordsOf = (key) => `${key}: "install it" (2026-12-01)`;
const listTree = (repo, ref) => kitGit(repo, 'ls-tree', '-r', ref).split('\n').filter(Boolean);

const withCheck = () => scenario({ files: { ...BASE, ...CHECK_FILE }, check: 'tools/check', exec: 'tools/check' });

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
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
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
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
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
