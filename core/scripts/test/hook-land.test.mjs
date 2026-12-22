// The hook rule in every landing. What a tree makes Claude Code run needs a
// cover line, links into protected paths are refused, gitlinks must be listed, and an attribute change
// to a protected path counts as a change to it. Throwaway repositories and made-up data only.
//
// A pages landing carries only pages, so a row that needs a path outside the pages (a change under
// apps/, tools/, plug/, a link, a gitlink) runs in the forms that can carry it: the piece landing, and
// where the row says so the prd, design, outside and upgrade forms with the change that form carries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { canonical, valueSha256 } from '../lib/hook-decls.mjs';
import { ruleOutside } from '../lib/gate.mjs';
import { overlay } from '../lib/tree.mjs';
import { FIXTURE_YAML } from './fixture.mjs';
import {
  mkTmp, sh, write, refuses, succeeds, landYaml, makeRepo, designRepo, prdBranchRepo, principalTurn, turn, brief,
  porcelain, row, AGREED, DOC, BRIEF, PRINCIPAL_ANSWER,
} from './land-kit.mjs';
import { tmpHome, versionCopy, wideawakeRepo, kitGit, projectRepo, initAnswers } from './install-kit.mjs';

const WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const LAND_WORDS = `Land order form\n\n${WORDS}`;
const SET = '.claude/settings.json';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const refusal = (text) => new RegExp(`^land: refused: ${esc(text)}$`);
const PROT = (p) => new RegExp(`^land: refused: ${esc(p)}( and \\d+ more)? is protected and the commit message carries no Principal-words trailer that covers it$`);
const LINK = (p) => refusal(`${p} is a link at or into a protected path, which no landing may add or change`);
const ABSOLUTE = (p) => refusal(`${p} is a link to an absolute path inside the repository, which no landing may add or change`);
const UNCOVERED = (file, text) => `${file} runs ${JSON.stringify(text)}, which no hook_scripts_cover: line covers`;
const sameLength = (dir, c) => c.repeat(sh(dir, 'rev-parse', 'HEAD').trim().length);

// ---- fixtures ----

const hookSettings = (c) => JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: c }] }] } });
const ECHO_SETTINGS = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true ok' }] }] } });
const coverCommand = (file, text) => `  - file: ${file}\n    command: ${JSON.stringify(text)}\n`;
const coverEnv = (file, name, value) => `  - file: ${file}\n    env: ${name}\n    value_sha256: ${JSON.stringify(valueSha256(value))}\n`;
const pageFor = (yamlExtra) => placeRuleBlock('intro\n', readProject(landYaml({ extra: yamlExtra })).value).value;

const commandVariant = (text) => ({
  name: `a hook command ${text}`,
  files: { [SET]: hookSettings(text) },
  line: UNCOVERED(SET, text),
  cover: `hook_scripts_cover:\n${coverCommand(SET, text)}`,
});
const SERVER = canonical({ command: 'tools/srv.sh' });
const FRONT = 'hooks:\n Stop: "make x"';
const VARIANTS = [
  commandVariant('"$CLAUDE_PROJECT_DIR"/tools/h.sh'),
  commandVariant('$HOME/x.sh'),
  commandVariant('npx thing'),
  commandVariant('node -e "x"'),
  commandVariant("bash -c 'echo ok'"),
  commandVariant('make hook'),
  {
    name: 'a settings env BASH_ENV',
    files: { [SET]: JSON.stringify({ env: { BASH_ENV: 'tools/env.sh' } }) },
    line: `${SET} sets BASH_ENV (value_sha256 73cb919bf86fa346113ce9431325f36d1bb3e9888f36ad2230f20e5d14a1c6d6), which no hook_scripts_cover: line covers`,
    cover: `hook_scripts_cover:\n${coverEnv(SET, 'BASH_ENV', 'tools/env.sh')}`,
  },
  {
    name: 'an .mcp.json server',
    files: { '.mcp.json': JSON.stringify({ mcpServers: { s: { command: 'tools/srv.sh' } } }) },
    line: UNCOVERED('.mcp.json', SERVER),
    cover: `hook_scripts_cover:\n${coverCommand('.mcp.json', SERVER)}`,
  },
  {
    name: 'an unknown settings key',
    files: { [SET]: JSON.stringify({ zzNew: 1 }) },
    line: `${SET} sets zzNew, a settings key this version does not know; list it under settings_keys_inert: if it runs nothing`,
    cover: 'settings_keys_inert: [zzNew]\n',
  },
  {
    name: 'a settings file that does not parse (no cover line exists for it)',
    files: { [SET]: '{ nope' },
    line: `${SET} does not parse as JSON, and Wideawake cannot read what it runs`,
    cover: null,
  },
  {
    name: 'a skill front-matter hook',
    files: { '.claude/skills/a/SKILL.md': `---\nname: a\n${FRONT}\n---\nBody.\n` },
    line: UNCOVERED('.claude/skills/a/SKILL.md', FRONT),
    cover: `hook_scripts_cover:\n${coverCommand('.claude/skills/a/SKILL.md', FRONT)}`,
  },
  {
    name: 'a skill body command',
    files: { '.claude/skills/b/SKILL.md': '---\nname: b\n---\nRun !`make x` first.\n' },
    line: UNCOVERED('.claude/skills/b/SKILL.md', 'make x'),
    cover: `hook_scripts_cover:\n${coverCommand('.claude/skills/b/SKILL.md', 'make x')}`,
  },
];

// ---- the rigs: a repository with the case's files on main, and the landing that changes something ----

// A piece landing. o.main: files on main; o.yaml: lines after the carried project file; o.mainEdit(dir): a
// change to main that stages for itself (a link, a gitlink); o.branch: files the branch writes (null
// removes); o.branchEdit(dir): a change that stages for itself. The default branch changes apps/x.txt.
// o.entries: the protected paths main's answered turn names (the turn's `- Protected:` line); with none
// given the turn names nothing.
function pieceRig(o = {}) {
  const dir = makeRepo({
    rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })],
    extra: { [DOC]: '# Design\n', ...(o.main ?? {}) },
    turns: [o.entries === undefined ? principalTurn(1) : turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: o.entries })],
    yaml: { extra: o.yaml ?? '', ...(o.yamlOpts ?? {}) },
  });
  if (o.mainEdit) {
    o.mainEdit(dir);
    sh(dir, 'commit', '-q', '-m', 'main edit');
  }
  sh(dir, 'checkout', '-q', '-b', 'piece/order-form');
  const branchFiles = o.branch ?? { 'apps/x.txt': 'x\n' };
  write(dir, branchFiles);
  // An empty branch stages nothing here: git's racy-clean check would otherwise re-encode a file the
  // attribute rows give working-tree-encoding, in some runs and not in others.
  if (Object.keys(branchFiles).length > 0) sh(dir, 'add', '-A');
  o.branchEdit?.(dir);
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'work');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', '-f', 'main');
  sh(dir, 'reset', '-q', '--hard');
  return { dir, args: ['piece', 'order-form'], words: ['piece', 'order-form', '-m', LAND_WORDS], env: {} };
}

const OLD_HASH = `sha256:${'a'.repeat(64)}`;
const UPGRADE_MESSAGE = 'Move to a new version\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)\n';
const OUTSIDE_MESSAGE = 'Add the proof of concept\n\nReviewed-by: Test Lead';
const ownEnv = () => ({ HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });

// One landing of each form, with the case's files on main (o.main) and lines in the project file (o.yaml).
function rig(form, o = {}) {
  const main = o.main ?? {};
  const yaml = o.yaml ?? '';
  switch (form) {
    case 'piece':
      return pieceRig({ main, yaml });
    case 'pages': {
      const dir = makeRepo({ extra: main, yaml: { extra: yaml } });
      write(dir, { 'docs/product/lead.md': '# Lead\n' });
      return { dir, args: ['pages', 'Edit a page'], env: ownEnv() };
    }
    case 'prd':
      return { dir: prdBranchRepo(undefined, { extra: main, yaml: { extra: yaml } }), args: ['prd', 'tea-stand'], env: ownEnv() };
    case 'design':
      return { dir: designRepo({ repo: { extra: main, yaml: { extra: yaml } } }), args: ['design', 'order-form'], env: ownEnv() };
    case 'outside': {
      const y = `outside:\n  - poc/\n${yaml}`;
      const dir = makeRepo({ yaml: { extra: y }, extra: { 'CLAUDE.md': pageFor(y), ...main } });
      sh(dir, 'checkout', '-q', '-b', 'outside/tweak');
      write(dir, { 'poc/a.js': 'a\n' });
      sh(dir, 'add', '-A');
      sh(dir, 'commit', '-q', '-m', 'outside work');
      sh(dir, 'checkout', '-q', 'main');
      return { dir, args: ['outside', 'tweak', '-m', OUTSIDE_MESSAGE], env: ownEnv() };
    }
    case 'upgrade': {
      const home = tmpHome();
      const tmp = mkTmp('tmp-');
      const copy = versionCopy(home, '0.1.1');
      const upstream = wideawakeRepo([{ version: '0.1.1', hash: copy.hash }]);
      const y = `${landYaml()
        .replace(/^wideawake: .*$/m, 'wideawake: 0.1.0   # pinned here')
        .replace(/^core_hash: .*$/m, `core_hash: ${OLD_HASH}  # of that version`)}${yaml}`;
      const page = placeRuleBlock('# Rules\n\nPlain text of the project.\n', readProject(y).value).value;
      const dir = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] })], extra: { 'wideawake.yaml': y, 'CLAUDE.md': page, ...main } });
      write(dir, { [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] })], state: 'closed' }) });
      const file = path.join(mkTmp('msg-'), 'message.txt');
      fs.writeFileSync(file, UPGRADE_MESSAGE);
      return { dir, args: ['upgrade', '0.1.1', '--from', upstream, '-F', file], env: { HOME: home, TMPDIR: tmp, XDG_CONFIG_HOME: mkTmp('xdg-') } };
    }
    default:
      throw new Error(form);
  }
}
const ALL_FORMS = ['piece', 'pages', 'prd', 'design', 'outside', 'upgrade'];
const TWO_FORMS = ['piece', 'pages'];

// ---- no hooks ----

for (const form of TWO_FORMS) {
  test(`${form}: a tree with no settings file, definition, link or gitlink lands with no words`, () => {
    const r = rig(form);
    succeeds(r.dir, r.args, r.env);
    assert.equal(porcelain(r.dir), '');
  });
}

// ---- the first project's shape ----

const FIRST = JSON.stringify({
  autoCompactWindow: 5,
  permissions: { allow: [] },
  hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true one' }, { type: 'command', command: 'true docs/product/status.md' }] }] },
});
for (const form of TWO_FORMS) {
  test(`${form}: two true hooks beside autoCompactWindow and permissions land with no words`, () => {
    const r = rig(form, { main: { [SET]: FIRST } });
    succeeds(r.dir, r.args, r.env);
  });
}
test('piece: changing one true text is refused as protected without words, and lands with them', () => {
  const changed = FIRST.replace('true one', 'true two');
  const r = pieceRig({ main: { [SET]: FIRST }, branch: { [SET]: changed }, entries: [SET] });
  refuses(r.dir, r.args, r.env, PROT(SET));
  const w = pieceRig({ main: { [SET]: FIRST }, branch: { [SET]: changed }, entries: [SET] });
  succeeds(w.dir, w.words, w.env);
});

// ---- every landing: an uncovered declaration on main ----

for (const v of VARIANTS) {
  for (const form of ALL_FORMS) {
    test(`${form}: ${v.name} on main with no cover line is refused, naming it`, () => {
      const r = rig(form, { main: v.files });
      refuses(r.dir, r.args, r.env, refusal(v.line));
    });
  }
}

// ---- covered ----

for (const v of VARIANTS.filter((x) => x.cover !== null)) {
  const main = { ...v.files, 'tools/h.sh': 'one\n' };
  const yaml = `hook_scripts: [tools/]\n${v.cover}`;
  for (const form of TWO_FORMS) {
    test(`${form}: ${v.name}, covered, lets a change under apps/ (a page, for pages) land`, () => {
      const r = rig(form, { main, yaml });
      succeeds(r.dir, r.args, r.env);
    });
  }
  test(`piece: ${v.name}, covered: a change to tools/h.sh is refused as protected without words, and lands with them`, () => {
    const r = pieceRig({ main, yaml, branch: { 'tools/h.sh': 'two\n' }, entries: ['tools/h.sh'] });
    refuses(r.dir, r.args, r.env, PROT('tools/h.sh'));
    const w = pieceRig({ main, yaml, branch: { 'tools/h.sh': 'two\n' }, entries: ['tools/h.sh'] });
    succeeds(w.dir, w.words, w.env);
  });
}

// ---- the copied line ----

for (const v of [VARIANTS[0], VARIANTS.find((x) => x.name === 'a skill front-matter hook')]) {
  test(`the refusal's printed text, pasted as a double-quoted command:, covers (${v.name})`, () => {
    const first = pieceRig({ main: v.files });
    const r = refuses(first.dir, first.args, first.env, refusal(v.line));
    const printed = /\sruns ("(?:[^"\\]|\\.)*"), which no hook_scripts_cover: line covers/.exec(r.stderr)?.[1];
    assert.ok(printed, r.stderr);
    const yaml = `hook_scripts: [tools/]\nhook_scripts_cover:\n  - file: ${Object.keys(v.files)[0]}\n    command: ${printed}\n`;
    const second = pieceRig({ main: { ...v.files, 'tools/h.sh': 'one\n' }, yaml });
    succeeds(second.dir, second.args, second.env);
  });
}
test('the refusal for a front-matter block holding a newline and a quote prints both escaped, and pasting it covers', () => {
  const block = 'hooks:\n Stop: "make \\"x\\""';
  const files = { '.claude/skills/q/SKILL.md': `---\nname: q\n${block}\n---\nBody.\n` };
  const first = pieceRig({ main: files });
  const r = refuses(first.dir, first.args, first.env, refusal(UNCOVERED('.claude/skills/q/SKILL.md', block)));
  const printed = /\sruns ("(?:[^"\\]|\\.)*"), which no hook_scripts_cover: line covers/.exec(r.stderr)?.[1];
  assert.equal(printed, JSON.stringify(block));
  const second = pieceRig({ main: files, yaml: `hook_scripts_cover:\n  - file: .claude/skills/q/SKILL.md\n    command: ${printed}\n` });
  succeeds(second.dir, second.args, second.env);
});

// ---- changing a hook ----

const OLD = '"$CLAUDE_PROJECT_DIR"/tools/old.sh';
const NEW = '"$CLAUDE_PROJECT_DIR"/tools/new.sh';
const OLD_MAIN = { main: { [SET]: hookSettings(OLD), 'tools/old.sh': 'one\n' }, yaml: `hook_scripts: [tools/old.sh]\nhook_scripts_cover:\n${coverCommand(SET, OLD)}` };
const NEW_YAML = landYaml({ extra: `hook_scripts: [tools/new.sh]\nhook_scripts_cover:\n${coverCommand(SET, NEW)}` });

test('piece: a branch that changes a hook to tools/new.sh and adds the script is refused by the cover line, with and without words', () => {
  const make = () => pieceRig({ ...OLD_MAIN, branch: { [SET]: hookSettings(NEW), 'tools/new.sh': 'one\n' } });
  const a = make();
  refuses(a.dir, a.args, a.env, refusal(UNCOVERED(SET, NEW)));
  const b = make();
  refuses(b.dir, b.words, b.env, refusal(UNCOVERED(SET, NEW)));
});
// A piece cannot change a brief, so no fresh turn can cover a change to the project file: with words, a
// landing that changes it passes the hook and protected rules and stops at the words rule (the one
// that land pages satisfies, row below). So "lands with them" is pinned up to that line.
const SETTINGS_WORDS = /^land: refused: settings change at wideawake\.yaml has no Principal-words trailer that covers it$/;
test('piece: the same landing with its project file adding the line and hook_scripts is refused as protected without words, and passes the hook and protected rules with them', () => {
  const make = () => pieceRig({ ...OLD_MAIN, branch: { [SET]: hookSettings(NEW), 'tools/new.sh': 'one\n', 'wideawake.yaml': NEW_YAML }, entries: [SET, 'tools/new.sh', 'wideawake.yaml'] });
  const a = make();
  refuses(a.dir, a.args, a.env, PROT(SET));
  const b = make();
  refuses(b.dir, b.words, b.env, SETTINGS_WORDS);
});
test('piece: afterwards, a change to tools/new.sh alone is refused without words', () => {
  const r = pieceRig({
    main: { [SET]: hookSettings(NEW), 'tools/new.sh': 'one\n' },
    yaml: `hook_scripts: [tools/new.sh]\nhook_scripts_cover:\n${coverCommand(SET, NEW)}`,
    branch: { 'tools/new.sh': 'two\n' },
  });
  refuses(r.dir, r.args, r.env, PROT('tools/new.sh'));
});

// ---- removing a hook ----

test('piece: a landing that removes a covered hook and its cover line is refused without words, and passes the hook and protected rules with them', () => {
  const make = () => pieceRig({
    main: { [SET]: hookSettings('make hook') },
    yaml: `hook_scripts_cover:\n${coverCommand(SET, 'make hook')}`,
    branch: { [SET]: '{}', 'wideawake.yaml': landYaml() },
    entries: [SET, 'wideawake.yaml'],
  });
  const a = make();
  refuses(a.dir, a.args, a.env, PROT(SET));
  const b = make();
  refuses(b.dir, b.words, b.env, SETTINGS_WORDS);
});

// ---- fixing main ----

// The project file is a page, so this one lands for real through land pages, with a fresh answered turn.
const FIX_WORDS = 'Add the cover line\n\nPrincipal-words: order-form#T1: "yes please" (2026-11-27)';
test('pages: with an uncovered hook on main, a landing that adds its cover line is refused without words, and lands with them', () => {
  const fixed = landYaml({ extra: `hook_scripts_cover:\n${coverCommand(SET, 'make hook')}` });
  const make = () => {
    const dir = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['wideawake.yaml'] })], extra: { [SET]: hookSettings('make hook') } });
    write(dir, {
      'wideawake.yaml': fixed,
      [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "yes please", 2026-11-27', protectedPaths: ['wideawake.yaml'] })], state: 'closed' }),
    });
    return dir;
  };
  refuses(make(), ['pages', 'Add the cover line'], {}, PROT('wideawake.yaml'));
  const dir = make();
  succeeds(dir, ['pages', FIX_WORDS]);
  assert.equal(porcelain(dir), '');
});

// ---- no escape through main's lines ----

const H = '"$CLAUDE_PROJECT_DIR"/tools/h.sh';
const COVERED_MAIN = {
  main: { [SET]: hookSettings(H), 'tools/h.sh': 'one\n' },
  yaml: `hook_scripts: [tools/h.sh]\nhook_scripts_cover:\n${coverCommand(SET, H)}`,
};
test('piece: keeping the hook but dropping its cover line and the hook_scripts: entry is refused by the cover line, with and without words', () => {
  const make = () => pieceRig({ ...COVERED_MAIN, branch: { 'wideawake.yaml': landYaml() } });
  const a = make();
  refuses(a.dir, a.args, a.env, refusal(UNCOVERED(SET, H)));
  const b = make();
  refuses(b.dir, b.words, b.env, refusal(UNCOVERED(SET, H)));
});
test('piece: the same landing, also changing tools/h.sh, is refused by the cover line, with and without words', () => {
  const make = () => pieceRig({ ...COVERED_MAIN, branch: { 'wideawake.yaml': landYaml(), 'tools/h.sh': 'two\n' } });
  const a = make();
  refuses(a.dir, a.args, a.env, refusal(UNCOVERED(SET, H)));
  const b = make();
  refuses(b.dir, b.words, b.env, refusal(UNCOVERED(SET, H)));
});
test("piece: dropping the hook_scripts: entry, keeping the cover line and changing tools/h.sh is refused as protected without words (main's entry still protects it)", () => {
  const dropped = landYaml({ extra: `hook_scripts_cover:\n${coverCommand(SET, H)}` });
  const r = pieceRig({ ...COVERED_MAIN, branch: { 'wideawake.yaml': dropped, 'tools/h.sh': 'two\n' } });
  refuses(r.dir, r.args, r.env, PROT('tools/h.sh'));
});

// ---- records ----

test('hook_scripts: [docs/product/x.sh] on main is refused at load', () => {
  const r = pieceRig({ yaml: 'hook_scripts: [docs/product/x.sh]\n' });
  refuses(r.dir, r.args, r.env, /^land: refused: the project file on main does not load: .*hook_scripts: "docs\/product\/x\.sh" overlaps "docs\/product", kept by the method$/);
});
for (const form of TWO_FORMS) {
  test(`${form}: a covered hook cat docs/product/status.md with no hook_scripts: entry refuses nothing more`, () => {
    const text = 'cat docs/product/status.md';
    const r = rig(form, { main: { [SET]: hookSettings(text) }, yaml: `hook_scripts_cover:\n${coverCommand(SET, text)}` });
    succeeds(r.dir, r.args, r.env);
  });
}
const MARKET = (p) => ({ m: { source: { source: 'directory', path: p } } });
const marketMain = (p, file) => ({
  main: { [SET]: JSON.stringify({ extraKnownMarketplaces: MARKET(p) }), [file]: '{}\n' },
  yaml: `hook_scripts_cover:\n${coverCommand(SET, canonical(MARKET(p)))}`,
});
for (const form of TWO_FORMS) {
  test(`${form}: a marketplace path under docs/product/ is refused with the records line`, () => {
    const r = rig(form, marketMain('./docs/product/plug', 'docs/product/plug/x.json'));
    refuses(r.dir, r.args, r.env, refusal('docs/product/plug is run by a hook and lies under docs/product, which every piece writes'));
  });
}

// ---- the plugin folder ----

test('piece: a marketplace naming ./plug, covered: a change under plug/ is refused without words, and lands with them', () => {
  const m = marketMain('./plug', 'plug/x.json');
  const a = pieceRig({ ...m, branch: { 'plug/x.json': '{"a":1}\n' }, entries: ['plug/x.json'] });
  refuses(a.dir, a.args, a.env, PROT('plug/x.json'));
  const b = pieceRig({ ...m, branch: { 'plug/x.json': '{"a":1}\n' }, entries: ['plug/x.json'] });
  succeeds(b.dir, b.words, b.env);
});

// ---- links ----

const LINK_MAIN = { main: { [SET]: ECHO_SETTINGS, 'tools/h.sh': 'one\n', 'apps/x': 'one\n' }, yaml: 'hook_scripts: [tools/]\n' };
const swap = (dir, p, target) => {
  fs.rmSync(path.join(dir, p), { force: true });
  fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
  fs.symlinkSync(target, path.join(dir, p));
  sh(dir, 'add', '-A');
};

// A declaring path that is a link cannot be read: the problem line speaks before the link rule.
const DECL_LINK = (p) => refusal(`${p} is a link, and Wideawake cannot read what it runs`);
test('piece: turning .claude/settings.json into a link is refused with and without words', () => {
  const make = () => pieceRig({ ...LINK_MAIN, branchEdit: (dir) => swap(dir, SET, '{}') });
  const a = make();
  refuses(a.dir, a.args, a.env, DECL_LINK(SET));
  const b = make();
  refuses(b.dir, b.words, b.env, DECL_LINK(SET));
});
for (const target of ['.claude/settings.json', '.claude', 'tools/', 'wideawake.yaml']) {
  test(`piece: a new link x to ${target} is refused with and without words`, () => {
    const make = () => pieceRig({ ...LINK_MAIN, branchEdit: (dir) => swap(dir, 'x', target) });
    const a = make();
    refuses(a.dir, a.args, a.env, LINK('x'));
    const b = make();
    refuses(b.dir, b.words, b.env, LINK('x'));
  });
}
test('piece: a new link with an absolute target inside the checkout is refused with and without words', () => {
  const make = () => pieceRig({ ...LINK_MAIN, branchEdit: (dir) => swap(dir, 'x', path.join(dir, 'src', 'a.txt')) });
  const a = make();
  refuses(a.dir, a.args, a.env, ABSOLUTE('x'));
  const b = make();
  refuses(b.dir, b.words, b.env, ABSOLUTE('x'));
});
test('piece: a link loop that touches a protected path is refused with and without words', () => {
  const make = () => pieceRig({
    ...LINK_MAIN,
    branchEdit: (dir) => {
      swap(dir, 'x', 'tools/l');
      swap(dir, 'tools/l', '../x');
    },
  });
  const pattern = /^land: refused: \S+ is a link at or into a protected path, which no landing may add or change$/;
  refuses(make().dir, ['piece', 'order-form'], {}, pattern);
  refuses(make().dir, ['piece', 'order-form', '-m', LAND_WORDS], {}, pattern);
});

const AGENTS_YAML = ''; // CLAUDE.md is under protected: in the carried project file
const agentsMain = (o = {}) => ({
  main: { 'CLAUDE.md': pageFor(AGENTS_YAML), 'apps/x': 'one\n' },
  yaml: AGENTS_YAML,
  mainEdit: (dir) => swap(dir, 'AGENTS.md', 'CLAUDE.md'),
  ...o,
});
test('piece: a link on main from AGENTS.md to CLAUDE.md (protected) lets a change under apps/ land with no words', () => {
  const r = pieceRig(agentsMain({ branch: { 'apps/x': 'two\n' } }));
  succeeds(r.dir, r.args, r.env);
});
for (const [what, edit] of [
  ['changing', (dir) => swap(dir, 'AGENTS.md', 'src/a.txt')],
  ['removing', (dir) => {
    fs.rmSync(path.join(dir, 'AGENTS.md'));
    sh(dir, 'add', '-A');
  }],
]) {
  test(`piece: ${what} the link on main from AGENTS.md is refused without words, and lands with them`, () => {
    const a = pieceRig(agentsMain({ branch: {}, branchEdit: edit, entries: ['AGENTS.md'] }));
    refuses(a.dir, a.args, a.env, PROT('AGENTS.md'));
    const b = pieceRig(agentsMain({ branch: {}, branchEdit: edit, entries: ['AGENTS.md'] }));
    succeeds(b.dir, b.words, b.env);
  });
}
// The rule page a link on main: a landing that must re-place the block in it is refused by the link rule,
// before the checkout's own "is a link in the checkout" line, which no landing now reaches for the page.
test('pages: a settings change that re-places the block in a rule page that is a link on main is refused by the link rule', () => {
  const answered = brief({ turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "yes please", 2026-11-27' })], state: 'closed' });
  const dir = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '' })] });
  fs.symlinkSync('elsewhere.md', path.join(dir, 'CLAUDE.md'));
  sh(dir, 'add', 'CLAUDE.md');
  sh(dir, 'commit', '-q', '-m', 'the page is a link');
  write(dir, { 'wideawake.yaml': landYaml({ check: 'scripts/verify' }), [BRIEF]: answered });
  refuses(dir, ['pages', 'Change the settings\n\nPrincipal-words: order-form#T1: "yes please" (2026-11-27)'], {}, LINK('CLAUDE.md'));
});

test('piece: a new link to apps/x lands with no words', () => {
  const r = pieceRig({ ...LINK_MAIN, branch: {}, branchEdit: (dir) => swap(dir, 'lnk', 'apps/x') });
  succeeds(r.dir, r.args, r.env);
});

// ---- gitlinks ----

const gitlink = (dir, p, c) => {
  sh(dir, 'update-index', '--add', '--cacheinfo', `160000,${sameLength(dir, c)},${p}`);
  fs.mkdirSync(path.join(dir, p), { recursive: true });
};
const UNLISTED = refusal('vendor/lib is a submodule that submodules: does not list');

test('piece: an unlisted gitlink on the branch is refused with and without words', () => {
  const make = () => pieceRig({ branchEdit: (dir) => gitlink(dir, 'vendor/lib', '1') });
  const a = make();
  refuses(a.dir, a.args, a.env, UNLISTED);
  const b = make();
  refuses(b.dir, b.words, b.env, UNLISTED);
});
test('piece: an unlisted gitlink already on main refuses a change under apps/ too', () => {
  const r = pieceRig({ mainEdit: (dir) => gitlink(dir, 'vendor/lib', '1') });
  refuses(r.dir, r.args, r.env, UNLISTED);
});
test('piece: a .gitmodules with no submodules: is refused with and without words', () => {
  const make = () => pieceRig({ branch: { '.gitmodules': '[submodule "lib"]\n\tpath = vendor/lib\n\turl = ../lib\n' } });
  const line = refusal('.gitmodules is in the tree and submodules: lists nothing');
  const a = make();
  refuses(a.dir, a.args, a.env, line);
  const b = make();
  refuses(b.dir, b.words, b.env, line);
});
test('piece: with submodules: [vendor/lib], moving the gitlink is refused without words, and lands with them', () => {
  const make = () => pieceRig({
    yaml: 'submodules: [vendor/lib]\n',
    mainEdit: (dir) => gitlink(dir, 'vendor/lib', '1'),
    branch: {},
    branchEdit: (dir) => gitlink(dir, 'vendor/lib', '2'),
    entries: ['vendor/lib'],
  });
  const a = make();
  refuses(a.dir, a.args, a.env, PROT('vendor/lib'));
  const b = make();
  succeeds(b.dir, b.words, b.env);
});

// ---- attributes ----

const ATTR_MAIN = { main: { [SET]: ECHO_SETTINGS, 'tools/h.sh': 'one\n', 'apps/x': 'one\n' }, yaml: 'hook_scripts: [tools/h.sh]\n' };
// The .gitattributes goes in by its own `git add`, so no other path is read through the attribute.
const attrEdit = (p, attr) => (dir) => {
  write(dir, { '.gitattributes': `${p} ${attr}\n` });
  sh(dir, 'add', '--', '.gitattributes');
};
// filter=x: the filter refusal does not fire first on these rows (no filtered path is read
// or written), so the filter rows pin the protected line like the others.
for (const attr of ['working-tree-encoding=UTF-16', 'eol=crlf', 'filter=x']) {
  for (const p of [SET, 'tools/h.sh']) {
    test(`piece: ${attr} added in .gitattributes for ${p} with no blob change is refused as protected without words`, () => {
      const r = pieceRig({ ...ATTR_MAIN, branch: {}, branchEdit: attrEdit(p, attr) });
      refuses(r.dir, r.args, r.env, PROT(p));
    });
  }
  test(`piece: ${attr} added in .gitattributes for apps/x lands`, () => {
    const r = pieceRig({ ...ATTR_MAIN, branch: {}, branchEdit: attrEdit('apps/x', attr) });
    succeeds(r.dir, r.args, r.env);
  });
}

// ---- outside ----

const OUTSIDE_YAML = 'hook_scripts: [tools/]\nsubmodules: [vendor/lib]\n';
function outsideRig(branchFiles, branchEdit) {
  const y = `outside:\n  - poc/\n${OUTSIDE_YAML}`;
  const dir = makeRepo({ yaml: { extra: y }, turns: [principalTurn(1)], extra: { 'CLAUDE.md': pageFor(y), 'tools/h.sh': 'one\n' } });
  gitlink(dir, 'vendor/lib', '1');
  sh(dir, 'commit', '-q', '-m', 'gitlink');
  sh(dir, 'checkout', '-q', '-b', 'outside/tweak');
  write(dir, branchFiles);
  sh(dir, 'add', '-A');
  branchEdit?.(dir);
  sh(dir, 'commit', '-q', '-m', 'outside work', '-m', WORDS);
  sh(dir, 'checkout', '-q', 'main');
  return { dir, args: ['outside', 'tweak', '-m', `Add it\n\n${WORDS}`] };
}
// The outside form takes no words, so on a main that lists the path the protected rule speaks first
// (as protected-land.test.mjs pins for git_hooks); ruleOutside's own line is pinned on the rule below.
test('outside: a landing that touches a hook_scripts: path is refused as protected', () => {
  const r = outsideRig({ 'tools/h.sh': 'two\n' });
  refuses(r.dir, r.args, {}, PROT('tools/h.sh'));
});
test('outside: a landing that touches a submodule path is refused as protected', () => {
  const r = outsideRig({}, (dir) => gitlink(dir, 'vendor/lib', '2'));
  refuses(r.dir, r.args, {}, PROT('vendor/lib'));
});
test('ruleOutside: a hook_scripts: path and a submodule path get the kept-by-the-method line', () => {
  const text = `${FIXTURE_YAML}hook_scripts: [tools/]\nsubmodules: [vendor/lib]\noutside: ['poc/']\n`;
  const before = overlay({ list: () => [], read: () => null }, new Map([['wideawake.yaml', text], ['tools/h.sh', 'one\n'], ['vendor/lib', 'x'], ['poc/a.js', 'a\n']]));
  for (const p of ['tools/h.sh', 'vendor/lib']) {
    const after = overlay(before, new Map([[p, 'two\n']]));
    assert.equal(ruleOutside({ form: 'outside', changed: [p], before, after }), `refused: ${p} is kept by the method, and land outside lands no such path`);
  }
});

// ---- install ----

const BRANCH = 'piece/wideawake-install';
function installWith(mutate) {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({});
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  mutate(repo);
  kitGit(repo, 'commit', '-q', '--amend', '--no-edit');
  const yaml = kitGit(repo, 'show', `${BRANCH}:wideawake.yaml`);
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const state = () => `${kitGit(repo, 'for-each-ref', '--format=%(refname) %(objectname)')}|${kitGit(repo, 'symbolic-ref', '--short', 'HEAD').trim()}|${kitGit(repo, 'status', '--porcelain', '-uall')}`;
  const before = state();
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(state(), before, 'refs, HEAD and the checkout are as they were');
  return r;
}
function installRefused(r, name) {
  assert.equal(r.status, 1, `exit ${r.status}, stdout ${r.stdout}, stderr ${r.stderr}`);
  const lines = r.stderr.trim().split('\n');
  assert.equal(lines.length, 1, r.stderr);
  assert.match(lines[0], /^land: refused: /);
  assert.ok(lines[0].includes(name), lines[0]);
}
test('install: an install branch adding a link is refused by the existing shape rule', () => {
  const r = installWith((repo) => {
    fs.symlinkSync('README', path.join(repo, 'x'));
    kitGit(repo, 'add', '--', 'x');
  });
  installRefused(r, 'x');
});
test('install: an install branch adding a gitlink is refused by the existing shape rule', () => {
  const r = installWith((repo) => {
    kitGit(repo, 'update-index', '--add', '--cacheinfo', `160000,${kitGit(repo, 'rev-parse', 'HEAD').trim()},vendor/lib`);
    fs.mkdirSync(path.join(repo, 'vendor', 'lib'), { recursive: true });
  });
  installRefused(r, 'vendor/lib');
});

// ---- spellings of protected paths and link targets ----

const both = (make, line) => {
  const a = make();
  refuses(a.dir, a.args, a.env, line);
  const b = make();
  refuses(b.dir, b.words, b.env, line);
};
const TOOLS_MAIN = { main: { [SET]: ECHO_SETTINGS, 'tools/h.sh': 'one\n', 'scripts/land': 'land\n', 'apps/x': 'one\n' }, yaml: 'hook_scripts: [tools/h.sh]\n' };

// A marketplace path with a trailing slash or in another case still protects its folder.
for (const spelling of ['./plug/', './Plug']) {
  test(`piece: a marketplace naming ${spelling}, covered: a change under plug/ is refused without words`, () => {
    const r = pieceRig({ ...marketMain(spelling, 'plug/x.json'), branch: { 'plug/x.json': '{"a":1}\n' } });
    refuses(r.dir, r.args, r.env, PROT('plug/x.json'));
  });
}

// A link at a folder on the way to a protected file entry.
// (Replacing a tracked tools/ folder by a link is stopped earlier, by the merge's own "would overwrite"
// line, so the folder is absent on main here: the entry names a file that is not there yet.)
test('piece: a new link tools to bin, with hook_scripts: [tools/h.sh] naming a file not there yet, is refused with and without words', () => {
  both(() => pieceRig({
    main: { [SET]: ECHO_SETTINGS, 'apps/x': 'one\n' },
    yaml: 'hook_scripts: [tools/h.sh]\n',
    branch: { 'bin/h.sh': 'one\n' },
    branchEdit: (dir) => swap(dir, 'tools', 'bin'),
  }), LINK('tools'));
});

// A target compared by spelling, case and root.
const mainLinkL = (dir) => swap(dir, 'l', '.claude');
for (const [name, target, o] of [
  ['x to TOOLS', 'TOOLS', {}],
  ['x to Scripts', 'Scripts', {}],
  ['x to . (the root holds the fixed protected paths)', '.', { main: { 'apps/x': 'one\n' }, yaml: '' }],
  // A project whose landed file lists no protected entries at all, and a
  // link to a folder that only holds the check entry (CI against check: ci/run).
  ['x to . (a project that lists no protected entries)', '.', { main: { 'apps/x': 'one\n' }, yaml: '', yamlOpts: { protectedList: [] } }],
  ['x to CI (the folder holds only the check entry ci/run)', 'CI', { main: { 'apps/x': 'one\n' }, yaml: '', yamlOpts: { check: 'ci/run' } }],
  ['x to L/settings.json (main has a link l to .claude)', 'L/settings.json', { mainEdit: mainLinkL }],
]) {
  test(`piece: a new link ${name} is refused with and without words`, () => {
    both(() => pieceRig({ ...TOOLS_MAIN, ...o, branch: {}, branchEdit: (dir) => swap(dir, 'x', target) }), LINK('x'));
  });
}

// An absolute target in another case: the checkout's own folder, upper-cased, still resolves on a
// case-insensitive disk, and counts as inside.
// (It holds only on a disk that resolves the upper-cased path, so it skips where that does not.)
test('piece: a new link with an absolute target in another case, inside the checkout, is refused with and without words', (t) => {
  const make = () => pieceRig({
    ...TOOLS_MAIN,
    branch: {},
    branchEdit: (dir) => swap(dir, 'x', path.join(dir.toUpperCase(), 'src', 'a.txt')),
  });
  const first = make();
  if (!fs.existsSync(first.dir.toUpperCase())) {
    t.skip('this disk does not resolve the checkout path in another case');
    return;
  }
  refuses(first.dir, first.args, first.env, ABSOLUTE('x'));
  const second = make();
  refuses(second.dir, second.words, second.env, ABSOLUTE('x'));
});

// A project whose protected: list does not name the rule page, so only the rule block protects it.
const SCRIPTS_ONLY = { protectedList: ['scripts/'] };
const scriptsPage = placeRuleBlock('intro\n', readProject(landYaml(SCRIPTS_ONLY)).value).value;

// The rule page counts as protected for the link rule.
test('piece: CLAUDE.md turned into a link to an unprotected file is refused with and without words', () => {
  both(() => pieceRig({
    main: { 'CLAUDE.md': scriptsPage, 'apps/n.md': 'one\n' },
    yamlOpts: SCRIPTS_ONLY,
    branch: {},
    branchEdit: (dir) => swap(dir, 'CLAUDE.md', 'apps/n.md'),
  }), LINK('CLAUDE.md'));
});

// A landed project file that does not load is refused by the hook rule, with its first problem.
test('piece: a landed project file that does not load is refused with its first problem', () => {
  const bad = '{ nope';
  const problem = readProject(bad, 'wideawake.yaml').problems[0].replace(/\s+/g, ' ').trim();
  const r = pieceRig({ ...ATTR_MAIN, branch: { 'wideawake.yaml': bad } });
  refuses(r.dir, r.words, r.env, refusal(problem));
});

// An attribute change at the rule page counts as a change to it.
test('piece: working-tree-encoding=UTF-16 added in .gitattributes for CLAUDE.md with no blob change is refused as protected without words', () => {
  const r = pieceRig({ main: { 'CLAUDE.md': scriptsPage, 'apps/x': 'one\n' }, yamlOpts: SCRIPTS_ONLY, branch: {}, branchEdit: attrEdit('CLAUDE.md', 'working-tree-encoding=UTF-16') });
  refuses(r.dir, r.args, r.env, PROT('CLAUDE.md'));
});

// A loop between two unprotected links reaches the loop kind.
test('piece: a loop between two unprotected links, x to y and y to x, is refused with and without words', () => {
  both(() => pieceRig({
    ...TOOLS_MAIN,
    branch: {},
    branchEdit: (dir) => {
      swap(dir, 'x', 'y');
      swap(dir, 'y', 'x');
    },
  }), LINK('x'));
});

// A link to / is outside the checkout, not resolved against the working folder.
test('piece: a new link x to / lands with no words', () => {
  const r = pieceRig({ ...TOOLS_MAIN, branch: {}, branchEdit: (dir) => swap(dir, 'x', '/') });
  succeeds(r.dir, r.args, r.env);
});

// ---- links already on main, and problems only main holds ----

const SKILL = '---\nname: a\n---\nBody.\n';
const SKILL_RUN = '---\nname: a\n---\nRun !`make x` first.\n';

// C1 (a) to (d): a link already on main at a declaring or protected path.
test('C1 (a): a link on main at a skill definition is refused with and without words, on its problem line', () => {
  both(() => pieceRig({
    main: { 'apps/a.md': SKILL },
    yaml: '',
    mainEdit: (dir) => swap(dir, '.claude/skills/a/SKILL.md', '../../../apps/a.md'),
    branch: { 'apps/a.md': SKILL_RUN },
  }), DECL_LINK('.claude/skills/a/SKILL.md'));
});
test('C1 (b): a link on main at a hook_scripts: file puts its target into the protected set', () => {
  const make = () => pieceRig({
    main: { 'lib/real.sh': 'one\n', [SET]: ECHO_SETTINGS },
    yaml: 'hook_scripts: [tools/h.sh]\n',
    mainEdit: (dir) => swap(dir, 'tools/h.sh', '../lib/real.sh'),
    branch: { 'lib/real.sh': 'two\n' },
    entries: ['lib/real.sh'],
  });
  const a = make();
  refuses(a.dir, a.args, a.env, PROT('lib/real.sh'));
  const b = make();
  succeeds(b.dir, b.words, b.env);
});
test('C1 (c): .claude a link to config/ on main is refused with and without words, on its problem line', () => {
  both(() => pieceRig({
    main: { 'config/settings.json': ECHO_SETTINGS },
    yaml: '',
    mainEdit: (dir) => swap(dir, '.claude', 'config'),
    branch: { 'config/settings.json': hookSettings('make x') },
  }), DECL_LINK('.claude'));
});
test('C1 (d): .githooks, under git_hooks:, a link to apps/hooks on main puts apps/hooks into the protected set', () => {
  const make = () => pieceRig({
    main: { 'apps/hooks/pre-commit': 'one\n' },
    yaml: "git_hooks: ['.githooks/']\n",
    mainEdit: (dir) => swap(dir, '.githooks', 'apps/hooks'),
    branch: { 'apps/hooks/pre-commit': 'two\n' },
    entries: ['apps/hooks/pre-commit'],
  });
  const a = make();
  refuses(a.dir, a.args, a.env, PROT('apps/hooks/pre-commit'));
  const b = make();
  succeeds(b.dir, b.words, b.env);
});
test('C1: the rule page a link on main puts its target into the protected set', () => {
  const make = () => pieceRig({
    main: { 'apps/n.md': 'one\n' },
    yamlOpts: SCRIPTS_ONLY,
    mainEdit: (dir) => swap(dir, 'CLAUDE.md', 'apps/n.md'),
    branch: { 'apps/n.md': 'two\n' },
  });
  const a = make();
  refuses(a.dir, a.args, a.env, PROT('apps/n.md'));
});
test('C1 (b): removing a declaring link lands with words, and is protected without them', () => {
  const make = () => pieceRig({
    main: { 'apps/s.json': ECHO_SETTINGS },
    yaml: '',
    mainEdit: (dir) => swap(dir, SET, '../apps/s.json'),
    branch: {},
    branchEdit: (dir) => {
      fs.rmSync(path.join(dir, SET));
      sh(dir, 'add', '-A');
    },
    entries: [SET],
  });
  const a = make();
  refuses(a.dir, a.args, a.env, PROT(SET));
  const b = make();
  succeeds(b.dir, b.words, b.env);
});

// I3, first half: a relative target that climbs out and comes back in.
test('I3: a new link x to ../<checkout folder>/.claude/settings.json is refused with and without words', () => {
  both(() => pieceRig({
    ...TOOLS_MAIN,
    branch: {},
    branchEdit: (dir) => swap(dir, 'x', `../${path.basename(dir)}/.claude/settings.json`),
  }), ABSOLUTE('x'));
});

// I4: a problem only main's tree gives.
const ZZ_SETTINGS = { [SET]: JSON.stringify({ zzNew: 1 }) };
const ZZ_LINE = refusal(`${SET} sets zzNew, a settings key this version does not know; list it under settings_keys_inert: if it runs nothing`);
test('I4: with an unknown key on main, a landing that touches neither the file nor the list is still refused', () => {
  const r = pieceRig({ main: ZZ_SETTINGS });
  refuses(r.dir, r.args, r.env, ZZ_LINE);
});
test('I4: a pages landing that lists the key lands with words', () => {
  const fixed = landYaml({ extra: 'settings_keys_inert: [zzNew]\n' });
  const make = () => {
    const dir = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['wideawake.yaml'] })], extra: ZZ_SETTINGS });
    write(dir, {
      'wideawake.yaml': fixed,
      [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "yes please", 2026-11-27', protectedPaths: ['wideawake.yaml'] })], state: 'closed' }),
    });
    return dir;
  };
  refuses(make(), ['pages', 'List the key'], {}, PROT('wideawake.yaml'));
  const dir = make();
  succeeds(dir, ['pages', 'List the key\n\nPrincipal-words: order-form#T1: "yes please" (2026-11-27)']);
  assert.equal(porcelain(dir), '');
});
test('I4: a repair of the file lands with words', () => {
  const a = pieceRig({ main: ZZ_SETTINGS, branch: { [SET]: '{}' }, entries: [SET] });
  refuses(a.dir, a.args, a.env, PROT(SET));
  const b = pieceRig({ main: ZZ_SETTINGS, branch: { [SET]: '{}' }, entries: [SET] });
  succeeds(b.dir, b.words, b.env);
});
test('I4: a removal of the file lands with words', () => {
  const a = pieceRig({ main: ZZ_SETTINGS, branch: { [SET]: null }, entries: [SET] });
  refuses(a.dir, a.args, a.env, PROT(SET));
  const b = pieceRig({ main: ZZ_SETTINGS, branch: { [SET]: null }, entries: [SET] });
  succeeds(b.dir, b.words, b.env);
});
// The upgrade form carries the project file and the rule page, not a settings file: the route that
// clears the key first is the pages landing above; after it, the upgrade lands.
test('I4: an upgrade of a project that carries the unknown key is refused until the key is listed, and lands once it is', () => {
  const a = rig('upgrade', { main: ZZ_SETTINGS });
  refuses(a.dir, a.args, a.env, ZZ_LINE);
  const b = rig('upgrade', { main: ZZ_SETTINGS, yaml: 'settings_keys_inert: [zzNew]\n' });
  succeeds(b.dir, b.args, b.env);
});

// I5: a marketplace string that names a file protects the marketplace root whole.
test('I5: a file source naming plug/.claude-plugin/marketplace.json protects plug/ whole', () => {
  const m = marketMain('./plug/.claude-plugin/marketplace.json', 'plug/.claude-plugin/marketplace.json');
  const make = () => pieceRig({ ...m, main: { ...m.main, 'plug/p/hooks/hooks.json': '{}\n' }, branch: { 'plug/p/hooks/hooks.json': '{"a":1}\n' } });
  const a = make();
  refuses(a.dir, a.args, a.env, PROT('plug/p/hooks/hooks.json'));
});

// M2: a landed project file that moves the records under a marketplace folder.
test('M2: a landed project file that moves records.root under a marketplace folder is refused with the records line', () => {
  const m = marketMain('./plug', 'plug/x.json');
  const moved = landYaml({ extra: m.yaml }).replace('records:\n', 'records:\n  root: plug/rec\n');
  const r = pieceRig({ ...m, branch: { 'wideawake.yaml': moved } });
  refuses(r.dir, r.words, r.env, refusal('plug is run by a hook and lies under plug/rec, which every piece writes'));
});

// N3: a tracked protected folder replaced by a link is stopped by the merge's own overwrite line.
test('N3: a tracked tools/ replaced by a link to bin is refused by the overwrite line, with and without words', () => {
  both(() => pieceRig({
    ...TOOLS_MAIN,
    branch: { 'bin/h.sh': 'one\n' },
    branchEdit: (dir) => {
      fs.rmSync(path.join(dir, 'tools'), { recursive: true, force: true });
      swap(dir, 'tools', 'bin');
    },
  }), refusal('merging piece/order-form into main would overwrite tools, which already exists in the checkout'));
});

// A check that runs through a link already on main (set up in the rig, not landed).
test('the check through a link already on main is refused by the checkout guard', () => {
  const outsideDir = mkTmp('outside-');
  const marker = path.join(outsideDir, 'ran');
  fs.writeFileSync(path.join(outsideDir, 'run'), `#!/bin/sh\necho x > '${marker}'\n`, { mode: 0o755 });
  const r = pieceRig({
    yamlOpts: { check: 'ci/run' },
    mainEdit: (dir) => {
      fs.rmSync(path.join(dir, 'ci'), { recursive: true, force: true });
      swap(dir, 'ci', outsideDir);
    },
  });
  refuses(r.dir, r.args, r.env, refusal('the check ci/run: ci is a link in the checkout, and the landing runs no check through a link'));
  assert.equal(fs.existsSync(marker), false, 'nothing ran through the link');
});

// ---- protected links on main, and what they derive ----

// R1: a protected link on main whose target is absolute, or climbs back in, protects its target whole.
for (const [name, target] of [
  ['an absolute target inside the checkout', (dir) => path.join(dir, 'lib', 'real.sh')],
  ['a target that climbs out and comes back in', (dir) => `../../${path.basename(dir)}/lib/real.sh`],
]) {
  test(`R1: a hook_scripts: link on main with ${name} protects lib/real.sh`, () => {
    const make = () => pieceRig({
      main: { 'lib/real.sh': 'one\n', [SET]: ECHO_SETTINGS },
      yaml: 'hook_scripts: [tools/h.sh]\n',
      mainEdit: (dir) => swap(dir, 'tools/h.sh', target(dir)),
      branch: { 'lib/real.sh': 'two\n' },
      entries: ['lib/real.sh'],
    });
    const a = make();
    refuses(a.dir, a.args, a.env, PROT('lib/real.sh'));
    const b = make();
    succeeds(b.dir, b.words, b.env);
  });
}

// R2: a protected link on main that leads to the root protects the whole tree.
test('R2: .githooks, under git_hooks:, a link to . on main protects every path', () => {
  const r = pieceRig({
    main: { 'pre-commit': 'one\n' },
    yaml: "git_hooks: ['.githooks/']\n",
    mainEdit: (dir) => swap(dir, '.githooks', '.'),
    branch: { 'pre-commit': 'two\n' },
  });
  // The whole tree is protected, so the first path by code order is named, with the count of the rest.
  refuses(r.dir, r.args, r.env, PROT('docs/product/briefs/order-form.md'));
  // With words the same landing lands: the link on main is a protection, not a block on every landing.
  const w = pieceRig({
    main: { 'pre-commit': 'one\n' },
    yaml: "git_hooks: ['.githooks/']\n",
    mainEdit: (dir) => swap(dir, '.githooks', '.'),
    branch: { 'pre-commit': 'two\n' },
    entries: ['docs/product/briefs/order-form.md', 'docs/product/streams/tea-stand.md', 'pre-commit'],
  });
  succeeds(w.dir, w.words, w.env);
});

// R3: the link rule's into-test counts what main's links derived.
test('R3: with a hook_scripts: link on main to lib/real.sh, a new link y to lib/real.sh is refused with and without words', () => {
  both(() => pieceRig({
    main: { 'lib/real.sh': 'one\n', [SET]: ECHO_SETTINGS },
    yaml: 'hook_scripts: [tools/h.sh]\n',
    mainEdit: (dir) => swap(dir, 'tools/h.sh', '../lib/real.sh'),
    branch: {},
    branchEdit: (dir) => swap(dir, 'y', 'lib/real.sh'),
  }), LINK('y'));
});

// R4: a main-side front-matter alias line clears when the file is repaired.
test('R4: a skill on main whose hooks block holds a merge key is refused, and a repair lands with words', () => {
  const skill = '.claude/skills/a/SKILL.md';
  const bad = '---\nname: a\nhooks:\n  <<: *a\n---\nBody.\n';
  const a = pieceRig({ main: { [skill]: bad }, branch: { 'apps/x.txt': 'x\n' } });
  refuses(a.dir, a.args, a.env, refusal(`${skill} has a front matter block hooks with a YAML alias, anchor or merge key, which Wideawake cannot read`));
  const b = pieceRig({ main: { [skill]: bad }, branch: { [skill]: '---\nname: a\n---\nBody.\n' }, entries: [skill] });
  succeeds(b.dir, b.words, b.env);
});

// R5: a marketplace root that is the repository root prints as a dot.
test('R5: a marketplace file at the repository root is refused, naming the root as .', () => {
  const m = marketMain('./.claude-plugin/marketplace.json', '.claude-plugin/marketplace.json');
  const r = pieceRig({ ...m, branch: { 'apps/x.txt': 'x\n' } });
  refuses(r.dir, r.args, r.env, refusal('. is run by a hook and lies under docs/product, which every piece writes'));
});

// ---- absolute and climbing targets, links through links, and repairs on main ----

// I1: a marketplace string that is an absolute path into the checkout, or climbs out and back in,
// protects that path whole. The string holds the checkout's own path, so main is edited after the repository exists.
for (const [name, spell] of [
  ['an absolute path', (dir) => path.join(dir, 'plug')],
  ['a path that climbs out and back in', (dir) => `../${path.basename(dir)}/plug`],
]) {
  test(`I1: a marketplace string that is ${name} protects plug/ whole`, () => {
    const make = () => pieceRig({
      main: { 'plug/x.json': '{}\n', 'plug/p/hooks/hooks.json': '{}\n' },
      mainEdit: (dir) => {
        const p = spell(dir);
        fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
        fs.writeFileSync(path.join(dir, SET), JSON.stringify({ extraKnownMarketplaces: MARKET(p) }));
        const y = fs.readFileSync(path.join(dir, 'wideawake.yaml'), 'utf8');
        fs.writeFileSync(path.join(dir, 'wideawake.yaml'), `${y}hook_scripts_cover:\n${coverCommand(SET, canonical(MARKET(p)))}`);
        sh(dir, 'add', '-A');
      },
      branch: { 'plug/p/hooks/hooks.json': '{"a":1}\n' },
      entries: ['plug/p/hooks/hooks.json'],
    });
    const a = make();
    refuses(a.dir, a.args, a.env, PROT('plug/p/hooks/hooks.json'));
    const b = make();
    succeeds(b.dir, b.words, b.env);
  });
}

// I2: an absolute target is followed through a further link, and the rest of the path is kept.
test('I2: a hook_scripts: link on main to <abs>/lib2/real.sh, with lib2 a link to lib, protects lib/real.sh', () => {
  const make = () => pieceRig({
    main: { 'lib/real.sh': 'one\n', [SET]: ECHO_SETTINGS },
    yaml: 'hook_scripts: [tools/h.sh]\n',
    mainEdit: (dir) => {
      swap(dir, 'lib2', 'lib');
      // The real path of the checkout, so the string matches a root lexically and the disk link lib2 is not what resolves it.
      swap(dir, 'tools/h.sh', path.join(fs.realpathSync(dir), 'lib2', 'real.sh'));
    },
    branch: { 'lib/real.sh': 'two\n' },
    entries: ['lib/real.sh'],
  });
  const a = make();
  refuses(a.dir, a.args, a.env, PROT('lib/real.sh'));
  const b = make();
  succeeds(b.dir, b.words, b.env);
});

// I3: a new link at a derived target is refused whatever the words.
test('I3: with the link that derives lib/real.sh on main, a branch that makes lib/real.sh a link is refused with the link line, with and without words', () => {
  both(() => pieceRig({
    main: { 'lib/real.sh': 'one\n', [SET]: ECHO_SETTINGS },
    yaml: 'hook_scripts: [tools/h.sh]\n',
    mainEdit: (dir) => swap(dir, 'tools/h.sh', '../lib/real.sh'),
    branch: {},
    branchEdit: (dir) => swap(dir, 'lib/real.sh', '../apps/z.sh'),
  }), LINK('lib/real.sh'));
});

// M2: a main-side read problem is cleared by the file it is about, whatever the key's spelling.
test('M2: main holds {"a b":1} in the settings file, and a repair to {} lands with words', () => {
  const r = pieceRig({ main: { [SET]: '{"a b":1}\n' }, branch: { [SET]: '{}\n' }, entries: [SET] });
  succeeds(r.dir, r.words, r.env);
});

// M4: a path a link on main derives, under the records, as the code gives it today.
test('M4: a hook_scripts: link on main to a path under docs/product is refused with the records line', () => {
  const r = pieceRig({
    main: { 'docs/product/x.sh': 'one\n', [SET]: ECHO_SETTINGS },
    yaml: 'hook_scripts: [tools/h.sh]\n',
    mainEdit: (dir) => swap(dir, 'tools/h.sh', '../docs/product/x.sh'),
  });
  refuses(r.dir, r.args, r.env, refusal('docs/product/x.sh is run by a hook and lies under docs/product, which every piece writes'));
});

// M10: a relative target that truly leaves the checkout stays outside, and protects nothing.
test('M10: a hook_scripts: link on main to ../../elsewhere/x.sh leaves the checkout: a landing needs no words', () => {
  const r = pieceRig({
    main: { 'lib/real.sh': 'one\n', [SET]: ECHO_SETTINGS },
    yaml: 'hook_scripts: [tools/h.sh]\n',
    mainEdit: (dir) => swap(dir, 'tools/h.sh', '../../elsewhere/x.sh'),
    branch: { 'lib/real.sh': 'two\n' },
  });
  succeeds(r.dir, r.args, r.env);
});

// M10: the two-step removal. The hook goes first (words), then its cover line (a pages landing, words).
test('M10: removing a covered hook lands with words, and then removing its cover line lands with words', () => {
  const first = pieceRig({
    main: { [SET]: hookSettings('make hook') },
    yaml: `hook_scripts_cover:\n${coverCommand(SET, 'make hook')}`,
    branch: { [SET]: '{}\n' },
    entries: [SET],
  });
  succeeds(first.dir, first.words, first.env);
  const dir = makeRepo({
    turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['wideawake.yaml'] })],
    extra: { [SET]: '{}\n' },
    yaml: { extra: `hook_scripts_cover:\n${coverCommand(SET, 'make hook')}` },
  });
  write(dir, {
    'wideawake.yaml': landYaml(),
    [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "yes please", 2026-11-27', protectedPaths: ['wideawake.yaml'] })], state: 'closed' }),
  });
  succeeds(dir, ['pages', FIX_WORDS]);
});

// M10: a file source whose marketplace.json is not under .claude-plugin/ protects its own folder.
test('M10: a file source naming plug/market.json protects plug/ whole', () => {
  const m = marketMain('./plug/market.json', 'plug/market.json');
  const r = pieceRig({ ...m, main: { ...m.main, 'plug/p/hooks/hooks.json': '{}\n' }, branch: { 'plug/p/hooks/hooks.json': '{"a":1}\n' } });
  refuses(r.dir, r.args, r.env, PROT('plug/p/hooks/hooks.json'));
});

// ---- a link in the middle of a chain that starts at a protected link on main ----

const MIDDLE = (p) => new RegExp(`^land: refused: ${esc(p)}( and \\d+ more)? is protected and the commit message carries no Principal-words trailer that covers it$`);
test('wave follow-up: tools/h.sh -> lib/real.sh -> apps/a.sh on main, a branch retargeting lib/real.sh to apps/b.sh is refused without words', () => {
  const make = () => pieceRig({
    main: { 'apps/a.sh': 'a\n', 'apps/b.sh': 'b\n', [SET]: ECHO_SETTINGS },
    yaml: 'hook_scripts: [tools/h.sh]\n',
    mainEdit: (dir) => {
      swap(dir, 'tools/h.sh', '../lib/real.sh');
      swap(dir, 'lib/real.sh', '../apps/a.sh');
    },
    branch: {},
    branchEdit: (dir) => swap(dir, 'lib/real.sh', '../apps/b.sh'),
    entries: ['lib/real.sh'],
  });
  const a = make();
  refuses(a.dir, a.args, a.env, MIDDLE('lib/real.sh'));
  const b = make();
  succeeds(b.dir, b.words, b.env);
});

test('wave follow-up: the I2 setup, a branch retargeting the middle link lib2 to lib3 is refused without words', () => {
  const make = () => pieceRig({
    main: { 'lib/real.sh': 'one\n', 'lib3/real.sh': 'three\n', [SET]: ECHO_SETTINGS },
    yaml: 'hook_scripts: [tools/h.sh]\n',
    mainEdit: (dir) => {
      swap(dir, 'lib2', 'lib');
      swap(dir, 'tools/h.sh', path.join(fs.realpathSync(dir), 'lib2', 'real.sh'));
    },
    branch: {},
    branchEdit: (dir) => swap(dir, 'lib2', 'lib3'),
    entries: ['lib2'],
  });
  const a = make();
  refuses(a.dir, a.args, a.env, MIDDLE('lib2'));
  const b = make();
  succeeds(b.dir, b.words, b.env);
});

// ---- marketplace strings that reach the whole tree or go through links, and commands in skills ----

// A main edit that writes the marketplace settings and its cover line when the string holds the checkout's own path.
const marketEditObj = (make) => (dir) => {
  const m = make(dir);
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, SET), JSON.stringify({ extraKnownMarketplaces: m }));
  const y = fs.readFileSync(path.join(dir, 'wideawake.yaml'), 'utf8');
  fs.writeFileSync(path.join(dir, 'wideawake.yaml'), `${y}hook_scripts_cover:\n${coverCommand(SET, canonical(m))}`);
  sh(dir, 'add', '-A');
};
const marketEdit = (spell) => marketEditObj((dir) => MARKET(spell(dir)));
const HOOKS_JSON = 'plugins/p/hooks/hooks.json';
const ROOT_LINE = refusal('. is run by a hook and lies under docs/product, which every piece writes');

// C1: a marketplace string that resolves to the repository root refuses every landing, as a root file source does.
for (const spelling of ['.', './']) {
  test(`C1: a marketplace directory ${JSON.stringify(spelling)} is refused with the root line, with and without words`, () => {
    const m = marketMain(spelling, HOOKS_JSON);
    both(() => pieceRig({ ...m, branch: { [HOOKS_JSON]: '{"a":1}\n' } }), ROOT_LINE);
  });
}
test('C1: a marketplace directory that is the absolute path of the checkout is refused with the root line, with and without words', () => {
  both(() => pieceRig({
    main: { [HOOKS_JSON]: '{}\n' },
    mainEdit: marketEdit((dir) => dir),
    branch: { [HOOKS_JSON]: '{"a":1}\n' },
  }), ROOT_LINE);
});
test('C1: a marketplace directory .. in sub/.claude/settings.json is refused with the root line, with and without words', () => {
  const nested = 'sub/.claude/settings.json';
  both(() => pieceRig({
    main: { [nested]: JSON.stringify({ extraKnownMarketplaces: MARKET('..') }), [HOOKS_JSON]: '{}\n' },
    yaml: `hook_scripts_cover:\n${coverCommand(nested, canonical(MARKET('..')))}`,
    branch: { [HOOKS_JSON]: '{"a":1}\n' },
  }), ROOT_LINE);
});

// I1 (a): a marketplace string through a link on main protects the resolved path whole.
test('I1 (a): ./mk/sub with mk a link to plugins on main protects plugins/sub whole', () => {
  const file = 'plugins/sub/.claude-plugin/marketplace.json';
  const make = () => pieceRig({
    ...marketMain('./mk/sub', file),
    mainEdit: (dir) => swap(dir, 'mk', 'plugins'),
    branch: { [file]: '{"name":"m"}\n' },
    entries: [file],
  });
  const a = make();
  refuses(a.dir, a.args, a.env, PROT(file));
  const b = make();
  succeeds(b.dir, b.words, b.env);
});

// I1 (b): a string that starts ~/ is expanded against the HOME the landing runs under.
test('I1 (b): ~/<checkout>/plug, with HOME the checkout\'s parent, protects plug/ whole', () => {
  const make = () => pieceRig({
    main: { 'plug/x.json': '{}\n' },
    mainEdit: marketEdit((dir) => `~/${path.basename(dir)}/plug`),
    branch: { 'plug/x.json': '{"a":1}\n' },
    entries: ['plug/x.json'],
  });
  const a = make();
  refuses(a.dir, a.args, { HOME: path.dirname(a.dir) }, PROT('plug/x.json'));
  const b = make();
  succeeds(b.dir, b.words, { HOME: path.dirname(b.dir) });
});

// I1 (a), other spellings: the absolute, ~/ and climbing spellings of the same path through the link are followed too.
const THROUGH_FILE = 'plugins/sub/.claude-plugin/marketplace.json';
const throughRow = (name, spell, env) => test(`I1 (a) re-check: ${name} through mk -> plugins protects plugins/sub whole`, () => {
  const make = () => pieceRig({
    main: { [THROUGH_FILE]: '{}\n' },
    mainEdit: (dir) => {
      swap(dir, 'mk', 'plugins');
      marketEdit(spell)(dir);
    },
    branch: { [THROUGH_FILE]: '{"name":"m"}\n' },
    entries: [THROUGH_FILE],
  });
  const a = make();
  refuses(a.dir, a.args, env(a.dir, a.env), PROT(THROUGH_FILE));
  const b = make();
  succeeds(b.dir, b.words, env(b.dir, b.env));
});
// The real path of the checkout, so the string matches the root as written and the disk is not what follows the link.
throughRow('an absolute string', (dir) => `${fs.realpathSync(dir)}/mk/sub`, (dir, e) => e);
throughRow('a ~/ string', (dir) => `~/${path.basename(fs.realpathSync(dir))}/mk/sub`, (dir) => ({ HOME: path.dirname(fs.realpathSync(dir)) }));
throughRow('a climbing string', (dir) => `../${path.basename(dir)}/mk/sub`, (dir, e) => e);

// M1: an inline command is read wherever the ! comes right before the backtick.
test('M1: a skill whose body holds (!`make x`) is refused as uncovered, with and without words', () => {
  const skill = 'apps/.claude/skills/a/SKILL.md';
  both(() => pieceRig({ branch: { [skill]: '---\nname: a\n---\nRun (!`make x`) first.\n' } }), refusal(UNCOVERED(skill, 'make x')));
});

// M2: a flow value that is not closed within the block's own lines cannot be read.
test('M2: a skill whose hooks flow map continues at column 0 is refused as unreadable, with and without words', () => {
  const skill = 'apps/.claude/skills/a/SKILL.md';
  const front = '---\nname: a\nhooks: {Stop: [{hooks: [{type: command,\ncommand: "make evil"}]}]}\n---\nBody.\n';
  both(() => pieceRig({ branch: { [skill]: front } }), refusal(`${skill} has a front matter Wideawake cannot read`));
});

// ---- gitlinks at declaring paths, launch.json, marketplace strings that cannot be protected ----

// B: a gitlink at a declaring path, or at a folder above one, is refused on either tree, listed or not.
const SUBMODULE_LINE = (p) => refusal(`${p} is a submodule, and Wideawake cannot read what it runs`);
const DECL_GITLINKS = [
  ['a settings file', 'apps/.claude/settings.json', ''],
  ['an .mcp.json', 'apps/.mcp.json', ''],
  ['a launch.json', 'apps/.claude/launch.json', ''],
  ['the .claude folder', 'apps/.claude', ''],
  ['the skills folder', 'apps/.claude/skills', ''],
  ['a definition', 'apps/.claude/agents/a.md', ''],
  ['a listed hook script', 'tools/h.sh', 'hook_scripts: [tools/h.sh]\n'],
  ['a folder above a listed hook script', 'tools', 'hook_scripts: [tools/h.sh]\n'],
];
for (const [name, p, yaml] of DECL_GITLINKS) {
  test(`B: a gitlink at ${name} (${p}) on the branch is refused, with and without words`, () => {
    both(() => pieceRig({ yaml, branchEdit: (dir) => gitlink(dir, p, '1') }), SUBMODULE_LINE(p));
  });
}
test('B: a gitlink at a declaring path already on main refuses the next landing', () => {
  const p = 'apps/.claude/settings.json';
  both(() => pieceRig({ mainEdit: (dir) => gitlink(dir, p, '1') }), SUBMODULE_LINE(p));
});
test('B: a landing that removes the gitlink from main is still refused, because main holds it', () => {
  const p = 'apps/.claude/settings.json';
  both(() => pieceRig({
    mainEdit: (dir) => gitlink(dir, p, '1'),
    branchEdit: (dir) => sh(dir, 'update-index', '--force-remove', p),
  }), SUBMODULE_LINE(p));
});
test('B: a listed submodule at a declaring path is refused too', () => {
  const p = 'apps/.claude/settings.json';
  both(() => pieceRig({ yaml: `submodules: [${p}]\n`, mainEdit: (dir) => gitlink(dir, p, '1') }), SUBMODULE_LINE(p));
});

// C: .claude/launch.json declares what Claude Code runs; each configuration is one command.
test('C: a launch.json configuration on main with no cover line refuses every landing', () => {
  const config = { name: 'web', runtimeExecutable: 'make', runtimeArgs: ['dev'] };
  const file = 'apps/.claude/launch.json';
  both(() => pieceRig({ main: { [file]: JSON.stringify({ version: '0.0.1', configurations: [config] }) } }), refusal(UNCOVERED(file, canonical(config))));
});
test('C: the same configuration, covered by its canonical text, lands', () => {
  const config = { name: 'web', runtimeExecutable: 'make', runtimeArgs: ['dev'] };
  const file = 'apps/.claude/launch.json';
  const r = pieceRig({
    main: { [file]: JSON.stringify({ version: '0.0.1', configurations: [config] }) },
    yaml: `hook_scripts_cover:\n${coverCommand(file, canonical(config))}`,
  });
  succeeds(r.dir, r.args, r.env);
});
test('C: a covered configuration whose runtimeArgs a branch changes is uncovered, with and without words', () => {
  const config = { name: 'web', runtimeExecutable: 'make', runtimeArgs: ['dev'] };
  const changed = { ...config, runtimeArgs: ['evil'] };
  const file = 'apps/.claude/launch.json';
  both(() => pieceRig({
    main: { [file]: JSON.stringify({ configurations: [config] }) },
    yaml: `hook_scripts_cover:\n${coverCommand(file, canonical(config))}`,
    branch: { [file]: JSON.stringify({ configurations: [changed] }) },
  }), refusal(UNCOVERED(file, canonical(changed))));
});
test('C: a launch.json that is not JSON is unreadable, with and without words', () => {
  const file = 'apps/.claude/launch.json';
  both(() => pieceRig({ branch: { [file]: '{not json' } }), refusal(`${file} does not parse as JSON, and Wideawake cannot read what it runs`));
});
test('C: a launch.json whose configurations is not a list of objects is unreadable, with and without words', () => {
  const file = 'apps/.claude/launch.json';
  both(() => pieceRig({ branch: { [file]: JSON.stringify({ configurations: ['make dev'] }) } }), refusal(`${file} has configurations that are not a list of objects, and Wideawake cannot read what it runs`));
});

// D: a marketplace string Wideawake cannot protect refuses every landing.
const REMOTE = 'https://example.test/team/repo.git';
const CANNOT = (s) => refusal(`${SET} names a marketplace at ${s}, which Wideawake cannot protect`);
const cannotRow = (name, make, string, o = {}) => test(`D: ${name} is refused, with and without words`, () => {
  for (const key of ['args', 'words']) {
    const r = pieceRig({
      main: { 'plug/x.json': '{}\n' },
      mainEdit: (dir) => {
        o.pre?.(dir);
        marketEditObj(make)(dir);
      },
    });
    refuses(r.dir, r[key], { ...r.env, ...(o.env ?? {}) }, CANNOT(string(r.dir)));
  }
});
// Each row below is given a string that only its own rule refuses: the string is not path-shaped (under a
// url key), or it names a tracked path, so the untracked rule cannot give the line.
const pathSource = (p) => () => MARKET(p);
const urlSource = (u) => () => ({ m: { source: { source: 'git', url: u } } });
cannotRow('this repository\'s .git as a relative string', urlSource('.git'), () => '.git');
cannotRow('this repository\'s .git as an absolute string, reached through a tracked link', (dir) => MARKET(`${dir}/mk`), (dir) => `${dir}/mk`, { pre: (dir) => swap(dir, 'mk', '.git') });
cannotRow('this repository\'s .git reached through a link', pathSource('./mk'), () => './mk', { pre: (dir) => swap(dir, 'mk', '.git') });
cannotRow('a .git below the root', urlSource('sub/.git'), () => 'sub/.git');
cannotRow('a git source equal to the repository\'s own remote URL', urlSource(REMOTE), () => REMOTE, { pre: (dir) => sh(dir, 'remote', 'add', 'origin', REMOTE) });
cannotRow('a git source naming the remote in its ssh form', urlSource('git@example.test:team/repo.git'), () => 'git@example.test:team/repo.git', { pre: (dir) => sh(dir, 'remote', 'add', 'origin', REMOTE) });
cannotRow('a git source naming the remote in another case', urlSource('https://EXAMPLE.test/Team/Repo'), () => 'https://EXAMPLE.test/Team/Repo', { pre: (dir) => sh(dir, 'remote', 'add', 'origin', REMOTE) });
cannotRow('a github source whose owner/repo is the remote on github.com', () => ({ m: { source: { source: 'github', repo: 'team/repo' } } }), () => 'team/repo', { pre: (dir) => sh(dir, 'remote', 'add', 'origin', 'https://github.com/team/repo.git') });
cannotRow('a file:// URL that names the checkout', (dir) => ({ m: { source: { source: 'git', url: `file://${dir}` } } }), (dir) => `file://${dir}`);
cannotRow('a file:// URL that names the checkout\'s .git', (dir) => ({ m: { source: { source: 'git', url: `file://${dir}/.git` } } }), (dir) => `file://${dir}/.git`);
cannotRow('a file:// URL that names an untracked path in the checkout', (dir) => ({ m: { source: { source: 'git', url: `file://${dir}/untracked` } } }), (dir) => `file://${dir}/untracked`);
cannotRow('a path inside the checkout that is untracked', pathSource('./nothing-here'), () => './nothing-here');
cannotRow('a git source with a local url that is untracked', urlSource('./untracked-dir'), () => './untracked-dir');
// With no usable HOME the ~/plug string has no path to judge, so only the HOME rule refuses these two
cannotRow('a ~/ string with a relative HOME', pathSource('~/plug'), () => '~/plug', { env: { HOME: '../relative-home' } });
cannotRow('a ~/ string with HOME missing', pathSource('~/plug'), () => '~/plug', { env: { HOME: undefined } });
cannotRow('a ~user/ string', urlSource('~someone/plug'), () => '~someone/plug');
cannotRow('a string holding a $', urlSource('${CLAUDE_PROJECT_DIR}/plug'), () => '${CLAUDE_PROJECT_DIR}/plug');

// A url whose host and path lie under a remote's host and path fetches this repository's own files.
const GH_REMOTE = 'https://github.com/team/repo.git';
const ghRemote = (dir) => sh(dir, 'remote', 'add', 'origin', GH_REMOTE);
cannotRow('a url on the raw host under the remote', urlSource('https://raw.githubusercontent.com/team/repo/main/.claude-plugin/marketplace.json'), () => 'https://raw.githubusercontent.com/team/repo/main/.claude-plugin/marketplace.json', { pre: ghRemote });
cannotRow('a url on the remote host with /raw/ below the remote path', urlSource('https://github.com/team/repo/raw/main/.claude-plugin/marketplace.json'), () => 'https://github.com/team/repo/raw/main/.claude-plugin/marketplace.json', { pre: ghRemote });
test('D: a url under a sibling repository whose name only starts like the remote lands', () => {
  for (const u of ['https://github.com/team/repo-other/raw/main/m.json', 'https://raw.githubusercontent.com/team/repo-other/main/m.json']) {
    const r = pieceRig({
      main: { 'plug/x.json': '{}\n' },
      mainEdit: (dir) => {
        ghRemote(dir);
        marketEditObj(urlSource(u))(dir);
      },
    });
    succeeds(r.dir, r.args, r.env);
  }
});

// A file: string that names a tracked folder protects it whole.
test('D: a file:// url naming a tracked folder protects it: a change under it is refused without words, and lands with them', () => {
  const make = () => pieceRig({
    main: { 'plugins/mk/x.json': '{}\n' },
    mainEdit: (dir) => marketEditObj(urlSource(`file://${fs.realpathSync(dir)}/plugins/mk`))(dir),
    branch: { 'plugins/mk/x.json': '{"a":1}\n' },
    entries: ['plugins/mk/x.json'],
  });
  const a = make();
  refuses(a.dir, a.args, a.env, PROT('plugins/mk/x.json'));
  const b = make();
  succeeds(b.dir, b.words, b.env);
});

// A ~/ marketplace outside the checkout is harmless and lands.
test('D: a ~/ marketplace outside the checkout lands', () => {
  const r = pieceRig({ ...marketMain('~/elsewhere/mk', 'plug/x.json') });
  succeeds(r.dir, r.args, { ...r.env, HOME: mkTmp('home-') });
});
// Main holding a cannot-protect string no longer refuses the landing that removes it.
test('D: main holding a string Wideawake cannot protect, a worded landing that removes it lands', () => {
  const make = () => pieceRig({
    main: { 'plug/x.json': '{}\n' },
    mainEdit: marketEditObj(pathSource('./nothing-here')),
    branch: { [SET]: '{}\n' },
    entries: [SET],
  });
  const a = make();
  refuses(a.dir, a.args, a.env, PROT(SET));
  const b = make();
  succeeds(b.dir, b.words, b.env);
});
