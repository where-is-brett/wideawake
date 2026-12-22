// core.hooksPath inside the repository: every landing is refused while
// core.hooksPath names a folder inside the work tree that no git_hooks: entry covers. The kits give
// every repository `core.hooksPath=<root>/.git/hooks`, which must keep landing; each row here sets its
// own value. Throwaway repositories and made-up data only; every landing gets a home of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import {
  mkTmp, sh, write, land, branch, refuses, succeeds, landYaml, makeRepo, designRepo, pieceRepo, prdBranchRepo, turn, brief, BRIEF,
  PRINCIPAL_ANSWER, porcelain, head, row, stream, AGREED, DOC, PRD, lockDir, LAND_CLI,
} from './land-kit.mjs';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { tmpHome, versionCopy, wideawakeRepo, kitGit, projectRepo, initAnswers } from './install-kit.mjs';

const HOOKS = "git_hooks: ['.githooks/']\n";
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const lineFor = (rel) => new RegExp(`^land: refused: core\\.hooksPath names ${escapeRe(rel)}, a folder in the repository that no git_hooks: entry covers$`);

// A home and an XDG folder of the landing's own, so no real global configuration is read.
const ownHome = () => ({ HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });
const setHooks = (dir, value) => sh(dir, 'config', 'core.hooksPath', value);
const refsOf = (dir) => sh(dir, 'for-each-ref', '--format=%(refname) %(objectname)');

// A refusal naming `rel`, with the refs, checkout and index as they were.
function refusedNaming(dir, args, env, rel) {
  const refs = refsOf(dir);
  const r = refuses(dir, args, env, lineFor(rel));
  assert.equal(refsOf(dir), refs, 'refs changed');
  return r;
}

// ---- the five forms on main, and upgrade and install ----

const OUTSIDE_MESSAGE = 'Add the proof of concept\n\nReviewed-by: Test Lead';
const UPGRADE_MESSAGE = 'Move to a new version\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)\n';
const OLD_HASH = `sha256:${'a'.repeat(64)}`;

// { dir, args, env } for a form; `hooks` puts the git_hooks: entry in main's project file.
function rig(form, hooks, extra) {
  const hy = hooks === true ? HOOKS : hooks || '';
  switch (form) {
    case 'piece':
      return { dir: pieceRepo({ extra, repo: { yaml: { extra: hy } } }), args: ['piece', 'order-form'], env: ownHome() };
    case 'prd':
      return { dir: prdBranchRepo(undefined, { yaml: { extra: hy } }), args: ['prd', 'tea-stand'], env: ownHome() };
    case 'design':
      return { dir: designRepo({ repo: { yaml: { extra: hy } } }), args: ['design', 'order-form'], env: ownHome() };
    case 'pages': {
      const dir = makeRepo({ yaml: { extra: hy } });
      write(dir, { 'docs/product/lead.md': '# Lead\n' });
      return { dir, args: ['pages', 'Edit a page'], env: ownHome() };
    }
    case 'outside': {
      const yaml = { extra: `outside:\n  - poc/\n${hy}` };
      const page = placeRuleBlock('intro\n', readProject(landYaml(yaml)).value).value;
      const dir = makeRepo({ yaml, extra: { 'CLAUDE.md': page } });
      branch(dir, 'outside/tweak', [{ files: { 'poc/a.js': 'a\n' }, msg: 'outside work' }]);
      return { dir, args: ['outside', 'tweak', '-m', OUTSIDE_MESSAGE], env: ownHome() };
    }
    case 'upgrade': {
      const home = tmpHome();
      const tmp = mkTmp('tmp-');
      const copy = versionCopy(home, '0.1.1');
      const upstream = wideawakeRepo([{ version: '0.1.1', hash: copy.hash }]);
      const yaml = `${landYaml()
        .replace(/^wideawake: .*$/m, 'wideawake: 0.1.0   # pinned here')
        .replace(/^core_hash: .*$/m, `core_hash: ${OLD_HASH}  # of that version`)}${hy}`;
      const page = placeRuleBlock('# Rules\n\nPlain text of the project.\n', readProject(yaml).value).value;
      const dir = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '' })], extra: { 'wideawake.yaml': yaml, 'CLAUDE.md': page } });
      write(dir, { [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER })], state: 'closed' }) });
      const file = path.join(mkTmp('msg-'), 'message.txt');
      fs.writeFileSync(file, UPGRADE_MESSAGE);
      return { dir, args: ['upgrade', '0.1.1', '--from', upstream, '-F', file], env: { HOME: home, TMPDIR: tmp, XDG_CONFIG_HOME: mkTmp('xdg-') } };
    }
    default:
      throw new Error(form);
  }
}

const MAIN_FORMS = ['prd', 'piece', 'design', 'pages', 'outside', 'upgrade'];

for (const form of MAIN_FORMS) {
  test(`${form}: core.hooksPath=.githooks with no git_hooks: entry is refused, naming .githooks`, () => {
    const r = rig(form, false);
    setHooks(r.dir, '.githooks');
    refusedNaming(r.dir, r.args, r.env, '.githooks');
  });
}

// land install: a bare form; init makes the branch from a version copy, then the landing runs from the copy.
const BRANCH = 'piece/wideawake-install';
function installRun(hooksPath) {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({});
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  kitGit(repo, 'config', 'core.hooksPath', hooksPath(repo));
  const yaml = kitGit(repo, 'show', `${BRANCH}:wideawake.yaml`);
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const state = () => `${kitGit(repo, 'for-each-ref', '--format=%(refname) %(objectname)')}|${kitGit(repo, 'symbolic-ref', '--short', 'HEAD').trim()}|${kitGit(repo, 'status', '--porcelain', '-uall')}`;
  const before = state();
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  return { r, repo, before, after: state() };
}

test('install: core.hooksPath=.githooks with no git_hooks: entry is refused, naming .githooks', () => {
  const { r, before, after } = installRun(() => '.githooks');
  assert.equal(r.status, 1, `exit ${r.status}, stdout ${r.stdout}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  const lines = r.stderr.trim().split('\n');
  assert.equal(lines.length, 1, r.stderr);
  assert.match(lines[0], lineFor('.githooks'));
  assert.equal(after, before, 'refs, HEAD and the checkout are as they were');
});

test('install: the kit\'s own core.hooksPath (<root>/.git/hooks) still installs', () => {
  const { r } = installRun((repo) => path.join(repo, '.git', 'hooks'));
  assert.equal(r.status, 0, `exit ${r.status}, stderr ${r.stderr}`);
});

// ---- a covering git_hooks: entry ----

for (const form of ['piece', 'pages']) {
  test(`${form}: git_hooks: [.githooks/] covers core.hooksPath=.githooks, and the landing lands`, () => {
    const r = rig(form, true);
    setHooks(r.dir, '.githooks');
    succeeds(r.dir, r.args, r.env);
    assert.equal(porcelain(r.dir), '');
  });
}

test('git_hooks: [.githooks/] covers a folder under it: core.hooksPath=.githooks/sub lands', () => {
  const r = rig('piece', true);
  setHooks(r.dir, '.githooks/sub');
  succeeds(r.dir, r.args, r.env);
});

// ---- spellings of the same folder ----

const SPELLINGS = [
  ['a trailing slash', () => '.githooks/'],
  ['a leading ./', () => './.githooks'],
  ['an absolute path', (dir) => path.join(dir, '.githooks')],
];
for (const [why, value] of SPELLINGS) {
  test(`${why} is refused, naming .githooks`, () => {
    const r = rig('piece', false);
    setHooks(r.dir, value(r.dir));
    refusedNaming(r.dir, r.args, r.env, '.githooks');
  });
}

test('the key set only in a temporary HOME .gitconfig has no effect: the landing lands and the hook there never runs', () => {
  const marker = marked();
  const hooks = mkTmp('global-hooks-');
  fs.writeFileSync(path.join(hooks, 'pre-commit'), markHook(marker), { mode: 0o755 });
  const r = rig('piece', false);
  sh(r.dir, 'config', '--unset', 'core.hooksPath');
  fs.writeFileSync(path.join(r.env.HOME, '.gitconfig'), `[core]\n\thooksPath = ${hooks}\n`);
  succeeds(r.dir, r.args, r.env);
  assert.equal(ran(marker), false, 'the global hook ran');
  // the same outcome and tree as the same kit without the setting
  const plain = rig('piece', false);
  sh(plain.dir, 'config', '--unset', 'core.hooksPath');
  succeeds(plain.dir, plain.args, plain.env);
  assert.equal(sh(r.dir, 'rev-parse', 'HEAD^{tree}').trim(), sh(plain.dir, 'rev-parse', 'HEAD^{tree}').trim());
});

test('~/hooks with HOME inside the repository is refused, naming home/hooks', () => {
  const r = rig('piece', false);
  const home = path.join(r.dir, 'home');
  fs.mkdirSync(home);
  setHooks(r.dir, '~/hooks');
  refusedNaming(r.dir, r.args, { ...r.env, HOME: home }, 'home/hooks');
});

test('a link in $TMPDIR that points to <root>/.githooks is refused, naming .githooks', () => {
  const r = rig('piece', false);
  fs.mkdirSync(path.join(r.dir, '.githooks'));
  const link = path.join(mkTmp('link-'), 'hooks');
  fs.symlinkSync(path.join(r.dir, '.githooks'), link);
  setHooks(r.dir, link);
  refusedNaming(r.dir, r.args, r.env, '.githooks');
});

test('a link inside the git directory that points to <root>/.githooks is refused, naming .githooks', () => {
  const r = rig('piece', false);
  fs.mkdirSync(path.join(r.dir, '.githooks'));
  const link = path.join(r.dir, '.git', 'hooks-link');
  fs.symlinkSync(path.join(r.dir, '.githooks'), link);
  setHooks(r.dir, link);
  refusedNaming(r.dir, r.args, r.env, '.githooks');
});

test('core.hooksPath=. is refused, naming .', () => {
  const r = rig('piece', false);
  setHooks(r.dir, '.');
  refusedNaming(r.dir, r.args, r.env, '.');
});

// ---- folders that are not in the repository ----

test('an absolute $TMPDIR folder outside the repository lands', () => {
  const r = rig('piece', false);
  setHooks(r.dir, mkTmp('hooks-'));
  succeeds(r.dir, r.args, r.env);
});

test('<root>/.git/hooks (every kit\'s own setting) lands', () => {
  const r = rig('piece', false);
  setHooks(r.dir, path.join(r.dir, '.git', 'hooks'));
  succeeds(r.dir, r.args, r.env);
});

// ---- a linked worktree: a relative value resolves from that worktree's root ----

// Main moves to a worktree under the test's own folder, and the primary checkout detaches.
function linkedWorktree(hooks) {
  const r = rig('piece', hooks);
  sh(r.dir, 'checkout', '-q', '--detach');
  const wt = path.join(mkTmp('wt-'), 'w');
  sh(r.dir, 'worktree', 'add', '-q', wt, 'main');
  return { ...r, wt };
}

test('linked worktree: a relative core.hooksPath=.githooks with no git_hooks: entry is refused, naming .githooks', () => {
  const r = linkedWorktree(false);
  setHooks(r.wt, '.githooks');
  const h = head(r.wt);
  const res = land(r.wt, r.args, r.env);
  assert.equal(res.status, 1, `${res.stdout}${res.stderr}`);
  const lines = (res.stdout + res.stderr).trim().split('\n');
  assert.equal(lines.length, 1, lines.join(' | '));
  assert.match(lines[0], lineFor('.githooks'));
  assert.equal(head(r.wt), h, 'HEAD moved');
  assert.equal(porcelain(r.wt), '');
});

test('linked worktree: git_hooks: [.githooks/] covers the worktree\'s own .githooks, and the landing lands', () => {
  const r = linkedWorktree(true);
  setHooks(r.wt, '.githooks');
  const h = head(r.wt);
  const res = land(r.wt, r.args, r.env);
  assert.equal(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.notEqual(head(r.wt), h, 'main moved');
  assert.equal(porcelain(r.wt), '');
});

// ---- links, dot-dot after a link, case, and values git cannot read ----

test('a dangling link in $TMPDIR to <root>/.githooks (folder absent) is refused, naming .githooks', () => {
  const r = rig('piece', false);
  const link = path.join(mkTmp('link-'), 'L');
  fs.symlinkSync(path.join(r.dir, '.githooks'), link);
  setHooks(r.dir, link);
  refusedNaming(r.dir, r.args, r.env, '.githooks');
});

test('a dangling link inside the git directory to <root>/.githooks (folder absent) is refused, naming .githooks', () => {
  const r = rig('piece', false);
  const link = path.join(r.dir, '.git', 'hooks-link');
  fs.symlinkSync(path.join(r.dir, '.githooks'), link);
  setHooks(r.dir, link);
  refusedNaming(r.dir, r.args, r.env, '.githooks');
});

test('$TMPDIR/L/../.githooks with L a link to <root>/sub is refused, naming .githooks', () => {
  const r = rig('piece', false);
  fs.mkdirSync(path.join(r.dir, 'sub'));
  fs.mkdirSync(path.join(r.dir, '.githooks'));
  const link = path.join(mkTmp('link-'), 'L');
  fs.symlinkSync(path.join(r.dir, 'sub'), link);
  setHooks(r.dir, `${link}/../.githooks`);
  refusedNaming(r.dir, r.args, r.env, '.githooks');
});

for (const present of [true, false]) {
  test(`the root spelled in upper case, then /.githooks (folder ${present ? 'present' : 'absent'}), is refused, naming .githooks`, (t) => {
    const r = rig('piece', false);
    const upper = r.dir.toUpperCase();
    try {
      fs.lstatSync(upper);
    } catch {
      t.skip('the temp volume is case-sensitive');
      return;
    }
    if (present) fs.mkdirSync(path.join(r.dir, '.githooks'));
    setHooks(r.dir, `${upper}/.githooks`);
    refusedNaming(r.dir, r.args, r.env, '.githooks');
  });
}

test('a link $TMPDIR/R to <root>, with R/.githooks absent, is refused, naming .githooks', () => {
  const r = rig('piece', false);
  const link = path.join(mkTmp('link-'), 'R');
  fs.symlinkSync(r.dir, link);
  setHooks(r.dir, `${link}/.githooks`);
  refusedNaming(r.dir, r.args, r.env, '.githooks');
});

test('a value git cannot expand makes the configuration unreadable: the exact line', () => {
  const r = rig('piece', false);
  setHooks(r.dir, '~nosuchuserzz/hooks');
  // git itself fails on this repository now, so the shared helper's own git calls cannot run; read the landing's answer
  const res = land(r.dir, r.args, r.env);
  assert.equal(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.equal(res.stdout, '');
  assert.equal(res.stderr.trim(), "land: refused: git cannot read the repository's configuration");
  assert.equal(fs.existsSync(path.join(r.dir, '.git', 'land.lock')), false, 'lock left behind');
});

test('a link loop as core.hooksPath is refused: core.hooksPath cannot be resolved', () => {
  const r = rig('piece', false);
  const folder = mkTmp('loop-');
  fs.symlinkSync(path.join(folder, 'b'), path.join(folder, 'a'));
  fs.symlinkSync(path.join(folder, 'a'), path.join(folder, 'b'));
  setHooks(r.dir, path.join(folder, 'a'));
  refuses(r.dir, r.args, r.env, /^land: refused: core\.hooksPath cannot be resolved$/);
});

// ---- every folder on the way that lies in the work tree counts too ----

test('<root>/sub/../../evil with sub a tracked folder is refused, naming sub', () => {
  const r = rig('piece', false, { 'sub/x.txt': 'x\n' });
  setHooks(r.dir, `${r.dir}/sub/../../evil`);
  refusedNaming(r.dir, r.args, r.env, 'sub');
});

test('the same value with git_hooks: [sub/] lands', () => {
  const r = rig('piece', "git_hooks: ['sub/']\n", { 'sub/x.txt': 'x\n' });
  setHooks(r.dir, `${r.dir}/sub/../../evil`);
  succeeds(r.dir, r.args, r.env);
});

test('<root>/.git/hooks still lands when the root has a tracked folder', () => {
  const r = rig('piece', false, { 'sub/x.txt': 'x\n' });
  setHooks(r.dir, `${r.dir}/.git/hooks`);
  succeeds(r.dir, r.args, r.env);
});

test('a covered .githooks/x/.. (folders present, git_hooks: [.githooks/]) lands', () => {
  const r = rig('piece', true, { '.githooks/x/keep': 'k\n' });
  setHooks(r.dir, '.githooks/x/..');
  succeeds(r.dir, r.args, r.env);
});

// ---- only a folder left by `..`, a link or a missing component needs cover ----

const NESTED = "git_hooks: ['tools/githooks/']\n";

test('a nested entry tools/githooks/ covers core.hooksPath=tools/githooks (folders present), and it lands', () => {
  const r = rig('piece', NESTED, { 'tools/githooks/h': 'x\n' });
  setHooks(r.dir, 'tools/githooks');
  succeeds(r.dir, r.args, r.env);
});

test('the same entry covers <root>/tools/githooks as an absolute path, and it lands', () => {
  const r = rig('piece', NESTED, { 'tools/githooks/h': 'x\n' });
  setHooks(r.dir, path.join(r.dir, 'tools', 'githooks'));
  succeeds(r.dir, r.args, r.env);
});

test('<root>/sub/../../evil with sub missing is refused, naming sub', () => {
  const r = rig('piece', false);
  setHooks(r.dir, `${r.dir}/sub/../../evil`);
  refusedNaming(r.dir, r.args, r.env, 'sub');
});

test('a tracked link sub to .githooks, git_hooks: [.githooks/], core.hooksPath=sub is refused, naming sub', () => {
  const r = rig('piece', true, { '.githooks/h': 'x\n' });
  fs.symlinkSync('.githooks', path.join(r.dir, 'sub'));
  sh(r.dir, 'add', '--', 'sub');
  sh(r.dir, 'commit', '-q', '-m', 'a link');
  setHooks(r.dir, 'sub');
  refusedNaming(r.dir, r.args, r.env, 'sub');
});

test('a tracked link l to .githooks, git_hooks: [.githooks/], core.hooksPath=l/../.githooks is refused, naming l', () => {
  const r = rig('piece', true, { '.githooks/h': 'x\n' });
  fs.symlinkSync('.githooks', path.join(r.dir, 'l'));
  sh(r.dir, 'add', '--', 'l');
  sh(r.dir, 'commit', '-q', '-m', 'a link');
  setHooks(r.dir, 'l/../.githooks');
  refusedNaming(r.dir, r.args, r.env, 'l');
});

// ---- configuration a branch could change, hooks that run work-tree files ----

const refusedLine = (text) => new RegExp(`^land: refused: ${escapeRe(text)}$`);
const READS = (rel) => refusedLine(`git reads its configuration from ${rel}, a file in the work tree`);
const INCLUDES = (rel) => refusedLine(`the configuration includes ${rel}, a file in the work tree`);
const RUNS = (name, rel) => refusedLine(`hook ${name} runs ${rel}, a file in the repository that no git_hooks: entry covers`);
const PATH_CHANGED = refusedLine('core.hooksPath changed during the landing');
const HOOK_CHANGED = (name) => refusedLine(`a hook changed during the landing: ${name}`);

const AGREED_ROWS = { rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })] };
const marked = () => path.join(mkTmp('mark-'), 'ran');
const markHook = (marker, more = '') => `#!/bin/sh\necho ran >> '${marker}'\n${more}exit 0\n`;
const ran = (marker) => fs.existsSync(marker);

// The piece branch's one commit (files written, then the ones named made executable), then Rulings,
// then back on main.
function pieceWork(dir, files, executable = []) {
  sh(dir, 'checkout', '-q', '-b', 'piece/order-form');
  write(dir, files);
  for (const f of executable) fs.chmodSync(path.join(dir, f), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'work');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
}

// .git/hooks/pre-commit becomes a link to `target`.
function linkHook(dir, target) {
  const p = path.join(dir, '.git', 'hooks', 'pre-commit');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.rmSync(p, { force: true });
  fs.symlinkSync(target, p);
}

// Main includes a tracked file; the branch points core.hooksPath at
// a folder it adds. No check.
function includeRig({ selfClean }) {
  const marker = marked();
  const dir = makeRepo({ ...AGREED_ROWS, extra: { [DOC]: '# Design\n', 'shared.gitconfig': '# shared\n' }, yaml: { check: null } });
  pieceWork(dir, {
    'shared.gitconfig': '[core]\n\thooksPath = evil\n',
    'evil/pre-commit': markHook(marker, selfClean ? 'git config --unset include.path\n' : ''),
  }, ['evil/pre-commit']);
  // set last, so no setup commit reads it
  sh(dir, 'config', 'include.path', '../shared.gitconfig');
  return { dir, marker };
}

for (const selfClean of [false, true]) {
  test(`S1a/S1b: the hostile read's no-check include attack${selfClean ? ', with a self-cleaning hook,' : ''} is refused before the commit, and the hook never runs`, () => {
    const { dir, marker } = includeRig({ selfClean });
    refuses(dir, ['piece', 'order-form'], ownHome(), INCLUDES('shared.gitconfig'));
    assert.equal(ran(marker), false, 'the branch hook ran');
  });
}

// HOME lies in the work tree and the branch adds HOME's .gitconfig, which does not exist at the start.
// Refused at the start, by the user-config path itself. `config`
// replaces the new file's text, `files` adds more branch files (made executable).
function homeRig({ selfClean, config, files = {} }) {
  const marker = marked();
  const dir = makeRepo({ ...AGREED_ROWS, extra: { [DOC]: '# Design\n', 'home/readme.txt': 'r\n' }, yaml: { check: null } });
  const gc = path.join(dir, 'home', '.gitconfig');
  const more = Object.fromEntries(Object.entries(files).map(([p, f]) => [p, f(marker, dir)]));
  pieceWork(dir, {
    'home/.gitconfig': config ? config(dir) : '[core]\n\thooksPath = evil\n',
    'evil/pre-commit': markHook(marker, selfClean ? `rm -f '${gc}'\n` : ''),
    ...more,
  }, ['evil/pre-commit', ...Object.keys(more)]);
  sh(dir, 'config', '--unset', 'core.hooksPath');
  return { dir, marker, env: { HOME: path.join(dir, 'home'), XDG_CONFIG_HOME: mkTmp('xdg-') } };
}

for (const selfClean of [false, true]) {
  test(`S1a: piece, no check: a branch that adds HOME's .gitconfig${selfClean ? ' (self-cleaning hook)' : ''} is refused at the start, and the hook never runs`, () => {
    const { dir, marker, env } = homeRig({ selfClean });
    refuses(dir, ['piece', 'order-form'], env, READS('home/.gitconfig'));
    assert.equal(ran(marker), false, 'the branch hook ran');
  });
}

// S1a end to end, HOME outside: a post-index-change hook already in place (in the git directory, so the
// start checks pass) makes pre-commit once the branch's file src/b.txt is in the work tree, i.e. after the
// start snapshot. The hooks check inside commit() must refuse before git commit runs it.
test('S1a: piece, no check: a pre-commit hook made by a hook in place, after the start, is refused before the commit, and never runs', () => {
  const marker = marked();
  // no check: rig('piece') carries scripts/check, whose hooks check after the check would refuse first
  const r = { dir: pieceRepo({ repo: { yaml: { check: null } } }), args: ['piece', 'order-form'], env: ownHome() };
  const BRANCH_FILE = 'src/b.txt'; // pieceRepo's branch adds it; main lacks it
  const hooks = sh(r.dir, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks').trim();
  assert.ok(hooks.startsWith(path.join(fs.realpathSync(r.dir), '.git')) || hooks.startsWith(path.join(r.dir, '.git')), hooks);
  fs.mkdirSync(hooks, { recursive: true });
  const pre = path.join(hooks, 'pre-commit');
  fs.writeFileSync(path.join(hooks, 'post-index-change'),
    `#!/bin/sh\n[ -f '${path.join(r.dir, BRANCH_FILE)}' ] && printf '#!/bin/sh\\necho ran >> ${marker}\\nexit 0\\n' > '${pre}' && chmod 755 '${pre}'\nexit 0\n`,
    { mode: 0o755 });
  const h = head(r.dir);
  const res = land(r.dir, r.args, r.env);
  assert.equal(res.status, 1, `${res.stdout}${res.stderr}`);
  const lines = (res.stdout + res.stderr).trim().split('\n');
  assert.match(lines[0], HOOK_CHANGED('pre-commit'));
  assert.ok(lines.slice(1).every((l) => l.startsWith('put back: ')), lines.join(' | '));
  assert.equal(ran(marker), false, 'pre-commit ran');
  assert.equal(head(r.dir), h, 'HEAD moved');
  assert.equal(fs.existsSync(pre), false, 'the made hook was put back');
  assert.equal(fs.existsSync(lockDir(r.dir)), false, 'lock left behind');
});

test('I-1 (a): a branch HOME .gitconfig that sets gpg.program to a branch script is refused at the start, and the script never runs', () => {
  const { dir, marker, env } = homeRig({
    config: (d) => `[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = ${path.join(d, 'evil', 'sign')}\n`,
    files: { 'evil/sign': (m) => `#!/bin/sh\necho ran >> '${m}'\nexit 1\n` },
  });
  refuses(dir, ['piece', 'order-form'], env, READS('home/.gitconfig'));
  assert.equal(ran(marker), false, 'the branch script ran');
});

test('I-1 (b): a branch HOME .gitconfig pointing core.hooksPath at a branch reference-transaction hook is refused at the start, and no hook runs', () => {
  const { dir, marker, env } = homeRig({ files: { 'evil/reference-transaction': (m) => markHook(m) } });
  refuses(dir, ['piece', 'order-form'], env, READS('home/.gitconfig'));
  assert.equal(ran(marker), false, 'a branch hook ran');
});

// I-1: each user-config path git would read, in the work tree, absent or present, is refused at the start.
const USER_CONFIG = [
  ['$HOME/.gitconfig', (dir) => ({ HOME: path.join(dir, 'home'), XDG_CONFIG_HOME: mkTmp('xdg-') }), 'home/.gitconfig'],
  ['$XDG_CONFIG_HOME/git/config', (dir) => ({ HOME: mkTmp('home-'), XDG_CONFIG_HOME: path.join(dir, 'xdg') }), 'xdg/git/config'],
  ['~/.config/git/config (XDG_CONFIG_HOME unset)', (dir) => ({ HOME: path.join(dir, 'home'), XDG_CONFIG_HOME: '' }), 'home/.config/git/config'],
];
for (const [what, envOf, rel] of USER_CONFIG) {
  for (const present of [false, true]) {
    test(`I-1: ${what} in the work tree, ${present ? 'present and tracked' : 'absent'}, is refused, naming ${rel}`, () => {
      const r = rig('piece', false, present ? { [rel]: '[user]\n\tname = Test Lead\n' } : { 'home/readme.txt': 'r\n' });
      refuses(r.dir, r.args, envOf(r.dir), READS(rel));
    });
  }
}

test('I-1: HOME and XDG_CONFIG_HOME outside the work tree land', () => {
  const r = rig('piece', false);
  succeeds(r.dir, r.args, { HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });
  assert.equal(porcelain(r.dir), '');
});

test('S1a: design (no check): a design doc that becomes HOME\'s .gitconfig is refused at the start, and the hook never runs', () => {
  const marker = marked();
  const evil = mkTmp('evil-');
  fs.writeFileSync(path.join(evil, 'pre-commit'), markHook(marker), { mode: 0o755 });
  const doc = 'docs/superpowers/specs/.gitconfig';
  const dir = makeRepo({ yaml: { check: null } });
  branch(dir, 'piece/order-form', [{ files: { [PRD]: stream({ rows: [row('order-form', { doc })] }), [doc]: `[core]\n\thooksPath = ${evil}\n` }, msg: 'design' }]);
  sh(dir, 'config', '--unset', 'core.hooksPath');
  refuses(dir, ['design', 'order-form'], { HOME: path.join(dir, 'docs', 'superpowers', 'specs'), XDG_CONFIG_HOME: mkTmp('xdg-') }, READS('docs/superpowers/specs/.gitconfig'));
  assert.equal(ran(marker), false, 'the hook ran');
});

test('S1b: an active include of a tracked file is refused, naming it', () => {
  const r = rig('piece', false, { 'shared.gitconfig': '# shared\n' });
  sh(r.dir, 'config', 'include.path', '../shared.gitconfig');
  refuses(r.dir, r.args, r.env, INCLUDES('shared.gitconfig'));
});

test('S1b: an includeIf "onbranch:" naming a tracked file, its condition not active on main, is refused, naming it', () => {
  const r = rig('piece', false, { 'shared.gitconfig': '# shared\n' });
  sh(r.dir, 'config', 'includeIf.onbranch:piece/**.path', '../shared.gitconfig');
  refuses(r.dir, r.args, r.env, INCLUDES('shared.gitconfig'));
});

test('S1b: an include of ~/inc.gitconfig with HOME in the work tree is refused, naming home/inc.gitconfig', () => {
  const r = rig('piece', false);
  sh(r.dir, 'config', 'include.path', '~/inc.gitconfig');
  refuses(r.dir, r.args, { ...r.env, HOME: path.join(r.dir, 'home') }, INCLUDES('home/inc.gitconfig'));
});

test('S1b: a tracked home/.gitconfig git reads (HOME in the work tree) is refused, naming it', () => {
  const r = rig('piece', false, { 'home/.gitconfig': '[user]\n\tname = Test Lead\n' });
  refuses(r.dir, r.args, { ...r.env, HOME: path.join(r.dir, 'home') }, READS('home/.gitconfig'));
});

test('S1b: an include of a file outside the work tree lands', () => {
  const r = rig('piece', false);
  const inc = path.join(mkTmp('inc-'), 'inc.gitconfig');
  fs.writeFileSync(inc, '[user]\n\tname = Test Lead\n');
  sh(r.dir, 'config', 'include.path', inc);
  succeeds(r.dir, r.args, r.env);
  assert.equal(porcelain(r.dir), '');
});

test('S1b: an include of a file inside the git directory lands', () => {
  const r = rig('piece', false);
  fs.writeFileSync(path.join(r.dir, '.git', 'extra.gitconfig'), '[user]\n\tname = Test Lead\n');
  sh(r.dir, 'config', 'include.path', 'extra.gitconfig');
  succeeds(r.dir, r.args, r.env);
});

test('S1b: a plain repository lands', () => {
  const r = rig('piece', false);
  succeeds(r.dir, r.args, r.env);
  assert.equal(porcelain(r.dir), '');
});

// ---- an include is resolved as the operating system opens it ----

// The value is relative, in a file outside the tree: git opens <its folder>/lnk/../x.gitconfig as the
// operating system does, `..` after the link.
test('I-2: an include lnk/../x.gitconfig in <tmp>/outer.gitconfig, lnk a link to <root>/sub, is refused, naming x.gitconfig', () => {
  const r = rig('piece', false, { 'sub/keep.txt': 'k\n' });
  const tmp = mkTmp('inc-');
  fs.symlinkSync(path.join(r.dir, 'sub'), path.join(tmp, 'lnk'));
  fs.writeFileSync(path.join(tmp, 'outer.gitconfig'), '[include]\n\tpath = lnk/../x.gitconfig\n');
  sh(r.dir, 'config', 'include.path', path.join(tmp, 'outer.gitconfig'));
  refuses(r.dir, r.args, r.env, INCLUDES('x.gitconfig'));
});

test('I-2: an include ~/lnk/../x.gitconfig, HOME outside and ~/lnk a link to <root>/sub, is refused, naming x.gitconfig', () => {
  const r = rig('piece', false, { 'sub/keep.txt': 'k\n' });
  fs.symlinkSync(path.join(r.dir, 'sub'), path.join(r.env.HOME, 'lnk'));
  sh(r.dir, 'config', 'include.path', '~/lnk/../x.gitconfig');
  refuses(r.dir, r.args, r.env, INCLUDES('x.gitconfig'));
});

test('I-2: an include <tmp>/lnk/cfg, lnk a dangling link to <root>/newdir (absent), is refused, naming newdir/cfg', () => {
  const r = rig('piece', false);
  const tmp = mkTmp('inc-');
  fs.symlinkSync(path.join(r.dir, 'newdir'), path.join(tmp, 'lnk'));
  sh(r.dir, 'config', 'include.path', `${tmp}/lnk/cfg`);
  refuses(r.dir, r.args, r.env, INCLUDES('newdir/cfg'));
});

// ---- includes nested in a file outside the work tree ----

test('m-c: an outside file that includes <root>/shared.gitconfig is refused, naming shared.gitconfig', () => {
  const r = rig('piece', false, { 'shared.gitconfig': '# shared\n' });
  const outer = path.join(mkTmp('inc-'), 'outer.gitconfig');
  fs.writeFileSync(outer, `[include]\n\tpath = ${path.join(r.dir, 'shared.gitconfig')}\n`);
  sh(r.dir, 'config', 'include.path', outer);
  refuses(r.dir, r.args, r.env, INCLUDES('shared.gitconfig'));
});

test('m-c: an outside file with an inactive includeIf "onbranch:" naming a tracked file is refused, naming it', () => {
  const r = rig('piece', false, { 'shared.gitconfig': '# shared\n' });
  const outer = path.join(mkTmp('inc-'), 'outer.gitconfig');
  fs.writeFileSync(outer, `[includeIf "onbranch:piece/**"]\n\tpath = ${path.join(r.dir, 'shared.gitconfig')}\n`);
  sh(r.dir, 'config', 'include.path', outer);
  refuses(r.dir, r.args, r.env, INCLUDES('shared.gitconfig'));
});

test('m-c: a relative include inside an outside file resolves against that file\'s folder, and the landing lands', () => {
  const r = rig('piece', false);
  const folder = mkTmp('inc-');
  fs.writeFileSync(path.join(folder, 'inner.gitconfig'), '[user]\n\tname = Test Lead\n');
  fs.writeFileSync(path.join(folder, 'outer.gitconfig'), '[include]\n\tpath = inner.gitconfig\n');
  sh(r.dir, 'config', 'include.path', path.join(folder, 'outer.gitconfig'));
  succeeds(r.dir, r.args, r.env);
  assert.equal(porcelain(r.dir), '');
});

// .git/hooks/pre-commit links to a tracked script the branch rewrites.
function hookLinkRig({ check }) {
  const marker = marked();
  const f = 'tools/pre-commit.sh';
  const dir = makeRepo({ ...AGREED_ROWS, extra: { [DOC]: '# Design\n', [f]: '#!/bin/sh\nexit 0\n' }, yaml: check ? undefined : { check: null } });
  fs.chmodSync(path.join(dir, f), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'mode');
  pieceWork(dir, { [f]: markHook(marker) });
  linkHook(dir, '../../tools/pre-commit.sh');
  return { dir, marker };
}

for (const check of [true, false]) {
  test(`S2a: .git/hooks/pre-commit a link to a tracked script (check: ${check}) is refused, naming both, and the hook never runs`, () => {
    const { dir, marker } = hookLinkRig({ check });
    refuses(dir, ['piece', 'order-form'], ownHome(), RUNS('pre-commit', 'tools/pre-commit.sh'));
    assert.equal(ran(marker), false, 'the branch hook ran');
  });
}

test('S2a: the same link under git_hooks: [tools/] passes this check, and the landing lands', () => {
  const r = rig('piece', "git_hooks: ['tools/']\n", { 'tools/pre-commit.sh': '#!/bin/sh\nexit 0\n' });
  fs.chmodSync(path.join(r.dir, 'tools/pre-commit.sh'), 0o755);
  sh(r.dir, 'add', '-A');
  sh(r.dir, 'commit', '-q', '-m', 'mode');
  linkHook(r.dir, '../../tools/pre-commit.sh');
  succeeds(r.dir, r.args, r.env);
  assert.equal(porcelain(r.dir), '');
});

test('S2a: .git/hooks/pre-commit a link to a file outside the work tree lands', () => {
  const target = path.join(mkTmp('hook-'), 'pre-commit');
  fs.writeFileSync(target, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const r = rig('piece', false);
  linkHook(r.dir, target);
  succeeds(r.dir, r.args, r.env);
  assert.equal(porcelain(r.dir), '');
});

test('S2a: .git/hooks a link to tracked tools/hooks, core.hooksPath unset, is refused: the hooks folder is tools/hooks, and the hook never runs', (t) => {
  // The landing runs with PATH=/usr/bin:/bin, so its git is /usr/bin/git, whose system configuration
  // need not set core.hooksPath; the row skips only when that binary's does.
  const sys = spawnSync('/usr/bin/git', ['config', '--system', '--get', 'core.hooksPath'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
  if (sys.error || (sys.status !== 0 && sys.status !== 1) || String(sys.stdout).trim() !== '') {
    t.skip('/usr/bin/git is missing or cannot run, or its system configuration sets core.hooksPath');
    return;
  }
  const marker = marked();
  const f = 'tools/hooks/pre-commit';
  const dir = makeRepo({ ...AGREED_ROWS, extra: { [DOC]: '# Design\n', [f]: '#!/bin/sh\nexit 0\n' }, yaml: { check: null } });
  fs.chmodSync(path.join(dir, f), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'mode');
  pieceWork(dir, { [f]: markHook(marker) });
  sh(dir, 'config', '--unset', 'core.hooksPath');
  fs.rmSync(path.join(dir, '.git', 'hooks'), { recursive: true, force: true });
  fs.symlinkSync('../tools/hooks', path.join(dir, '.git', 'hooks'));
  // the kit's land() starts `node` from PATH, which /usr/bin lacks: the landing starts from this node
  const h = head(dir);
  const p = porcelain(dir);
  const res = spawnSync(process.execPath, [LAND_CLI, '2026-12-01', 'piece', 'order-form'], { cwd: dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), ...ownHome(), PATH: '/usr/bin:/bin' } });
  assert.equal(res.status, 1, `${res.stdout}${res.stderr}`);
  const lines = (res.stdout + res.stderr).trim().split('\n');
  assert.equal(lines.length, 1, lines.join(' | '));
  assert.match(lines[0], refusedLine('the hooks folder is tools/hooks, a folder in the repository that no git_hooks: entry covers'));
  assert.equal(head(dir), h, 'HEAD moved');
  assert.equal(porcelain(dir), p, 'working tree changed');
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
  assert.equal(ran(marker), false, 'the branch hook ran');
});

// ---- m5: a git directory inside the work tree anywhere but <root>/.git ----

const GD_LINE = refusedLine('the git directory gd is inside the work tree; Wideawake lands only with it at .git or outside');

// The repository's git directory moves to <root>/gd, as `git init --separate-git-dir <root>/gd <root>`
// leaves it: .git becomes a file naming it. The hooks folder follows it, with a hook that marks a run.
function separateGitDir(dir) {
  const gd = path.join(dir, 'gd');
  fs.renameSync(path.join(dir, '.git'), gd);
  fs.writeFileSync(path.join(dir, '.git'), `gitdir: ${gd}\n`);
  sh(dir, 'config', 'core.hooksPath', path.join(gd, 'hooks'));
  const marker = marked();
  fs.mkdirSync(path.join(gd, 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(gd, 'hooks', 'pre-commit'), markHook(marker), { mode: 0o755 });
  return { gd, marker };
}

for (const form of MAIN_FORMS) {
  test(`m5 ${form}: a separate git directory <root>/gd inside the work tree is refused, naming gd`, () => {
    const r = rig(form, false);
    const { gd, marker } = separateGitDir(r.dir);
    refuses(r.dir, r.args, r.env, GD_LINE);
    assert.equal(ran(marker), false, 'a hook ran');
    assert.equal(fs.existsSync(path.join(gd, 'land.lock')), false, 'lock left behind');
  });
}

test('m5 install: a separate git directory <root>/gd inside the work tree is refused, naming gd', () => {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({});
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  const { gd, marker } = separateGitDir(repo);
  const yaml = kitGit(repo, 'show', `${BRANCH}:wideawake.yaml`);
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const state = () => `${kitGit(repo, 'for-each-ref', '--format=%(refname) %(objectname)')}|${kitGit(repo, 'symbolic-ref', '--short', 'HEAD').trim()}|${kitGit(repo, 'status', '--porcelain', '-uall')}`;
  const before = state();
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 1, `exit ${r.status}, stdout ${r.stdout}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  const lines = r.stderr.trim().split('\n');
  assert.equal(lines.length, 1, r.stderr);
  assert.match(lines[0], GD_LINE);
  assert.equal(state(), before, 'refs, HEAD and the checkout are as they were');
  assert.equal(ran(marker), false, 'a hook ran');
  assert.equal(fs.existsSync(path.join(gd, 'land.lock')), false, 'lock left behind');
});

test('m5: a linked worktree under .claude/worktrees/, its git directory under the main repository\'s .git/worktrees/, lands', () => {
  const r = rig('piece', false);
  sh(r.dir, 'checkout', '-q', '--detach');
  const wt = path.join(r.dir, '.claude', 'worktrees', 'w');
  sh(r.dir, 'worktree', 'add', '-q', wt, 'main');
  const h = head(wt);
  const res = land(wt, r.args, r.env);
  assert.equal(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.notEqual(head(wt), h, 'main moved');
  assert.equal(porcelain(wt), '');
});

test('m5: a plain <root>/.git lands', () => {
  const r = rig('piece', false);
  succeeds(r.dir, r.args, r.env);
});

test('S2b: a check that rewrites the bytes behind a hook link is refused: a hook changed during the landing', () => {
  const target = path.join(mkTmp('hook-'), 'pre-commit');
  fs.writeFileSync(target, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const dir = pieceRepo({ repo: { check: `printf '#!/bin/sh\\nexit 0\\n# changed\\n' > '${target}'` } });
  linkHook(dir, target);
  const h = head(dir);
  const r = land(dir, ['piece', 'order-form'], ownHome());
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  const lines = (r.stdout + r.stderr).trim().split('\n');
  assert.match(lines[0], HOOK_CHANGED('pre-commit'));
  assert.ok(lines.slice(1).every((l) => l.startsWith('put back: ')), lines.join(' | '));
  assert.equal(head(dir), h, 'HEAD moved');
  assert.equal(porcelain(dir), '');
  assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
});
