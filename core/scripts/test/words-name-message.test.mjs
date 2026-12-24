// The landing message's list: each landing that changes a protected path
// carries, as its own paragraph above the trailers, the protected paths it lands and the turn that
// named each. Unit rows on the two helpers, then end-to-end rows through the landing's test entry in
// throwaway repositories (piece, pages and upgrade forms), then the rows where nothing is listed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import * as landing from '../lib/landing.mjs';
import { tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { PROJECT_CHECK, holdScripts } from './handover-kit.mjs';
import {
  mkTmp, sh, write, refuses, succeeds, landYaml, makeRepo, pieceRepo, designRepo, prdBranchRepo, message,
  turn, brief, porcelain, head, PRINCIPAL_ANSWER, BRIEF,
} from './land-kit.mjs';
import { askMove } from './move-kit.mjs';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

const HEADLINE = "Protected paths landed, each named by the principal's turn:";
const NOTE = (...lines) => [HEADLINE, ...lines.map(([p, turns]) => `- ${p} (${turns.join(', ')})`)].join('\n');
const WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const WORDS_T2 = 'Principal-words: order-form#T2: "go on" (2026-11-22)';
const T2_ANSWER = 'Marlo, "go on", 2026-11-22';
const LAND_WORDS = `Land order form\n\n${WORDS}`;
const HOOK = '.claude/hooks/x.sh';
const HOOK2 = '.claude/hooks/y.sh';
const T1 = 'order-form#T1';
const T2 = 'order-form#T2';
const NOT_NAMED = (p, more = '') => new RegExp(`^land: refused: ${esc(p)}${more ? ` and ${more} more` : ''} is protected and no turn on main covered by this landing's Principal-words trailers names it$`);

// The trailers of a message, as git reads them.
function trailersOf(text) {
  const cwd = mkTmp('tr-');
  const r = spawnSync('git', ['interpret-trailers', '--parse', '--no-divider'], {
    input: text, encoding: 'utf8', cwd, env: { ...cleanEnvCarryingNothing(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CEILING_DIRECTORIES: path.dirname(cwd) },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

// ---- the two helpers ----

test('protectedNote: null for an empty map', () => {
  assert.equal(landing.protectedNote(new Map()), null);
});

test('protectedNote: the line, then one line per path in code order, turns in the map order, no trailing newline', () => {
  const named = new Map([['wideawake.yaml', [T1]], ['CLAUDE.md', [T1, T2]], ['.claude/hooks/x.sh', [T2]]]);
  assert.equal(landing.protectedNote(named), NOTE(['.claude/hooks/x.sh', [T2]], ['CLAUDE.md', [T1, T2]], ['wideawake.yaml', [T1]]));
  assert.ok(!landing.protectedNote(named).endsWith('\n'));
});

test('withProtectedNote: an empty map returns the message as it is', () => {
  for (const m of ['Head', 'Head\n\nbody\n\nPrincipal-words: a#T1: "x" (2026-11-22)', 'Head\n\nbody\n']) {
    assert.equal(landing.withProtectedNote(m, new Map()), m);
  }
});

test('withProtectedNote: the note is its own paragraph before the trailers paragraph', () => {
  const named = new Map([[HOOK, [T1]]]);
  const note = NOTE([HOOK, [T1]]);
  assert.equal(landing.withProtectedNote(`Head\n\nbody\n\n${WORDS}`, named), `Head\n\nbody\n\n${note}\n\n${WORDS}`);
  assert.equal(landing.withProtectedNote(`Head\n\n${WORDS}`, named), `Head\n\n${note}\n\n${WORDS}`);
});

test('withProtectedNote: with no trailers paragraph the note is appended as the last paragraph', () => {
  const named = new Map([[HOOK, [T1]]]);
  const note = NOTE([HOOK, [T1]]);
  assert.equal(landing.withProtectedNote('Head\n\nbody', named), `Head\n\nbody\n\n${note}`);
  assert.equal(landing.withProtectedNote('Head', named), `Head\n\n${note}`);
});

test('withProtectedNote: a path holding a colon and a space adds no trailer', () => {
  const named = new Map([['scripts/x: y', [T1]], ['scripts/Principal-words: z', [T1]]]);
  for (const m of [`Head\n\n${WORDS}`, 'Head\n\nbody']) {
    assert.equal(trailersOf(landing.withProtectedNote(m, named)), trailersOf(m));
  }
});

const CHANGES_TRAILERS = 'the protected list would change the trailers of the landing message';
const WITH_COMMENT = `Land order form\n\n${WORDS}\n\n# c`;

test('withProtectedNote: a note that would change the trailers is refused (a comment paragraph after the trailer)', () => {
  const named = new Map([[HOOK, [T1]]]);
  const m = `Head\n\nPrincipal-words: a#T1: "x" (2026-11-22)\n\n# c`;
  assert.throws(() => landing.withProtectedNote(m, named), (e) => e.message === `refused: ${CHANGES_TRAILERS}`);
});

// A protected path holding a line break or control character cannot be listed: the landing is refused.
const NL = String.fromCharCode(10);
const CONTROL = String.fromCharCode(1);
const CANNOT_LIST = (p) => `refused: ${JSON.stringify(p)} is protected and holds a line break or control character, which the landing message cannot list`;

test('protectedNote: a path holding a line break or a control character is refused', () => {
  for (const p of [`scripts/a${NL}b`, `scripts/a${CONTROL}b`]) {
    const named = new Map([[HOOK, [T1]], [p, [T1]]]);
    assert.throws(() => landing.protectedNote(named), (e) => e.message === CANNOT_LIST(p));
    assert.throws(() => landing.withProtectedNote(`Head\n\n${WORDS}`, named), (e) => e.message === CANNOT_LIST(p));
  }
});

// ---- piece landings ----

const naming = (field, answer = PRINCIPAL_ANSWER) => turn(1, { needs: 'Marlo', answer, protectedPaths: field });
function pieceRig({ turns, files }) {
  const dir = pieceRepo({ turns, tail: [], extra: { 'scripts/land': 'one\n' } });
  sh(dir, 'checkout', '-q', 'piece/order-form');
  write(dir, files);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'change');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', '-f', 'main');
  sh(dir, 'reset', '-q', '--hard');
  return dir;
}
const RULINGS_PART = 'Rulings: order-form\nUse whole pence.';
const trimmed = (dir) => message(dir).trimEnd();

test('the message lists each landed protected path with its turn (piece)', () => {
  const dir = pieceRig({ turns: [naming([HOOK, 'scripts/land'])], files: { [HOOK]: 'new\n', 'scripts/land': 'two\n' } });
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.equal(porcelain(dir), '');
  const note = NOTE([HOOK, [T1]], ['scripts/land', [T1]]);
  assert.equal(trimmed(dir), `Land order form\n\n${RULINGS_PART}\n\n${note}\n\n${WORDS}`);
  assert.equal(trailersOf(message(dir)), trailersOf(LAND_WORDS));
});

test('a path named by two turns lists both (piece)', () => {
  const turns = [naming([HOOK]), turn(2, { needs: 'Marlo', answer: T2_ANSWER, protectedPaths: [HOOK] })];
  const dir = pieceRig({ turns, files: { [HOOK]: 'new\n' } });
  const lead = `Land order form\n\n${WORDS}\n${WORDS_T2}`;
  succeeds(dir, ['piece', 'order-form', '-m', lead]);
  assert.equal(trimmed(dir), `Land order form\n\n${RULINGS_PART}\n\n${NOTE([HOOK, [T1, T2]])}\n\n${WORDS}\n${WORDS_T2}`);
  assert.equal(trailersOf(message(dir)), trailersOf(lead));
});

test('the note cannot add a trailer: a protected path whose name holds a colon and a space (piece)', () => {
  const p = 'scripts/x: y';
  const dir = pieceRig({ turns: [naming([p])], files: { [p]: 'new\n' } });
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.ok(message(dir).includes(`- ${p} (${T1})`), message(dir));
  assert.equal(trailersOf(message(dir)), trailersOf(LAND_WORDS));
  assert.equal(sh(dir, 'log', '-1', '--format=%(trailers:only,unfold)').trim(), `Principal-words: ${T1}: "ship it" (2026-11-22)`);
});

test('a piece landing whose message ends in a comment paragraph after its trailer is refused, the checkout untouched', () => {
  const dir = pieceRig({ turns: [naming([HOOK])], files: { [HOOK]: 'new\n' } });
  refuses(dir, ['piece', 'order-form', '-m', WITH_COMMENT], {}, new RegExp(`^land: refused: ${esc(CHANGES_TRAILERS)}$`));
});

test('the note cannot add a trailer: a path named Principal-words: x under scripts (piece, committed trailers)', () => {
  const p = 'scripts/Principal-words: x';
  const dir = pieceRig({ turns: [naming([p])], files: { [p]: 'new\n' } });
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.ok(message(dir).includes(`- ${p} (${T1})`), message(dir));
  assert.equal(trailersOf(message(dir)), trailersOf(LAND_WORDS));
});

test('a piece landing of a protected path holding a line break is refused, the checkout untouched', () => {
  const p = `.claude/hooks/a${NL}b.sh`;
  const dir = pieceRig({ turns: [naming(['.claude/hooks/'])], files: { [p]: 'new\n' } });
  const h = head(dir);
  refuses(dir, ['piece', 'order-form', '-m', LAND_WORDS], {}, new RegExp(`^land: ${esc(CANNOT_LIST(p))}$`));
  assert.equal(head(dir), h);
});

test('a piece landing with a protected path not named is refused as before (no commit, no note)', () => {
  const dir = pieceRig({ turns: [naming([HOOK])], files: { [HOOK]: 'new\n', 'scripts/land': 'two\n' } });
  const h = head(dir);
  refuses(dir, ['piece', 'order-form', '-m', LAND_WORDS], {}, NOT_NAMED('scripts/land'));
  assert.equal(head(dir), h);
});

test('a covering turn on main that names nothing is refused with the second line (piece)', () => {
  const dir = pieceRig({ turns: [naming(undefined)], files: { 'scripts/land': 'two\n', 'scripts/x': 'new\n' } });
  const h = head(dir);
  refuses(dir, ['piece', 'order-form', '-m', LAND_WORDS], {}, NOT_NAMED('scripts/land', '1'));
  assert.equal(head(dir), h);
});

// ---- pages ----

const LEAD = 'docs/product/lead.md';
const open = (field) => turn(1, { needs: 'Marlo', answer: '', protectedPaths: field });
function pagesRig({ field, protectedList }) {
  const dir = makeRepo({ yaml: { protectedList }, turns: [open(field)] });
  write(dir, { [BRIEF]: brief({ turns: [naming(field)], state: 'closed' }), [LEAD]: '# Lead\n' });
  return dir;
}

test('the message lists each landed protected path with its turn (pages)', () => {
  const dir = pagesRig({ field: [LEAD], protectedList: ['scripts/', 'CLAUDE.md', LEAD] });
  succeeds(dir, ['pages', '-m', `Land pages\n\n${WORDS}`]);
  assert.equal(porcelain(dir), '');
  assert.equal(trimmed(dir), `Land pages\n\n${NOTE([LEAD, [T1]])}\n\n${WORDS}`);
  assert.equal(trailersOf(message(dir)), trailersOf(`Land pages\n\n${WORDS}`));
});

test('a landing with no protected change keeps its message byte for byte (pages)', () => {
  const dir = pagesRig({ field: undefined, protectedList: ['scripts/', 'CLAUDE.md'] });
  const msg = `Land pages\n\n${WORDS}`;
  succeeds(dir, ['pages', '-m', msg]);
  assert.equal(trimmed(dir), msg);
});

// ---- design and prd: no brief can close in them, so no protected path lands there; the message stays ----

test('a landing with no protected change keeps its message byte for byte (design)', () => {
  const dir = designRepo();
  const msg = 'Land the order form design\n\nA short body.';
  succeeds(dir, ['design', 'order-form', '-m', msg]);
  assert.equal(trimmed(dir), msg);
});

test('a landing with no protected change keeps its message byte for byte (prd)', () => {
  const dir = prdBranchRepo();
  const msg = 'Land the tea stand PRD\n\nA short body.';
  succeeds(dir, ['prd', 'tea-stand', '-m', msg]);
  assert.equal(trimmed(dir), msg);
});

// ---- upgrade ----

const OLD_HASH = `sha256:${'a'.repeat(64)}`;
const PAGE = '# Rules\n\nPlain text of the project.\n';
const yamlOn = (version) => landYaml({ check: PROJECT_CHECK })
  .replace(/^wideawake: .*$/m, `wideawake: ${version}   # pinned here`)
  .replace(/^core_hash: .*$/m, `core_hash: ${OLD_HASH}  # of that version`);
const pageFor = (yaml) => placeRuleBlock(PAGE, readProject(yaml).value).value;

// A project on 0.1.0 with the principal's turn T1 unanswered on main (naming `field`), a stand-in home
// holding 0.1.1, and a wideawake repository whose change log has an entry for it.
function upgradeScenario(field) {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.1', {});
  const upstream = wideawakeRepo([{ version: '0.1.1', hash: copy.hash }], {});
  const yaml = yamlOn('0.1.0');
  const dir = makeRepo({
    turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: field })],
    extra: { 'wideawake.yaml': yaml, 'CLAUDE.md': pageFor(yaml) },
  });
  holdScripts(dir);
  const words = askMove(dir, { cur: '0.1.0', to: '0.1.1', hash: copy.hash, protectedPaths: field ?? [], name: 'order-form', day: '2026-11-22' });
  return { dir, upstream, copy, words, env: { HOME: home, TMPDIR: tmp }, msgs: mkTmp('msg-') };
}
function upgradeArgv(s) {
  const file = path.join(s.msgs, 'message.txt');
  fs.writeFileSync(file, `Move to a new version\n\n${s.words}\n`);
  return ['upgrade', '0.1.1', '--from', s.upstream, '-F', file];
}

test('upgrade needs naming: a covering trailer and a turn that names nothing is refused as not asking this move', () => {
  const s = upgradeScenario(undefined);
  refuses(s.dir, upgradeArgv(s), s.env, /^land: refused: the brief order-form does not ask this move; plan-upgrade prints it$/);
});

test('the message lists each landed protected path with its turn (upgrade)', () => {
  const s = upgradeScenario(['wideawake.yaml', 'CLAUDE.md']);
  succeeds(s.dir, upgradeArgv(s), s.env);
  assert.equal(porcelain(s.dir), '');
  const msg = message(s.dir).trimEnd();
  assert.ok(msg.endsWith(`\n\n${NOTE(['CLAUDE.md', [T1]], ['wideawake.yaml', [T1]])}\n\n${s.words}`), msg);
  assert.ok(msg.startsWith(`Move to a new version\n\nUpgrade: 0.1.0 (${OLD_HASH}) to 0.1.1 (${s.copy.hash}), from the change log on ${s.upstream}'s main.\n\n${HEADLINE}`), msg);
  assert.equal(trailersOf(message(s.dir)), trailersOf(`Move to a new version\n\n${s.words}\n`));
});

test('upgrade: a naming turn that lists only wideawake.yaml is refused as not asking this move', () => {
  const s = upgradeScenario(['wideawake.yaml']);
  refuses(s.dir, upgradeArgv(s), s.env, /^land: refused: the brief order-form does not ask this move; plan-upgrade prints it$/);
});

// ---- a second path through the same helper ----

test('two protected paths, each its own line, in code order (piece)', () => {
  const dir = pieceRig({ turns: [naming([HOOK2, HOOK])], files: { [HOOK2]: 'new\n', [HOOK]: 'new\n' } });
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.ok(message(dir).includes(`${NOTE([HOOK, [T1]], [HOOK2, [T1]])}\n\n${WORDS}`), message(dir));
});
