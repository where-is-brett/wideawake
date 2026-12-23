// The naming rule: a protected path lands only when a turn already on
// main, covered by this landing's words, names it in its Protected: field. Unit rows on trees, then
// end-to-end rows through the landing's test entry in throwaway repositories.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fsTree, refTree, overlay, changedPaths } from '../lib/tree.mjs';
import { readHookTree } from '../lib/hook-tree.mjs';
import { canonical } from '../lib/hook-decls.mjs';
import { readProject, loadProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { ruleProtected, ruleWords } from '../lib/gate.mjs';
import * as words from '../lib/words.mjs';
import * as protectedLib from '../lib/protected.mjs';
import { RULE_BLOCK } from './words-fixture.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import {
  mkTmp, sh, write, refuses, succeeds, branch, landYaml, makeRepo, pieceRepo, designRepo, prdBranchRepo,
  turn, brief, row, porcelain, PRINCIPAL_ANSWER, BRIEF, PRD,
} from './land-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

// Every character outside plain ASCII is built from its code point, never typed.
const cp = (n) => String.fromCodePoint(n);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

const WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const WORDS_T2 = 'Principal-words: order-form#T2: "go on" (2026-11-22)';
const T2_ANSWER = 'Marlo, "go on", 2026-11-22';
const LAND_WORDS = `Land order form\n\n${WORDS}`;
const TRAILER_VALUE = 'order-form#T1: "ship it" (2026-11-22)';
const TRAILERS = [{ key: 'Principal-words', value: TRAILER_VALUE }];

// 0.1's line, and the lines for an unnamed path, an unchanged named path and a merge that adds under .claude/.
const FIRST = (p) => new RegExp(`^land: refused: ${esc(p)} is protected and the commit message carries no Principal-words trailer that covers it$`);
const NOT_NAMED = (p, more = '') => new RegExp(`^land: refused: ${esc(p)}${more ? ` and ${more} more` : ''} is protected and no turn on main covered by this landing's Principal-words trailers names it$`);
const UNMATCHED = (turnId, entry) => new RegExp(`^land: refused: the turn ${esc(turnId)} names ${esc(entry)} and the landing does not change it$`);
const MERGE_ADD = (p) => new RegExp(`^land: refused: merging piece/order-form into main would add ${esc(p)}, which is under \\.claude/$`);
const ANY_PROTECTED = /is protected and/;

// ---- piece landings ----

// A piece landing is cut on a branch whose own commits the case builds, then Rulings and back on main.
function onBranch(dir, fn) {
  sh(dir, 'checkout', '-q', 'piece/order-form');
  fn();
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', '-f', 'main');
  sh(dir, 'reset', '-q', '--hard');
}
const naming = (field, answer = PRINCIPAL_ANSWER) => turn(1, { needs: 'Marlo', answer, protectedPaths: field });
const json = (p, text, j) => (!p.endsWith('.json') ? text : p.toLowerCase().endsWith('.mcp.json') ? j.replace('{', '{"mcpServers":{}') : j);

// main holds o.main; the branch writes o.files, then o.after(dir) may do more (a mode change, say).
function rig({ field, main = {}, files = {}, after, yaml, turns }) {
  const dir = pieceRepo({ turns: turns ?? [naming(field)], tail: [], extra: main, repo: yaml ? { yaml } : undefined });
  onBranch(dir, () => {
    write(dir, files);
    after?.(dir);
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'change');
  });
  return dir;
}
const lands = (dir, msg = LAND_WORDS, env) => {
  succeeds(dir, ['piece', 'order-form', '-m', msg], env);
  assert.equal(porcelain(dir), '');
};
const refusesPiece = (dir, pattern, msg = LAND_WORDS, env = {}) => refuses(dir, ['piece', 'order-form', '-m', msg], env, pattern);

const HOOK = '.claude/hooks/x.sh';
const HOOKS_YAML = { extra: "git_hooks: ['.githooks/']\n" };

test('a turn on main naming the right paths lands (a hook script added, scripts/land changed)', () => {
  const make = () => rig({ field: [HOOK, 'scripts/land'], main: { 'scripts/land': 'one\n' }, files: { [HOOK]: 'new\n', 'scripts/land': 'two\n' } });
  lands(make());
});

test('one trailer naming a, landing a and b, is refused naming b', () => {
  const dir = rig({ field: [HOOK], main: { 'scripts/land': 'one\n' }, files: { [HOOK]: 'new\n', 'scripts/land': 'two\n' } });
  refusesPiece(dir, NOT_NAMED('scripts/land'));
});

test('call 5: the second line names the first of several unnamed paths and counts the rest', () => {
  const main = { 'scripts/land': 'one\n', '.claude/hooks/y.sh': 'one\n' };
  const dir = rig({ field: [HOOK], main, files: { [HOOK]: 'new\n', '.claude/hooks/y.sh': 'two\n', 'scripts/land': 'two\n' } });
  refusesPiece(dir, NOT_NAMED('.claude/hooks/y.sh', '1'));
});

test("no trailer keeps 0.1's line", () => {
  const dir = rig({ field: [HOOK, 'scripts/land'], main: { 'scripts/land': 'one\n' }, files: { 'scripts/land': 'two\n' } });
  refuses(dir, ['piece', 'order-form'], {}, FIRST('scripts/land'));
});

test('a turn naming a path not changed is refused (call 3)', () => {
  const dir = rig({ field: [HOOK, 'src/zz/'], files: { [HOOK]: 'new\n' } });
  refusesPiece(dir, UNMATCHED('order-form#T1', 'src/zz/'));
});

test('a covering turn naming a path while the landing changes no protected path is refused (call 3)', () => {
  const dir = rig({ field: ['scripts/land'], main: { 'scripts/land': 'one\n' }, files: { 'src/c.txt': 'c\n' } });
  refusesPiece(dir, UNMATCHED('order-form#T1', 'scripts/land'));
});

test('an entry naming only an unprotected changed path is refused (call 3)', () => {
  const dir = rig({ field: [HOOK, 'src/b.txt'], files: { [HOOK]: 'new\n' } });
  refusesPiece(dir, UNMATCHED('order-form#T1', 'src/b.txt'));
});

test('a folder entry .claude/hooks/ covers two changed files under it', () => {
  const dir = rig({ field: ['.claude/hooks/'], files: { '.claude/hooks/a.sh': 'new\n', '.claude/hooks/b.sh': 'new\n' } });
  lands(dir);
});

test('.claude/ does not cover .claude/settings.json, whatever else it covers (b-iii: the second line speaks)', () => {
  const main = { '.claude/settings.json': '{}\n' };
  const only = rig({ field: ['.claude/'], main, files: { '.claude/settings.json': '{ }\n' } });
  refusesPiece(only, NOT_NAMED('.claude/settings.json'));
  const both = rig({ field: ['.claude/'], main, files: { '.claude/settings.json': '{ }\n', [HOOK]: 'new\n' } });
  refusesPiece(both, NOT_NAMED('.claude/settings.json'));
  lands(rig({ field: ['.claude/settings.json'], main, files: { '.claude/settings.json': '{ }\n' } }));
  lands(rig({ field: ['.claude/', '.claude/settings.json'], main, files: { '.claude/settings.json': '{ }\n', [HOOK]: 'new\n' } }));
});

// One row per file-by-file kind with a folder entry above it.
const BY_FILE = [
  ['scripts/land', 'scripts/', {}],
  ['apps/web/.mcp.json', 'apps/web/', {}],
  ['.mcp.json', '', {}],
  ['.claude/launch.json', '.claude/', {}],
  ['apps/web/.claude/settings.local.json', 'apps/web/.claude/', {}],
  ['.claude/skills/a/SKILL.md', '.claude/skills/', {}],
  ['.claude/agents/a.md', '.claude/agents/', {}],
  ['.claude/commands/c.md', '.claude/commands/', {}],
  ['.githooks/pre-commit', '.githooks/', HOOKS_YAML],
];
for (const [p, folder, yaml] of BY_FILE) {
  test(`file by file: a folder entry ${folder || '(none, the file itself)'} does not cover ${p}; the file named lands`, () => {
    const main = { [p]: json(p, 'one\n', '{}\n') };
    const files = { [p]: json(p, 'two\n', '{ }\n') };
    if (folder !== '') refusesPiece(rig({ field: [folder], main, files, yaml }), NOT_NAMED(p));
    lands(rig({ field: [p], main, files, yaml }));
  });
}

test('a rename lists both sides: one side named is refused naming the other, both lands', () => {
  const main = { '.claude/hooks/old.sh': 'moved\n' };
  const files = { '.claude/hooks/old.sh': null, '.claude/hooks/new.sh': 'moved\n' };
  refusesPiece(rig({ field: ['.claude/hooks/new.sh'], main, files }), NOT_NAMED('.claude/hooks/old.sh'));
  // the added side is caught by the early check, which speaks before the rule does
  refusesPiece(rig({ field: ['.claude/hooks/old.sh'], main, files }), MERGE_ADD('.claude/hooks/new.sh'));
  lands(rig({ field: ['.claude/hooks/old.sh', '.claude/hooks/new.sh'], main, files }));
});

test('a mode-only change needs naming', () => {
  const main = { [HOOK]: 'one\n' };
  const after = (dir) => fs.chmodSync(path.join(dir, HOOK), 0o755);
  refusesPiece(rig({ field: ['scripts/land'], main: { ...main, 'scripts/land': 'one\n' }, files: { 'scripts/land': 'two\n' }, after }), NOT_NAMED(HOOK));
  lands(rig({ field: [HOOK], main, after }));
});

test('(b-i) deleting a protected path needs it named; a folder entry covers deleted paths under it', () => {
  const main = { [HOOK]: 'one\n', '.claude/hooks/y.sh': 'one\n', 'scripts/land': 'one\n' };
  const files = { [HOOK]: null, 'scripts/land': 'two\n' };
  refusesPiece(rig({ field: ['scripts/land'], main, files }), NOT_NAMED(HOOK));
  lands(rig({ field: ['scripts/land', HOOK], main, files }));
  const both = { [HOOK]: null, '.claude/hooks/y.sh': null };
  refusesPiece(rig({ field: ['scripts/land'], main: { ...main }, files: { ...both, 'scripts/land': 'two\n' } }), NOT_NAMED(HOOK, '1'));
  lands(rig({ field: ['.claude/hooks/'], main, files: both }));
});

test('an attributes change reaching a protected path needs that path named (piece 4: * text eol=crlf)', () => {
  const home = () => ({ HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });
  // naming only scripts/land (changed here) leaves every other protected path the attribute reaches unnamed
  const refused = rig({ field: ['scripts/land'], main: { 'scripts/land': 'one\n' }, files: { '.gitattributes': '* text eol=crlf\n', 'scripts/land': 'two\n' } });
  // the tracked protected paths the attribute reaches are read from the rig
  const gitattrs = { '.gitattributes': '* text eol=crlf\n' };
  const probe = rig({ field: ['wideawake.yaml'], main: { 'scripts/land': 'one\n' }, files: gitattrs });
  const reached = sh(probe, 'ls-files').split('\n').filter(Boolean).filter(protectedLib.protectedMatcher(readProject(landYaml()).value));
  assert.ok(reached.length > 0, 'the rig tracks protected paths');
  const unnamed = reached.filter((p) => p !== 'scripts/land').sort(protectedLib.byCode);
  assert.ok(unnamed.length > 0, 'the attribute reaches more than the named path');
  refusesPiece(refused, NOT_NAMED(unnamed[0], unnamed.length > 1 ? String(unnamed.length - 1) : ''), LAND_WORDS, home());
  // naming exactly the tracked protected paths the attribute reaches lands
  lands(rig({ field: reached, main: { 'scripts/land': 'one\n' }, files: gitattrs }), LAND_WORDS, home());
});

test('two turns, one entry unmatched, refuses even when the other names the path', () => {
  const turns = [naming([HOOK]), turn(2, { needs: 'Marlo', answer: T2_ANSWER, protectedPaths: [HOOK, 'src/zz/'] })];
  const dir = rig({ field: null, turns, files: { [HOOK]: 'new\n' } });
  refusesPiece(dir, UNMATCHED('order-form#T2', 'src/zz/'), `Land order form\n\n${WORDS}\n${WORDS_T2}`);
  const ok = [naming([HOOK]), turn(2, { needs: 'Marlo', answer: T2_ANSWER, protectedPaths: ['.claude/hooks/'] })];
  lands(rig({ field: null, turns: ok, files: { [HOOK]: 'new\n' } }), `Land order form\n\n${WORDS}\n${WORDS_T2}`);
});

test('spellings: an entry in another case or NFKC form names the path; a trailing slash on a file names nothing', () => {
  lands(rig({ field: ['.Claude/Hooks/X.sh'], files: { [HOOK]: 'new\n' } }));
  lands(rig({ field: [`.claude/hooks/${cp(0xff58)}.sh`], files: { [HOOK]: 'new\n' } }));
  const main = { 'scripts/land': 'one\n' };
  refusesPiece(rig({ field: ['scripts/land/'], main, files: { 'scripts/land': 'two\n' } }), NOT_NAMED('scripts/land'));
});

test('merge early check: no naming turn keeps 0.1 merge line, the checkout untouched; a naming turn on main lands', () => {
  const p = '.claude/skills/a/SKILL.md';
  // no turn names it (the turn names another path): 0.1's merge line, before the checkout is touched
  refusesPiece(rig({ field: ['scripts/land'], main: { 'scripts/land': 'one\n' }, files: { [p]: 'new\n', 'scripts/land': 'two\n' } }), MERGE_ADD(p));
  // a folder entry does not name a definition file, so the early check refuses it too
  refusesPiece(rig({ field: ['.claude/skills/'], files: { [p]: 'new\n' } }), MERGE_ADD(p));
  lands(rig({ field: [p], files: { [p]: 'new\n' } }));
});

test('merge early check: a turn on main naming the path is not enough when the trailer does not carry his answered words', () => {
  const p = '.claude/skills/a/SKILL.md';
  // the trailer quotes words the principal did not give: the turn names the path, but the trailer covers nothing
  const dir = rig({ field: [p], files: { [p]: 'new\n' } });
  refusesPiece(dir, MERGE_ADD(p), 'Land order form\n\nPrincipal-words: order-form#T1: "something else" (2026-11-22)');
});

test('merge early check: the trailer that covers the landing must be the one whose turn names the path', () => {
  const p = '.claude/skills/a/SKILL.md';
  // trailer A covers this landing with a turn that names nothing; trailer B quotes a turn that names the path
  // but with other words, so it covers nothing
  const turns = [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER }), turn(2, { needs: 'Marlo', answer: T2_ANSWER, protectedPaths: [p] })];
  const dir = rig({ field: null, turns, files: { [p]: 'new\n' } });
  refusesPiece(dir, MERGE_ADD(p), `Land order form\n\n${WORDS}\nPrincipal-words: order-form#T2: "other words" (2026-11-22)`);
});

test('a trailer for a turn that is not in the landing covers nothing: 0.1 line', () => {
  const dir = rig({ field: [HOOK], main: { [HOOK]: 'one\n' }, files: { [HOOK]: 'two\n' } });
  refusesPiece(dir, FIRST(HOOK), 'Land order form\n\nPrincipal-words: other-brief#T1: "ship it" (2026-11-22)');
});

// ---- pages ----

const LEAD = 'docs/product/lead.md';
const PY = { protectedList: ['scripts/', 'CLAUDE.md', LEAD] };
const open = (field) => turn(1, { needs: 'Marlo', answer: '', protectedPaths: field });
const done = (field, answer = PRINCIPAL_ANSWER) => turn(1, { needs: 'Marlo', answer, protectedPaths: field });
// main: the brief open with T1 unanswered; the working tree answers it, closes the brief and adds the page.
function pagesRig({ mainTurns, landedTurns, mainField, landedField, yaml = PY, mainFiles = {}, files = {}, state = 'closed', rows }) {
  const dir = makeRepo({ yaml, turns: mainTurns ?? [open(mainField)], extra: mainFiles, rows });
  write(dir, { [BRIEF]: brief({ turns: landedTurns ?? [done(landedField ?? mainField)], state }), [LEAD]: '# Lead\n', ...files });
  return dir;
}
const pagesArgs = (words = WORDS) => ['pages', '-m', `Land pages\n\n${words}`];

test('pages: a turn on main naming the page lands (the rig works)', () => {
  const dir = pagesRig({ mainField: [LEAD] });
  succeeds(dir, pagesArgs());
  assert.equal(porcelain(dir), '');
});

test('pages: a turn whose Protected: was edited in the landing does not cover', () => {
  const dir = pagesRig({ mainField: [LEAD], landedField: [LEAD, 'src/zz/'] });
  refuses(dir, pagesArgs(), {}, NOT_NAMED(LEAD));
});

test('pages: a turn added in the landing does not cover', () => {
  const plain = turn(1);
  const added = turn(2, { needs: 'Marlo', answer: T2_ANSWER, protectedPaths: [LEAD] });
  const dir = pagesRig({ mainTurns: [plain], landedTurns: [plain, added] });
  refuses(dir, pagesArgs(WORDS_T2), {}, NOT_NAMED(LEAD));
});

test('pages: an entry naming a path the landing does not change is refused (call 3)', () => {
  const dir = pagesRig({ mainField: [LEAD, 'src/zz/'] });
  refuses(dir, pagesArgs(), {}, UNMATCHED('order-form#T1', 'src/zz/'));
});

test('pages: a turn on main whose brief the landing does not close covers nothing (b-iv)', () => {
  const dir = pagesRig({ mainField: [LEAD], state: 'open' });
  refuses(dir, pagesArgs(), {}, FIRST(LEAD));
});

test('(b-ii) a path protected only by the landed project file must be named (protected_patterns:)', () => {
  const landed = landYaml({ ...PY, protectedList: ['scripts/', 'CLAUDE.md'], extra: "protected_patterns: ['docs/product/lead.*']\n" });
  const make = (field) => pagesRig({ mainField: field, yaml: { protectedList: ['scripts/', 'CLAUDE.md'] }, files: { 'wideawake.yaml': landed } });
  refuses(make(['wideawake.yaml']), pagesArgs(), {}, NOT_NAMED(LEAD));
  succeeds(make(['wideawake.yaml', LEAD]), pagesArgs());
});

test("(b-ii) a path protected only by main's project file must be named (the landing drops the line)", () => {
  const mainYaml = { protectedList: ['scripts/', 'CLAUDE.md'], extra: "protected_patterns: ['docs/product/lead.*']\n" };
  const dropped = landYaml({ protectedList: ['scripts/', 'CLAUDE.md'] });
  const make = (field) => pagesRig({ mainField: field, yaml: mainYaml, files: { 'wideawake.yaml': dropped } });
  refuses(make(['wideawake.yaml']), pagesArgs(), {}, NOT_NAMED(LEAD));
  succeeds(make(['wideawake.yaml', LEAD]), pagesArgs());
});

// ---- the union of both project files, on trees (git_hooks: and hook_scripts: reach no page) ----

const TREE_BRIEF = (turns, state) => brief({ turns, state });
function unitTrees({ mainYaml = {}, landedYaml = {}, mainFiles = {}, landedFiles = {}, field, landedField, turns }) {
  const dir = makeRepo({ yaml: mainYaml, turns: turns ?? [naming(field)], extra: mainFiles });
  const before = fsTree(dir);
  const after = overlay(before, new Map(Object.entries({
    [BRIEF]: TREE_BRIEF([naming(landedField ?? field)], 'closed'),
    'wideawake.yaml': landYaml(landedYaml),
    ...landedFiles,
  })));
  return { before, after };
}
const gate = ({ before, after }) => ruleProtected({ changed: changedPaths(before, after), modeChanged: [], trailers: TRAILERS, before, after, ruleBlock: RULE_BLOCK, derived: [] });

for (const [label, line, folderOrFile] of [
  ['git_hooks', "git_hooks: ['tools/hooks/']\n", 'tools/hooks/pre-commit'],
  ['hook_scripts', "hook_scripts: ['tools/h.sh']\n", 'tools/h.sh'],
  ['protected_patterns', "protected_patterns: ['tools/**/*.gen']\n", 'tools/a.gen'],
]) {
  test(`(b-ii) a path protected only by the landed project file must be named (${label}:)`, () => {
    const yaml = { extra: line };
    const refused = gate(unitTrees({ landedYaml: yaml, field: ['wideawake.yaml'], landedFiles: { [folderOrFile]: 'new\n' } }));
    assert.match(refused, new RegExp(`^refused: ${esc(folderOrFile)} is protected and no turn on main covered by this landing's Principal-words trailers names it$`));
    assert.equal(gate(unitTrees({ landedYaml: yaml, field: ['wideawake.yaml', folderOrFile], landedFiles: { [folderOrFile]: 'new\n' } })), null);
  });
  test(`(b-ii) a path protected only by main's project file must be named (${label}: dropped)`, () => {
    const yaml = { extra: line };
    const refused = gate(unitTrees({ mainYaml: yaml, field: ['wideawake.yaml'], mainFiles: { [folderOrFile]: 'one\n' }, landedFiles: { [folderOrFile]: 'two\n' } }));
    assert.match(refused, new RegExp(`^refused: ${esc(folderOrFile)} is protected and no turn on main covered by this landing's Principal-words trailers names it$`));
    assert.equal(gate(unitTrees({ mainYaml: yaml, field: ['wideawake.yaml', folderOrFile], mainFiles: { [folderOrFile]: 'one\n' }, landedFiles: { [folderOrFile]: 'two\n' } })), null);
  });
}

test('(b-iii) a folder entry over file-by-file paths only is refused with the second line, on trees', () => {
  const t = unitTrees({ mainFiles: { '.claude/settings.json': '{}\n' }, landedFiles: { '.claude/settings.json': '{ }\n' }, field: ['.claude/'] });
  assert.match(gate(t), /^refused: \.claude\/settings\.json is protected and no turn on main covered by this landing's Principal-words trailers names it$/);
});

const MARKET_HOOKS = 'market/plugins/p/hooks/hooks.json';
const derivedGate = (field) => {
  const { before, after } = unitTrees({ field, mainFiles: { [MARKET_HOOKS]: '{}\n' }, landedFiles: { [MARKET_HOOKS]: '{ }\n' } });
  return ruleProtected({ changed: changedPaths(before, after), modeChanged: [], derived: ['market/'], trailers: TRAILERS, before, after, ruleBlock: RULE_BLOCK });
};

test('(b-iv) a folder entry does not cover a hooks.json under a derived folder; the file named lands', () => {
  assert.equal(
    derivedGate(['market/']),
    `refused: ${MARKET_HOOKS} is protected and no turn on main covered by this landing's Principal-words trailers names it`,
  );
  assert.equal(derivedGate([MARKET_HOOKS]), null);
});

// ---- more kinds are named file by file ----

// A unit row on trees: `file` is a blob on both sides and changes; `derived` and `market` are passed
// as readHookTree returns them.
// `side` 'after' makes the file only added, 'before' only deleted.
function wave2Gate({ field, file, derived = [], market = [], side = 'both' }) {
  const mainFiles = side === 'after' ? {} : { [file]: 'one\n' };
  const landedFiles = side === 'before' ? { [file]: null } : { [file]: 'two\n' };
  const { before, after } = unitTrees({ field, mainFiles, landedFiles });
  return ruleProtected({ changed: changedPaths(before, after), modeChanged: [], derived, market, trailers: TRAILERS, before, after, ruleBlock: RULE_BLOCK });
}
const SECOND = (p) => `refused: ${p} is protected and no turn on main covered by this landing's Principal-words trailers names it`;

test('(a) a derived path that is a file on both sides is by file: a folder entry above it is refused; naming it lands', () => {
  const file = 'tools/guard.sh';
  assert.equal(wave2Gate({ field: ['tools/'], file, derived: [file] }), SECOND(file));
  assert.equal(wave2Gate({ field: [file], file, derived: [file] }), null);
});

test('(a) a derived folder is not by file: a folder entry covers a file under it that is not itself derived', () => {
  const file = 'vendor/x.js';
  assert.equal(wave2Gate({ field: ['vendor/'], file, derived: ['vendor'] }), null);
});

test('(b) a file under a market folder is by file: a folder entry is refused; naming the file lands', () => {
  const file = 'plugins/acme/.claude-plugin/plugin.json';
  assert.equal(wave2Gate({ field: ['plugins/acme/'], file, derived: ['plugins/acme'], market: ['plugins/acme'] }), SECOND(file));
  assert.equal(wave2Gate({ field: [file], file, derived: ['plugins/acme'], market: ['plugins/acme'] }), null);
});

test('(a) a derived file present only on after (added) or only on before (deleted) is by file', () => {
  const file = 'tools/guard.sh';
  for (const side of ['after', 'before']) {
    assert.equal(wave2Gate({ field: ['tools/'], file, derived: [file], side }), SECOND(file), side);
    assert.equal(wave2Gate({ field: [file], file, derived: [file], side }), null, side);
  }
});

test('(b) the segment boundary: market plug does not make plugins/x.json by file', () => {
  const file = 'plugins/x.json';
  assert.equal(wave2Gate({ field: ['plugins/'], file, derived: ['plug', 'plugins'], market: ['plug'] }), null);
});

test('(b) a root market makes every path by file', () => {
  const file = 'plugins/acme/.claude-plugin/plugin.json';
  // a root market protects the whole tree, so the brief the landing closes is named too
  assert.equal(wave2Gate({ field: ['plugins/', BRIEF], file, derived: [''], market: [''] }), SECOND(file));
  assert.equal(wave2Gate({ field: [file, BRIEF], file, derived: [''], market: [''] }), null);
});

test('(c) a .claude/workflows/*.js file is by file: .claude/ is refused; naming the file lands', () => {
  const file = '.claude/workflows/x.js';
  assert.equal(wave2Gate({ field: ['.claude/'], file }), SECOND(file));
  assert.equal(wave2Gate({ field: [file], file }), null);
});

test('readHookTree: a settings-named marketplace leaves derived as it was and holds the folder in market', () => {
  const set = '.claude/settings.json';
  const mkt = { m: { source: { source: 'directory', path: './plug' } } };
  const cover = `hook_scripts_cover:\n  - file: ${set}\n    command: ${JSON.stringify(canonical(mkt))}\n`;
  const dir = makeRepo({
    yaml: { extra: cover },
    turns: [naming(['plug/'])],
    extra: { [set]: JSON.stringify({ extraKnownMarketplaces: mkt }), 'plug/x.json': '{}\n' },
  });
  const tree = refTree(dir, 'HEAD');
  const r = readHookTree({ root: dir, ruleBlock: RULE_BLOCK }, { beforeId: 'HEAD', afterId: 'HEAD', before: tree, after: tree });
  assert.equal(r.refusal, null);
  // the marketplace's folder is in derived as well as in market
  assert.deepEqual(r.derived, ['plug']);
  assert.deepEqual(r.market, ['plug']);
});

// ---- a turn made or changed in this landing, or with no Protected: field, names nothing ----

test('pages: a brief added in the landing, whose turn names the protected path and whose trailer covers, is refused', () => {
  const second = brief({ name: 'second-piece', turns: [done([LEAD])], state: 'closed' });
  const dir = pagesRig({
    mainTurns: [turn(1)],
    landedTurns: [turn(1)],
    state: 'open',
    rows: [row('order-form'), row('second-piece')],
    files: { 'docs/product/briefs/second-piece.md': second },
  });
  refuses(dir, pagesArgs('Principal-words: second-piece#T1: "ship it" (2026-11-22)'), {}, NOT_NAMED(LEAD));
});

test('pages: a turn on main with Needs: lead whose Needs the landing changes to him, naming and answering it there, is refused', () => {
  const dir = pagesRig({
    mainTurns: [turn(1, { needs: 'lead', answer: 'lead, 2026-11-22', protectedPaths: [LEAD] })],
    landedTurns: [done([LEAD])],
  });
  refuses(dir, pagesArgs(), {}, NOT_NAMED(LEAD));
});

test('ruleWords: a second covering trailer whose turn has no Protected: field is refused as covering no change', () => {
  const two = turn(2, { needs: 'Marlo', answer: T2_ANSWER });
  const dir = makeRepo({ turns: [naming([HOOK]), two] });
  const before = fsTree(dir);
  const after = overlay(before, new Map([[BRIEF, TREE_BRIEF([naming([HOOK]), two], 'closed')], [HOOK, 'new\n']]));
  const t2 = { key: 'Principal-words', value: 'order-form#T2: "go on" (2026-11-22)' };
  const args = { changed: [HOOK], modeChanged: [], before, after, ruleBlock: RULE_BLOCK, derived: [] };
  assert.deepEqual(words.protectedCovered(before, after, [...TRAILERS, t2]), [TRAILER_VALUE, t2.value]);
  assert.equal(ruleWords({ ...args, trailers: TRAILERS }), null);
  assert.equal(
    ruleWords({ ...args, trailers: [...TRAILERS, t2] }),
    'refused: the Principal-words trailer order-form#T2: "go on" (2026-11-22) covers no change',
  );
});

// ---- namingCover, on trees ----

const COVER = (t, changedProtected, trailers = TRAILERS) => words.namingCover(t.before, t.after, trailers, { project: loadProject(t.before).value, changedProtected });

test('namingCover: a turn on main covering the landing names the path', () => {
  const t = unitTrees({ field: [HOOK, 'scripts/'] });
  const r = COVER(t, [HOOK]);
  assert.deepEqual([...r.named], [[HOOK, ['order-form#T1']]]);
  assert.deepEqual(r.unnamed, []);
  assert.deepEqual(r.unmatched, [{ turn: 'order-form#T1', entry: 'scripts/' }]);
  assert.deepEqual(r.used, [TRAILER_VALUE]);
});

test('namingCover: a turn whose Protected: was edited in the landing names nothing; unnamed holds the path', () => {
  const t = unitTrees({ field: [HOOK], landedField: [HOOK, 'scripts/land'] });
  const r = COVER(t, [HOOK]);
  assert.deepEqual([...r.named], []);
  assert.deepEqual(r.unnamed, [HOOK]);
  assert.deepEqual(r.used, []);
});

test('namingCover: a turn added in the landing names nothing', () => {
  const dir = makeRepo({ turns: [turn(1)] });
  const before = fsTree(dir);
  const after = overlay(before, new Map([[BRIEF, TREE_BRIEF([turn(1), turn(2, { needs: 'Marlo', answer: T2_ANSWER, protectedPaths: [HOOK] })], 'closed')]]));
  const r = words.namingCover(before, after, [{ key: 'Principal-words', value: 'order-form#T2: "go on" (2026-11-22)' }], { project: loadProject(before).value, changedProtected: [HOOK] });
  assert.deepEqual([...r.named], []);
  assert.deepEqual(r.unnamed, [HOOK]);
});

test('namingCover: a turn on main whose brief the landing leaves open names nothing (b-iv)', () => {
  const dir = makeRepo({ turns: [naming([HOOK])] });
  const before = fsTree(dir);
  const after = overlay(before, new Map([[BRIEF, TREE_BRIEF([naming([HOOK])], 'open')]]));
  const r = words.namingCover(before, after, TRAILERS, { project: loadProject(before).value, changedProtected: [HOOK] });
  assert.deepEqual([...r.named], []);
  assert.deepEqual(r.unnamed, [HOOK]);
});

test('namingCover: the unmatched list holds each turn and entry that matches no changed protected path', () => {
  const t = unitTrees({ field: [HOOK, 'src/zz/', 'src/b.txt'] });
  const r = COVER(t, [HOOK]);
  assert.deepEqual(r.unmatched.map((u) => u.entry).sort(), ['src/b.txt', 'src/zz/']);
  assert.deepEqual([...r.named.keys()], [HOOK]);
});

test('namingCover: .claude/ matches no file-by-file path (b-iii)', () => {
  const t = unitTrees({ field: ['.claude/'] });
  const r = COVER(t, ['.claude/settings.json']);
  assert.deepEqual([...r.named], []);
  assert.deepEqual(r.unnamed, ['.claude/settings.json']);
  assert.deepEqual(r.unmatched, [{ turn: 'order-form#T1', entry: '.claude/' }]);
});

test('namingCover: spellings match as protectedMatcher does', () => {
  const t = unitTrees({ field: ['.Claude/Hooks/X.sh', 'scripts/land/'] });
  const r = COVER(t, [HOOK, 'scripts/land']);
  assert.deepEqual([...r.named.keys()], [HOOK]);
  assert.deepEqual(r.unnamed, ['scripts/land']);
});

test('namingCover: a rename names both sides, and a deleted path is named like a changed one', () => {
  const t = unitTrees({ field: ['.claude/hooks/'] });
  const r = COVER(t, ['.claude/hooks/old.sh', '.claude/hooks/new.sh']);
  assert.deepEqual([...r.named.keys()].sort(), ['.claude/hooks/new.sh', '.claude/hooks/old.sh']);
  assert.deepEqual(r.unnamed, []);
});

test('namingCover: a trailer for a turn of another brief that the landing does not close names nothing, and is not used', () => {
  const dir = makeRepo({ turns: [naming([HOOK])], extra: { 'docs/product/briefs/other-piece.md': brief({ name: 'other-piece', turns: [naming([HOOK])] }) } });
  const before = fsTree(dir);
  const after = overlay(before, new Map([[BRIEF, TREE_BRIEF([naming([HOOK])], 'open')]]));
  const other = [{ key: 'Principal-words', value: 'other-piece#T1: "ship it" (2026-11-22)' }];
  const r = words.namingCover(before, after, other, { project: loadProject(before).value, changedProtected: [HOOK] });
  assert.deepEqual([...r.named], []);
  assert.deepEqual(r.unnamed, [HOOK]);
  assert.deepEqual(r.used, []);
});

test('namingCover: two turns, each held to its own entries', () => {
  const dir = makeRepo({ turns: [naming([HOOK]), turn(2, { needs: 'Marlo', answer: T2_ANSWER, protectedPaths: [HOOK, 'src/zz/'] })] });
  const before = fsTree(dir);
  const after = overlay(before, new Map([[BRIEF, TREE_BRIEF([naming([HOOK]), turn(2, { needs: 'Marlo', answer: T2_ANSWER, protectedPaths: [HOOK, 'src/zz/'] })], 'closed')]]));
  const trailers = [...TRAILERS, { key: 'Principal-words', value: 'order-form#T2: "go on" (2026-11-22)' }];
  const r = words.namingCover(before, after, trailers, { project: loadProject(before).value, changedProtected: [HOOK] });
  assert.deepEqual(r.named.get(HOOK), ['order-form#T1', 'order-form#T2']);
  assert.deepEqual(r.unmatched, [{ turn: 'order-form#T2', entry: 'src/zz/' }]);
});

// ---- namedOnMain and fileByFile ----

test('namedOnMain: a trailer whose turn on main names the path, with no closing test', () => {
  const t = unitTrees({ field: ['.claude/hooks/'] });
  assert.equal(words.namedOnMain(t.before, TRAILERS, HOOK), true);
  assert.equal(words.namedOnMain(t.before, TRAILERS, '.claude/settings.json'), false);
  assert.equal(words.namedOnMain(t.before, TRAILERS, 'scripts/land'), false);
  assert.equal(words.namedOnMain(t.before, [], HOOK), false);
  const other = [{ key: 'Principal-words', value: 'other-piece#T1: "ship it" (2026-11-22)' }];
  assert.equal(words.namedOnMain(t.before, other, HOOK), false);
  const file = unitTrees({ field: ['.claude/skills/a/SKILL.md'] });
  assert.equal(words.namedOnMain(file.before, TRAILERS, '.claude/skills/a/SKILL.md'), true);
  assert.equal(words.namedOnMain(file.before, TRAILERS, '.Claude/Skills/A/skill.md'), true);
});

const projectOf = (extra = '') => readProject(landYaml({ extra }), 'wideawake.yaml').value;

test('fileByFile: the named kinds are true, the rest false, in any spelling', () => {
  const project = projectOf("git_hooks: ['.githooks/']\nhook_scripts: [tools/h.sh, tools/more/]\n");
  const yes = [
    'wideawake.yaml', 'scripts/land', 'scripts/check', 'scripts/status',
    '.claude/settings.json', 'apps/web/.claude/settings.local.json', '.mcp.json', 'a/b/.mcp.json', '.claude/launch.json',
    '.claude/skills/a/SKILL.md', '.claude/agents/a.md', '.claude/commands/c.md', '.githooks/pre-commit', 'tools/h.sh',
    '.Claude/Settings.JSON', 'Scripts/Land', '.MCP.json',
  ];
  const no = [HOOK, 'src/b.txt', '.claude/notes.md', 'apps/web/x.txt', 'tools/more/run.sh'];
  for (const p of yes) assert.equal(protectedLib.fileByFile(project, p), true, p);
  for (const p of no) assert.equal(protectedLib.fileByFile(project, p), false, p);
});

test('fileByFile: the project check file is by file', () => {
  const project = readProject(landYaml({ check: 'tools/verify' }), 'wideawake.yaml').value;
  assert.equal(protectedLib.fileByFile(project, 'tools/verify'), true);
  assert.equal(protectedLib.fileByFile(project, 'tools/other'), false);
});

// ---- design and prd forms: no brief can close in them, so nothing is named there ----

const PRD_YAML = { protectedList: ['scripts/', 'CLAUDE.md', PRD] };

test('design: a protected PRD with a naming turn on main still refuses (the form closes no brief)', () => {
  const dir = designRepo({ repo: { yaml: PRD_YAML, turns: [naming([PRD])] } });
  refuses(dir, ['design', 'order-form', '-m', LAND_WORDS], {}, ANY_PROTECTED);
});

test('prd: a protected PRD with a naming turn on main still refuses (the form closes no brief)', () => {
  const dir = prdBranchRepo(undefined, { yaml: PRD_YAML, turns: [naming([PRD])] });
  refuses(dir, ['prd', 'tea-stand', '-m', LAND_WORDS], {}, ANY_PROTECTED);
});

// ---- land outside takes no naming turn ----

const OUTSIDE_PROJECT = { extra: "outside:\n  - poc/\ngit_hooks: ['.githooks/']\nhook_scripts: [tools/h.sh]\nprotected_patterns: ['poc/*.gen.js']\n" };
const outsidePage = () => placeRuleBlock('intro\n', readProject(landYaml(OUTSIDE_PROJECT)).value).value;
const OUTSIDE_PATHS = [
  [HOOK, 'a fixed entry, .claude/'],
  ['scripts/land', 'a fixed entry, scripts/land'],
  ['apps/web/.mcp.json', 'a fixed entry, .mcp.json'],
  ['poc/a.gen.js', 'a protected_patterns match'],
  ['tools/h.sh', 'a hook_scripts file'],
  ['.githooks/pre-commit', 'a git_hooks file'],
];
for (const [p, why] of OUTSIDE_PATHS) {
  for (const withTurn of [false, true]) {
    test(`land outside refuses ${why} (${p}) ${withTurn ? 'with a naming turn on main and its trailer' : 'with no trailer'}`, () => {
      const turns = withTurn ? [naming([p])] : undefined;
      const dir = makeRepo({ yaml: OUTSIDE_PROJECT, turns, extra: { 'CLAUDE.md': outsidePage() } });
      branch(dir, 'outside/tweak', [{ files: { [p]: json(p, 'x\n', '{}\n') }, msg: 'outside work' }]);
      // under .claude/ land outside has its own line; every other path gets 0.1's protected line
      const line = p.startsWith('.claude/')
        ? new RegExp(`^land: refused: ${esc(p)} is under \\.claude/, which land outside never lands$`)
        : FIRST(p);
      refuses(dir, withTurn ? ['outside', 'tweak', '-m', LAND_WORDS] : ['outside', 'tweak'], {}, line);
    });
  }
}

// ---- land install is exempt ----

const BRANCH = 'piece/wideawake-install';
const INSTALL_WORDS = 'Principal-words: "install it" (2026-12-01)';
function installScenario() {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({ files: { 'src/a.txt': 'a\n' } });
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: ${init.stderr}`);
  return { home, tmp, copy, upstream, repo, env };
}
function amend(s, files) {
  write(s.repo, files);
  kitGit(s.repo, 'add', '-A', '--', ...Object.keys(files));
  kitGit(s.repo, 'commit', '-q', '--amend', '--no-edit');
}
function installRun(s) {
  kitGit(s.repo, 'checkout', '-q', 'main');
  const yaml = kitGit(s.repo, 'show', `${BRANCH}:wideawake.yaml`);
  const file = path.join(s.tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\n${INSTALL_WORDS}\n`);
  return spawnSync(process.execPath, [path.join(s.copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', s.upstream, '-F', file], {
    cwd: s.repo, env: s.env, encoding: 'utf8', timeout: 120_000,
  });
}

test('install is exempt: a project file with git_hooks:, hook_scripts: and patterns lands as before', () => {
  const s = installScenario();
  const yaml = `${kitGit(s.repo, 'show', `${BRANCH}:wideawake.yaml`)}git_hooks: ['.githooks/']\nhook_scripts: [tools/h.sh]\nprotected_patterns: ['tools/*.gen']\n`;
  const project = readProject(yaml, 'wideawake.yaml').value;
  const page = placeRuleBlock(fs.readFileSync(path.join(s.repo, 'CLAUDE.md'), 'utf8'), project).value;
  amend(s, { 'wideawake.yaml': yaml, 'CLAUDE.md': page });
  const r = installRun(s);
  assert.equal(r.status, 0, `exit ${r.status}, stderr ${r.stderr}`);
});

test('install still refuses .claude/ paths outright', () => {
  const s = installScenario();
  amend(s, { '.claude/hooks/x': '#!/bin/sh\n' });
  const r = installRun(s);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^land: refused: .*\.claude\/hooks\/x/);
  assert.equal(r.stderr.trim().split('\n').length, 1);
});
