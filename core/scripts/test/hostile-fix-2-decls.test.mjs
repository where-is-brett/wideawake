// An env value never prints through a hooks block in a skill's or
// agent's front matter (Minor 1) or through a marketplace line (Minor 2). Every value is made up and found
// nowhere else (zq-...). Run with `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../check.mjs';
import { overlay } from '../lib/tree.mjs';
import * as decls from '../lib/hook-decls.mjs';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { RULE_PAGE } from '../lib/rule-block.mjs';
import { landYaml, makeRepo, pieceRepo, land } from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const json = (v) => JSON.stringify(v);
const read = (files) => decls.readDeclarations(tree(files));

const call = async (argv, opts) => {
  const out = [];
  const err = [];
  const o = process.stdout.write;
  const e = process.stderr.write;
  process.stdout.write = (s, ...rest) => (typeof s === 'string' ? (out.push(s), true) : o.call(process.stdout, s, ...rest));
  process.stderr.write = (s, ...rest) => (typeof s === 'string' ? (err.push(s), true) : e.call(process.stderr, s, ...rest));
  let code;
  try {
    code = await run(argv, opts);
  } finally {
    process.stdout.write = o;
    process.stderr.write = e;
  }
  return { code, out: out.join(''), err: err.join('') };
};
const page = () => placeRuleBlock('intro\n', readProject(landYaml({})).value).value;

// ---- Minor 1: a hooks block in a front matter ----

const AGENT = '.claude/agents/x.md';
const SKILL = '.claude/skills/x/SKILL.md';
const wholeLine = (file) => `${file} sets env inside what it runs, which cannot be read`;
const hooksLine = (file) =>
  `${file} has a hooks block that holds the letters env or an escape that could spell them, which Wideawake cannot read safely; put that command in a script listed under hook_scripts: and name the script instead`;
const definition = (file, block) => ({ [file]: `---\nname: x\n${block}\n---\nbody\n` });
const hooksBlock = (extra) => `hooks:\n  PreToolUse:\n    - hooks:\n        - type: command\n          command: node a.js\n${extra}`;

const HK_ROWS = [
  ['env:', (v) => hooksBlock(`          env:\n            T: ${v}`)],
  ['"env":', (v) => hooksBlock(`          "env":\n            T: ${v}`)],
  ['a flow map', (v) => hooksBlock(`          x: { env: { T: ${v} } }`)],
  ['ENV: in capitals', (v) => hooksBlock(`          ENV:\n            T: ${v}`)],
];

for (const file of [AGENT, SKILL]) {
  HK_ROWS.forEach(([what, make], i) => {
    test(`Minor 1, ${file}: a hooks block with ${what} is refused with the exact line, no command, no value`, () => {
      const files = definition(file, make(`zq-hk-secret-${i + 1}`));
      const r = read(files);
      assert.ok(r.problems.includes(hooksLine(file)), json(r.problems));
      assert.deepEqual(r.commands, []);
      assert.ok(!json(r).includes('zq-'), json(r));
    });
  });

  const SPELLINGS = [
    ['\\x65nv', '          "\\x65nv":\n            T: 1'],
    ['\\u0065nv', '          "\\u0065nv":\n            T: 1'],
    ['\\U00000065nv', '          "\\U00000065nv":\n            T: 1'],
    ['"e\\" then a line feed then nv":', '          "e\\\n          nv":\n            T: 1'],
    ['"e\\" then a carriage return and line feed then nv":', '          "e\\\r\n          nv":\n            T: 1'],
  ];
  for (const [what, extra] of SPELLINGS) {
    test(`Minor 1, ${file}: a hooks key spelled ${what} is refused with the same line`, () => {
      const files = definition(file, hooksBlock(extra));
      const r = read(files);
      assert.ok(r.problems.includes(hooksLine(file)), json(r.problems));
      assert.deepEqual(r.commands, []);
    });
  }

  test(`Minor 1, ${file}: a control, a hooks block holding \\" (make \\"x\\") is still one command`, () => {
    const block = 'hooks:\n Stop: "make \\"x\\""';
    const r = read(definition(file, block));
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.commands.map((c) => c.text), [block]);
  });

  test(`Minor 1, ${file}: a control, a hooks block with neither env nor a backslash is one command, as today`, () => {
    const block = hooksBlock('          timeout: 5');
    const r = read(definition(file, block));
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.commands.map((c) => c.text), [block]);
  });
}

test('Minor 1 through check: a hooks block with an env value prints no zq- value anywhere', async () => {
  for (const [i, file] of [AGENT, SKILL].entries()) {
    const dir = makeRepo({ yaml: {}, extra: { [RULE_PAGE]: page(), ...definition(file, HK_ROWS[0][1](`zq-hk-secret-9${i}`)) } });
    const r = await call([], { cwd: dir });
    const all = r.out + r.err;
    assert.ok(!all.includes('zq-'), all);
    assert.ok(all.includes(hooksLine(file)), all);
  }
});

// ---- Minor 2: an env string in a marketplace entry ----

const SET = '.claude/settings.json';
const entry = (env, key = 'env') => ({ m: { source: { source: 'directory', path: 'x' }, [key]: env } });
const ENV_VALUES = [
  ['holds a $', 'zq-mk-secret-1$HOME'],
  ['starts with ~x', '~xzq-mk-secret-2'],
  ['is shaped like a remote URL', 'https://example.invalid/zq-mk-secret-3'],
];

ENV_VALUES.forEach(([what, value]) => {
  test(`Minor 2: an env value that ${what} is not collected as a marketplace string`, () => {
    const files = { [SET]: json({ extraKnownMarketplaces: entry({ T: value }) }) };
    const strings = decls.readAll(tree(files)).marketStrings.map((m) => m.s);
    assert.ok(!strings.some((s) => s.includes('zq-')), json(strings));
    assert.ok(strings.includes('x'), json(strings));
  });

  test(`Minor 2 through check: an env value that ${what} reaches no output, and the env-inside refusal appears`, async () => {
    const dir = makeRepo({ yaml: {}, extra: { [RULE_PAGE]: page(), [SET]: json({ extraKnownMarketplaces: entry({ T: value }) }) } });
    const r = await call([], { cwd: dir });
    const all = r.out + r.err;
    assert.ok(!all.includes('zq-'), all);
    assert.ok(all.includes(wholeLine(SET)), all);
  });
});

test('Minor 2: an env key in any letter case, at any depth, is skipped', () => {
  const market = { m: { source: { source: 'directory', path: 'x' }, a: { b: { ENV: { T: 'zq-mk-secret-4' } } }, Env: ['zq-mk-secret-5'] } };
  const strings = decls.readAll(tree({ [SET]: json({ extraKnownMarketplaces: market }) })).marketStrings.map((m) => m.s);
  assert.ok(!strings.some((s) => s.includes('zq-')), json(strings));
});

test('Minor 2: no path candidate is built from an env string either', () => {
  const market = { m: { source: { source: 'directory', path: 'x' }, env: { T: '../zq-mk-secret-6' } } };
  const r = decls.readAll(tree({ [SET]: json({ extraKnownMarketplaces: market }) }));
  assert.ok(!json([r.marketplacePaths, r.marketplaceOutside]).includes('zq-'), json([r.marketplacePaths, r.marketplaceOutside]));
});

test('Minor 2 control: a marketplace path outside the tree is judged as today', () => {
  const market = { m: { source: { source: 'directory', path: '../zq-outside' } } };
  const r = decls.readAll(tree({ [SET]: json({ extraKnownMarketplaces: market }) }));
  assert.ok(r.marketStrings.some((m) => m.s === '../zq-outside' && m.isPath), json(r.marketStrings));
  assert.ok(r.marketplaceOutside.some((m) => m.path === '../zq-outside'), json(r.marketplaceOutside));
  assert.deepEqual(r.problems, []);
});

// ---- Minor 2 through land, where the "names a marketplace at" line is printed ----

test('Minor 2 through land: a marketplace entry whose env holds a remote-URL-shaped value prints no zq- value', () => {
  const market = { m: { source: { source: 'directory', path: 'x' }, env: { T: 'https://example.invalid/zq-mk-secret-7' } } };
  const dir = pieceRepo({ extra: { [SET]: json({ extraKnownMarketplaces: market }) } });
  const r = land(dir, ['piece', 'order-form']);
  const all = r.stdout + r.stderr;
  assert.equal(r.status, 1, all);
  assert.ok(!all.includes('zq-'), all);
});
