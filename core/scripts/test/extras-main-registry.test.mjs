// Main decides which extras are on: the registry a landing runs is built from main's project file, never
// from the landed one. Driven as land-refusals drives runRules, with a made-up extra standing in for the
// real loader entry of matter_briefs. Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readProject, loadProject } from '../lib/project.mjs';
import { registryFor, setExtrasForTest } from '../lib/kinds.mjs';
import { recordsContext } from '../lib/records.mjs';
import { refTree } from '../lib/tree.mjs';
import { wordsContext } from '../lib/words.mjs';
import { treeWith } from '../lib/land-git.mjs';
import { runRules, bodyTrailerKeys, Refusal, RULE_BLOCK_OF } from '../lib/landing.mjs';
import { makeRepo, sh, landYaml, brief, turn, BRIEF } from './land-kit.mjs';

const ON = 'extras:\n  matter_briefs: on\n';
const OFF = 'extras:\n  matter_briefs: off\n';
const ZZ = {
  register: () => ({ landingChecks: [() => 'refused: zz'], trailerKeys: ['Zz-key'] }),
};

// A landing that switches the extra on: a fresh principal answer closes the turn that names the project
// file, and its trailer covers the change.
const ASK = [turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['wideawake.yaml'] })];
const SAID = [turn(1, { needs: 'Marlo', answer: 'Marlo, "turn it on", 2026-11-26', protectedPaths: ['wideawake.yaml'] })];
const TRAILERS = [{ key: 'Principal-words', value: 'order-form#T1: "turn it on" (2026-11-26)' }];

function withZz(fn) {
  const previous = setExtrasForTest([['matter_briefs', ZZ]]);
  try {
    return fn();
  } finally {
    setExtrasForTest(previous);
  }
}

// What land.mjs builds: the registry and the words context come from main's tree.
function contextOf(dir, mainTree) {
  const mainT = refTree(dir, mainTree);
  const project = loadProject(mainT).value;
  return { root: dir, trailers: TRAILERS, ruleBlock: RULE_BLOCK_OF, project, ctx: recordsContext(project), wctx: wordsContext(mainT.read('wideawake.yaml')), registry: registryFor(project) };
}

test('main off, the landed project file turns the extra on: its landing check is not run', () => {
  withZz(() => {
    const dir = makeRepo({ turns: ASK, yaml: { extra: OFF } });
    const mainTree = sh(dir, 'rev-parse', 'main^{tree}').trim();
    const yaml = `${landYaml()}${ON}`;
    assert.deepEqual(readProject(yaml).problems, []);
    const afterId = treeWith(dir, mainTree, new Map([['wideawake.yaml', yaml], [BRIEF, brief({ turns: SAID, state: 'closed' })]]));
    const c = contextOf(dir, mainTree);
    assert.deepEqual(c.registry.landingChecks, []);
    assert.doesNotThrow(() => runRules(c, { form: 'pages', beforeId: mainTree, afterId }));
  });
});

test('main on: its landing check is run and refuses', () => {
  withZz(() => {
    const dir = makeRepo({ yaml: { extra: ON } });
    const mainTree = sh(dir, 'rev-parse', 'main^{tree}').trim();
    const afterId = treeWith(dir, mainTree, new Map([['docs/product/lead.md', '# Lead\n']]));
    const c = { ...contextOf(dir, mainTree), trailers: [] };
    assert.equal(c.registry.landingChecks.length, 1);
    assert.throws(
      () => runRules(c, { form: 'pages', beforeId: mainTree, afterId }),
      (e) => e instanceof Refusal && e.message === 'refused: zz',
    );
  });
});

test('trailer keys: main off, the extra adds none, whatever the landed project file says; main on, it adds its own', () => {
  withZz(() => {
    const off = makeRepo({ yaml: { extra: OFF } });
    const offTree = sh(off, 'rev-parse', 'main^{tree}').trim();
    assert.ok(!bodyTrailerKeys(contextOf(off, offTree)).includes('Zz-key'));
    const on = makeRepo({ yaml: { extra: ON } });
    const onTree = sh(on, 'rev-parse', 'main^{tree}').trim();
    assert.ok(bodyTrailerKeys(contextOf(on, onTree)).includes('Zz-key'));
  });
});

// signed_answers and guard wait for a later release and keep 0.1's line,
// whether the file says on or off.
test('the two held extras, signed_answers and guard, keep 0.1\'s line: not in this version', () => {
  for (const name of ['signed_answers', 'guard']) {
    for (const value of ['on', 'off']) {
      const r = readProject(`${landYaml()}extras:\n  ${name}: ${value}\n`);
      assert.equal(r.value, null, `${name}: ${value}`);
      assert.deepEqual(r.problems, [`wideawake.yaml: extras: extra "${name}" is not in this version`]);
    }
  }
});
