// The extras seam: the loader list, the merged registry, and the five new
// fields' readers. Every made-up extra goes in through setExtrasForTest, reset in a finally.
// Also here: the contained failures of an extra, what "on" means, the load rules running last,
// the memoised registry, the union rows, the import-cycle row, runRules' extraNotes and the lexical
// row on withProtectedNote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { registryFor, setExtrasForTest } from '../lib/kinds.mjs';
import { readProject } from '../lib/project.mjs';
import { fileByFile, protectedMatcher } from '../lib/protected.mjs';
import { namingCover } from '../lib/words.mjs';
import { protectedNote, withProtectedNote, runRules, Refusal, RULE_BLOCK_OF } from '../lib/landing.mjs';
import { mainRefusal, ruleProtected } from '../lib/gate.mjs';
import { treeWith } from '../lib/land-git.mjs';
import { recordsContext } from '../lib/records.mjs';
import { cleanEnvCarryingNothing, fsTree, overlay } from '../lib/tree.mjs';
import { run as runStatus, extraStatusLines } from '../status.mjs';
import { FIXTURE, FIXTURE_YAML } from './fixture.mjs';
import { RULE_BLOCK } from './words-fixture.mjs';
import { BRIEF, makeRepo, turn, brief, landYaml, sh, PRINCIPAL_ANSWER } from './land-kit.mjs';

const SCRIPTS = fileURLToPath(new URL('..', import.meta.url));
// The child process the rows that need a fresh process run: it takes a scenario name.
const CHILD = fileURLToPath(new URL('./extras-child.mjs', import.meta.url));

// Run `fn` with the made-up extras as the loader list, and always put the real list back.
function withExtras(list, fn) {
  setExtrasForTest(list);
  try {
    return fn();
  } finally {
    setExtrasForTest(null);
  }
}

const spy = (parts) => {
  const calls = [];
  return { calls, register: (project, setting) => (calls.push({ project, setting }), parts) };
};

const on = (...names) => ({ ...FIXTURE, extras: Object.fromEntries(names.map((n) => [n, 'on'])) });

const EMPTY = {
  briefKinds: ['piece', 'scope', 'plan'], landingChecks: [], trailerKeys: [], pageFiles: [],
  protectedPatterns: [], fileByFilePatterns: [], loadRules: [], messageNotes: [], statusLines: [],
};

// ---- the shape with no extra ----

test('registryFor of the fixture project is the full shape with every new field empty', () => {
  assert.deepEqual(registryFor(FIXTURE), EMPTY);
});

test('registryFor of a project that is not an object is the base shape, whatever the memo does', () => {
  assert.deepEqual(registryFor(undefined), EMPTY);
  assert.deepEqual(registryFor(null), EMPTY);
  assert.deepEqual(registryFor(undefined), EMPTY);
});

// ---- the merge ----

// The extra's functions come back wrapped (so a failure is contained), so what is compared is what they
// give, not which function it is.
test('an extra set on merges its parts into the registry', () => {
  const check = () => null;
  const rule = () => ['line from rule'];
  const note = () => 'a note';
  const line = () => ['a line'];
  const zz = spy({
    briefKinds: ['zz-kind'], landingChecks: [check], trailerKeys: ['Zz-key'], pageFiles: ['zz.md'],
    protectedPatterns: ['zz/**'], fileByFilePatterns: ['zz/*.x'], loadRules: [rule], messageNotes: [note], statusLines: [line],
  });
  const r = withExtras([['zz', zz]], () => registryFor(on('zz')));
  assert.deepEqual(r.briefKinds, ['piece', 'scope', 'plan', 'zz-kind']);
  assert.deepEqual(r.trailerKeys, ['Zz-key']);
  assert.deepEqual(r.pageFiles, ['zz.md']);
  assert.deepEqual(r.protectedPatterns, ['zz/**']);
  assert.deepEqual(r.fileByFilePatterns, ['zz/*.x']);
  assert.equal(r.landingChecks.length, 1);
  assert.equal(r.landingChecks[0]({}), null);
  assert.equal(r.loadRules.length, 1);
  assert.deepEqual(r.loadRules[0](on('zz')), ['line from rule']);
  assert.equal(r.messageNotes.length, 1);
  assert.equal(r.messageNotes[0](new Map()), 'a note');
  assert.equal(r.statusLines.length, 1);
  assert.deepEqual(r.statusLines[0]('/r', FIXTURE), ['a line']);
  assert.deepEqual(Object.keys(r), Object.keys(EMPTY));
  assert.equal(zz.calls.length, 1);
});

test('an extra set off, or with no key, is never called', () => {
  const zz = spy({ briefKinds: ['zz-kind'] });
  withExtras([['zz', zz]], () => {
    assert.deepEqual(registryFor({ ...FIXTURE, extras: { zz: 'off' } }), EMPTY);
    assert.deepEqual(registryFor({ ...FIXTURE, extras: {} }), EMPTY);
    assert.deepEqual(registryFor(FIXTURE), EMPTY);
  });
  assert.equal(zz.calls.length, 0);
});

test('two extras merge in loader order and a repeated brief kind appears once', () => {
  const a = spy({ briefKinds: ['k1', 'shared'], trailerKeys: ['A-key'], pageFiles: ['a.md'] });
  const b = spy({ briefKinds: ['shared', 'k2'], trailerKeys: ['B-key'], pageFiles: ['b.md'] });
  const r = withExtras([['a', a], ['b', b]], () => registryFor(on('a', 'b')));
  assert.deepEqual(r.briefKinds, ['piece', 'scope', 'plan', 'k1', 'shared', 'k2']);
  assert.deepEqual(r.trailerKeys, ['A-key', 'B-key']);
  assert.deepEqual(r.pageFiles, ['a.md', 'b.md']);
  // the order is the loader's, not the project's key order
  const r2 = withExtras([['a', a], ['b', b]], () => registryFor(on('b', 'a')));
  assert.deepEqual(r2.trailerKeys, ['A-key', 'B-key']);
  // a brief kind the base already holds appears once
  const dup = spy({ briefKinds: ['piece', 'zz-kind'] });
  assert.deepEqual(withExtras([['d', dup]], () => registryFor(on('d'))).briefKinds, ['piece', 'scope', 'plan', 'zz-kind']);
});

test('a mapping setting counts as on, and register receives it as setting', () => {
  const zz = spy({ briefKinds: ['zz-kind'] });
  const project = { ...FIXTURE, extras: { zz: { a: 'b' } } };
  const r = withExtras([['zz', zz]], () => registryFor(project));
  assert.deepEqual(r.briefKinds, ['piece', 'scope', 'plan', 'zz-kind']);
  assert.equal(zz.calls.length, 1);
  assert.deepEqual(zz.calls[0].setting, { a: 'b' });
  assert.equal(zz.calls[0].project, project);
});

test("on is the text 'on' or a mapping; anything else counts as off", () => {
  for (const setting of ['', false, 0, [], 'yes', 'ON', true, 1]) {
    const zz = spy({ briefKinds: ['zz-kind'] });
    const r = withExtras([['zz', zz]], () => registryFor({ ...FIXTURE, extras: { zz: setting } }));
    assert.deepEqual(r, EMPTY, JSON.stringify(setting));
    assert.equal(zz.calls.length, 0, JSON.stringify(setting));
  }
  for (const setting of ['on', {}, { a: 'b' }]) {
    const zz = spy({ briefKinds: ['zz-kind'] });
    const r = withExtras([['zz', zz]], () => registryFor({ ...FIXTURE, extras: { zz: setting } }));
    assert.deepEqual(r.briefKinds, ['piece', 'scope', 'plan', 'zz-kind'], JSON.stringify(setting));
    assert.equal(zz.calls.length, 1, JSON.stringify(setting));
  }
});

test('setExtrasForTest returns the previous override, and null puts the real list back', () => {
  try {
    assert.equal(setExtrasForTest([['x', spy({})]]), null);
    const second = [['y', spy({})]];
    const previous = setExtrasForTest(second);
    assert.equal(previous.length, 1);
    assert.equal(previous[0][0], 'x');
    assert.equal(setExtrasForTest(null), second);
    assert.deepEqual(registryFor(FIXTURE), EMPTY);
  } finally {
    setExtrasForTest(null);
  }
});

// ---- the memo ----

test('registryFor memoises per project object: one registry and one register call; setExtrasForTest clears it', () => {
  const zz = spy({ briefKinds: ['zz-kind'] });
  const project = on('zz');
  withExtras([['zz', zz]], () => {
    const first = registryFor(project);
    const second = registryFor(project);
    assert.equal(second, first);
    assert.equal(zz.calls.length, 1);
    // another object is another registry
    const other = registryFor(on('zz'));
    assert.notEqual(other, first);
    assert.equal(zz.calls.length, 2);
    // a new override clears what was kept
    setExtrasForTest([['zz', zz]]);
    const third = registryFor(project);
    assert.notEqual(third, first);
    assert.equal(zz.calls.length, 3);
    assert.equal(registryFor(project), third);
    assert.equal(zz.calls.length, 3);
  });
});

// ---- protectedPatterns ----

test('protectedPatterns: protectedMatcher matches them as it matches protected_patterns', () => {
  const zz = spy({ protectedPatterns: ['**/*.approved.test.mjs'] });
  withExtras([['zz', zz]], () => {
    const onMatch = protectedMatcher(on('zz'));
    assert.equal(onMatch('src/a.approved.test.mjs'), true);
    assert.equal(onMatch('a/b/c.approved.test.mjs'), true);
    assert.equal(onMatch('src/a.test.mjs'), false);
    const offMatch = protectedMatcher({ ...FIXTURE, extras: { zz: 'off' } });
    assert.equal(offMatch('src/a.approved.test.mjs'), false);
    assert.equal(offMatch('a/b/c.approved.test.mjs'), false);
    assert.equal(offMatch('src/a.test.mjs'), false);
  });
});

// ---- fileByFilePatterns ----

test('fileByFilePatterns: fileByFile is true for a matching path with the extra on, false with it off', () => {
  const zz = spy({ fileByFilePatterns: ['**/*.approved.test.mjs'] });
  withExtras([['zz', zz]], () => {
    assert.equal(fileByFile(on('zz'), 'src/a.approved.test.mjs'), true);
    assert.equal(fileByFile(on('zz'), 'src/a.test.mjs'), false);
    assert.equal(fileByFile({ ...FIXTURE, extras: { zz: 'off' } }, 'src/a.approved.test.mjs'), false);
  });
});

// A pattern that names a folder covers the paths under it, as patternCovers reads it; a reader that used
// patternMatches (this path or the same path only) would fail here.
test('fileByFilePatterns: a folder pattern is file by file for a path under it', () => {
  const zz = spy({ fileByFilePatterns: ['tests/approved'] });
  withExtras([['zz', zz]], () => {
    assert.equal(fileByFile(on('zz'), 'tests/approved/a.test.mjs'), true);
    assert.equal(fileByFile(on('zz'), 'tests/approved/deep/b.test.mjs'), true);
    assert.equal(fileByFile(on('zz'), 'tests/other/a.test.mjs'), false);
  });
});

// A project file cannot switch a made-up extra on (the schema's extras has no property for it), so the
// gate's own function that decides naming, namingCover, is driven with a hand-made project reading.
test('fileByFilePatterns: a turn naming the folder does not cover such a path, a turn naming the file does', () => {
  const zz = spy({ protectedPatterns: ['**/*.approved.test.mjs'], fileByFilePatterns: ['**/*.approved.test.mjs'] });
  const PATH = 'src/a.approved.test.mjs';
  const TRAILERS = [{ key: 'Principal-words', value: 'order-form#T1: "ship it" (2026-11-22)' }];
  const cover = (field, project) => {
    const dir = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: field })] });
    const before = fsTree(dir);
    const after = overlay(before, new Map([[BRIEF, brief({ turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: field })], state: 'closed' })], [PATH, 'x\n']]));
    return namingCover(before, after, TRAILERS, { project, changedProtected: [PATH] });
  };
  withExtras([['zz', zz]], () => {
    assert.deepEqual(cover(['src/'], on('zz')).unnamed, [PATH]);
    assert.deepEqual([...cover([PATH], on('zz')).named], [[PATH, ['order-form#T1']]]);
    // with the extra off the folder entry names it, as for any path under it
    assert.deepEqual([...cover(['src/'], { ...FIXTURE, extras: { zz: 'off' } }).named], [[PATH, ['order-form#T1']]]);
  });
});

// ---- loadRules ----

// A project file cannot switch a made-up extra on, so the rule is read from the registry of a hand-made
// project, and readProject is shown to take the walked value's extras as what decides.
test('loadRules: the registry holds an extra rule and it gives its lines; off, it is not there', () => {
  const LINE = 'wideawake.yaml: zz: needs something';
  const zz = spy({ loadRules: [() => [LINE]] });
  withExtras([['zz', zz]], () => {
    const rules = registryFor(on('zz')).loadRules;
    assert.equal(rules.length, 1);
    assert.deepEqual(rules[0](on('zz')), [LINE]);
    assert.deepEqual(registryFor({ ...FIXTURE, extras: { zz: 'off' } }).loadRules, []);
  });
});

test('loadRules: the walked extras decide; the test override alone switches nothing on', () => {
  const LINE = 'wideawake.yaml: zz: needs something';
  const seen = [];
  const zz = spy({ loadRules: [(project) => (seen.push(project), [LINE])] });
  const plain = readProject(FIXTURE_YAML);
  withExtras([['zz', zz]], () => {
    // no extra in the walked value: the override changes nothing
    assert.deepEqual(readProject(FIXTURE_YAML), plain);
    assert.deepEqual(plain.problems, []);
    // the file names zz, but the walk keeps only what the schema holds, so zz is not on
    const named = readProject(`${FIXTURE_YAML}extras:\n  zz: on\n`);
    assert.ok(!named.problems.includes(LINE));
    assert.deepEqual(named.problems, ['wideawake.yaml: extras: extra "zz" is not in this version']);
  });
  assert.equal(zz.calls.length, 0);
  assert.deepEqual(seen, []);
});

const BRACKETS = 'holds a bracket or brace, which protected_patterns does not read';

test('loadRules: approved_tests on with a bad pattern gives its load line through readProject', () => {
  const pattern = 'src/[a].approved.test.mjs';
  const r = readProject(`${FIXTURE_YAML}extras:\n  approved_tests: on\napproved_tests:\n  - "${pattern}"\n`);
  assert.deepEqual(r.problems, [`wideawake.yaml: approved_tests: "${pattern}" ${BRACKETS}`]);
  assert.equal(r.value, null);
});

// ---- the load rules run last, and only when the core found nothing ----

const BAD = 'src/[a].approved.test.mjs';
const BAD_LINE = `wideawake.yaml: approved_tests: "${BAD}" ${BRACKETS}`;
const APPROVED_BAD = `extras:\n  approved_tests: on\napproved_tests:\n  - "${BAD}"\n`;

test('load rules: a file with a core problem and an approved_tests pattern problem shows only the core problem', () => {
  // one core problem the walk finds, and one a later core check finds
  for (const [core, shape] of [['bogus: 1\n', /unknown key/], ['outside:\n  - scripts/\n', /^wideawake\.yaml: outside: /]]) {
    const r = readProject(landYaml({ extra: `${APPROVED_BAD}${core}` }));
    assert.ok(r.problems.length > 0, core);
    assert.ok(r.problems.every((p) => shape.test(p)), JSON.stringify(r.problems));
    assert.ok(!r.problems.includes(BAD_LINE), core);
    assert.equal(r.value, null);
  }
});

test('load rules: the same file without the core problem shows the pattern problem', () => {
  const r = readProject(landYaml({ extra: APPROVED_BAD }));
  assert.deepEqual(r.problems, [BAD_LINE]);
  assert.equal(r.value, null);
});

test('load rules: they run once, on the very value readProject returns, and not at all when the core found a problem', () => {
  const seen = [];
  const module = { register: () => ({ loadRules: [(project) => (seen.push(project), [])] }) };
  withExtras([['approved_tests', module]], () => {
    const good = readProject(landYaml({ extra: 'extras:\n  approved_tests: on\n' }));
    assert.deepEqual(good.problems, []);
    assert.equal(seen.length, 1);
    assert.equal(seen[0], good.value);
    assert.ok(seen[0].ahead !== undefined && seen[0].decides !== undefined);
    const broken = readProject(landYaml({ extra: 'extras:\n  approved_tests: on\nbogus: 1\n' }));
    assert.ok(broken.problems.length > 0);
    assert.equal(seen.length, 1);
  });
});

// ---- messageNotes ----

const TRAILER = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const MESSAGE = `Land the order form\n\nIt takes orders.\n\n${TRAILER}\n`;
const NAMED = new Map([['src/a.approved.test.mjs', ['order-form#T1']]]);

test('messageNotes: a note is its own paragraph right after the protected list, before the trailers', () => {
  const out = withProtectedNote(MESSAGE, NAMED, ['Notes:\n- a']);
  assert.equal(out, `Land the order form\n\nIt takes orders.\n\n${protectedNote(NAMED)}\n\nNotes:\n- a\n\n${TRAILER}\n`);
});

test('messageNotes: with nothing named the note sits where the protected note would', () => {
  const out = withProtectedNote(MESSAGE, new Map(), ['Notes:\n- a']);
  assert.equal(out, `Land the order form\n\nIt takes orders.\n\nNotes:\n- a\n\n${TRAILER}\n`);
  const bare = withProtectedNote('Land it\n', new Map(), ['Notes:\n- a']);
  assert.equal(bare, 'Land it\n\nNotes:\n- a\n');
});

test('messageNotes: two notes are two paragraphs, in order', () => {
  const out = withProtectedNote(MESSAGE, NAMED, ['Notes:\n- a', 'More:\n- b']);
  assert.equal(out, `Land the order form\n\nIt takes orders.\n\n${protectedNote(NAMED)}\n\nNotes:\n- a\n\nMore:\n- b\n\n${TRAILER}\n`);
});

test('messageNotes: an empty list is byte-identical to the two-argument call', () => {
  assert.equal(withProtectedNote(MESSAGE, NAMED, []), withProtectedNote(MESSAGE, NAMED));
  assert.equal(withProtectedNote(MESSAGE, new Map(), []), MESSAGE);
  assert.equal(withProtectedNote(MESSAGE, new Map()), MESSAGE);
});

test('messageNotes: a note that would change the trailers is refused, as the protected note is', () => {
  assert.throws(() => withProtectedNote('Land it\n', new Map(), ['Reviewed-by: someone']), /trailers of the landing message/);
  // before an existing trailers paragraph, a note of the same shape is its own paragraph and changes none
  assert.ok(withProtectedNote(MESSAGE, NAMED, ['Reviewed-by: someone']).includes(`\n\nReviewed-by: someone\n\n${TRAILER}`));
});

// runRules computes the notes after the protected rule has named the paths, and keeps them on c.
test('runRules: c.namedProtected is what the notes see, and c.extraNotes holds the notes without a null', () => {
  const dir = makeRepo();
  const mainTree = sh(dir, 'rev-parse', 'main^{tree}').trim();
  const afterId = treeWith(dir, mainTree, new Map([['docs/product/lead.md', '# Lead\n']]));
  const project = readProject(landYaml()).value;
  const seen = [];
  const registry = { ...registryFor(project), messageNotes: [(named) => (seen.push(named), 'First:\n- a'), () => null, () => 'Second:\n- b'] };
  const c = { root: dir, trailers: [], ruleBlock: RULE_BLOCK_OF, project, ctx: recordsContext(project), registry };
  runRules(c, { form: 'pages', beforeId: mainTree, afterId });
  assert.ok(c.namedProtected instanceof Map);
  assert.equal(seen.length, 1);
  assert.equal(seen[0], c.namedProtected);
  assert.deepEqual(c.extraNotes, ['First:\n- a', 'Second:\n- b']);
});

// Every call of withProtectedNote in the code passes c.extraNotes as the notes, so a landing form cannot
// leave an extra's note out.
function sourcesUnder(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'test' || entry.name === 'node_modules') continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourcesUnder(file));
    else if (entry.name.endsWith('.mjs')) out.push(file);
  }
  return out;
}

// The top-level arguments of each call `withProtectedNote(...)` in `text` (the definition is skipped).
function callsOf(text) {
  const calls = [];
  const re = /withProtectedNote\(/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (/function\s+$/.test(text.slice(0, m.index))) continue;
    const args = [];
    let depth = 1;
    let arg = '';
    for (let i = re.lastIndex; i < text.length; i++) {
      const ch = text[i];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth--;
      if (depth === 0) break;
      if (ch === ',' && depth === 1) {
        args.push(arg.trim());
        arg = '';
      } else arg += ch;
    }
    args.push(arg.trim());
    calls.push(args);
  }
  return calls;
}

test('withProtectedNote: every call under core/scripts passes c.extraNotes as its third argument', () => {
  const found = [];
  for (const file of sourcesUnder(SCRIPTS)) {
    for (const args of callsOf(fs.readFileSync(file, 'utf8'))) found.push({ file: path.relative(SCRIPTS, file), args });
  }
  assert.ok(found.length >= 4, `found ${found.length} calls`);
  for (const { file, args } of found) assert.equal(args[2], 'c.extraNotes', `${file}: withProtectedNote(${args.join(', ')})`);
});

// ---- statusLines ----

// A project file cannot switch a made-up extra on, so the lines come from a small helper that takes the
// registry; `status`'s body prints what it returns right after the wrote line.
test('statusLines: the helper gives each registry line, in order, called with the root and the project', () => {
  const a = spy({ statusLines: [(root, project) => [`a ${root} ${project.project}`, 'a2']] });
  const b = spy({ statusLines: [() => ['b']] });
  const lines = withExtras([['a', a], ['b', b]], () => extraStatusLines(registryFor(on('a', 'b')), '/r', FIXTURE));
  assert.deepEqual(lines, ['a /r tea-stand', 'a2', 'b']);
  assert.deepEqual(extraStatusLines(registryFor(FIXTURE), '/r', FIXTURE), []);
});

test('statusLines: with no extra on, status prints the wrote line and exits 0, as before', () => {
  const dir = makeRepo({});
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  let code;
  try {
    code = runStatus([], dir);
  } finally {
    console.log = log;
  }
  assert.equal(code, 0);
  // after the planning records merged, the core's own `no roadmap yet` follows the wrote line
  assert.deepEqual(lines.slice(1), ['no roadmap yet']);
  assert.match(lines[0], /^wrote .* and .*$/);
});

// ---- an extra's failure is contained ----

const SECRET = 'secret-detail /private/some/path';
const boom = () => {
  throw new Error(SECRET);
};
const mod = (register) => ({ register });
const registryOf = (register, project = on('zz')) => withExtras([['zz', mod(register)]], () => registryFor(project));

// An array that is a Proxy, so that what the seam reads of it can be counted or made to change.
const isIndex = (k) => typeof k === 'string' && /^\d+$/.test(k);
const proxyList = (item, length) => new Proxy([], {
  get: (target, key, receiver) => (key === 'length' ? length() : isIndex(key) ? item(Number(key)) : Reflect.get(target, key, receiver)),
  has: (target, key) => (isIndex(key) ? true : Reflect.has(target, key)),
});
class PartInstance {
  constructor() {
    this.briefKinds = ['k'];
  }
}

const BAD_PARTS = [
  ['register throws', () => boom()],
  ['an own __proto__ key holding a mapping', () => ({ ['__proto__']: { briefKinds: 5 } })],
  ['an own __proto__ key read from JSON', () => JSON.parse('{"__proto__":{"briefKinds":[{}]}}')],
  ['an unknown key holding a list', () => ({ zzz: [] })],
  ['register is async', async () => ({ briefKinds: ['k'] })],
  ['register rejects', async () => boom()],
  ['register returns a thenable that is not a promise', () => ({ then() {} })],
  ['a class instance', () => new PartInstance()],
  ['a part with a Symbol key', () => ({ briefKinds: ['k'], [Symbol('s')]: 1 })],
  ['a part with a key that is not enumerable', () => Object.defineProperty({}, 'briefKinds', { value: ['k'], enumerable: false })],
  ['a list whose length is not an integer', () => ({ briefKinds: proxyList((i) => `k${i}`, () => 1.5) })],
  ['a list whose length is NaN', () => ({ briefKinds: proxyList((i) => `k${i}`, () => NaN) })],
  ['register returns text', () => 'text'],
  ['register returns a number', () => 5],
  ['register returns a list', () => []],
  ['a key the registry does not know', () => ({ unknownKey: [] })],
  ['briefKinds is not a list', () => ({ briefKinds: 'piece' })],
  ['briefKinds holds a number', () => ({ briefKinds: [5] })],
  ['trailerKeys holds a function', () => ({ trailerKeys: [() => 'Zz'] })],
  ['pageFiles is not a list', () => ({ pageFiles: 'zz.md' })],
  ['protectedPatterns holds a number', () => ({ protectedPatterns: [1] })],
  ['fileByFilePatterns holds null', () => ({ fileByFilePatterns: [null] })],
  ['landingChecks holds text', () => ({ landingChecks: ['not a function'] })],
  ['loadRules is a mapping', () => ({ loadRules: {} })],
  ['messageNotes holds text', () => ({ messageNotes: ['not a function'] })],
  ['statusLines holds a number', () => ({ statusLines: [1] })],
  ['one good field beside a bad one', () => ({ briefKinds: ['good-kind'], pageFiles: 'bad' })],
  ['register returns nothing', () => undefined],
  ['register returns null', () => null],
  ['a getter that throws', () => ({ get briefKinds() { throw new Error(SECRET); } })],
  // eslint-disable-next-line no-sparse-arrays
  ['a sparse list', () => ({ briefKinds: [, 'a'] })],
  ['a key that is inherited', () => Object.create({ briefKinds: ['inherited-kind'] })],
];

test("a register that fails contributes only a load rule giving 'could not be read', and nothing else", () => {
  for (const [label, register] of BAD_PARTS) {
    const r = registryOf(register);
    assert.equal(r.loadRules.length, 1, label);
    const lines = r.loadRules[0](on('zz'));
    assert.deepEqual(lines, ['wideawake.yaml: extras.zz: could not be read'], label);
    assert.deepEqual({ ...r, loadRules: [] }, EMPTY, label);
    assert.ok(!JSON.stringify(lines).includes('secret-detail'), label);
  }
});

test('registryFor never throws, whatever a part holds', () => {
  for (const [label, register] of BAD_PARTS) {
    assert.doesNotThrow(() => registryOf(register), label);
  }
});

test('a part is read once: each key is read a single time, and a later change to it is not seen', () => {
  const reads = [];
  const list = ['one-kind'];
  const part = {
    get briefKinds() { reads.push('briefKinds'); return list; },
    get pageFiles() { reads.push('pageFiles'); return ['p.md']; },
  };
  const r = registryOf(() => part);
  assert.deepEqual(reads, ['briefKinds', 'pageFiles']);
  assert.deepEqual(r.briefKinds, ['piece', 'scope', 'plan', 'one-kind']);
  assert.deepEqual(r.pageFiles, ['p.md']);
  // the lists are copied: a change to the extra's own list after the read leaves the registry alone
  list.push('late-kind');
  assert.deepEqual(r.briefKinds, ['piece', 'scope', 'plan', 'one-kind']);
});

test('a list is read once: its length a single time, and what it gives is what the registry holds', () => {
  let lengthReads = 0;
  const list = proxyList((i) => `k${i}`, () => Math.min(3 + lengthReads++, 50));
  const r = registryOf(() => ({ briefKinds: list }));
  assert.equal(lengthReads, 1);
  assert.deepEqual(r.briefKinds, ['piece', 'scope', 'plan', 'k0', 'k1', 'k2']);
});

test('a list is copied by index: each index is read once, and a value that changes between reads is never held changed', () => {
  const reads = [0, 0];
  const counted = proxyList((i) => (reads[i]++, ['a', 'b'][i]), () => 2);
  const r = registryOf(() => ({ briefKinds: counted }));
  assert.deepEqual(reads, [1, 1]);
  assert.deepEqual(r.briefKinds, ['piece', 'scope', 'plan', 'a', 'b']);
  let seen = 0;
  const flipping = proxyList(() => (seen++ === 0 ? 'a' : 5), () => 1);
  const f = registryOf(() => ({ briefKinds: flipping }));
  assert.ok(f.briefKinds.every((k) => typeof k === 'string'), JSON.stringify(f.briefKinds));
  assert.ok(f.briefKinds.length === 4 ? f.briefKinds[3] === 'a' : f.loadRules.length === 1);
});

test('a register that fails does not stop another extra, and the line carries its own extra name', () => {
  const good = spy({ trailerKeys: ['Good-key'] });
  const r = withExtras([['bad', mod(boom)], ['good', good]], () => registryFor(on('bad', 'good')));
  assert.deepEqual(r.trailerKeys, ['Good-key']);
  assert.deepEqual(r.loadRules.map((rule) => rule(on('bad', 'good'))), [['wideawake.yaml: extras.bad: could not be read']]);
});

test('a register that fails makes the project not load, so a landing is refused', () => {
  const yaml = `${FIXTURE_YAML}extras:\n  approved_tests: on\n`;
  withExtras([['approved_tests', mod(boom)]], () => {
    const r = readProject(yaml);
    assert.deepEqual(r.problems, ['wideawake.yaml: extras.approved_tests: could not be read']);
    assert.equal(r.value, null);
    const before = overlay({ list: () => [], read: () => null }, new Map([['wideawake.yaml', yaml]]));
    const refusal = mainRefusal(before);
    assert.match(refusal, /^refused: the project file on main does not load: /);
    assert.ok(!refusal.includes('secret-detail'));
    const after = overlay(before, new Map([['docs/a.md', 'x\n']]));
    assert.match(ruleProtected({ changed: ['docs/a.md'], trailers: [], before, after, ruleBlock: RULE_BLOCK }), /the project file on main does not load/);
  });
});

const BAD_RULES = [
  ['throws', boom],
  ['returns text', () => 'a line'],
  ['returns a list holding a number', () => [1]],
  ['returns null', () => null],
  ['returns nothing', () => undefined],
  ['returns a mapping', () => ({})],
  ['rejects', async () => boom()],
  ['returns a thenable that is not a promise', () => ({ then() {} })],
];

test("a load rule that fails gives the one line 'its load rule failed'", () => {
  for (const [label, rule] of BAD_RULES) {
    const r = registryOf(() => ({ loadRules: [rule] }));
    assert.equal(r.loadRules.length, 1, label);
    const lines = r.loadRules[0](on('zz'));
    assert.deepEqual(lines, ['wideawake.yaml: extras.zz: its load rule failed'], label);
  }
  // a rule that works is not touched
  assert.deepEqual(registryOf(() => ({ loadRules: [() => []] })).loadRules[0](on('zz')), []);
});

test('a load rule that fails makes readProject give that one line and no value', () => {
  const yaml = `${FIXTURE_YAML}extras:\n  approved_tests: on\n`;
  withExtras([['approved_tests', mod(() => ({ loadRules: [boom] }))]], () => {
    const r = readProject(yaml);
    assert.deepEqual(r.problems, ['wideawake.yaml: extras.approved_tests: its load rule failed']);
    assert.equal(r.value, null);
  });
});

const LANDING_FAILED = 'refused: extras.zz: its landing check failed';
const BAD_CHECKS = [
  ['throws', boom],
  ['returns nothing', () => undefined],
  ['returns a number', () => 5],
  ['returns a list', () => ['refused: x']],
  ['returns a mapping', () => ({})],
  ['returns an empty text', () => ''],
  ['rejects with the secret detail', async () => boom()],
  ['returns a thenable that is not a promise', () => ({ then() {} })],
];

test("a landing check that fails refuses through refuse(), with 'its landing check failed' and nothing of the failure", () => {
  for (const [label, check] of BAD_CHECKS) {
    const r = registryOf(() => ({ landingChecks: [check] }));
    assert.equal(r.landingChecks.length, 1, label);
    assert.throws(
      () => r.landingChecks[0]({}),
      (e) => e instanceof Refusal && e.message === LANDING_FAILED && !e.message.includes('secret-detail'),
      label,
    );
  }
  // null and a refusal line pass through unchanged
  const good = registryOf(() => ({ landingChecks: [() => null, () => 'refused: x'] }));
  assert.equal(good.landingChecks[0]({}), null);
  assert.equal(good.landingChecks[1]({}), 'refused: x');
});

const CONTROL = String.fromCharCode(1);
const BAD_NOTES = [
  ['throws', boom],
  ['returns an empty text', () => ''],
  ['returns a number', () => 5],
  ['returns a list', () => ['a']],
  ['returns nothing', () => undefined],
  ['returns a mapping', () => ({})],
  ['rejects', async () => boom()],
  ['returns a thenable that is not a promise', () => ({ then() {} })],
];

test("a message note that fails refuses through refuse(), with 'its landing note failed'", () => {
  for (const [label, note] of BAD_NOTES) {
    const r = registryOf(() => ({ messageNotes: [note] }));
    assert.equal(r.messageNotes.length, 1, label);
    assert.throws(
      () => r.messageNotes[0](new Map()),
      (e) => e instanceof Refusal && e.message === 'refused: extras.zz: its landing note failed',
      label,
    );
  }
  // a note that works, and null, pass through
  const good = registryOf(() => ({ messageNotes: [() => 'Notes:\n- a', () => null] }));
  assert.equal(good.messageNotes[0](new Map()), 'Notes:\n- a');
  assert.equal(good.messageNotes[1](new Map()), null);
});

test('a message note with a control character is refused, as protectedNote refuses a path', () => {
  const r = registryOf(() => ({ messageNotes: [() => `Notes:\n- a${CONTROL}b`] }));
  assert.throws(
    () => r.messageNotes[0](new Map()),
    (e) => e instanceof Refusal && /^refused: /.test(e.message) && e.message.includes('extras.zz') && !e.message.includes(CONTROL),
  );
});

const BAD_LINES = [
  ['throws', boom],
  ['returns text', () => 'a line'],
  ['returns a list holding a number', () => [1]],
  ['returns null', () => null],
  ['returns nothing', () => undefined],
  ['rejects', async () => boom()],
  ['returns a thenable that is not a promise', () => ({ then() {} })],
];

test("a status line that fails gives the one line '<name>: its status line failed'", () => {
  for (const [label, fn] of BAD_LINES) {
    const r = registryOf(() => ({ statusLines: [fn] }));
    assert.equal(r.statusLines.length, 1, label);
    assert.deepEqual(extraStatusLines(r, '/r', FIXTURE), ['zz: its status line failed'], label);
  }
});

test("a status line holding a control or format character is replaced by '<name>: its status line holds a control character'", () => {
  const cases = [['ESC', 0x1b], ['newline', 0x0a], ['tab', 0x09], ['U+202E', 0x202e], ['U+2028', 0x2028], ['U+2029', 0x2029], ['U+0085', 0x85], ['U+200B', 0x200b]];
  for (const [label, code] of cases) {
    const bad = `a${String.fromCodePoint(code)}b`;
    const r = registryOf(() => ({ statusLines: [() => ['fine', bad, 'also fine']] }));
    const lines = extraStatusLines(r, '/r', FIXTURE);
    assert.deepEqual(lines, ['fine', 'zz: its status line holds a control character', 'also fine'], label);
    assert.ok(!lines.join('\n').includes(bad), label);
  }
});

test('a status line that fails leaves the exit code and prints no error, stack or path', () => {
  const dir = makeRepo({ yaml: { extra: 'extras:\n  approved_tests: on\n' } });
  const lines = [];
  const errors = [];
  const log = console.log;
  const error = console.error;
  console.log = (...a) => lines.push(a.join(' '));
  console.error = (...a) => errors.push(a.join(' '));
  let code;
  try {
    code = withExtras([['approved_tests', mod(() => ({ statusLines: [boom] }))]], () => runStatus([], dir));
  } finally {
    console.log = log;
    console.error = error;
  }
  assert.equal(code, 0);
  assert.ok(lines.includes('approved_tests: its status line failed'), lines.join('\n'));
  assert.ok(!lines.join('\n').includes('secret-detail'));
  assert.ok(!lines.join('\n').includes('/private/some/path'));
  assert.ok(!errors.join('\n').includes('secret-detail'), errors.join('\n'));
  assert.ok(!errors.join('\n').includes('/private/some/path'), errors.join('\n'));
});

// ---- the union: what main's project file and the landed one protect ----

const AP = 'src/x.approved.test.mjs';
const ON_YAML = `${FIXTURE_YAML}extras:\n  approved_tests: on\napproved_tests:\n  - "**/*.approved.test.mjs"\n`;
const NOTHING = { list: () => [], read: () => null };

// A landing of one change to an approved test, with no words, under main's project file and the landed one.
const landing = (mainYaml, landedYaml) => {
  const before = overlay(NOTHING, new Map([['wideawake.yaml', mainYaml]]));
  const after = overlay(before, new Map([['wideawake.yaml', landedYaml], [AP, 'x\n']]));
  return ruleProtected({ changed: [AP], trailers: [], before, after, ruleBlock: RULE_BLOCK });
};
const PROTECTED_AP = /^refused: src\/x\.approved\.test\.mjs( and \d+ more)? is protected/;

test('the union: with the extra off on main and on in the landed project file, a change to an approved test is protected', () => {
  assert.equal(landing(FIXTURE_YAML, FIXTURE_YAML), null);
  assert.match(landing(FIXTURE_YAML, ON_YAML), PROTECTED_AP);
});

test('the union: with the extra on on main and off in the landed project file, the change is still protected', () => {
  assert.match(landing(ON_YAML, FIXTURE_YAML), PROTECTED_AP);
  assert.match(landing(ON_YAML, ON_YAML), PROTECTED_AP);
});

// ---- an async extra leaves nothing unhandled ----

test('an async register and an async landing check that reject leave exit 0 and no detail on stderr', () => {
  const r = spawnSync(process.execPath, [CHILD, 'async-reject'], { encoding: 'utf8', env: cleanEnvCarryingNothing() });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stderr.includes('secret-detail'), r.stderr);
});

// ---- a promise nested in a value leaves nothing unhandled ----

// Each case runs in a child process (extras-child.mjs, by scenario name): it builds the registry from a
// made-up extra and prints what the wrapped part gives as one JSON line. The process must exit 0 with
// no detail on stderr.
const NESTED = [
  ['briefKinds is a rejected promise', 'nested-brief-kinds-promise', ['wideawake.yaml: extras.zz: could not be read']],
  ['briefKinds holds a rejected promise', 'nested-brief-kinds-list', ['wideawake.yaml: extras.zz: could not be read']],
  ['a status line returns a list holding a rejected promise', 'nested-status-line-list', ['zz: its status line failed']],
  ['a load rule returns a list holding a rejected promise', 'nested-load-rule-list', ['wideawake.yaml: extras.zz: its load rule failed']],
  ['a status line returns a rejected promise with an own then that returns itself', 'nested-own-then', ['zz: its status line failed']],
];

for (const [label, scenario, expected] of NESTED) {
  test(`a nested promise is never left unhandled and the failure line is the fixed one: ${label}`, () => {
    const out = spawnSync(process.execPath, [CHILD, scenario], { encoding: 'utf8', env: cleanEnvCarryingNothing() });
    assert.equal(out.status, 0, `${label}: ${out.stderr}`);
    assert.ok(!out.stderr.includes('secret-detail'), `${label}: ${out.stderr}`);
    assert.deepEqual(JSON.parse(out.stdout), expected, label);
  });
}

// ---- a huge sparse list is bad at once ----

// Each case runs in a child process with a small heap and a 20 s timeout: a loop over the length, or a copy
// of it, is a failure here, not a stall or an exhausted heap.
const HUGE = [
  ['briefKinds is a sparse list of 2 ** 32 - 1', 'huge-brief-kinds', ['wideawake.yaml: extras.zz: could not be read']],
  ['a status line returns a sparse list of 1e9', 'huge-status-line', ['zz: its status line failed']],
  ['a load rule returns a sparse list of 1e9', 'huge-load-rule', ['wideawake.yaml: extras.zz: its load rule failed']],
];

for (const [label, scenario, expected] of HUGE) {
  test(`a list of over 10 000 is bad at once, with the fixed line: ${label}`, () => {
    const out = spawnSync(process.execPath, ['--max-old-space-size=256', CHILD, scenario], { encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL', env: cleanEnvCarryingNothing() });
    assert.equal(out.error, undefined, `${label}: no timeout: ${String(out.error)}`);
    assert.equal(out.status, 0, `${label}: ${out.stderr.slice(0, 300)}`);
    assert.deepEqual(JSON.parse(out.stdout), expected, label);
  });
}

// ---- a returned list is read once ----

// A list whose first read of index 0 gives 'ok' and every later read gives an object.
const flippingList = () => {
  let reads = 0;
  const list = [];
  Object.defineProperty(list, 0, { enumerable: true, get: () => (reads++ === 0 ? 'ok' : { not: 'a string' }) });
  return list;
};

test('a load rule or status line returning a list that changes between reads gives a list of strings, never the changed element', () => {
  const rule = registryOf(() => ({ loadRules: [() => flippingList()] })).loadRules[0](on('zz'));
  const line = extraStatusLines(registryOf(() => ({ statusLines: [() => flippingList()] })), '/r', FIXTURE);
  for (const [label, got, failed] of [
    ['load rule', rule, ['wideawake.yaml: extras.zz: its load rule failed']],
    ['status line', line, ['zz: its status line failed']],
  ]) {
    const copy = [...got];
    assert.ok(copy.every((x) => typeof x === 'string'), label);
    assert.ok(JSON.stringify(copy) === JSON.stringify(['ok']) || JSON.stringify(copy) === JSON.stringify(failed), `${label}: ${JSON.stringify(copy)}`);
    assert.equal(JSON.stringify([...got]), JSON.stringify(copy), `${label}: a second read gives the same`);
  }
});

// ---- a control character in a landing check's text or a load rule's line ----

const CONTROL_CHARS = [['newline', 0x0a], ['ESC', 0x1b], ['U+202E', 0x202e]];

test("a landing check's refusal holding a control character is replaced by one fixed refusal", () => {
  for (const [label, code] of CONTROL_CHARS) {
    const bad = `refused: a${String.fromCodePoint(code)}b`;
    const r = registryOf(() => ({ landingChecks: [() => bad] }));
    assert.equal(r.landingChecks[0]({}), 'refused: extras.zz: its landing check holds a control character', label);
  }
});

test("a load rule's line holding a control character is replaced by one fixed line", () => {
  for (const [label, code] of CONTROL_CHARS) {
    const bad = `wideawake.yaml: a${String.fromCodePoint(code)}b`;
    const r = registryOf(() => ({ loadRules: [() => ['fine', bad, 'also fine']] }));
    assert.deepEqual(r.loadRules[0](on('zz')), ['fine', 'wideawake.yaml: extras.zz: its load rule holds a control character', 'also fine'], label);
  }
});

// ---- no import order makes the seam fail ----

test('the import cycle: each module that sits in it imports first, and registryFor still works with every extra on', () => {
  for (const file of ['protected.mjs', 'project.mjs', 'records.mjs', 'words.mjs', 'gate.mjs', 'landing.mjs', 'kinds.mjs']) {
    const r = spawnSync(process.execPath, [CHILD, `cycle-${file}`], { encoding: 'utf8', env: cleanEnvCarryingNothing() });
    assert.equal(r.status, 0, `${file}: ${r.stderr}`);
  }
});
