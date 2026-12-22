// The protected set and the worktrees rule, end to end in throwaway repositories.
// A piece landing carries every path below; `land pages` carries only the project
// file, the top page, the three named pages, PRDs and briefs, so no protected path reaches it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import {
  mkTmp, sh, write, commit, refuses, succeeds, branch, landYaml, makeRepo, pieceRepo, principalTurn, porcelain, turn, PRINCIPAL_ANSWER,
} from './land-kit.mjs';

const WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const LAND_WORDS = `Land order form\n\n${WORDS}`;
const PROTECTED = /is protected/;
const MERGE_ADD = /^land: refused: merging piece\/order-form into main would add \S+, which is under \.claude\/$/;

// A piece landing is cut on a branch whose own commits the case builds, then Rulings and back on main.
function onBranch(dir, fn) {
  sh(dir, 'checkout', '-q', 'piece/order-form');
  fn();
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', '-f', 'main');
  sh(dir, 'reset', '-q', '--hard');
}
const answeredPiece = (o = {}) => pieceRepo({ turns: [principalTurn(1)], tail: [], ...o });
// The principal's answered turn T1 on main, naming the protected path a landing changes.
const namingTurn = (...paths) => turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: paths });

// A branch commit that adds each entry to the index under exactly the path given, whatever the disk's case rules.
function plumbCommit(dir, entries) {
  const scratch = mkTmp('blob-');
  entries.forEach(([p, text], i) => {
    const f = path.join(scratch, `b${i}`);
    fs.writeFileSync(f, text);
    const oid = sh(dir, 'hash-object', '-w', f).trim();
    sh(dir, 'update-index', '--add', '--cacheinfo', `100644,${oid},${p}`);
  });
  sh(dir, 'commit', '-q', '-m', 'plumbed');
}

const rootClaude = (p) => p.startsWith('.claude/');

// The edit functions get the repository when onBranch runs them; write2 defers to it.
const write2 = (files) => (dir) => write(dir, files);
const run = (edit, dir) => edit(dir);
// a path ending in .json holds JSON, which the hook rule reads; every other path keeps its plain text
// (a .mcp.json file holds a server list, here an empty one, so it runs no command)
const body = (p, text, json) => (!p.endsWith('.json') ? text : p.toLowerCase().endsWith('.mcp.json') ? json.replace('{', '{"mcpServers":{}') : json);

// The change a case makes to path p, as the files on main before it and the branch's edit.
const KINDS = {
  changed: (p) => ({ main: { [p]: body(p, 'one\n', '{}\n') }, edit: write2({ [p]: body(p, 'two\n', '{ }\n') }) }),
  deleted: (p) => ({ main: { [p]: body(p, 'one\n', '{}\n') }, edit: write2({ [p]: null }) }),
  added: (p) => ({ main: {}, edit: write2({ [p]: body(p, 'new\n', '{}\n') }) }),
  'renamed in': (p) => ({ main: { 'src/mv.txt': body(p, 'moved\n', '{}\n') }, edit: write2({ 'src/mv.txt': null, [p]: body(p, 'moved\n', '{}\n') }) }),
  'renamed out': (p) => ({ main: { [p]: body(p, 'moved\n', '{}\n') }, edit: write2({ [p]: null, 'src/out.txt': body(p, 'moved\n', '{}\n') }) }),
  'mode changed': (p) => ({ main: { [p]: body(p, 'one\n', '{}\n') }, edit: (dir) => fs.chmodSync(path.join(dir, p), 0o755) }),
};

const GUARDED = [
  '.claude/settings.json',
  '.claude/hooks/x.sh',
  '.claude/skills/a/SKILL.md',
  '.claude/launch.json',
  'apps/web/.claude/settings.json',
  '.mcp.json',
  'apps/web/.mcp.json',
  'a/.claude',
  'a/.mcp.json/x',
  '.claude/worktreesx/f',
];

function pieceCase(p, kind, o = {}) {
  const k = KINDS[kind](p);
  // main's turn names the path, except where the landing is a merged add of a root .claude/ path
  const merged = (kind.startsWith('added') || kind === 'renamed in') && rootClaude(p);
  const dir = answeredPiece({ extra: k.main, ...(merged ? {} : { turns: [namingTurn(p)] }), ...o });
  onBranch(dir, () => {
    run(k.edit, dir);
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', `${kind} ${p}`);
  });
  return dir;
}

for (const p of GUARDED) {
  for (const kind of Object.keys(KINDS)) {
    const merged = kind.startsWith('added') || kind === 'renamed in';
    test(`piece landing: ${kind} ${p} is refused without words and lands with them${merged && rootClaude(p) ? ' (a root .claude path is added: the merge line)' : ''}`, () => {
      if (merged && rootClaude(p)) {
        // an added root .claude/ path keeps 0.1's merge line, with words or without
        refuses(pieceCase(p, kind), ['piece', 'order-form'], {}, MERGE_ADD);
        refuses(pieceCase(p, kind), ['piece', 'order-form', '-m', LAND_WORDS], {}, MERGE_ADD);
        return;
      }
      const refused = refuses(pieceCase(p, kind), ['piece', 'order-form'], {}, PROTECTED);
      assert.match(refused.stderr, /Principal-words/);
      const dir = pieceCase(p, kind);
      succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
      assert.equal(porcelain(dir), '');
    });
  }
}

test('piece landing: the .Claude spelling of apps/web/.claude/settings.json and Apps/Web/.MCP.json are refused alike', () => {
  for (const p of ['apps/web/.Claude/settings.json', 'Apps/Web/.MCP.json']) {
    const dir = answeredPiece({ turns: [namingTurn(p)] });
    onBranch(dir, () => plumbCommit(dir, [[p, body(p, 'x\n', '{}\n')]]));
    refuses(dir, ['piece', 'order-form'], {}, PROTECTED);
    const covered = answeredPiece({ turns: [namingTurn(p)] });
    onBranch(covered, () => plumbCommit(covered, [[p, body(p, 'x\n', '{}\n')]]));
    succeeds(covered, ['piece', 'order-form', '-m', LAND_WORDS]);
  }
});

// ---- the worktrees rule ----

test('piece landing: a branch adding .claude/worktrees/x/file is refused by the merge line', () => {
  for (const args of [['piece', 'order-form'], ['piece', 'order-form', '-m', LAND_WORDS]]) {
    const dir = answeredPiece();
    onBranch(dir, () => commit(dir, { '.claude/worktrees/x/file': 'new\n' }, 'add a worktree file'));
    refuses(dir, args, {}, /^land: refused: merging piece\/order-form into main would add \.claude\/worktrees\/x\/file, which is under \.claude\/$/);
  }
});

test('piece landing: changing a tracked .claude/worktrees/x/file on main is refused with the worktrees line, with and without words', () => {
  const line = /^land: refused: \.claude\/worktrees\/x\/file is under \.claude\/worktrees\/, which no landing may track$/;
  for (const args of [['piece', 'order-form'], ['piece', 'order-form', '-m', LAND_WORDS]]) {
    const dir = answeredPiece({ extra: { '.claude/worktrees/x/file': 'one\n' } });
    onBranch(dir, () => commit(dir, { '.claude/worktrees/x/file': 'two\n' }, 'change it'));
    refuses(dir, args, {}, line);
  }
});

test('land pages cannot carry a .claude/worktrees path: it is not a page', () => {
  const dir = makeRepo({ extra: { '.claude/worktrees/x/file': 'one\n' } });
  write(dir, { '.claude/worktrees/x/file': 'two\n' });
  refuses(dir, ['pages', 'Edit'], {}, /is not a page that land pages may change/);
});

// ---- git_hooks ----

const HOOKS_YAML = { extra: "git_hooks: ['.githooks/']\n" };

test('git_hooks on main: a change under .githooks/ is refused without words and lands with them', () => {
  const make = () => {
    const dir = answeredPiece({ extra: { '.githooks/pre-commit': 'one\n' }, repo: { yaml: HOOKS_YAML }, turns: [namingTurn('.githooks/pre-commit')] });
    onBranch(dir, () => commit(dir, { '.githooks/pre-commit': 'two\n' }, 'edit the hook'));
    return dir;
  };
  refuses(make(), ['piece', 'order-form'], {}, PROTECTED);
  const dir = make();
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.equal(porcelain(dir), '');
});

test('git_hooks on main: a branch that adds .githooks/ is refused without words', () => {
  const dir = answeredPiece({ repo: { yaml: HOOKS_YAML } });
  onBranch(dir, () => commit(dir, { '.githooks/pre-commit': 'new\n' }, 'add the hook'));
  refuses(dir, ['piece', 'order-form'], {}, PROTECTED);
});

// ---- protected_patterns ----

const PATTERN_YAML = { extra: "protected_patterns: ['**/names.test.*']\n" };

test('protected_patterns on main: a change to a matching path is refused without words and lands with them', () => {
  const make = () => {
    const dir = answeredPiece({ extra: { 'src/names.test.ts': 'one\n' }, repo: { yaml: PATTERN_YAML }, turns: [namingTurn('src/names.test.ts')] });
    onBranch(dir, () => commit(dir, { 'src/names.test.ts': 'two\n' }, 'edit the test'));
    return dir;
  };
  refuses(make(), ['piece', 'order-form'], {}, /src\/names\.test\.ts is protected/);
  const dir = make();
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.equal(porcelain(dir), '');
});

test('protected_patterns on main: a path the pattern does not match lands with no words', () => {
  const dir = pieceRepo({ extra: { 'src/names.testx': 'one\n' }, files: { 'src/names.testx': 'two\n' }, repo: { yaml: PATTERN_YAML } });
  succeeds(dir, ['piece', 'order-form']);
});

// ---- land outside ----

const OUTSIDE_PROJECT = { extra: "outside:\n  - poc/\ngit_hooks: ['.githooks/']\nprotected_patterns: ['poc/*.gen.js']\n" };
const outsidePage = () => placeRuleBlock('intro\n', readProject(landYaml(OUTSIDE_PROJECT)).value).value;

for (const [p, why] of [
  ['poc/.mcp.json', 'a .mcp.json under an outside folder'],
  ['poc/a.gen.js', 'a protected_patterns match under an outside folder'],
  ['.githooks/pre-commit', 'a git_hooks path'],
]) {
  test(`land outside refuses ${why}: ${p}`, () => {
    const dir = makeRepo({ yaml: OUTSIDE_PROJECT, extra: { 'CLAUDE.md': outsidePage() } });
    branch(dir, 'outside/tweak', [{ files: { [p]: body(p, 'x\n', '{}\n') }, msg: 'outside work' }]);
    // the protected rule speaks first on a main that lists the path (ruleOutside's own line is pinned in protected-02)
    const escaped = p.replace(/[.]/g, '\\.').replace(/\//g, '\\/');
    refuses(dir, ['outside', 'tweak'], {}, new RegExp(`^land: refused: ${escaped} is protected and the commit message carries no Principal-words trailer that covers it$`));
  });
}

// ---- 0.1 ----

test('a project file with no new key lands a change under apps/ with no words', () => {
  const dir = pieceRepo({ extra: { 'apps/web/x.txt': 'one\n' }, files: { 'apps/web/x.txt': 'two\n' } });
  succeeds(dir, ['piece', 'order-form']);
  assert.equal(porcelain(dir), '');
});
