// The approved_tests extra: the project file's list of approved test patterns, the
// load rules, the protected set and file-by-file naming, the landing message's note, `land outside`, and
// `status --check` and `check`. The landing rows run the real command through the land kit. Made-up
// names only. This file is in core/scripts/test/ because scripts/check runs only that folder and shadow/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from '../../extras/approved_tests/index.mjs';
import { spawnSync } from 'node:child_process';
import { readProject } from '../lib/project.mjs';
import { fileByFile, protectedMatcher } from '../lib/protected.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import {
  mkTmp, branch, landYaml, makeRepo, pieceRepo, refuses, succeeds, message, porcelain, turn, brief, BRIEF, PRINCIPAL_ANSWER,
} from './land-kit.mjs';

const CORE_SCRIPTS = fileURLToPath(new URL('..', import.meta.url));

const PATTERN = '**/*.approved.test.mjs';
const P = 'src/x.approved.test.mjs';
const ON_WITH_KEY = `extras:\n  approved_tests: on\napproved_tests:\n  - "${PATTERN}"\n`;
const KEY_ONLY = `approved_tests:\n  - "${PATTERN}"\n`;
const WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const LAND_WORDS = `Land order form\n\n${WORDS}`;
const NEEDS = 'wideawake.yaml: approved_tests: needs extras.approved_tests on';
const BRACKETS = 'holds a bracket or brace, which protected_patterns does not read';
const STARS = 'uses ** inside a segment; ** stands alone between slashes';

const load = (extra) => readProject(landYaml({ extra }));
const loaded = (extra) => {
  const r = load(extra);
  assert.deepEqual(r.problems, []);
  return r.value;
};
// The principal's answered turn T1 on main, naming the protected paths a landing changes.
const naming = (...paths) => turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: paths });

// ---- load ----

test('load: the extra on with the key set is no problem, and the list is read', () => {
  const r = load(ON_WITH_KEY);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.approved_tests, [PATTERN]);
  assert.equal(r.value.extras.approved_tests, 'on');
});

test('load: the key set with the extra off, or with no extras key, gives the needs line', () => {
  assert.deepEqual(load(`extras:\n  approved_tests: off\n${KEY_ONLY}`).problems, [NEEDS]);
  assert.deepEqual(load(KEY_ONLY).problems, [NEEDS]);
  assert.deepEqual(load(`extras: {}\n${KEY_ONLY}`).problems, [NEEDS]);
});

test('load: the extra on with no key is no problem and protects nothing', () => {
  const project = loaded('extras:\n  approved_tests: on\n');
  assert.equal(project.approved_tests, undefined);
  const matches = protectedMatcher(project);
  assert.equal(matches(P), false);
  assert.equal(matches('a/b/c.approved.test.mjs'), false);
  assert.equal(fileByFile(project, P), false);
});

// ---- load refusals ----

test('load: a pattern with a bracket, a brace, or ** inside a segment gives the protected_patterns reason under approved_tests', () => {
  for (const [pattern, why] of [
    ['src/[a].test.mjs', BRACKETS],
    ['src/{a,b}.test.mjs', BRACKETS],
    ['src/a**b.test.mjs', STARS],
  ]) {
    const r = load(`extras:\n  approved_tests: on\napproved_tests:\n  - "${pattern}"\n`);
    assert.deepEqual(r.problems, [`wideawake.yaml: approved_tests: "${pattern}" ${why}`]);
    assert.equal(r.value, null);
  }
});

test('load: a pattern matching all of the records root gives matches all of', () => {
  for (const pattern of ['docs/**', 'docs/product', '**']) {
    const r = load(`extras:\n  approved_tests: on\napproved_tests:\n  - "${pattern}"\n`);
    assert.deepEqual(r.problems, [`wideawake.yaml: approved_tests: "${pattern}" matches all of "docs/product"`]);
  }
});

// ---- protected ----

test('protected: a matching path is protected and named file by file, a plain test is not', () => {
  const project = loaded(ON_WITH_KEY);
  const matches = protectedMatcher(project);
  assert.equal(matches(P), true);
  assert.equal(matches('a/b/c.approved.test.mjs'), true);
  assert.equal(matches('src/a.test.mjs'), false);
  assert.equal(fileByFile(project, P), true);
  assert.equal(fileByFile(project, 'src/a.test.mjs'), false);
});

test('protected: a pattern that matches a folder protects every path under it and names each one file by file', () => {
  const project = loaded('extras:\n  approved_tests: on\napproved_tests:\n  - tests/approved\n');
  assert.equal(protectedMatcher(project)('tests/approved/a.test.mjs'), true);
  assert.equal(fileByFile(project, 'tests/approved/a.test.mjs'), true);
  assert.equal(fileByFile(project, 'tests/other/a.test.mjs'), false);
});

test('protected: with the extra off and no key, none of it is protected', () => {
  const project = loaded('extras:\n  approved_tests: off\n');
  const matches = protectedMatcher(project);
  for (const p of [P, 'a/b/c.approved.test.mjs', 'src/a.test.mjs']) {
    assert.equal(matches(p), false);
    assert.equal(fileByFile(project, p), false);
  }
});

// ---- a piece landing ----

// A piece landing P, with the principal's turn on main naming `named`, under the project file `extra`.
const pieceLanding = (extra, named) => pieceRepo({
  turns: [naming(...named)], extra: { [P]: 'one\n' }, files: { [P]: 'two\n' }, repo: { yaml: { extra } },
});

test('landing: a change to an approved test, named file by file, lands, with its own paragraph before the trailers', () => {
  const dir = pieceLanding(ON_WITH_KEY, [P]);
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.equal(porcelain(dir), '');
  const got = message(dir);
  const protectedAt = got.indexOf('Protected paths landed, each named by the principal\'s turn:\n');
  const noteAt = got.indexOf(`Approved tests changed:\n- ${P}\n`);
  const trailersAt = got.indexOf(WORDS);
  assert.ok(protectedAt >= 0 && noteAt > protectedAt && trailersAt > noteAt, got);
  assert.ok(got.includes(`\n\nApproved tests changed:\n- ${P}\n\n${WORDS}`), got);
  // the trailers are those of the same landing without the extra: the pattern as a plain protected pattern
  const plain = pieceLanding(`protected_patterns: ['${PATTERN}']\n`, [P]);
  succeeds(plain, ['piece', 'order-form', '-m', LAND_WORDS]);
  const base = message(plain);
  assert.ok(!base.includes('Approved tests changed:'), base);
  const trailers = (m) => m.trimEnd().split('\n\n').at(-1);
  assert.equal(trailers(got), trailers(base));
  assert.equal(got, base.replace(`\n\n${WORDS}`, `\n\nApproved tests changed:\n- ${P}\n\n${WORDS}`));
});

test('landing: a turn naming only the folder does not cover an approved test, as it covers a protected pattern match', () => {
  const dir = pieceLanding(ON_WITH_KEY, ['src/']);
  refuses(dir, ['piece', 'order-form', '-m', LAND_WORDS], {}, /^land: refused: src\/x\.approved\.test\.mjs is protected and no turn on main covered by this landing's Principal-words trailers names it$/);
  // the same turn covers the same path when the pattern is a plain protected pattern
  const plain = pieceLanding(`protected_patterns: ['${PATTERN}']\n`, ['src/']);
  succeeds(plain, ['piece', 'order-form', '-m', LAND_WORDS]);
});

// ---- land outside ----

test('land outside refuses a change to an approved test under an outside folder', () => {
  const extra = 'extras:\n  approved_tests: on\napproved_tests:\n  - "poc/*.approved.test.mjs"\noutside:\n  - poc/\n';
  const page = placeRuleBlock('intro\n', loaded(extra)).value;
  const dir = makeRepo({ yaml: { extra }, extra: { 'CLAUDE.md': page } });
  branch(dir, 'outside/tweak', [{ files: { 'poc/x.approved.test.mjs': 'x\n' }, msg: 'outside work' }]);
  refuses(dir, ['outside', 'tweak'], {}, /^land: refused: poc\/x\.approved\.test\.mjs is protected and the commit message carries no Principal-words trailer that covers it$/);
});

// ---- the extra off ----

test('landing: with the extra off, an approved-looking test is unprotected and the message is the plain one', () => {
  const plainPiece = (extra) => pieceRepo({ extra: { [P]: 'one\n' }, files: { [P]: 'two\n' }, repo: { yaml: { extra } } });
  const off = plainPiece('extras:\n  approved_tests: off\n');
  succeeds(off, ['piece', 'order-form']);
  const none = plainPiece('');
  succeeds(none, ['piece', 'order-form']);
  assert.ok(!message(off).includes('Approved tests changed:'));
  assert.equal(message(off), message(none));
});

// ---- status --check and check ----

const ownHome = () => ({ HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });
function core(file, dir, args = []) {
  const r = spawnSync(process.execPath, [path.join(CORE_SCRIPTS, file), ...args], { cwd: dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), ...ownHome() } });
  assert.equal(r.error, undefined, String(r.error));
  return r;
}

test('a pattern problem is a load problem in status --check and in check', () => {
  const pattern = 'src/[a].test.mjs';
  const line = `wideawake.yaml: approved_tests: "${pattern}" ${BRACKETS}`;
  const dir = makeRepo({ yaml: { extra: `extras:\n  approved_tests: on\napproved_tests:\n  - "${pattern}"\n` } });
  const status = core('status.mjs', dir, ['--check']);
  assert.equal(status.status, 1, `${status.stdout}${status.stderr}`);
  assert.ok(status.stdout.split('\n').includes(line), `${status.stdout}${status.stderr}`);
  const check = core('check.mjs', dir);
  assert.equal(check.status, 1, `${check.stdout}${check.stderr}`);
  assert.ok(`${check.stdout}${check.stderr}`.includes(line), `${check.stdout}${check.stderr}`);
});

// ---- the list's items, the note and the schema ----

const listed = (...items) => `extras:\n  approved_tests: on\napproved_tests:\n${items.map((i) => `  - '${i}'\n`).join('')}`;

// C-1: the items read as protected_patterns items do.
test('C-1: tests/approved/ reads as tests/approved and protects a path under it', () => {
  const project = loaded(listed('tests/approved/'));
  assert.deepEqual(project.approved_tests, ['tests/approved']);
  assert.equal(protectedMatcher(project)('tests/approved/a.test.mjs'), true);
  assert.equal(fileByFile(project, 'tests/approved/a.test.mjs'), true);
  // ./ is dropped as it is for protected_patterns
  assert.deepEqual(loaded(listed('./tests/approved')).approved_tests, ['tests/approved']);
});

test('C-1: a path with a leading slash, an empty segment, .. or a backslash gives the path problem under approved_tests', () => {
  for (const [item, why] of [
    ['/x', '"/x" is not a relative path'],
    ['a//b', '"a//b" holds an empty segment'],
    ['../x', '"../x" holds ".."'],
    ['a\\b', '"a\\b" holds a backslash'],
  ]) {
    const r = load(listed(item));
    assert.deepEqual(r.problems, [`wideawake.yaml: approved_tests[0]: ${why}`], item);
    assert.equal(r.value, null, item);
    // the same text protected_patterns gives
    const plain = readProject(landYaml({ extra: `protected_patterns: ['${item}']\n` }));
    assert.deepEqual(plain.problems, [`wideawake.yaml: protected_patterns[0]: ${why}`], item);
  }
});

// M-3: the note lists only the approved tests.
test('M-3: a piece landing two protected paths gives a note that lists only the approved test', () => {
  const other = 'scripts/y.mjs';
  const dir = pieceRepo({
    turns: [naming(P, other)], extra: { [P]: 'one\n', [other]: 'one\n' }, files: { [P]: 'two\n', [other]: 'two\n' }, repo: { yaml: { extra: ON_WITH_KEY } },
  });
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  const paragraphs = message(dir).trimEnd().split('\n\n');
  const protectedNote = paragraphs.find((p) => p.startsWith('Protected paths landed'));
  assert.ok(protectedNote.includes(`- ${other} `) && protectedNote.includes(`- ${P} `), protectedNote);
  assert.deepEqual(paragraphs.filter((p) => p.startsWith('Approved tests changed:')), [`Approved tests changed:\n- ${P}`]);
});

test('M-3: the note matches by the pattern, lists in code order and leaves the other paths out', () => {
  const project = { approved_tests: ['tests/approved'] };
  const named = new Map([
    ['tests/approved/b.test.mjs', ['order-form#T1']],
    ['scripts/z.mjs', ['order-form#T1']],
    ['tests/approved/a.test.mjs', ['order-form#T1']],
  ]);
  assert.equal(register(project).messageNotes[0](named), 'Approved tests changed:\n- tests/approved/a.test.mjs\n- tests/approved/b.test.mjs');
  assert.equal(register(project).messageNotes[0](new Map([['scripts/z.mjs', ['order-form#T1']]])), null);
});

test('M-3: a pattern that matches all of the records root, specs or plans folder gives matches all of', () => {
  for (const [pattern, folder] of [
    ['docs/product/*', 'docs/product'],
    ['docs/superpowers/specs/**', 'docs/superpowers/specs'],
    ['docs/superpowers/specs/*', 'docs/superpowers/specs'],
    ['docs/superpowers/plans', 'docs/superpowers/plans'],
    ['docs/superpowers/plans/**', 'docs/superpowers/plans'],
    ['docs/superpowers/plans/*', 'docs/superpowers/plans'],
  ]) {
    const r = load(listed(pattern));
    assert.deepEqual(r.problems, [`wideawake.yaml: approved_tests: "${pattern}" matches all of "${folder}"`], pattern);
  }
});

test('M-3: the matcher reads an upper-case and a fullwidth spelling of a path as the path', () => {
  const project = loaded(ON_WITH_KEY);
  const matches = protectedMatcher(project);
  const fullwidth = `${String.fromCharCode(0xff53, 0xff52, 0xff43)}/x.approved.test.mjs`;
  assert.equal(matches('SRC/X.APPROVED.TEST.MJS'), true);
  assert.equal(matches(fullwidth), true);
  assert.equal(fileByFile(project, 'SRC/X.APPROVED.TEST.MJS'), true);
  assert.equal(fileByFile(project, fullwidth), true);
});

test('M-3: land outside still refuses an approved test, whatever turn and trailer name it', () => {
  const OUT = 'poc/x.approved.test.mjs';
  const extra = 'extras:\n  approved_tests: on\napproved_tests:\n  - "poc/*.approved.test.mjs"\noutside:\n  - poc/\n';
  const page = placeRuleBlock('intro\n', loaded(extra)).value;
  const dir = makeRepo({ yaml: { extra }, turns: [naming(OUT)], extra: { 'CLAUDE.md': page } });
  branch(dir, 'outside/tweak', [{ files: { [OUT]: 'x\n' }, msg: 'outside work' }]);
  // the real line: the trailer cannot cover it, as an outside landing closes no brief (and a branch that
  // changes the brief is itself refused as kept by the method)
  refuses(dir, ['outside', 'tweak', '-m', LAND_WORDS], {}, /^land: refused: poc\/x\.approved\.test\.mjs is protected and the commit message carries no Principal-words trailer that covers it$/);
  const closing = makeRepo({ yaml: { extra }, turns: [naming(OUT)], extra: { 'CLAUDE.md': page } });
  branch(closing, 'outside/tweak', [{ files: { [OUT]: 'x\n', [BRIEF]: brief({ turns: [naming(OUT)], state: 'closed' }) }, msg: 'outside work' }]);
  refuses(closing, ['outside', 'tweak', '-m', LAND_WORDS], {}, /^land: refused: docs\/product\/briefs\/order-form\.md is kept by the method, and land outside lands no such path$/);
});

// M-2: x-needs-extra is read only on a top-level property.
test('M-2: the schema holds x-needs-extra only on a top-level property', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(CORE_SCRIPTS, '..', 'schema', 'wideawake.schema.json'), 'utf8'));
  const found = [];
  const walk = (node, trail) => {
    if (node === null || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'x-needs-extra') found.push(trail);
      walk(value, [...trail, key]);
    }
  };
  walk(schema, []);
  assert.ok(found.length > 0);
  for (const trail of found) assert.ok(trail.length === 2 && trail[0] === 'properties', `x-needs-extra at ${trail.join('.')}`);
});
