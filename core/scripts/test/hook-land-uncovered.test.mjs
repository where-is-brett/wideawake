// The rows of hook-land.test.mjs about a project without hooks, the first project's shape, and a
// declaration on main with no cover line. A file of its own, so that the long rows run side by side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refuses, succeeds, porcelain } from './land-kit.mjs';
import { SET, refusal, PROT, VARIANTS, pieceRig, rig, TWO_FORMS } from './hook-land-kit.mjs';

// ---- the rigs: a repository with the case's files on main, and the landing that changes something ----

const ALL_FORMS = ['piece', 'pages', 'prd', 'design', 'outside', 'upgrade'];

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
