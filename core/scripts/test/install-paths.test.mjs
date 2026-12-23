// The rows of install.test.mjs about where it writes and what it finds there: guarded folders, links,
// ignored files, the records, a status file on main, the file the principal was read, and a version with no
// VERSION. A file of its own, so that the long rows run side by side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readProject } from '../lib/project.mjs';
import { mkTmp, write } from './land-kit.mjs';
import { kitGit } from './install-kit.mjs';
import {
  BRANCH, BASE, WORDS, STATUS_FILES, tipOf, show, porcelain, scenario, commitOn, editYaml, install, assertRefused,
} from './install-land-kit.mjs';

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
