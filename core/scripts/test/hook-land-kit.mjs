// What the hook-land test files share: the texts of the refusals, the ways to declare a hook, and a
// repository with a landing for each form.
import fs from 'node:fs';
import path from 'node:path';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { canonical, valueSha256 } from '../lib/hook-decls.mjs';
import {
  mkTmp, sh, write, landYaml, makeRepo, designRepo, prdBranchRepo, principalTurn, turn, row, AGREED, DOC,
  PRINCIPAL_ANSWER,
} from './land-kit.mjs';
import { tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { PROJECT_CHECK, holdScripts } from './handover-kit.mjs';
import { askMove } from './move-kit.mjs';

export const WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
export const LAND_WORDS = `Land order form\n\n${WORDS}`;
export const SET = '.claude/settings.json';
export const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const refusal = (text) => new RegExp(`^land: refused: ${esc(text)}$`);
export const PROT = (p) => new RegExp(`^land: refused: ${esc(p)}( and \\d+ more)? is protected and the commit message carries no Principal-words trailer that covers it$`);
export const UNCOVERED = (file, text) => `${file} runs ${JSON.stringify(text)}, which no hook_scripts_cover: line covers`;

// ---- fixtures ----

export const hookSettings = (c) => JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: c }] }] } });
export const coverCommand = (file, text) => `  - file: ${file}\n    command: ${JSON.stringify(text)}\n`;
export const coverEnv = (file, name, value) => `  - file: ${file}\n    env: ${name}\n    value_sha256: ${JSON.stringify(valueSha256(value))}\n`;
export const pageFor = (yamlExtra) => placeRuleBlock('intro\n', readProject(landYaml({ extra: yamlExtra })).value).value;

export const commandVariant = (text) => ({
  name: `a hook command ${text}`,
  files: { [SET]: hookSettings(text) },
  line: UNCOVERED(SET, text),
  cover: `hook_scripts_cover:\n${coverCommand(SET, text)}`,
});
export const SERVER = canonical({ command: 'tools/srv.sh' });
export const FRONT = 'hooks:\n Stop: "make x"';
export const VARIANTS = [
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
export function pieceRig(o = {}) {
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

export const OLD_HASH = `sha256:${'a'.repeat(64)}`;
export const UPGRADE_MESSAGE = 'Move to a new version\n\nPrincipal-words: order-form#T1: "yes" (2026-11-22)\n';
export const OUTSIDE_MESSAGE = 'Add the proof of concept\n\nReviewed-by: Test Lead';
export const ownEnv = () => ({ HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });

// One landing of each form, with the case's files on main (o.main) and lines in the project file (o.yaml).
export function rig(form, o = {}) {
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
      const y = `${landYaml({ check: PROJECT_CHECK })
        .replace(/^wideawake: .*$/m, 'wideawake: 0.1.0   # pinned here')
        .replace(/^core_hash: .*$/m, `core_hash: ${OLD_HASH}  # of that version`)}${yaml}`;
      const page = placeRuleBlock('# Rules\n\nPlain text of the project.\n', readProject(y).value).value;
      const dir = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] })], extra: { 'wideawake.yaml': y, 'CLAUDE.md': page, ...main } });
      holdScripts(dir);
      askMove(dir, { cur: '0.1.0', to: '0.1.1', hash: copy.hash, protectedPaths: ['CLAUDE.md', 'wideawake.yaml'], name: 'order-form', day: '2026-11-22' });
      const file = path.join(mkTmp('msg-'), 'message.txt');
      fs.writeFileSync(file, UPGRADE_MESSAGE);
      return { dir, args: ['upgrade', '0.1.1', '--from', upstream, '-F', file], env: { HOME: home, TMPDIR: tmp, XDG_CONFIG_HOME: mkTmp('xdg-') } };
    }
    default:
      throw new Error(form);
  }
}
export const TWO_FORMS = ['piece', 'pages'];

// ---- fixing main ----

// The project file is a page, so this one lands for real through land pages, with a fresh answered turn.
export const FIX_WORDS = 'Add the cover line\n\nPrincipal-words: order-form#T1: "yes please" (2026-11-27)';

// ---- records ----

export const MARKET = (p) => ({ m: { source: { source: 'directory', path: p } } });
export const marketMain = (p, file) => ({
  main: { [SET]: JSON.stringify({ extraKnownMarketplaces: MARKET(p) }), [file]: '{}\n' },
  yaml: `hook_scripts_cover:\n${coverCommand(SET, canonical(MARKET(p)))}`,
});
