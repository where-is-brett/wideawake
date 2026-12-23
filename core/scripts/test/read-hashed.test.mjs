// init and land install hand over only the bytes they hashed. Each row runs the command from a
// copy of this checkout set up as the installed version, through the test entry read-hashed-at.mjs,
// which rewrites one file of that copy on disk at readAfterHash (after the hash, before any read
// that follows) to different bytes that are still valid. What init writes, and what the landing
// lands, must still be the hashed bytes. Every row has a control: the same run with no change at
// the seam. Every repository and home here is a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkTmp } from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { refetchLine } from '../lib/fetch-hint.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const DAY = '2026-12-01';
const BASE = { 'src/a.txt': 'a\n' };
const SCRIPTS = ['land', 'check', 'status'];
const MARK = 'A harmless extra line.';
const WORDS = 'Principal-words: "install it" (2026-12-01)';
const BRANCH = 'piece/wideawake-install';

const SCRIPT_EXTRA = `\n# ${MARK}\n`;
const TEXT_EXTRA = `\n${MARK}\n`;
const HANDOVER = (s) => `core/scripts/handover/${s}`;
const TOP_TEMPLATE = 'core/templates/records/top-page.md';
const SETTINGS_TEMPLATE = 'core/templates/claude/settings-deny.json';
const BLOCK_PAGE = 'core/pages/block.md';

const ENTRY = (copy) => path.join(copy.dir, 'core', 'scripts', 'test', 'read-hashed-at.mjs');
const envFor = (home, tmp) => ({ PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS });
const maybe = (fn) => {
  try {
    return fn();
  } catch {
    return null;
  }
};

// What the entry will write: the file's text changed by `change`, or nothing for a control.
function change(copy, file, edit) {
  if (file === null) return { file: '', target: null, orig: null, bytes: '' };
  const target = path.join(copy.dir, file);
  const orig = fs.readFileSync(target, 'utf8');
  return { file, target, orig, bytes: edit(orig) };
}

// The seam ran, once, and the file on disk now holds the different bytes.
function assertSeamRan(c, name) {
  if (c.target === null) return;
  assert.notEqual(c.bytes, c.orig, `${name}: the change is different bytes`);
  assert.ok(
    fs.readFileSync(c.target, 'utf8') === c.bytes,
    `${name}: readAfterHash was not called, or did not rewrite ${c.file}: the command never reached the seam`,
  );
}

// ---- init ----

function initRun(file, edit) {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const repo = projectRepo({ files: BASE });
  const c = change(copy, file, edit);
  const r = spawnSync(process.execPath, [ENTRY(copy), 'init', DAY, c.file, c.bytes, ...initAnswers()], {
    cwd: repo, env: envFor(home, tmp), encoding: 'utf8', timeout: 120_000,
  });
  return { ...c, r, repo, copy };
}

const treeOf = (repo) => kitGit(repo, 'rev-parse', 'HEAD^{tree}').trim();
const patchOf = (repo) => kitGit(repo, 'show', '--format=', 'HEAD');
const withoutCommitLine = (out, copy) => {
  let text = out;
  for (const d of [copy.dir, fs.realpathSync(copy.dir)].sort((a, b) => b.length - a.length)) text = text.split(d).join('<root>');
  return text.split('\n').filter((l) => !l.startsWith('committed ')).join('\n');
};

// Runs a control and a changed run; the changed run must have written exactly what the control did.
function initRows(name, file, edit, { extra = MARK } = {}) {
  const control = initRun(null);
  assert.equal(control.r.status, 0, `${name}: the control: exit ${control.r.status}, stderr ${control.r.stderr}`);
  assert.equal(control.r.stderr, '', `${name}: the control`);
  const changed = initRun(file, edit);
  assertSeamRan(changed, name);
  assert.equal(changed.r.status, 0, `${name}: exit ${changed.r.status}, stderr ${changed.r.stderr}`);
  assert.equal(changed.r.stderr, '', name);
  assert.equal(treeOf(changed.repo), treeOf(control.repo), `${name}: init wrote bytes that are not the hashed ones`);
  assert.ok(!patchOf(changed.repo).includes(extra), `${name}: the commit holds the changed bytes`);
  return { control, changed };
}

test('init hands over the hand-over scripts it hashed, not what is on disk after the hash', () => {
  for (const s of SCRIPTS) {
    const { changed } = initRows(`init, scripts/${s}`, HANDOVER(s), (t) => t + SCRIPT_EXTRA);
    assert.equal(kitGit(changed.repo, 'show', `HEAD:scripts/${s}`), changed.orig, `scripts/${s} is the hashed script`);
    const mode = kitGit(changed.repo, 'ls-tree', 'HEAD', '--', `scripts/${s}`).split(' ')[0];
    assert.equal(mode, '100755', `scripts/${s}: mode`);
  }
});

test("init writes the records skeleton from the template it hashed, not the template on disk after the hash", () => {
  initRows('init, the top page template', TOP_TEMPLATE, (t) => t + TEXT_EXTRA);
});

test('init prints the settings denials it hashed, not the template on disk after the hash', () => {
  const addDeny = (t) => {
    const j = JSON.parse(t);
    j.permissions.deny.push('Bash(extra deploy *)');
    return `${JSON.stringify(j, null, 2)}\n`;
  };
  const { control, changed } = initRows('init, the settings template', SETTINGS_TEMPLATE, addDeny, { extra: 'extra deploy' });
  assert.equal(withoutCommitLine(changed.r.stdout, changed.copy), withoutCommitLine(control.r.stdout, control.copy), 'the printed settings block is the hashed one');
  assert.ok(!changed.r.stdout.includes('extra deploy'), 'the printed block holds a denial that was not hashed');
});

test("init places the rule page's block from the page it hashed, not the page on disk after the hash", () => {
  const { changed } = initRows('init, pages/block.md', BLOCK_PAGE, (t) => t + TEXT_EXTRA);
  assert.ok(!kitGit(changed.repo, 'show', 'HEAD:CLAUDE.md').includes(MARK), 'the rule page holds the changed block');
});

// ---- init: the version it reports is the hashed VERSION ----

// Runs init in-process. With `swap`, the first read of the copy's VERSION (readOwnVersion's)
// returns the honest text, and the file is then rewritten to 0.9.9 before the hash reads it.
async function initInProcess(swap) {
  const home = tmpHome();
  const copy = versionCopy(home, '0.1.0');
  const repo = projectRepo({ files: BASE });
  const versionFile = path.join(copy.dir, 'VERSION');
  const realRead = fs.readFileSync;
  let swapped = false;
  const out = [];
  const err = [];
  const o = process.stdout.write;
  const e = process.stderr.write;
  if (swap) {
    fs.readFileSync = function (p, ...rest) {
      const got = realRead.call(this, p, ...rest);
      if (!swapped && String(p) === versionFile) {
        swapped = true;
        fs.writeFileSync(versionFile, '0.9.9\n');
      }
      return got;
    };
  }
  process.stdout.write = (s) => (out.push(String(s)), true);
  process.stderr.write = (s) => (err.push(String(s)), true);
  let code;
  try {
    const { run } = await import('../init.mjs');
    code = await run(initAnswers(), { cwd: repo, home, today: DAY, versionRoot: copy.dir });
  } finally {
    fs.readFileSync = realRead;
    process.stdout.write = o;
    process.stderr.write = e;
  }
  return { code, out: out.join(''), err: err.join(''), repo, copy, swapped };
}

test('init refuses when the VERSION it hashed is not the version it read first', async () => {
  const control = await initInProcess(false);
  assert.equal(control.err, '', 'the control');
  assert.equal(control.code, 0, 'the control: init succeeds');

  const x = await initInProcess(true);
  assert.equal(x.swapped, true, 'the seam ran: VERSION was rewritten between the two reads');
  assert.equal(fs.readFileSync(path.join(x.copy.dir, 'VERSION'), 'utf8'), '0.9.9\n');
  assert.notEqual(x.code, 0, 'init refuses');
  assert.ok(
    x.err.includes(`${x.copy.dir} does not hash: VERSION changed while it was read; ${refetchLine('0.1.0')}`),
    `the refusal line, got: ${x.err}`,
  );
  assert.equal(kitGit(x.repo, 'rev-list', '--all', '--count').trim(), kitGit(initRepoBase(), 'rev-list', '--all', '--count').trim(), 'nothing committed');
  assert.equal(kitGit(x.repo, 'status', '--porcelain', '-uall'), '', 'nothing written');
  assert.equal(x.out.includes('committed '), false, 'no commit line');
});

// A fresh, untouched project repository, for what "nothing committed" is measured against.
function initRepoBase() {
  return projectRepo({ files: BASE });
}

// ---- land install ----

function installScenario() {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({ files: BASE });
  const env = envFor(home, tmp);
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], {
    cwd: repo, env, encoding: 'utf8', timeout: 120_000,
  });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  kitGit(repo, 'checkout', '-q', 'main');
  return { home, tmp, copy, upstream, repo, env };
}

function installRun(file, edit) {
  const s = installScenario();
  const c = change(s.copy, file, edit);
  const yaml = kitGit(s.repo, 'show', `${BRANCH}:wideawake.yaml`);
  const msg = path.join(s.tmp, 'message.txt');
  fs.writeFileSync(msg, `Install Wideawake 0.1.0\n\n${yaml}\n${WORDS}\n`);
  const mainBefore = kitGit(s.repo, 'rev-parse', 'refs/heads/main').trim();
  const r = spawnSync(process.execPath, [ENTRY(s.copy), 'land', DAY, c.file, c.bytes, 'install', '--from', s.upstream, '-F', msg], {
    cwd: s.repo, env: s.env, encoding: 'utf8', timeout: 120_000,
  });
  return { ...c, ...s, r, mainBefore };
}

const mainHolds = (repo, text) => maybe(() => kitGit(repo, 'grep', '-qF', text, 'main')) !== null;

// The landing succeeds, because the branch holds the hashed bytes, and lands them.
function assertLanded(x, name) {
  assert.equal(x.r.status, 0, `${name}: exit ${x.r.status}, stdout ${x.r.stdout}, stderr ${x.r.stderr}`);
  assert.equal(x.r.stderr, '', name);
  const tip = kitGit(x.repo, 'rev-parse', 'refs/heads/main').trim();
  assert.notEqual(tip, x.mainBefore, `${name}: main moved`);
  assert.equal(kitGit(x.repo, 'symbolic-ref', '--short', 'HEAD').trim(), 'main', name);
  assert.equal(kitGit(x.repo, 'status', '--porcelain', '-uall'), '', `${name}: the checkout is clean`);
  assert.ok(!mainHolds(x.repo, MARK), `${name}: main holds the changed bytes`);
}

function installRows(name, file, edit) {
  const control = installRun(null);
  assertLanded(control, `${name}: the control`);
  const changed = installRun(file, edit);
  assertSeamRan(changed, name);
  assertLanded(changed, name);
  return { control, changed };
}

test('land install compares the hand-over scripts it hashed, not what is on disk after the hash', () => {
  for (const s of SCRIPTS) {
    const { changed } = installRows(`install, scripts/${s}`, HANDOVER(s), (t) => t + SCRIPT_EXTRA);
    assert.equal(kitGit(changed.repo, 'show', `main:scripts/${s}`), changed.orig, `scripts/${s} landed is the hashed script`);
  }
});

test('land install checks the records skeleton against the template it hashed, not the template on disk after the hash', () => {
  installRows('install, the top page template', TOP_TEMPLATE, (t) => t + TEXT_EXTRA);
});

test("land install places the rule page's block from the page it hashed, not the page on disk after the hash", () => {
  const { changed } = installRows('install, pages/block.md', BLOCK_PAGE, (t) => t + TEXT_EXTRA);
  assert.ok(kitGit(changed.repo, 'show', 'main:CLAUDE.md').includes('Wideawake 0.1.0'), 'the block landed');
});
