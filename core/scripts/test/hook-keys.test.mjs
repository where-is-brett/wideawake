// The project file's four keys (hook_scripts, hook_scripts_cover,
// settings_keys_inert, submodules), list items that are flat maps in the YAML reader, and the additions
// to the protected matcher (hook_scripts, submodules, .gitmodules, extra paths).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readYaml } from '../lib/yaml.mjs';
import { readProject } from '../lib/project.mjs';
import * as protectedLib from '../lib/protected.mjs';
import { FIXTURE_YAML } from './fixture.mjs';

const FILE = 'wideawake.yaml';

// ---- the YAML reader: a list item that is a flat map ----

const yamlOk = (text) => {
  const r = readYaml(text);
  assert.deepEqual(r.problems, []);
  return r.value;
};

const yamlRefused = (text, line, word) => {
  const r = readYaml(text, 'x.yaml');
  assert.ok(r.problems.length > 0, `no problem for ${JSON.stringify(text)}`);
  assert.ok(r.problems.every((p) => p.startsWith('x.yaml: ')), r.problems.join('\n'));
  assert.ok(
    r.problems.some((p) => p.includes(`line ${line}`) && p.includes(word)),
    `expected line ${line} ${word} in:\n${r.problems.join('\n')}`,
  );
};

const SECTION_7 = `git_hooks:                      # tracked folders holding git hooks (5.3)
  - .githooks/
hook_scripts:                   # files and folders a hook runs that the landing cannot read (5.4)
  - tools/hook-helpers/
hook_scripts_cover:             # hook commands by file and exact text, env entries by file, name and exact value,
                                # and hook scripts by path, that hook_scripts answers for (5.4)
  - file: .mcp.json
    env: SOME_SERVER_KEY
    value_sha256: "998d90b82eade69b21ccb960dfe0b0a48e345e3ebe6c081c09d678415856edf4"
  - file: .claude/settings.json
    command: "$HOME/bin/x"
settings_keys_inert:            # settings keys unknown to this version that the principal has judged run nothing (5.4)
  - someNewDisplayKey
submodules:                     # gitlinks the project keeps; each is protected (5.4)
  - vendor/lib
protected_patterns:             # matched exactly (6.4)
  - "**/*t22-wording.test.ts"
  - "**/names.test.*"
`;

test('yaml: the design section 7 example reads to the expected value', () => {
  assert.deepEqual(yamlOk(SECTION_7), {
    git_hooks: ['.githooks/'],
    hook_scripts: ['tools/hook-helpers/'],
    hook_scripts_cover: [
      { file: '.mcp.json', env: 'SOME_SERVER_KEY', value_sha256: '998d90b82eade69b21ccb960dfe0b0a48e345e3ebe6c081c09d678415856edf4' },
      { file: '.claude/settings.json', command: '$HOME/bin/x' },
    ],
    settings_keys_inert: ['someNewDisplayKey'],
    submodules: ['vendor/lib'],
    protected_patterns: ['**/*t22-wording.test.ts', '**/names.test.*'],
  });
});

test('yaml: a quoted value holding ": " in a list item map reads', () => {
  assert.deepEqual(yamlOk('a:\n  - file: a\n    command: "x: y"\n'), { a: [{ file: 'a', command: 'x: y' }] });
});

test('yaml: a nested value under a list item map is a problem', () => {
  yamlRefused('a:\n  - file: a\n    command:\n      y: z\n', 3, "a list item's keys hold plain values only");
});

test('yaml: a key twice in one list item map is a problem', () => {
  yamlRefused('a:\n  - file: a\n    file: b\n', 3, 'duplicate key "file"');
});

test('yaml: a quoted "a: b" list item stays a scalar', () => {
  assert.deepEqual(yamlOk('a:\n  - "a: b"\n'), { a: ['a: b'] });
});

test('yaml: "a:b" and a URL list item stay scalars', () => {
  assert.deepEqual(yamlOk('a:\n  - a:b\n  - http://x\n'), { a: ['a:b', 'http://x'] });
});

test('yaml: a flow map as a list item stays a problem', () => {
  yamlRefused('a:\n  - {b: c}\n', 2, 'line 2');
});

// ---- the project file: load rules ----

const withKey = (key, list) => `${FIXTURE_YAML}${key}: [${list.map((e) => `'${e}'`).join(', ')}]\n`;
const problemsOf = (text) => {
  const r = readProject(text);
  assert.equal(r.value, null, 'a problem makes the value null');
  return r.problems;
};
const expectProblem = (text, line) => {
  const problems = problemsOf(text);
  assert.ok(problems.includes(line), `expected:\n${line}\ngot:\n${problems.join('\n')}`);
};

test('hook_scripts: an entry with a glob is refused', () => {
  expectProblem(withKey('hook_scripts', ['tools/*']), `${FILE}: hook_scripts: "tools/*" holds a glob`);
});

test('hook_scripts: an entry that overlaps the records root, specs or plans is refused, naming it', () => {
  const rows = [
    ['docs/product/h/', 'docs/product'],
    ['docs/', 'docs/product'],
    ['docs/superpowers/specs/x/', 'docs/superpowers/specs'],
    ['docs/superpowers/plans/', 'docs/superpowers/plans'],
  ];
  for (const [entry, named] of rows) {
    expectProblem(withKey('hook_scripts', [entry]), `${FILE}: hook_scripts: "${entry}" overlaps "${named}", kept by the method`);
  }
});

test('hook_scripts: an entry under .claude/worktrees/ is refused', () => {
  expectProblem(withKey('hook_scripts', ['.claude/worktrees/x/']), `${FILE}: hook_scripts: ".claude/worktrees/x/" is under .claude/worktrees/, which no landing may track`);
});

const NEEDS = 'needs file: with command:, or file: with env: and value_sha256:';
const coverText = (items) => `${FIXTURE_YAML}hook_scripts_cover:\n${items}`;

test('hook_scripts_cover: an item with only a file is refused', () => {
  expectProblem(coverText('  - file: a.json\n'), `${FILE}: hook_scripts_cover[0]: ${NEEDS}`);
});

test('hook_scripts_cover: an item with a command and no file is refused', () => {
  expectProblem(coverText('  - command: x\n'), `${FILE}: hook_scripts_cover[0]: ${NEEDS}`);
});

test('hook_scripts_cover: an item with an env and no value is refused', () => {
  expectProblem(coverText('  - file: a.json\n    env: K\n'), `${FILE}: hook_scripts_cover[0]: ${NEEDS}`);
});

test('hook_scripts_cover: an item with a value and no env is refused, the index naming the item', () => {
  expectProblem(coverText('  - file: a.json\n    command: x\n  - file: b.json\n    value: v\n'), `${FILE}: hook_scripts_cover[1]: ${NEEDS}`);
});

test('hook_scripts_cover: an item holding file, command and env together is refused', () => {
  expectProblem(coverText('  - file: a.json\n    command: x\n    env: K\n'), `${FILE}: hook_scripts_cover[0]: ${NEEDS}`);
});

test('hook_scripts_cover: an item holding file, command and value together is refused', () => {
  expectProblem(coverText('  - file: a.json\n    command: x\n    value: v\n'), `${FILE}: hook_scripts_cover[0]: ${NEEDS}`);
});

test('hook_scripts_cover: an unknown key in an item is refused, naming the item and the key', () => {
  expectProblem(coverText('  - file: a.json\n    command: x\n    note: y\n'), `${FILE}: hook_scripts_cover[0].note: unknown key`);
});

test('hook_scripts_cover: the item index is the source index when an earlier item is not a mapping', () => {
  expectProblem(coverText('  - x\n  - file: a.json\n'), `${FILE}: hook_scripts_cover[1]: ${NEEDS}`);
});

test('hook_scripts_cover: an item whose file fails the path check gives the path problem and no needs line', () => {
  const problems = problemsOf(coverText('  - file: ../x\n    command: y\n'));
  assert.ok(problems.some((p) => p.startsWith(`${FILE}: hook_scripts_cover[0].file: `)), problems.join('\n'));
  assert.ok(!problems.some((p) => p.includes(NEEDS)), problems.join('\n'));
});

test('yaml: a __proto__ key in a list item map is refused, first or later', () => {
  yamlRefused('a:\n  - __proto__: x\n', 2, 'key "__proto__" is not allowed');
  yamlRefused('a:\n  - file: a\n    __proto__: x\n', 3, 'key "__proto__" is not allowed');
});

test('settings_keys_inert: a key the core runs is refused', () => {
  for (const key of ['hooks', 'statusLine', 'env', 'managedMcpServers']) {
    expectProblem(withKey('settings_keys_inert', [key]), `${FILE}: settings_keys_inert: "${key}" runs something, so Wideawake reads it and it cannot be listed as inert`);
  }
});

test('settings_keys_inert: an unknown display key loads', () => {
  const r = readProject(withKey('settings_keys_inert', ['someNewDisplayKey']));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.settings_keys_inert, ['someNewDisplayKey']);
});

test('RUN_KEYS is exported with exactly the run keys, in order', () => {
  assert.deepEqual(protectedLib.RUN_KEYS, [
    'hooks', 'statusLine', 'fileSuggestion', 'apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport',
    'gcpAuthRefresh', 'otelHeadersHelper', 'customHeadersHelper', 'policyHelper', 'processWrapper',
    'sshHostCommands', 'sshConfigs', 'sandbox', 'defaultShell', 'enabledPlugins', 'extraKnownMarketplaces',
    'appendPlugins', 'prependPlugins', 'pluginConfigs', 'syncClaudeAiPlugins', 'syncClaudeAiSkills',
    'allowedChannelPlugins', 'managedMcpServers',
  ]);
});

test('submodules: an entry with a glob is refused', () => {
  expectProblem(withKey('submodules', ['vendor/*']), `${FILE}: submodules: "vendor/*" holds a glob`);
});

test('hook_scripts, submodules and a two-item cover list load to the exact value', () => {
  const text = `${FIXTURE_YAML}hook_scripts: [tools/h/]\nsubmodules: [vendor/lib]\nhook_scripts_cover:\n  - file: .mcp.json\n    env: K\n    value_sha256: "c9476daa6db6bf3e5a1ac30aa15aa404fd8e908732b3c19d4059098c19b1e070"\n  - file: .claude/settings.json\n    command: "$HOME/bin/x"\n`;
  const r = readProject(text);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.hook_scripts, ['tools/h/']);
  assert.deepEqual(r.value.submodules, ['vendor/lib']);
  assert.deepEqual(r.value.hook_scripts_cover, [
    { file: '.mcp.json', env: 'K', value_sha256: 'c9476daa6db6bf3e5a1ac30aa15aa404fd8e908732b3c19d4059098c19b1e070' },
    { file: '.claude/settings.json', command: '$HOME/bin/x' },
  ]);
});

test('a 0.1 project file reads with none of the four keys in the value', () => {
  const r = readProject(FIXTURE_YAML);
  assert.deepEqual(r.problems, []);
  for (const key of ['hook_scripts', 'hook_scripts_cover', 'settings_keys_inert', 'submodules']) {
    assert.equal(Object.hasOwn(r.value, key), false, key);
  }
});

test('outside: an entry over a hook_scripts entry is refused by the outside line', () => {
  const text = `${FIXTURE_YAML}hook_scripts: ['tools/h/']\noutside: ['tools/']\n`;
  expectProblem(text, `${FILE}: outside: "tools" overlaps "tools/h", kept by the method`);
});

// ---- protectedMatcher ----

const matcherFor = (extraYaml, extra) => {
  const r = readProject(`${FIXTURE_YAML}${extraYaml}`);
  assert.deepEqual(r.problems, []);
  return extra === undefined ? protectedLib.protectedMatcher(r.value) : protectedLib.protectedMatcher(r.value, extra);
};

test('matcher: hook_scripts entries protect what is under a folder and the file itself', () => {
  const m = matcherFor('hook_scripts: [tools/h/, bin/x.sh]\n');
  for (const p of ['tools/h/a', 'Tools/H/b', 'bin/x.sh']) assert.equal(m(p), true, p);
  for (const p of ['bin/x.shx', 'tools/hx']) assert.equal(m(p), false, p);
});

test('matcher: submodules protect the path and .gitmodules', () => {
  const m = matcherFor('submodules: [vendor/lib]\n');
  for (const p of ['vendor/lib', 'vendor/lib/a', '.gitmodules']) assert.equal(m(p), true, p);
  assert.equal(m('vendor/libx'), false);
});

test('matcher: with no submodules, .gitmodules is not protected', () => {
  const m = matcherFor('');
  assert.equal(m('.gitmodules'), false);
});

test('matcher: extra paths protect themselves and what is under them', () => {
  const m = matcherFor('', ['plug/m/']);
  assert.equal(m('plug/m/x'), true);
  assert.equal(m('plug/mx'), false);
  assert.equal(m('plug/other'), false);
});

test('matcher: with no extra the meaning is the one piece 3 gave', () => {
  const m = matcherFor('');
  assert.equal(m('plug/m/x'), false);
  assert.equal(m('wideawake.yaml'), true);
  assert.equal(m('a/.claude/x'), true);
});
