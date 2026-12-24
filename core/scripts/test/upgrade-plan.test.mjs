// What tells a lead about a move before it is landed: the change log entries between two versions,
// the pieces a move waits for, the brief that asks it, and why a change log cannot be read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { entryOn, entryTexts } from '../lib/changelog.mjs';
import { piecesInFlight } from '../lib/move.mjs';
import { briefFor, moveBrief } from '../lib/move-brief.mjs';
import { fsTree } from '../lib/tree.mjs';
import { AGREED, DOC, PRD, landYaml, mkTmp, row, stream, topPage, write } from './land-kit.mjs';
import { kitGit, newRepo, tmpHome, wideawakeRepo } from './install-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// ---- the entries of the change log ----

const H = (c) => `sha256:${c.repeat(64)}`;
const entry = (v, c, more = '') => `## ${v} (2026-12-01)\nHash: ${H(c)}\n${more}`;
const LOG = `# Changelog\n\n${entry('0.1.10', 'c', 'Ten.\n')}\n${entry('0.1.9', 'b', '- Nine.\n\n- Nine again.\n')}\n${entry('0.1.0', 'a', 'First.\n')}`;

test('the entries after one version and up to another, newest first, each as the log has it', () => {
  assert.deepEqual(entryTexts(LOG, '0.1.0', '0.1.10'), [
    { version: '0.1.10', text: `## 0.1.10 (2026-12-01)\nHash: ${H('c')}\nTen.` },
    { version: '0.1.9', text: `## 0.1.9 (2026-12-01)\nHash: ${H('b')}\n- Nine.\n\n- Nine again.` },
  ]);
});

test('the entries are ordered by their numbers, however the log orders them, and its line ends go', () => {
  const log = `${entry('0.1.0', 'a')}\n${entry('0.1.9', 'b')}\n${entry('0.1.10', 'c')}`.replaceAll('\n', '\r\n');
  const got = entryTexts(log, '0.1.0', '0.1.10');
  assert.deepEqual(got.map((e) => e.version), ['0.1.10', '0.1.9']);
  assert.equal(got[1].text, `## 0.1.9 (2026-12-01)\nHash: ${H('b')}`);
});

test('there is no entry between a version and itself', () => {
  assert.deepEqual(entryTexts(LOG, '0.1.9', '0.1.9'), []);
});

// ---- the pieces a move waits for ----

const planned = (piece, status = 'agreed', plan = `docs/superpowers/plans/${piece}.md`) => `| ${piece} | ${status} | lead | | ${AGREED} | ${DOC} | ${plan} | |`;

function treeWithRows(rows) {
  const dir = mkTmp('records-');
  write(dir, { 'wideawake.yaml': landYaml(), 'docs/product/platform.md': topPage(), [PRD]: stream({ rows }) });
  return fsTree(dir);
}

test('a piece is in flight from its confirmed plan until it lands', () => {
  const rows = [planned('tea-urn'), planned('order-form'), planned('no-plan', 'agreed', ''), planned('landed', 'live'), row('later')];
  assert.deepEqual(piecesInFlight(treeWithRows(rows)), ['order-form', 'tea-urn']);
  assert.deepEqual(piecesInFlight(treeWithRows([row('later')])), []);
});

// ---- the brief that asks a move ----

const MOVE = { move: 'version', cur: '0.1.0', to: '0.2.0', hash: H('a'), protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] };
const SETTLE = { move: 'settle', cur: '0.2.0', to: '0.2.0', hash: H('a'), protectedPaths: ['scripts/check'] };
const fileOf = (name) => `docs/product/briefs/${name}.md`;
const asking = (name, o = {}) => moveBrief({ ...MOVE, name, asked: '2026-12-01', updated: '2026-12-02', principal: 'Marlo', ...o });

function treeWithBriefs(briefs, yaml) {
  const dir = mkTmp('records-');
  const files = Object.fromEntries(Object.entries(briefs).map(([name, text]) => [fileOf(name), text]));
  write(dir, { 'wideawake.yaml': landYaml(yaml), ...files });
  return fsTree(dir);
}

test('with no brief the move takes the first name', () => {
  assert.deepEqual(briefFor(treeWithBriefs({}), MOVE), { name: 'upgrade-0-2-0', open: false });
  assert.deepEqual(briefFor(treeWithBriefs({}), SETTLE), { name: 'settle-0-2-0', open: false });
});

test('a name a brief file has is not used again', () => {
  const closed = (name) => asking(name, { state: 'closed', answer: 'Marlo, "no", 2026-12-02' });
  const one = { 'upgrade-0-2-0': closed('upgrade-0-2-0') };
  assert.deepEqual(briefFor(treeWithBriefs(one), MOVE), { name: 'upgrade-0-2-0-2', open: false });
  const two = { ...one, 'upgrade-0-2-0-2': 'not a brief at all\n' };
  assert.deepEqual(briefFor(treeWithBriefs(two), MOVE), { name: 'upgrade-0-2-0-3', open: false });
  assert.deepEqual(briefFor(treeWithBriefs({ 'upgrade-0-2-0-2': closed('upgrade-0-2-0-2') }), MOVE), { name: 'upgrade-0-2-0', open: false });
});

test('an open brief that asks this move is named, whatever its name and dates', () => {
  const tree = treeWithBriefs({ 'tea-move': asking('tea-move', { asked: '2026-11-20', updated: '2026-11-21' }) });
  assert.deepEqual(briefFor(tree, MOVE), { name: 'tea-move', open: true });
});

test('an open brief that asks a settle is named for a settle', () => {
  const tree = treeWithBriefs({ 'settle-0-2-0': asking('settle-0-2-0', { ...SETTLE }) });
  assert.deepEqual(briefFor(tree, SETTLE), { name: 'settle-0-2-0', open: true });
});

test('a brief that is answered, closed or asks something else is not the one', () => {
  const name = 'upgrade-0-2-0';
  const others = {
    'answered yes and still open': asking(name, { answer: 'Marlo, "yes", 2026-12-02' }),
    'closed with no answer': asking(name, { state: 'closed' }),
    'another hash': asking(name, { hash: H('b') }),
    'other paths': asking(name, { protectedPaths: ['wideawake.yaml'] }),
    'another version': asking(name, { to: '0.3.0' }),
    'another principal': asking(name, { principal: 'Ren' }),
    'words added': `${asking(name)}\nOne more line.\n`,
  };
  for (const [why, text] of Object.entries(others)) {
    assert.deepEqual(briefFor(treeWithBriefs({ [name]: text }), MOVE), { name: 'upgrade-0-2-0-2', open: false }, why);
  }
});

test('where the project protects its briefs, the question names the brief itself', () => {
  const yaml = { protectedList: ['scripts/', 'CLAUDE.md', 'docs/product/briefs/'] };
  const name = 'upgrade-0-2-0';
  const named = asking(name, { protectedPaths: [...MOVE.protectedPaths, fileOf(name)] });
  assert.deepEqual(briefFor(treeWithBriefs({ [name]: named }, yaml), MOVE), { name, open: true });
  assert.deepEqual(briefFor(treeWithBriefs({ [name]: asking(name) }, yaml), MOVE), { name: 'upgrade-0-2-0-2', open: false });
});

// ---- why a change log cannot be read ----

const noEntry = (v, repo) => `no change log entry for ${v} on ${repo}'s main; bring the clone up to date: git -C ${repo} pull --ff-only --tags`;
const noMain = (folder) => `${folder} has no main to read the change log from; use a full clone, or a clone of the release's bundle`;
const refused = (folder, v, line) => assert.deepEqual(entryOn(folder, v), { entry: null, problems: [line] });

// A published repository tagged v0.1.0, and a way to publish 0.1.1 there afterwards.
function published() {
  const repo = wideawakeRepo([{ version: '0.1.0', hash: H('a') }]);
  kitGit(repo, 'tag', 'v0.1.0');
  const release = () => {
    const log = path.join(repo, 'CHANGELOG.md');
    fs.writeFileSync(log, `${fs.readFileSync(log, 'utf8')}\n${entry('0.1.1', 'b')}`);
    kitGit(repo, 'commit', '-q', '-am', '0.1.1');
    kitGit(repo, 'tag', 'v0.1.1');
  };
  return { repo, release };
}

const cloneAs = (repo, name, ...args) => {
  const to = path.join(mkTmp('clone-'), name);
  kitGit(repo, 'clone', '-q', ...args, pathToFileURL(repo).href, to);
  return to;
};
const cloneOf = (repo, ...args) => cloneAs(repo, 'releases', ...args);

test('a clone whose main is behind its tag is told the command that brings it up to date', () => {
  const { repo, release } = published();
  const clone = cloneOf(repo);
  release();
  kitGit(clone, 'fetch', '-q', '--tags');
  refused(clone, '0.1.1', noEntry('0.1.1', clone));
  kitGit(clone, 'pull', '-q', '--ff-only', '--tags');
  assert.equal(entryOn(clone, '0.1.1').entry.hash, H('b'));
});

// The pull command as the line prints it, run as it stands.
for (const [what, name] of [['a space', 'wide awake'], ['a single quote', "tea's-clone"]]) {
  test(`the command for a clone whose path holds ${what} can be pasted`, () => {
    const { repo, release } = published();
    const clone = cloneAs(repo, name);
    release();
    const [line] = entryOn(clone, '0.1.1').problems;
    const command = line.split('; bring the clone up to date: ')[1];
    const r = spawnSync('/bin/sh', ['-c', command], {
      cwd: mkTmp('elsewhere-'), encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', HOME: tmpHome(), TMPDIR: mkTmp('tmp-'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...DEV_TOOLS },
    });
    assert.equal(r.status, 0, `${command}\n${r.stderr}`);
    assert.equal(entryOn(clone, '0.1.1').entry.hash, H('b'));
  });
}

test('a main with no change log has no entry', () => {
  const repo = newRepo('bare-main-', 'main');
  kitGit(repo, 'commit', '-q', '--allow-empty', '-m', 'empty');
  refused(repo, '0.1.0', noEntry('0.1.0', repo));
});

test('a folder with no main says so: a tag alone, an unpacked archive, a folder inside a clone', () => {
  const { repo } = published();
  const tagOnly = cloneOf(repo, '--depth', '1', '--branch', 'v0.1.0');
  refused(tagOnly, '0.1.0', noMain(tagOnly));

  const archive = mkTmp('archive-');
  write(archive, { 'CHANGELOG.md': `# Changelog\n\n${entry('0.1.0', 'a')}` });
  refused(archive, '0.1.0', noMain(archive));

  const inner = path.join(repo, 'inner');
  fs.mkdirSync(inner);
  refused(inner, '0.1.0', noMain(inner));

  const absent = path.join(archive, 'absent');
  refused(absent, '0.1.0', noMain(absent));
});

test('a main that is not one plain branch says so, and names no pull', () => {
  const line = (repo) => `the change log on ${repo}'s main cannot be read: main is not one plain branch: another branch or tag has its name, or it points elsewhere`;
  const pointing = published().repo;
  kitGit(pointing, 'branch', '-m', 'main', 'trunk');
  kitGit(pointing, 'symbolic-ref', 'refs/heads/main', 'refs/heads/trunk');
  refused(pointing, '0.1.0', line(pointing));

  const otherCase = published().repo;
  kitGit(otherCase, 'branch', '-m', 'main', 'trunk');
  kitGit(otherCase, 'branch', '-m', 'trunk', 'Main');
  refused(otherCase, '0.1.0', line(otherCase));
});

test('a change log on main that does not read keeps its own lines', () => {
  const repo = wideawakeRepo([], { raw: '## soon\n' });
  refused(repo, '0.1.0', 'CHANGELOG.md: line 1: the heading is not "## <MAJOR.MINOR.PATCH> (<YYYY-MM-DD>)" with a real date');
});

// ---- fetch from an unpacked archive ----

// fetch.mjs and what it imports, copied into `dir` as an archive would unpack them.
function unpacked(dir) {
  for (const p of ['core/scripts/fetch.mjs', 'core/scripts/lib']) {
    fs.cpSync(path.join(ROOT, p), path.join(dir, p), { recursive: true });
  }
  return path.join(dir, 'core', 'scripts', 'fetch.mjs');
}

const fetchFrom = (script) => spawnSync(process.execPath, [script, '0.1.0'], {
  encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmpHome() },
});

test('fetch from an unpacked archive says why it cannot work', () => {
  const r = fetchFrom(unpacked(mkTmp('archive-')));
  assert.equal(r.stderr, "fetch: this copy is not a git clone, and fetch reads a tag; clone the repository\n");
  assert.equal(r.stdout, '');
  assert.equal(r.status, 2);
});

test('fetch from an archive unpacked inside another repository looks for the tag there', () => {
  const outer = fs.realpathSync(newRepo('outer-', 'main'));
  kitGit(outer, 'commit', '-q', '--allow-empty', '-m', 'empty');
  const r = fetchFrom(unpacked(path.join(outer, 'archive')));
  assert.equal(r.stderr, `no tag v0.1.0 in ${outer}\n`);
  assert.equal(r.status, 1);
});
