// The hook rule in every landing. What a tree makes Claude Code run needs a
// cover line, links into protected paths are refused, gitlinks must be listed, and an attribute change
// to a protected path counts as a change to it. Throwaway repositories and made-up data only.
//
// A pages landing carries only pages, so a row that needs a path outside the pages (a change under
// apps/, tools/, plug/, a link, a gitlink) runs in the forms that can carry it: the piece landing, and
// where the row says so the prd, design, outside and upgrade forms with the change that form carries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { write, refuses, succeeds, landYaml, makeRepo, turn, brief, porcelain, BRIEF } from './land-kit.mjs';
import {
  SET, refusal, PROT, UNCOVERED, hookSettings, coverCommand, VARIANTS, pieceRig, rig, TWO_FORMS, FIX_WORDS, marketMain,
} from './hook-land-kit.mjs';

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
  // the refusal names the path that sorts first
  refuses(r.dir, r.args, r.env, PROT(['tools/h.sh', 'wideawake.yaml'].sort()[0]));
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
