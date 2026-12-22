import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readProject, loadProject } from '../lib/project.mjs';
import { readSettings, settingFor } from '../lib/settings.mjs';
import { FIXTURE_YAML, FIXTURE, withProject } from './fixture.mjs';

const HASH = 'a'.repeat(64);
const FILE = 'wideawake.yaml';

const edit = (find, replacement) => {
  assert.ok(FIXTURE_YAML.includes(find), `fixture lacks ${JSON.stringify(find)}`);
  return FIXTURE_YAML.replace(find, replacement);
};
const NAME_LINE = '  name: Marlo\n';
const RECORDS_LINE = '  top_page: platform.md\n';

const refusedWith = (text, needle) => {
  const r = readProject(text);
  assert.equal(r.value, null, 'value is null when there is a problem');
  assert.ok(r.problems.length > 0, `no problem for ${needle}`);
  assert.ok(r.problems.every((p) => p.startsWith(`${FILE}: `)), r.problems.join('\n'));
  assert.ok(r.problems.some((p) => p.includes(needle)), `expected "${needle}" in:\n${r.problems.join('\n')}`);
};

test('the fixture reads with no problems and every default filled', () => {
  const r = readProject(FIXTURE_YAML);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value, {
    wideawake: '0.1.0',
    core_hash: `sha256:${HASH}`,
    core_from: 'user',
    project: 'tea-stand',
    principal: { name: 'Marlo', words_trailer: 'Principal-words' },
    records: { root: 'docs/product', top_page: 'platform.md', specs: 'docs/superpowers/specs', plans: 'docs/superpowers/plans' },
    check: null,
    time_zone: 'UTC',
    tiers: { lead: 'top', owner: 'high', builder: 'mid', search: 'low' },
    ahead: { default: 'off', streams: { 'tea-stand': 'draft' }, features: { 'tea-stand/orders': 'build' } },
    decides: { streams: { 'tea-stand': 'Marlo' }, features: { 'tea-stand/receipts': 'lead' } },
    principal_decides: [],
    protected: [],
    outside: [],
    extras: {},
    upgrades: 'principal',
  });
  assert.deepEqual(FIXTURE, r.value);
});

test('the smallest project file fills every default', () => {
  const r = readProject(`wideawake: 1.2.3\ncore_hash: sha256:${HASH}\nproject: a-b\nprincipal: {name: Ann}\n`);
  assert.deepEqual(r.problems, []);
  assert.equal(r.value.records.top_page, 'product.md');
  assert.equal(r.value.principal.name, 'Ann');
  assert.deepEqual(r.value.ahead, { default: 'off', streams: {}, features: {} });
  assert.deepEqual(r.value.decides, { streams: {}, features: {} });
});

const BAD_ROWS = [
  ['wideawake', edit('wideawake: 0.1.0', 'wideawake: 0.1')],
  ['core_hash', edit(`sha256:${HASH}`, 'sha256:abc')],
  ['core_hash', edit(`sha256:${HASH}`, `sha256:${'A'.repeat(64)}`)],
  ['core_from', `${FIXTURE_YAML}core_from: elsewhere\n`],
  ['project', edit('project: tea-stand', 'project: Tea Stand')],
  ['project', edit('project: tea-stand', `project: ${'a'.repeat(21)}`)],
  ['principal.name', edit(NAME_LINE, '  name: marlo\n')],
  ['principal.words_trailer', edit(NAME_LINE, `${NAME_LINE}  words_trailer: bad trailer\n`)],
  ['records.root', edit(RECORDS_LINE, `${RECORDS_LINE}  root: ../x\n`)],
  ['records.specs', edit(RECORDS_LINE, `${RECORDS_LINE}  specs: /x\n`)],
  ['records.plans', edit(RECORDS_LINE, `${RECORDS_LINE}  plans: a//b\n`)],
  ['records.top_page', edit(RECORDS_LINE, '  top_page: Platform.txt\n')],
  ['check', `${FIXTURE_YAML}check: /abs/run\n`],
  ['time_zone', `${FIXTURE_YAML}time_zone: not a zone\n`],
  ['tiers.lead', `${FIXTURE_YAML}tiers:\n  lead: huge\n`],
  ['tiers.boss', `${FIXTURE_YAML}tiers:\n  boss: top\n`],
  ['maybe', edit('    tea-stand: draft', '    tea-stand: maybe')],
  ['Nobody', edit('tea-stand: Marlo ', 'tea-stand: Nobody')],
  ['principal_decides', `${FIXTURE_YAML}principal_decides: ['']\n`],
  ['protected', `${FIXTURE_YAML}protected: [../x]\n`],
  ['outside', `${FIXTURE_YAML}outside: ['a\\b']\n`],
  ['extras', `${FIXTURE_YAML}extras:\n  x: y\n`],
  ['upgrades', `${FIXTURE_YAML}upgrades: nobody\n`],
  ['bogus', `${FIXTURE_YAML}bogus: 1\n`],
  ['records.bogus', edit(RECORDS_LINE, `${RECORDS_LINE}  bogus: x\n`)],
  ['principal', FIXTURE_YAML.replace('principal:\n  name: Marlo\n', '')],
  ['project', FIXTURE_YAML.replace('project: tea-stand\n', '')],
];
for (const [needle, text] of BAD_ROWS) {
  test(`a bad value is refused, naming ${needle}`, () => refusedWith(text, needle));
}

test('ahead_of_principal in flow form is read like the block form', () => {
  const flow = readProject(`${FIXTURE_YAML.replace(/ahead_of_principal:[\s\S]*?decides:/, 'decides:')}ahead_of_principal: {default: off}\n`);
  assert.deepEqual(flow.problems, []);
  const block = readSettings('ahead_of_principal:\n  default: off\n', { deciders: ['Marlo', 'lead'] }, FILE);
  assert.deepEqual(flow.value.ahead, { default: 'off', ...block.value.ahead });
});

test('a nested flow value under ahead_of_principal is refused', () => {
  const text = `${FIXTURE_YAML.replace(/ahead_of_principal:[\s\S]*?decides:/, 'decides:')}ahead_of_principal: {streams: {a: b}}\n`;
  const r = readProject(text);
  assert.equal(r.value, null);
  assert.ok(r.problems.some((p) => p.startsWith(`${FILE}: `) && /line \d+/.test(p)), r.problems.join('\n'));
});

// The fixture with its settings block for `key` replaced by the one flow line given, put last.
function withFlow(key, flowLine) {
  const rest = key === 'ahead_of_principal' ? FIXTURE_YAML.replace(/ahead_of_principal:[\s\S]*?decides:/, 'decides:') : FIXTURE_YAML.replace(/decides:[\s\S]*$/, '');
  const text = `${rest}${flowLine}\n`;
  return { text, line: text.split('\n').length - 1 };
}

test('a quoted value or key in a settings flow map is refused', () => {
  const cases = [
    ['ahead_of_principal', 'ahead_of_principal: {default: "off\\n  streams:\\n    tea: build"}'],
    ['ahead_of_principal', 'ahead_of_principal: {default: "build"}'],
    ['ahead_of_principal', 'ahead_of_principal: {"default": build}'],
    ['ahead_of_principal', "ahead_of_principal: {default: 'build'}"],
    ['decides', 'decides: {streams: "x"}'],
  ];
  for (const [key, flowLine] of cases) {
    const { text, line } = withFlow(key, flowLine);
    const r = readProject(text);
    assert.equal(r.value, null, flowLine);
    assert.ok(r.problems.some((p) => p.includes(key) && p.includes(`line ${line}`)), `${flowLine}\n${r.problems.join('\n')}`);
  }
});

test('a # inside a settings flow map is refused', () => {
  const { text, line } = withFlow('ahead_of_principal', 'ahead_of_principal: {default: build # off}');
  const r = readProject(text);
  assert.equal(r.value, null);
  assert.ok(r.problems.length > 0, 'a problem is given');
  assert.ok(r.problems.every((p) => p.startsWith(`${FILE}: `)), r.problems.join('\n'));
  assert.ok(r.problems.some((p) => p.includes(`line ${line}`)), r.problems.join('\n'));
});

test('a problem inside a settings flow map names the flow line', () => {
  const { text, line } = withFlow('ahead_of_principal', 'ahead_of_principal: {default: bogus}');
  const r = readProject(text);
  assert.equal(r.value, null);
  assert.ok(r.problems.some((p) => p.includes(`line ${line}`) && p.includes('bogus')), r.problems.join('\n'));
  for (const p of r.problems) {
    const n = /line (\d+)/.exec(p)?.[1];
    if (n) assert.ok(Number(n) <= line, `a line past the end of the file: ${p}`);
  }
});

test("the design's example project file reads with no problems", () => {
  const text = `wideawake: 0.1.0                 # the pinned version
core_hash: sha256:${HASH}        # the hash of that version's unpacked files
core_from: user                   # user | system: where the installed version is read from (10.2)
project: second-project           # id: a-z 0-9 hyphen, 1 to 20 characters
principal:
  name: Marlo                     # used in records' sources
  words_trailer: Principal-words  # the landing trailer that carries his words
records:
  root: docs/product              # the top page, streams/, briefs/, status files
  top_page: product.md
  specs: docs/superpowers/specs
  plans: docs/superpowers/plans
check: scripts/project-check      # the project's own check command; may be absent
time_zone: UTC
tiers: {lead: top, owner: high, builder: mid, search: low}
ahead_of_principal: {default: off}      # as today's settings.yaml
principal_decides:                # added to the core's floor, never taken from it
  - anything a customer sees
protected:                        # added to the fixed protected set (section 9)
  - rules/brand-barred-words.txt
extras: {}                        # see 7.4
upgrades: principal               # in the system form the install record may allow a lead's move (10.2)
`;
  const r = readProject(text);
  assert.deepEqual(r.problems, []);
  assert.notEqual(r.value, null);
});

const SETTINGS_KEY_FORMS = [
  ['double-quoted', 'decides:\n', '"decides":\n', 'decides'],
  ['single-quoted', 'ahead_of_principal:\n', "'ahead_of_principal':\n", 'ahead_of_principal'],
  ['spaced before the colon', 'decides:\n', 'decides :\n', 'decides'],
];
for (const [form, find, replacement, key] of SETTINGS_KEY_FORMS) {
  test(`a settings key ${form} is a problem, never dropped`, () => {
    const r = readProject(edit(find, replacement));
    assert.equal(r.value, null);
    assert.ok(r.problems.some((p) => p.startsWith(`${FILE}: `) && p.includes(key) && p.includes('block form')), r.problems.join('\n'));
  });
}

test('settings line numbers hold', () => {
  const r = readProject(edit('    tea-stand: draft', '    tea-stand: maybe'));
  assert.ok(r.problems.some((p) => p.includes('line 11')), r.problems.join('\n'));
});

test('a name that is a method word, holds a quote or a comma, is refused', () => {
  for (const name of ['lead', 'Lead', 'LEAD', 'Void', 'void', 'Mar"lo', 'Mar,lo']) {
    const text = edit(NAME_LINE, `  name: ${JSON.stringify(name)}\n`);
    refusedWith(text, 'principal.name');
  }
  const fine = edit(NAME_LINE, '  name: Mary-Lou\n').replace('tea-stand: Marlo ', 'tea-stand: Mary-Lou ');
  assert.deepEqual(readProject(fine).problems, []);
});

test('a records root with ./ or a trailing slash is normalised; .., /x, a\\b are problems', () => {
  const at = (root) => readProject(edit(RECORDS_LINE, `${RECORDS_LINE}  root: ${JSON.stringify(root)}\n`));
  assert.equal(at('./docs/x/').value.records.root, 'docs/x');
  assert.equal(at('docs/x').value.records.root, 'docs/x');
  for (const bad of ['../x', 'a/../b', '/x', 'a\\b', 'a//b', '']) {
    const r = at(bad);
    assert.equal(r.value, null, `"${bad}" should be refused`);
    assert.ok(r.problems.some((p) => p.includes('records.root')), r.problems.join('\n'));
  }
});

test('protected and outside keep a trailing slash for a folder', () => {
  const r = readProject(`${FIXTURE_YAML}protected: [./a/b/, c.md]\noutside: [x/, ./y]\n`);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.protected, ['a/b/', 'c.md']);
  assert.deepEqual(r.value.outside, ['x/', 'y']);
});

test('an outside path over the records or a protected path is a problem', () => {
  const cases = [
    'protected: [src/keep.md]\noutside: [src/keep.md]\n',
    'protected: [src/keep/]\noutside: [src/keep/deeper.md]\n',
    'protected: [src/keep/deeper.md]\noutside: [src/]\n',
    'outside: [docs/product/x.md]\n',
    'outside: [docs/]\n',
    'outside: [wideawake.yaml]\n',
    'outside: [scripts/a.mjs]\n',
    'outside: [scripts/]\n',
    'outside: [.claude/x]\n',
  ];
  for (const extra of cases) {
    const r = readProject(FIXTURE_YAML + extra);
    assert.equal(r.value, null, extra);
    assert.ok(r.problems.some((p) => p.includes('outside')), `${extra}${r.problems.join('\n')}`);
  }
  assert.deepEqual(readProject(`${FIXTURE_YAML}protected: [src/a.md]\noutside: [other/b.md]\n`).problems, []);
});

test('any extra is a problem in 0.1', () => {
  const r = readProject(`${FIXTURE_YAML}extras:\n  shadow: x\n  other: y\n`);
  assert.ok(r.problems.includes(`${FILE}: extras: extra "shadow" is not in this version`), r.problems.join('\n'));
  assert.ok(r.problems.includes(`${FILE}: extras: extra "other" is not in this version`), r.problems.join('\n'));
  assert.deepEqual(readProject(`${FIXTURE_YAML}extras: {}\n`).problems, []);
});

test('a yaml problem comes back as a problem with no value', () => {
  const r = readProject(`${FIXTURE_YAML}\tx: y\n`);
  assert.equal(r.value, null);
  assert.ok(r.problems.some((p) => p.includes('tab')));
});

test('the reader names the file it was given', () => {
  const r = readProject('wideawake: 0.1\n', 'other/wideawake.yaml');
  assert.ok(r.problems.every((p) => p.startsWith('other/wideawake.yaml: ')));
});

test('the reader never throws', () => {
  for (const bad of [undefined, null, 7, '', '- a\n', '{']) assert.ok(Array.isArray(readProject(bad).problems));
});

test('loadProject reads wideawake.yaml at the root', () => {
  const files = withProject({ 'a.md': 'x' });
  const r = loadProject({ read: (p) => files[p] ?? null });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value, FIXTURE);
});

test('loadProject reports a missing file', () => {
  const r = loadProject({ read: () => null });
  assert.equal(r.value, null);
  assert.deepEqual(r.problems, [`${FILE}: is missing`]);
});

test('settings read both blocks with the given deciders and refuse a fourth level', () => {
  const text = 'ahead_of_principal:\n  default: off\n  streams:\n    tea-stand: draft\ndecides:\n  streams:\n    tea-stand: Marlo\n';
  const r = readSettings(text, { deciders: ['Marlo', 'lead'] }, FILE);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value, {
    ahead: { default: 'off', streams: { 'tea-stand': 'draft' }, features: {} },
    decides: { streams: { 'tea-stand': 'Marlo' }, features: {} },
  });
  assert.ok(readSettings(text, { deciders: ['Ann', 'lead'] }, FILE).problems.some((p) => p.startsWith(`${FILE}: line 7`)));
  assert.ok(readSettings('ahead_of_principal:\n  streams:\n    a:\n      x: y\n', { deciders: ['Marlo', 'lead'] }, FILE).problems.length > 0);
  assert.ok(readSettings('ahead_of_someone:\n  default: off\n', { deciders: ['Marlo', 'lead'] }, FILE).problems.length > 0);
});

test('settingFor prefers feature, then stream, then default', () => {
  const s = FIXTURE;
  assert.equal(settingFor(s, 'ahead', 'tea-stand', 'orders'), 'build');
  assert.equal(settingFor(s, 'ahead', 'tea-stand', 'receipts'), 'draft');
  assert.equal(settingFor(s, 'ahead', 'other', 'x'), 'off');
  assert.equal(settingFor(s, 'decides', 'tea-stand', 'receipts'), 'lead');
  assert.equal(settingFor(s, 'decides', 'tea-stand', 'orders'), 'Marlo');
  assert.equal(settingFor(s, 'decides', 'other', 'x'), undefined);
});
