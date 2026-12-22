import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as protectedLib from '../lib/protected.mjs';
import * as gate from '../lib/gate.mjs';
import { overlay } from '../lib/tree.mjs';
import { readProject } from '../lib/project.mjs';
import { FIXTURE_YAML } from './fixture.mjs';

const FILE = 'wideawake.yaml';

const matches = (pattern, path) => {
  assert.equal(typeof protectedLib.patternMatches, 'function', 'patternMatches is exported');
  return protectedLib.patternMatches(pattern, path);
};

// Wide and astral characters are built from code points, so the source holds no raw non-ASCII.
const cp = (...codes) => String.fromCodePoint(...codes);
const WIDE_NAMES = cp(0xff2e, 0xff21, 0xff2d, 0xff25, 0xff33);

const WORDING ='**/*t22-wording.test.ts';
const NAMES = '**/names.test.*';
const MD = 'a/*.md';
const ONE = 'a/?.md';
const REST = 'a/**';

// [pattern, path, expected]
const ROWS = [
  // **/*t22-wording.test.ts
  [WORDING, 't22-wording.test.ts', true],
  [WORDING, 'x-t22-wording.test.ts', true],
  [WORDING, 'a/t22-wording.test.ts', true],
  [WORDING, 'a/b/t22-wording.test.ts', true],
  [WORDING, 'a/b/c/x-t22-wording.test.ts', true],
  [WORDING, 'A/B/T22-Wording.Test.TS', true],
  [WORDING, `${cp(0xff41)}/t22-wording.test.ts`, true],
  [WORDING, `${cp(0xff34, 0xff12, 0xff12)}-wording.test.ts`, true],
  [WORDING, 't22-wording.test.tsx', false],
  [WORDING, 't22-wording.testx.ts', false],
  [WORDING, 'a/t22-wording.test.ts.', false],
  [WORDING, 'a/t22wording.test.ts', false],
  [WORDING, 'a/t22-wording.test.ts', true],
  [WORDING, 'a/t22-wording.test.ts/x', false],
  // **/names.test.*
  [NAMES, 'names.test.ts', true],
  [NAMES, 'a/names.test.ts', true],
  [NAMES, 'a/b/names.test.mjs', true],
  [NAMES, 'a/b/c/names.test.ts', true],
  [NAMES, 'Names.Test.TS', true],
  [NAMES, 'a/Names.Test.TS', true],
  [NAMES, `${WIDE_NAMES}.test.ts`, true],
  [NAMES, `a/${WIDE_NAMES}.test.ts`, true],
  [NAMES, 'names.testx', false],
  [NAMES, 'xnames.test.ts', false],
  [NAMES, 'a/names.test', false],
  [NAMES, 'a/names-test.ts', false],
  [NAMES, 'a/names.test.d', true],
  [NAMES, 'a/names.test.d/x', false],
  // a/*.md
  [MD, 'a/b.md', true],
  [MD, 'a/.md', true],
  [MD, 'A/B.MD', true],
  [MD, `a/${cp(0xff42)}.md`, true],
  [MD, 'a/b/c.md', false],
  [MD, 'b.md', false],
  [MD, 'x/a/b.md', false],
  [MD, 'a/b.mdx', false],
  [MD, 'a/b.md/x', false],
  [MD, 'a', false],
  // a/?.md
  [ONE, 'a/b.md', true],
  [ONE, 'A/B.MD', true],
  [ONE, `a/${cp(0x1f600)}.md`, true],
  [ONE, 'a/bb.md', false],
  [ONE, 'a/.md', false],
  [ONE, 'b/b.md', false],
  [ONE, 'a/b/c.md', false],
  [ONE, 'a/b.md/x', false],
  // a/**
  [REST, 'a', true],
  [REST, 'a/x', true],
  [REST, 'a/x/y', true],
  [REST, 'a/x/y/z', true],
  [REST, 'A/X', true],
  [REST, 'ab/x', false],
  [REST, 'b/a/x', false],
  [REST, 'b', false],
];

for (const [pattern, path, expected] of ROWS) {
  test(`patternMatches ${pattern} on ${JSON.stringify(path)} is ${expected}`, () => {
    assert.equal(matches(pattern, path), expected);
  });
}

test('patternMatches: ** alone matches every path, and a ** segment may match no segment', () => {
  assert.equal(matches('**', 'a'), true);
  assert.equal(matches('**', 'a/b/c'), true);
  assert.equal(matches('a/**/b', 'a/b'), true);
  assert.equal(matches('a/**/b', 'a/x/y/b'), true);
  assert.equal(matches('a/**/b', 'a/x/y'), false);
});

test('patternMatches: every other character is literal', () => {
  assert.equal(matches('a/b.c', 'a/bxc'), false);
  assert.equal(matches('a/b+c', 'a/b+c'), true);
  assert.equal(matches('a/(b)', 'a/(b)'), true);
  assert.equal(matches('a/b$', 'a/b$'), true);
});

test('patternMatches: the folder case is exact on the whole path (owner ruling R1)', () => {
  assert.equal(matches('**/names.test.*', 'a/names.test.d'), true);
  assert.equal(matches('**/names.test.*', 'a/names.test.d/x'), false);
});

const TREE = [
  't22-wording.test.ts',
  'a/t22-wording.test.ts',
  'a/b/x-t22-wording.test.ts',
  'a/b/c/t22-wording.test.ts',
  'a/t22-wording.test.tsx',
  'a/t22-wording.test.ts/x',
  'names.test.ts',
  'a/names.test.mjs',
  'a/b/names.test.d',
  'a/b/names.test.d/x',
  'a/b/c/names.test.',
  'a/names.test',
  'a/xnames.test.ts',
  'names.testx',
  'a/Names.Test.TS',
  'A/B/T22-Wording.Test.TS',
  'README.md',
  'docs/product/platform.md',
  'scripts/land',
  'a/b/c.md',
  'src/index.mjs',
  'src/names.test.ts.bak',
  'src/names.test/x.ts',
  'core/t22-wording.test.js',
  'core/x/y/names.test.mjs',
  'wideawake.yaml',
  '.claude/settings.json',
  'b/names-test.ts',
  'b/x/t22wording.test.ts',
  'b/x/t22-wording.test.ts.map',
];

test('the first project patterns match exactly this set of a made-up tree of 30 paths', () => {
  assert.equal(TREE.length, 30);
  const hit = (pattern) => TREE.filter((p) => matches(pattern, p));
  assert.deepEqual(hit(WORDING), [
    't22-wording.test.ts',
    'a/t22-wording.test.ts',
    'a/b/x-t22-wording.test.ts',
    'a/b/c/t22-wording.test.ts',
    'A/B/T22-Wording.Test.TS',
  ]);
  assert.deepEqual(hit(NAMES), [
    'names.test.ts',
    'a/names.test.mjs',
    'a/b/names.test.d',
    'a/b/c/names.test.',
    'a/Names.Test.TS',
    'src/names.test.ts.bak',
    'core/x/y/names.test.mjs',
  ]);
});

test('patternProblem names the two refusals and passes the rest', () => {
  assert.equal(typeof protectedLib.patternProblem, 'function', 'patternProblem is exported');
  const p = protectedLib.patternProblem;
  assert.equal(p('a/[bc].md'), 'holds a bracket or brace, which protected_patterns does not read');
  assert.equal(p('a/{b,c}.md'), 'holds a bracket or brace, which protected_patterns does not read');
  assert.equal(p('a/x**.md'), 'uses ** inside a segment; ** stands alone between slashes');
  assert.equal(p('a/**x/b'), 'uses ** inside a segment; ** stands alone between slashes');
  assert.equal(p('**/names.test.*'), null);
  assert.equal(p('a/**'), null);
  assert.equal(p('a/?.md'), null);
});

const withKey = (key, list) => `${FIXTURE_YAML}${key}: [${list.map((e) => `'${e}'`).join(', ')}]\n`;
const problemsOf = (text) => {
  const r = readProject(text);
  assert.equal(r.value, null, 'value is null when there is a problem');
  assert.ok(r.problems.every((p) => p.startsWith(`${FILE}: `)), r.problems.join('\n'));
  return r.problems;
};
const expectProblem = (text, needle) => {
  const problems = problemsOf(text);
  assert.ok(problems.some((p) => p.includes(needle)), `expected "${needle}" in:\n${problems.join('\n')}`);
};

test('protected_patterns: a bracket, a brace or ** inside a segment is refused with its line', () => {
  expectProblem(withKey('protected_patterns', ['a/[bc].md']), `${FILE}: protected_patterns: "a/[bc].md" holds a bracket or brace, which protected_patterns does not read`);
  expectProblem(withKey('protected_patterns', ['a/{b,c}.md']), `${FILE}: protected_patterns: "a/{b,c}.md" holds a bracket or brace, which protected_patterns does not read`);
  expectProblem(withKey('protected_patterns', ['a/x**.md']), `${FILE}: protected_patterns: "a/x**.md" uses ** inside a segment; ** stands alone between slashes`);
});

for (const pattern of ['**', 'docs/**', 'docs/product/*', 'docs/product']) {
  test(`protected_patterns: ${JSON.stringify(pattern)} matches all of "docs/product" and is refused`, () => {
    expectProblem(withKey('protected_patterns', [pattern]), `${FILE}: protected_patterns: "${pattern}" matches all of "docs/product"`);
  });
}

test('protected_patterns: a pattern that leaves the records folder some paths loads', () => {
  const r = readProject(withKey('protected_patterns', ['docs/product/*.test.ts']));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.protected_patterns, ['docs/product/*.test.ts']);
});

for (const pattern of ['docs/product/*/*', 'docs/product/wideawake-*']) {
  test(`protected_patterns: ${JSON.stringify(pattern)} matches a probe under "docs/product" and is refused`, () => {
    expectProblem(withKey('protected_patterns', [pattern]), `${FILE}: protected_patterns: "${pattern}" matches all of "docs/product"`);
  });
}

test('protected_patterns: docs/product/any-* leaves the probe names alone and loads', () => {
  const r = readProject(withKey('protected_patterns', ['docs/product/any-*']));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.protected_patterns, ['docs/product/any-*']);
});

test('protected_patterns: a fullwidth star pair or fullwidth brackets are judged in their NFKC form', () => {
  const stars = cp(0xff0a, 0xff0a);
  const open = cp(0xff3b);
  const close = cp(0xff3d);
  const starred = `a/x${stars}.md`;
  const bracketed = `a/${open}bc${close}.md`;
  expectProblem(withKey('protected_patterns', [starred]), `${FILE}: protected_patterns: "${starred}" uses ** inside a segment; ** stands alone between slashes`);
  expectProblem(withKey('protected_patterns', [bracketed]), `${FILE}: protected_patterns: "${bracketed}" holds a bracket or brace, which protected_patterns does not read`);
  assert.equal(protectedLib.patternProblem(starred), 'uses ** inside a segment; ** stands alone between slashes');
  assert.equal(protectedLib.patternProblem(bracketed), 'holds a bracket or brace, which protected_patterns does not read');
});

test('git_hooks: an entry with a fullwidth star holds a glob, and the line echoes the raw entry', () => {
  const entry = `.githooks/${cp(0xff0a)}`;
  expectProblem(withKey('git_hooks', [entry]), `${FILE}: git_hooks: "${entry}" holds a glob`);
});

test('patternMatches: six ** segments against a 40-segment path that cannot match return false', () => {
  const pattern = `${'**/'.repeat(6)}zz`;
  assert.equal(matches(pattern, Array(40).fill('a').join('/')), false);
  assert.equal(matches(pattern, `${Array(40).fill('a').join('/')}/zz`), true);
});

test('protected_patterns: the first project patterns load', () => {
  const r = readProject(withKey('protected_patterns', [WORDING, NAMES]));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.protected_patterns, [WORDING, NAMES]);
});

test('git_hooks: an entry with a glob is refused', () => {
  expectProblem(withKey('git_hooks', ['.githooks/*']), `${FILE}: git_hooks: ".githooks/*" holds a glob`);
});

test('git_hooks: a folder that overlaps one the method keeps is refused, naming it', () => {
  for (const entry of ['docs/product/hooks/', 'docs/']) {
    const problems = problemsOf(withKey('git_hooks', [entry]));
    assert.ok(
      problems.some((p) => p.startsWith(`${FILE}: git_hooks: "docs`) && p.includes('overlaps "docs/product", kept by the method')),
      `${entry}:\n${problems.join('\n')}`,
    );
  }
});

test('git_hooks: a folder that overlaps the specs or the plans folder is refused, naming it', () => {
  const rows = [
    ['docs/superpowers/', 'docs/superpowers/specs'],
    ['docs/superpowers/specs/sub/', 'docs/superpowers/specs'],
    ['docs/superpowers/plans/', 'docs/superpowers/plans'],
    ['docs/superpowers/plans/sub/', 'docs/superpowers/plans'],
  ];
  for (const [entry, named] of rows) {
    const problems = problemsOf(withKey('git_hooks', [entry]));
    assert.ok(
      problems.some((p) => p.startsWith(`${FILE}: git_hooks: "${entry}"`) && p.includes(`overlaps "${named}", kept by the method`)),
      `${entry}:\n${problems.join('\n')}`,
    );
  }
});

test('git_hooks: an outside entry that overlaps a git_hooks entry is refused by the outside line', () => {
  const text = `${FIXTURE_YAML}git_hooks: ['.githooks/']\noutside: ['.githooks/']\n`;
  expectProblem(text, `${FILE}: outside: ".githooks" overlaps ".githooks", kept by the method`);
});

test('git_hooks: a plain folder loads, kept with its slash', () => {
  const r = readProject(withKey('git_hooks', ['.githooks/']));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.git_hooks, ['.githooks/']);
});

test('a 0.1 project file reads with git_hooks and protected_patterns absent from the value', () => {
  const r = readProject(FIXTURE_YAML);
  assert.deepEqual(r.problems, []);
  assert.equal(Object.hasOwn(r.value, 'git_hooks'), false);
  assert.equal(Object.hasOwn(r.value, 'protected_patterns'), false);
});

// ---- protectedMatcher ----

const FW_STOP = cp(0xff0e);
const projectOf = (extra = '') => {
  const r = readProject(`${FIXTURE_YAML}${extra}`);
  assert.deepEqual(r.problems, []);
  return r.value;
};
const matcherFor = (project) => {
  assert.equal(typeof protectedLib.protectedMatcher, 'function', 'protectedMatcher is exported');
  return protectedLib.protectedMatcher(project);
};

test('protectedEntries keeps its 0.1 meaning: the fixed set, the check, then the protected entries cut at a glob', () => {
  const project = projectOf("check: scripts/project-check\nprotected: [rules/, brand/*.txt]\n");
  assert.deepEqual(protectedLib.protectedEntries(project), [
    'wideawake.yaml',
    'scripts/land',
    'scripts/check',
    'scripts/status',
    '.claude/',
    'scripts/project-check',
    'scripts/',
    'rules/',
    'brand/',
  ]);
});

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
// The three spellings of each: as written, with a capital, and with a fullwidth full stop.
const spellings = (p) => [
  p,
  p.replace(/\.claude/g, '.Claude').replace(/\.mcp/g, '.MCP'),
  p.replace(/\.(claude|mcp)/g, `${FW_STOP}$1`),
];

for (const p of GUARDED) {
  for (const s of spellings(p)) {
    test(`protectedMatcher: ${JSON.stringify(s)} is protected`, () => {
      assert.equal(matcherFor(projectOf())(s), true);
    });
  }
}

for (const p of ['.claude/worktrees/x/f', 'apps/claude/x', 'a/x.mcp.json', 'docs/claude.md', '.Claude/WorkTrees/x/f', 'src/x']) {
  test(`protectedMatcher: ${JSON.stringify(p)} is not protected`, () => {
    assert.equal(matcherFor(projectOf())(p), false);
  });
}

test('protectedMatcher: a .claude segment deeper under .claude/worktrees/ is protected, and the folder alone is', () => {
  const m = matcherFor(projectOf());
  assert.equal(m('.claude/worktrees/x/.claude/settings.json'), true);
  assert.equal(m('.claude/worktrees/x/.mcp.json'), true);
  assert.equal(m('.claude/worktrees'), true);
});

test('protectedMatcher: the fixed set, the check and the protected entries are protected as before', () => {
  const m = matcherFor(projectOf("check: scripts/project-check\nprotected: [rules/, brand/*.txt]\n"));
  for (const p of ['wideawake.yaml', 'scripts/land', 'scripts/check', 'scripts/status', 'scripts/project-check', 'rules/a.md', 'Brand/x.png']) {
    assert.equal(m(p), true, p);
  }
  assert.equal(m('src/x'), false);
});

test('protectedMatcher: git_hooks protects the folder in any spelling, and not a longer name', () => {
  const m = matcherFor(projectOf("git_hooks: ['.githooks/']\n"));
  assert.equal(m('.githooks/pre-commit'), true);
  assert.equal(m('.GitHooks/x'), true);
  assert.equal(m('.githooks'), true);
  assert.equal(m(`${FW_STOP}githooks/x`), true);
  assert.equal(m('.githooksx/y'), false);
  assert.equal(matcherFor(projectOf())('.githooks/pre-commit'), false);
});

test('protectedMatcher: protected_patterns protect what patternMatches matches', () => {
  const m = matcherFor(projectOf(`protected_patterns: ['${WORDING}', '${NAMES}']\n`));
  for (const p of ['t22-wording.test.ts', 'a/b/x-t22-wording.test.ts', 'A/B/T22-Wording.Test.TS', 'names.test.ts', 'a/Names.Test.TS', 'src/names.test.ts.bak', `a/${WIDE_NAMES}.test.ts`]) {
    assert.equal(m(p), true, p);
  }
  for (const p of ['t22-wording.test.tsx', 'a/xnames.test.ts', 'names.testx', 'src/index.mjs']) {
    assert.equal(m(p), false, p);
  }
});

test('protectedMatcher (e): a pattern also protects what is under a folder it matches (owner ruling R1)', () => {
  const m = matcherFor(projectOf(`protected_patterns: ['${NAMES}']\n`));
  assert.equal(m('a/names.test.d'), true);
  assert.equal(m('a/names.test.d/x'), true);
  assert.equal(m('a/names.test.d/y/z'), true);
  assert.equal(m('a/names.test/x'), false);
});

test('protectedMatcher: a 0.1 project protects nothing under apps/', () => {
  assert.equal(matcherFor(projectOf())('apps/web/src/index.ts'), false);
});

// ---- ruleWorktrees ----

const WT_LINE = (p) => `refused: ${p} is under .claude/worktrees/, which no landing may track`;
const treeOf = (files) => overlay({ list: () => [], read: () => null }, new Map(Object.entries(files)));
const worktrees = (args) => {
  assert.equal(typeof gate.ruleWorktrees, 'function', 'ruleWorktrees is exported');
  return gate.ruleWorktrees({ changed: [], modeChanged: [], ...args });
};

for (const p of ['.claude/worktrees/x/file', '.claude/worktrees', '.Claude/WorkTrees/x', `${FW_STOP}claude/worktrees/x`]) {
  test(`ruleWorktrees refuses ${JSON.stringify(p)} when added`, () => {
    const before = treeOf({ 'a.txt': 'a' });
    const after = overlay(before, new Map([[p, 'x']]));
    assert.equal(worktrees({ changed: [p], before, after }), WT_LINE(p));
    assert.equal(worktrees({ before, after }), WT_LINE(p), 'also read from the trees alone');
  });
  test(`ruleWorktrees refuses ${JSON.stringify(p)} when changed`, () => {
    const before = treeOf({ [p]: 'one' });
    const after = overlay(before, new Map([[p, 'two']]));
    assert.equal(worktrees({ changed: [p], before, after }), WT_LINE(p));
  });
  test(`ruleWorktrees refuses ${JSON.stringify(p)} when deleted`, () => {
    const before = treeOf({ [p]: 'one', 'a.txt': 'a' });
    const after = overlay(before, new Map([[p, null]]));
    assert.equal(worktrees({ changed: [p], before, after }), WT_LINE(p));
  });
  test(`ruleWorktrees refuses ${JSON.stringify(p)} when only its mode changed`, () => {
    const before = treeOf({ [p]: 'one' });
    assert.equal(worktrees({ modeChanged: [p], before, after: before }), WT_LINE(p));
  });
  test(`ruleWorktrees refuses ${JSON.stringify(p)} when renamed in`, () => {
    const before = treeOf({ 'src/mv.txt': 'moved' });
    const after = treeOf({ [p]: 'moved' });
    assert.equal(worktrees({ changed: ['src/mv.txt', p], before, after }), WT_LINE(p));
  });
}

test('ruleWorktrees: .claude/worktreesx/f and other paths give null', () => {
  const before = treeOf({ 'a.txt': 'a' });
  const after = overlay(before, new Map([['.claude/worktreesx/f', 'x'], ['.claude/settings.json', 'y'], ['apps/.claude/worktrees/x', 'z']]));
  assert.equal(worktrees({ changed: ['.claude/worktreesx/f', '.claude/settings.json', 'apps/.claude/worktrees/x'], before, after }), null);
  assert.equal(worktrees({ before, after: before }), null);
});

// ---- ruleOutside reaches the matcher ----

const OUTSIDE_TEXT = `${FIXTURE_YAML}outside:\n  - poc/\ngit_hooks: ['.githooks/']\nprotected_patterns: ['**/names.test.*']\n`;
const outsideLine = (p) => `refused: ${p} is kept by the method, and land outside lands no such path`;
const outsideOn = (p) => {
  const before = treeOf({ 'wideawake.yaml': OUTSIDE_TEXT });
  return gate.ruleOutside({ form: 'outside', changed: [p], before, after: overlay(before, new Map([[p, 'x']])) });
};

for (const p of ['poc/.mcp.json', 'poc/names.test.ts']) {
  test(`ruleOutside refuses ${JSON.stringify(p)} through the 0.2 protected set`, () => {
    assert.equal(outsideOn(p), outsideLine(p));
  });
}

test('ruleOutside lets a plain outside path through', () => {
  assert.equal(outsideOn('poc/plain.txt'), null);
});

// ---- I1, m1, m4: folder patterns, the fullwidth solidus, hooks under .claude/worktrees ----

// I1: the load sees what the matcher sees, a pattern that matches a folder above a records folder.
for (const [pattern, folder] of [['docs', 'docs/product'], ['*', 'docs/product'], ['docs/superpowers', 'docs/superpowers/specs']]) {
  test(`I1 protected_patterns: ${JSON.stringify(pattern)} matches a folder above "${folder}" and is refused at load`, () => {
    assert.deepEqual(problemsOf(withKey('protected_patterns', [pattern])), [`${FILE}: protected_patterns: "${pattern}" matches all of "${folder}"`]);
  });
}

test('I1 protected_patterns: the matcher agrees, a pattern that loads leaves the records folders unprotected', () => {
  const m = matcherFor(projectOf(`protected_patterns: ['docs/product/any-*', '${NAMES}']\n`));
  for (const p of ['docs/product/x.md', 'docs/superpowers/specs/x.md', 'docs/superpowers/plans/x.md']) assert.equal(m(p), false, p);
});

// m1: a fullwidth solidus is part of one segment; NFKC must not make it two.
const FW_SOLIDUS = cp(0xff0f);

test('m1 patternMatches: a root file whose name holds a fullwidth solidus is one segment', () => {
  assert.equal(matches('*.key', `x${FW_SOLIDUS}y.key`), true);
  assert.equal(matches('x/*.key', `x${FW_SOLIDUS}y.key`), false);
  assert.equal(matches('a/*.md', `a/b${FW_SOLIDUS}c.md`), true);
  assert.equal(matches('a/b/*.md', `a/b${FW_SOLIDUS}c.md`), false);
});

test('m-d patternMatches: a pattern segment holding a fullwidth solidus stays one segment', () => {
  assert.equal(matches(`x${FW_SOLIDUS}*.key`, `x${FW_SOLIDUS}y.key`), true);
  assert.equal(matches(`x${FW_SOLIDUS}*.key`, 'x/y.key'), false);
});

test('m1 protectedMatcher: patterns match a name with a fullwidth solidus as one segment', () => {
  const m = matcherFor(projectOf("protected_patterns: ['*.key', 'a/*.md']\n"));
  assert.equal(m(`x${FW_SOLIDUS}y.key`), true);
  assert.equal(m(`a/b${FW_SOLIDUS}c.md`), true);
});

test('m1 protectedMatcher: the .claude and .mcp.json segment test reads a fullwidth solidus as part of one segment', () => {
  const m = matcherFor(projectOf());
  // .claude/worktrees<U+FF0F>x is not under .claude/worktrees/: it is a .claude path
  assert.equal(m(`.claude/worktrees${FW_SOLIDUS}x/f`), true);
  // one segment named a<U+FF0F>.mcp.json, or a<U+FF0F>.claude, is neither name
  assert.equal(m(`a${FW_SOLIDUS}.mcp.json`), false);
  assert.equal(m(`a${FW_SOLIDUS}.claude/x`), false);
});

// m4: a git_hooks: entry at or under .claude/worktrees/ protects nothing a landing may track.
for (const entry of ['.claude/worktrees/hooks/', '.claude/worktrees/', '.claude/worktrees', '.Claude/WorkTrees/hooks/']) {
  test(`m4 git_hooks: ${JSON.stringify(entry)} is under .claude/worktrees/ and is refused at load`, () => {
    assert.deepEqual(problemsOf(withKey('git_hooks', [entry])), [`${FILE}: git_hooks: "${entry}" is under .claude/worktrees/, which no landing may track`]);
  });
}

test('m4 git_hooks: .claude/worktreesx/hooks/ is not under .claude/worktrees/ and loads', () => {
  const r = readProject(withKey('git_hooks', ['.claude/worktreesx/hooks/']));
  assert.deepEqual(r.problems, []);
});

test('ruleWorktrees names the first such path in code order', () => {
  const before = treeOf({});
  const after = treeOf({ 'z/ok': 'x', '.claude/worktrees/b': 'x', '.claude/worktrees/a': 'x' });
  assert.equal(worktrees({ changed: ['z/ok', '.claude/worktrees/b', '.claude/worktrees/a'], before, after }), WT_LINE('.claude/worktrees/a'));
});
