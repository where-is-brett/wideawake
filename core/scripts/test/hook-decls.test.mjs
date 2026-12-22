import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import * as decls from '../lib/hook-decls.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const json = (v) => JSON.stringify(v);
const SETTINGS = '.claude/settings.json';

const read = (files) => decls.readDeclarations(tree(files));
const problems = (files, project = {}, other = null) => decls.hookProblems(tree(files), project, other);
const needing = (files) => read(files).commands.filter((c) => !c.bare);
const echo = (command) => ({ type: 'command', command });
const hooks = (...handlers) => ({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: handlers }] } });

test('passesBare: true and colon pass', () => {
  for (const t of ['true', ':']) {
    assert.equal(decls.passesBare(t), true, t);
  }
  for (const t of ['echo hi', 'printf hi']) assert.equal(decls.passesBare(t), false, t);
});

test('passesBare: everything else does not', () => {
  const bad = [
    'echo a; b', 'echo a && b', 'echo a | b', 'echo $(b)', 'echo `b`', 'echo $HOME', 'echo a > f',
    'echo a < f', 'echo a &', 'echo (a)', 'echo a\nb', 'echo a\rb', '"echo" a', './echo a',
    '/bin/echo a', 'echox', 'env echo a', 'npx thing', '',
    "printf 'a b'", 'echo "docs/product/x.md is fine"',
  ];
  for (const t of bad) assert.equal(decls.passesBare(t), false, json(t));
});

test('canonical sorts keys at every depth', () => {
  assert.equal(decls.canonical({ b: 1, a: { d: [{ z: 1, y: 2 }], c: 'x' } }), '{"a":{"c":"x","d":[{"y":2,"z":1}]},"b":1}');
});

test('RUN_KEYS comes from protected, INERT_KEYS and LOADER_ENV are exported', () => {
  assert.ok(decls.INERT_KEYS.includes('autoCompactWindow'));
  assert.ok(decls.INERT_KEYS.includes('permissions'));
  assert.ok(!decls.INERT_KEYS.includes('hooks'));
  assert.ok(decls.LOADER_ENV.includes('BASH_ENV'));
  assert.ok(decls.LOADER_ENV.includes('NODE_'));
});

test('settings: two true hooks beside inert keys need no line', () => {
  const files = {
    [SETTINGS]: json({ ...hooks(echo('true a'), echo('true b')), autoCompactWindow: 5, permissions: { allow: [] } }),
  };
  const r = read(files);
  assert.deepEqual(r.problems, []);
  assert.equal(r.commands.length, 2);
  assert.ok(r.commands.every((c) => c.bare && c.file === SETTINGS));
  assert.deepEqual(problems(files), []);
});

test('settings: handlers that are not plain each need a line with their canonical text', () => {
  const handlers = [
    { type: 'http', url: 'https://example.test/x' },
    { type: 'mcp_tool', server: 's', tool: 't' },
    { type: 'prompt', prompt: 'say hi' },
    { type: 'agent', prompt: 'do it' },
    { type: 'command', command: 'echo hi', args: ['a'] },
    { type: 'command', command: 'echo hi', shell: 'powershell' },
  ];
  for (const h of handlers) {
    const files = { [SETTINGS]: json(hooks(h)) };
    const c = needing(files);
    assert.equal(c.length, 1, json(h));
    assert.equal(c[0].text, decls.canonical(h));
    assert.deepEqual(problems(files), [`${SETTINGS} runs ${json(decls.canonical(h))}, which no hook_scripts_cover: line covers`]);
    const cover = { hook_scripts_cover: [{ file: SETTINGS, command: decls.canonical(h) }] };
    assert.deepEqual(problems(files, cover), []);
  }
});

test('settings: a plain command handler with extra allowed keys is bare', () => {
  const h = { type: 'command', command: 'true', timeout: 3, statusMessage: 'x', shell: 'bash' };
  const files = { [SETTINGS]: json(hooks(h)) };
  assert.deepEqual(needing(files), []);
});

test('settings: a command handler that fails the pass test is not bare and needs the command text', () => {
  const files = { [SETTINGS]: json(hooks(echo('make x'))) };
  const c = needing(files);
  assert.equal(c.length, 1);
  assert.equal(c[0].text, 'make x');
  assert.deepEqual(problems(files), [`${SETTINGS} runs "make x", which no hook_scripts_cover: line covers`]);
});

test('settings: a hooks value of another shape is one command, canonical', () => {
  const files = { [SETTINGS]: json({ hooks: ['x'] }) };
  const c = read(files).commands;
  assert.equal(c.length, 1);
  assert.equal(c[0].text, '["x"]');
  assert.equal(c[0].bare, false);
});

test('settings: statusLine as an object and apiKeyHelper as a string each need a line', () => {
  const sl = { type: 'command', command: 'make x', padding: 1 };
  const files = { [SETTINGS]: json({ statusLine: sl, apiKeyHelper: 'get-key' }) };
  const lines = problems(files);
  assert.deepEqual(lines, [
    `${SETTINGS} runs ${json(decls.canonical(sl))}, which no hook_scripts_cover: line covers`,
    `${SETTINGS} runs "get-key", which no hook_scripts_cover: line covers`,
  ].sort());
});

test('settings: enabledPlugins and extraKnownMarketplaces entries are one command each', () => {
  const files = {
    [SETTINGS]: json({ enabledPlugins: { 'p@m': true, 'q@m': false }, extraKnownMarketplaces: { m: { source: { source: 'github', repo: 'a/b' } } } }),
  };
  const texts = read(files).commands.map((c) => c.text).sort();
  assert.deepEqual(texts, [
    '{"m":{"source":{"repo":"a/b","source":"github"}}}',
    '{"p@m":true}',
    '{"q@m":false}',
  ]);
});

test('settings: an unknown key gives the unknown-key line, and settings_keys_inert silences it', () => {
  const files = { [SETTINGS]: json({ zzNew: 1 }) };
  assert.deepEqual(problems(files), [
    `${SETTINGS} sets zzNew, a settings key this version does not know; list it under settings_keys_inert: if it runs nothing`,
  ]);
  assert.deepEqual(problems(files, { settings_keys_inert: ['zzNew'] }), []);
});

test('settings: a file that does not parse gives the parse line', () => {
  const files = { [SETTINGS]: '{ nope' };
  const expected = `${SETTINGS} does not parse as JSON, and Wideawake cannot read what it runs`;
  assert.deepEqual(read(files).problems, [expected]);
  assert.deepEqual(problems(files), [expected]);
});

test('settings: a file that parses to a non-object does not parse as settings', () => {
  const files = { [SETTINGS]: '[1]' };
  assert.deepEqual(read(files).problems, [`${SETTINGS} does not parse as JSON, and Wideawake cannot read what it runs`]);
});

test('env: a plain entry is readable, loader names and paths and expansions need a line', () => {
  assert.deepEqual(problems({ [SETTINGS]: json({ env: { FLAG: '1' } }) }), [`${SETTINGS} sets FLAG (value_sha256 ${decls.valueSha256('1')}), which no hook_scripts_cover: line covers`]);
  const cases = [['BASH_ENV', 'x'], ['NODE_OPTIONS', 'x'], ['K', 'a/b'], ['K', '${K}']];
  for (const [name, value] of cases) {
    const files = { [SETTINGS]: json({ env: { [name]: value } }) };
    const value_sha256 = decls.valueSha256(value);
    assert.deepEqual(read(files).envs, [{ file: SETTINGS, name, value_sha256 }]);
    assert.deepEqual(problems(files), [`${SETTINGS} sets ${name} (value_sha256 ${value_sha256}), which no hook_scripts_cover: line covers`]);
    assert.deepEqual(problems(files, { hook_scripts_cover: [{ file: SETTINGS, env: name, value_sha256 }] }), []);
    assert.equal(problems(files, { hook_scripts_cover: [{ file: SETTINGS, env: name, value_sha256: decls.valueSha256(value + 'x') }] }).length, 1);
    assert.equal(problems(files, { hook_scripts_cover: [{ file: 'other/' + SETTINGS, env: name, value_sha256 }] }).length, 1);
  }
});

test('env: an env of another shape is refused, and no command carries it', () => {
  const files = { [SETTINGS]: json({ env: { A: 1 } }) };
  assert.deepEqual(read(files).envs, []);
  assert.deepEqual(read(files).commands, []);
  assert.deepEqual(problems(files), [`${SETTINGS} sets env with a value that is not text`]);
});

const MCP = '.mcp.json';
const SERVER = { command: 'node', args: ['s.js'], env: { K: '${K}' } };

test('.mcp.json: a server and its env entry each need a line', () => {
  const files = { [MCP]: json({ mcpServers: { s: SERVER } }) };
  const r = read(files);
  assert.equal(r.commands.length, 1);
  assert.equal(r.commands[0].text, decls.canonical({ command: 'node', args: ['s.js'] }));
  assert.equal(r.commands[0].bare, false);
  assert.deepEqual(r.envs, [{ file: MCP, name: 'K', value_sha256: decls.valueSha256('${K}') }]);
  assert.deepEqual(problems(files), [
    `${MCP} runs ${json('{"args":["s.js"],"command":"node"}')}, which no hook_scripts_cover: line covers`,
    `${MCP} sets K (value_sha256 ${decls.valueSha256('${K}')}), which no hook_scripts_cover: line covers`,
  ].sort());
});

test('.mcp.json: a cover line whose text differs by one character does not cover', () => {
  const files = { [MCP]: json({ mcpServers: { s: { command: 'node' } } }) };
  const ok = { hook_scripts_cover: [{ file: MCP, command: '{"command":"node"}' }] };
  assert.deepEqual(problems(files, ok), []);
  const off = { hook_scripts_cover: [{ file: MCP, command: '{"command":"nodf"}' }] };
  assert.equal(problems(files, off).length, 1);
});

test('.mcp.json: a cover line for a/.mcp.json covers neither b/.mcp.json nor settings', () => {
  const text = '{"command":"node"}';
  const cover = { hook_scripts_cover: [{ file: 'a/.mcp.json', command: text }] };
  assert.deepEqual(problems({ 'a/.mcp.json': json({ mcpServers: { s: { command: 'node' } } }) }, cover), []);
  assert.equal(problems({ 'b/.mcp.json': json({ mcpServers: { s: { command: 'node' } } }) }, cover).length, 1);
  assert.equal(problems({ [SETTINGS]: json({ apiKeyHelper: text }) }, cover).length, 1);
});

test('.mcp.json: another shape is one command, canonical of the file', () => {
  const files = { [MCP]: json({ mcpServers: [1] }) };
  const r = read(files);
  assert.equal(r.commands.length, 1);
  assert.equal(r.commands[0].text, '{"mcpServers":[1]}');
  const files2 = { [MCP]: json({ other: 1 }) };
  assert.equal(read(files2).commands[0].text, '{"other":1}');
});

const SKILL = '.claude/skills/a/SKILL.md';

test('definitions: a skill whose front matter has hooks needs a line with the block text', () => {
  const block = 'hooks:\n  PreToolUse:\n    - matcher: Bash';
  const files = { [SKILL]: `---\nname: a\n${block}\n---\nbody\n` };
  const c = needing(files);
  assert.equal(c.length, 1);
  assert.equal(c[0].text, block);
  assert.equal(c[0].file, SKILL);
  assert.deepEqual(problems(files, { hook_scripts_cover: [{ file: SKILL, command: block }] }), []);
});

test('definitions: an agent mcpServers block needs a line', () => {
  const block = 'mcpServers:\n  s:\n    command: node';
  const files = { '.claude/agents/x.md': `---\nname: x\n${block}\n---\n` };
  const c = needing(files);
  assert.equal(c.length, 1);
  assert.equal(c[0].text, block);
});

test('definitions: a body bang command that passes needs no line', () => {
  const files = { [SKILL]: '---\nname: a\n---\nrun !`true hi` now\n' };
  const r = read(files);
  assert.deepEqual(r.commands.map((c) => [c.text, c.bare]), [['true hi', true]]);
  assert.deepEqual(problems(files), []);
});

test('definitions: a bang command that fails the test, and a bang block, need a line', () => {
  const one = { [SKILL]: '---\nname: a\n---\n!`make x`\n' };
  assert.deepEqual(needing(one).map((c) => c.text), ['make x']);
  const block = { [SKILL]: '---\nname: a\n---\n```!\nmake x\n```\n' };
  assert.deepEqual(needing(block).map((c) => c.text), ['make x']);
  assert.equal(problems(block).length, 1);
});

test('definitions: a bang with no closing backtick is the rest of the line', () => {
  const files = { [SKILL]: '---\nname: a\n---\n!`make x and more\n' };
  assert.deepEqual(needing(files).map((c) => c.text), ['make x and more']);
});

test('definitions: a bang after any character, white space or not, is a command', () => {
  const files = { [SKILL]: '---\nname: a\n---\nKEY=!`x` and (!`y`)\n' };
  assert.deepEqual(read(files).commands.map((c) => c.text), ['x', 'y']);
});

test('hostile M2: a hooks or mcpServers value with a flow map, list or quote not closed in its own lines cannot be read', () => {
  const line = `${SKILL} has a front matter Wideawake cannot read`;
  const rows = [
    'hooks: {Stop: [{hooks: [{type: command,\ncommand: "make evil"}]}]}',
    'mcpServers: [\nx]',
    'hooks:\n  a: "open',
  ];
  for (const block of rows) {
    const files = { [SKILL]: `---\nname: a\n${block}\n---\n` };
    assert.deepEqual(read(files).problems, [line], block);
    assert.deepEqual(read(files).commands, [], block);
  }
});

// A tag or an anchor before the opener does not end the value start; each row is its own test.
for (const block of [
  'hooks: !!map {\nStop: [{hooks: [{type: command, command: "make evil"}]}]}',
  'hooks: &x {\nStop: [{hooks: [{type: command, command: "make evil"}]}]}',
  'hooks: !t [\nx]',
  'hooks: !!str "open',
]) {
  test(`hostile M2 re-check: ${JSON.stringify(block)} cannot be read`, () => {
    const files = { [SKILL]: `---\nname: a\n${block}\n---\n` };
    assert.deepEqual(read(files).problems, [`${SKILL} has a front matter Wideawake cannot read`]);
    assert.deepEqual(read(files).commands, []);
  });
}

test('hostile M2: closed flow values, quotes in plain text and block scalars still read', () => {
  const rows = [
    'hooks: {Stop: [{hooks: [{type: command, command: "make x"}]}]}',
    "hooks:\n  a: don't\n  b: it's {here",
    'hooks:\n  a: |\n    echo "open\n    echo {',
  ];
  for (const block of rows) {
    const files = { [SKILL]: `---\nname: a\n${block}\n---\n` };
    assert.deepEqual(read(files).problems, [], block);
  }
});

test('definitions: front matter with a flow map at indent 0 gives the front-matter line', () => {
  const files = { [SKILL]: '---\n{a: b}\n---\nbody\n' };
  const expected = `${SKILL} has a front matter Wideawake cannot read`;
  assert.deepEqual(read(files).problems, [expected]);
  assert.deepEqual(problems(files), [expected]);
});

test('definitions: shell other than bash makes every bang command need a line', () => {
  const files = { [SKILL]: '---\nname: a\nshell: powershell\n---\n!`echo hi`\n' };
  assert.deepEqual(needing(files).map((c) => c.text), ['echo hi']);
  assert.equal(problems(files).length, 1);
});

test('spellings: case-folded paths are each read', () => {
  const settings = json({ apiKeyHelper: 'k' });
  for (const path of ['.Claude/Settings.json', 'apps/web/.CLAUDE/settings.local.json']) {
    assert.equal(read({ [path]: settings }).commands.length, 1, path);
  }
  assert.equal(read({ 'a/.MCP.json': json({ mcpServers: { s: { command: 'x' } } }) }).commands.length, 1);
  assert.equal(needing({ 'x/.claude/Skills/a/SKILL.MD': '---\nhooks:\n  a: b\n---\n' }).length, 1);
});

test('files that are not declaring files are not read', () => {
  assert.deepEqual(read({ 'a/settings.json': '{ nope', '.claude/notes.md': '---\nhooks:\n  a: b\n---\n' }), {
    commands: [], envs: [], marketplacePaths: [], problems: [],
  });
});

test('cover by either project file: main commands may be covered by the other file', () => {
  const files = { [SETTINGS]: json({ apiKeyHelper: 'get-key' }) };
  const other = { hook_scripts_cover: [{ file: SETTINGS, command: 'get-key' }] };
  assert.deepEqual(problems(files, {}, other), []);
  assert.equal(problems(files, {}).length, 1);
  assert.equal(problems(files, {}, null).length, 1);
});

test('cover compares file by norm and the command exactly', () => {
  const files = { [SETTINGS]: json({ apiKeyHelper: 'get-key' }) };
  assert.deepEqual(problems(files, { hook_scripts_cover: [{ file: '.Claude/Settings.json', command: 'get-key' }] }), []);
  assert.equal(problems(files, { hook_scripts_cover: [{ file: SETTINGS, command: 'get-key ' }] }).length, 1);
});

test('hookProblems lines are sorted by code unit', () => {
  const files = { [SETTINGS]: json({ zzNew: 1, apiKeyHelper: 'k', statusLine: 'z' }) };
  const lines = problems(files);
  assert.equal(lines.length, 3);
  assert.deepEqual(lines, [...lines].sort());
});

test('marketplacePaths: a ./plug source in apps/web resolves from the root and from the folder', () => {
  const files = {
    'apps/web/.claude/settings.json': json({ extraKnownMarketplaces: { m: { source: { source: 'directory', path: './plug' } } } }),
  };
  const paths = read(files).marketplacePaths;
  assert.deepEqual(paths.map((p) => p.path).sort(), ['apps/web/directory', 'apps/web/plug', 'directory', 'plug']);
  assert.ok(paths.every((p) => p.file === 'apps/web/.claude/settings.json'));
});

test('marketplacePaths: root settings, duplicates removed, bad results skipped', () => {
  const files = {
    [SETTINGS]: json({
      extraKnownMarketplaces: { m: { a: './plug', b: 'plug', c: '/abs', d: '../up', e: '', f: 'x/../..' } },
    }),
  };
  assert.deepEqual(read(files).marketplacePaths, [{ file: SETTINGS, path: 'plug' }]);
});

const FM_LINE = `${SKILL} has a front matter Wideawake cannot read`;
const BOM = String.fromCharCode(0xfeff);

test('fix C1: a leading BOM or trailing space on the opening line is read, a malformed opening line is refused', () => {
  const block = 'hooks:\n  a: b';
  assert.deepEqual(read({ [SKILL]: `${BOM}---\n${block}\n---\n` }).commands.map((c) => c.text), [block]);
  assert.deepEqual(read({ [SKILL]: `--- \n${block}\n---\n` }).commands.map((c) => c.text), [block]);
  assert.deepEqual(read({ [SKILL]: `---x\n${block}\n---\n` }).problems, [FM_LINE]);
  assert.deepEqual(read({ [SKILL]: `----\n${block}\n---\n` }).problems, [FM_LINE]);
  assert.deepEqual(read({ [SKILL]: `---\rhooks:\r  a: b\r---\r` }).problems, [FM_LINE]);
  assert.deepEqual(read({ [SKILL]: `---\r\n${block}\r\n---\r\n` }).problems, []);
});

test('fix C2: a quoted key holding a backslash is refused, and keys are compared by norm', () => {
  const escaped = { [SKILL]: '---\n"hook\\x73":\n  a: b\n---\n' };
  assert.deepEqual(read(escaped).problems, [FM_LINE]);
  assert.deepEqual(read({ [SKILL]: '---\n"hooks":\n  a: b\n---\n' }).commands.length, 1);
  const wide = String.fromCodePoint(0xff28, 0xff2f, 0xff2f, 0xff2b, 0xff33);
  assert.deepEqual(read({ [SKILL]: `---\n"${wide}":\n  a: b\n---\n` }).commands.length, 1);
});

test('fix I1: a declaring file that reads as non-string gives a problem', () => {
  const t = { list: () => [SETTINGS, MCP, SKILL], read: () => null };
  assert.deepEqual(decls.readDeclarations(t).problems, [
    `${MCP} does not parse as JSON, and Wideawake cannot read what it runs`,
    `${SETTINGS} does not parse as JSON, and Wideawake cannot read what it runs`,
    FM_LINE,
  ].sort());
});

test('fix I2: a bang fence is found anywhere on a line', () => {
  const four = { [SKILL]: '---\nname: a\n---\n````!\nmake x\n````\n' };
  assert.deepEqual(needing(four).map((c) => c.text), ['make x']);
  const word = { [SKILL]: '---\nname: a\n---\nx```!\nmake x\n```\n' };
  assert.deepEqual(needing(word).map((c) => c.text), ['make x']);
});

test('fix M1: an .mcp.json with another top-level key is another shape', () => {
  const text = json({ mcpServers: {}, x: { command: 'make x' } });
  const c = read({ [MCP]: text }).commands;
  assert.equal(c.length, 1);
  assert.equal(c[0].text, '{"mcpServers":{},"x":{"command":"make x"}}');
});

test('fix N1: a bang fence opening on a closing fence line is found', () => {
  const files = { [SKILL]: '---\nname: a\n---\n```!\nmake x\n``` ```!\nmake q\n```\n' };
  assert.deepEqual(needing(files).map((c) => c.text), ['make x', 'make q']);
});

test('fix round 2: a front matter line starting outside plain ASCII or with a tab is refused', () => {
  assert.deepEqual(read({ [SKILL]: `---\n${BOM}hooks:\n  a: b\n---\n` }).problems, [FM_LINE]);
  assert.deepEqual(read({ [SKILL]: '---\n\thooks:\n  a: b\n---\n' }).problems, [FM_LINE]);
  assert.deepEqual(read({ [SKILL]: `---\nhooks:\n  ${BOM}a: b\n---\n` }).problems, []);
});

test('fix round 2: a closing line must be exactly three dashes', () => {
  assert.deepEqual(read({ [SKILL]: '---\nhooks:\n  a: b\n--- \n' }).problems, [FM_LINE]);
  assert.deepEqual(read({ [SKILL]: '---\nhooks:\n  a: b\n---\n' }).problems, []);
});

test('fix round 3: a front matter whose first content line is indented is refused', () => {
  assert.deepEqual(read({ [SKILL]: '---\n  hooks:\n    a: b\n---\n' }).problems, [FM_LINE]);
  assert.deepEqual(read({ [SKILL]: '---\n# note\n\n  hooks:\n    a: b\n---\n' }).problems, [FM_LINE]);
});

test('fix round 3: a comment line before an indent-0 key still reads', () => {
  const r = read({ [SKILL]: '---\n# note\nname: a\nhooks:\n  a: b\n---\n' });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.commands.map((c) => c.text), ['hooks:\n  a: b']);
});

test('fix M2: bang commands before a fence on its opening line, and after its closing line, are read', () => {
  const files = { [SKILL]: '---\nname: a\n---\nrun !`make y` then ```!\nmake x\n``` and !`make z`\n' };
  assert.deepEqual(needing(files).map((c) => c.text).sort(), ['make x', 'make y', 'make z']);
});

test('task 2b: more loader variables in settings env need their own cover line', () => {
  const cases = [
    ['BASH_FUNC_x%%', '() { a; }'], ['bash_func_y', '() { a; }'], ['A%B', 'v'],
    ['JAVA_TOOL_OPTIONS', 'v'], ['_JAVA_OPTIONS', 'v'], ['JDK_JAVA_OPTIONS', 'v'], ['PROMPT_COMMAND', 'v'],
    ['SHELLOPTS', 'v'], ['BASHOPTS', 'v'], ['BASH_ENV', 'v'], ['ENV', 'v'],
  ];
  for (const [name, value] of cases) {
    const files = { [SETTINGS]: json({ env: { [name]: value } }) };
    assert.deepEqual(problems(files), [`${SETTINGS} sets ${name} (value_sha256 ${decls.valueSha256(value)}), which no hook_scripts_cover: line covers`], name);
    assert.deepEqual(problems(files, { hook_scripts_cover: [{ file: SETTINGS, env: name, value_sha256: decls.valueSha256(value) }] }), [], name);
    assert.equal(problems(files, { hook_scripts_cover: [{ file: SETTINGS, env: name, value_sha256: decls.valueSha256(value + 'x') }] }).length, 1, name);
  }
});

// final wave A: one row per name on the loader list.
for (const name of [
  'CLAUDE_ENV_FILE', 'CLAUDE_CODE_SHELL_PREFIX', 'CLAUDE_CONFIG_DIR', 'PERLLIB', 'LUA_INIT', 'LESSOPEN', 'CLASSPATH',
  'CLAUDE_CODE_SHELL', 'CLAUDE_CODE_PROCESS_WRAPPER', 'CLAUDE_CODE_GIT_BASH_PATH', 'CLAUDE_CODE_PLUGIN_DIRS',
  'CLAUDE_CODE_PLUGIN_CACHE_DIR', 'CLAUDE_CODE_PLUGIN_SEED_DIR', 'CLAUDE_CODE_AUTOMOUNT_ROOTS',
]) {
  test(`final wave A: a settings env ${name} needs its own cover line`, () => {
    const files = { [SETTINGS]: json({ env: { [name]: 'v' } }) };
    assert.deepEqual(problems(files), [`${SETTINGS} sets ${name} (value_sha256 ${decls.valueSha256('v')}), which no hook_scripts_cover: line covers`]);
    assert.deepEqual(problems(files, { hook_scripts_cover: [{ file: SETTINGS, env: name, value_sha256: decls.valueSha256('v') }] }), []);
    assert.equal(decls.LOADER_ENV.includes(name), true);
  });
}

// final wave C: .claude/launch.json declares what Claude Code runs; each configuration is one command.
const LAUNCH = '.claude/launch.json';
const CONFIG = { name: 'web', runtimeExecutable: 'make', runtimeArgs: ['dev'] };
test('final wave C: each launch.json configuration is one command, its canonical text', () => {
  const files = { [LAUNCH]: json({ version: '0.0.1', configurations: [CONFIG, { name: 'b', runtimeExecutable: 'x' }] }) };
  assert.deepEqual(read(files).commands.map((c) => c.text), [decls.canonical(CONFIG), decls.canonical({ name: 'b', runtimeExecutable: 'x' })]);
  // the lines are sorted by code unit
  assert.deepEqual(problems(files), [
    `${LAUNCH} runs ${json(decls.canonical({ name: 'b', runtimeExecutable: 'x' }))}, which no hook_scripts_cover: line covers`,
    `${LAUNCH} runs ${json(decls.canonical(CONFIG))}, which no hook_scripts_cover: line covers`,
  ]);
});
test('final wave C: a configuration covered by its canonical text needs nothing, and a nested .claude folder is read too', () => {
  for (const file of [LAUNCH, 'apps/web/.claude/launch.json']) {
    const files = { [file]: json({ configurations: [CONFIG] }) };
    assert.deepEqual(problems(files, { hook_scripts_cover: [{ file, command: decls.canonical(CONFIG) }] }), [], file);
    assert.equal(problems(files).length, 1, file);
  }
});
test('final wave C: a covered configuration whose runtimeArgs change is uncovered', () => {
  const changed = { ...CONFIG, runtimeArgs: ['evil'] };
  const files = { [LAUNCH]: json({ configurations: [changed] }) };
  assert.deepEqual(problems(files, { hook_scripts_cover: [{ file: LAUNCH, command: decls.canonical(CONFIG) }] }), [
    `${LAUNCH} runs ${json(decls.canonical(changed))}, which no hook_scripts_cover: line covers`,
  ]);
});
test('final wave C: a launch.json that is not JSON, or not an object, is unreadable', () => {
  const line = `${LAUNCH} does not parse as JSON, and Wideawake cannot read what it runs`;
  for (const text of ['{not json', '[]', '"x"']) assert.deepEqual(problems({ [LAUNCH]: text }), [line], text);
});
test('final wave C: configurations that are not a list of objects are unreadable; none at all is nothing to run', () => {
  const line = `${LAUNCH} has configurations that are not a list of objects, and Wideawake cannot read what it runs`;
  for (const configurations of ['make dev', {}, ['make dev'], [CONFIG, 3], [[]], null]) {
    assert.deepEqual(problems({ [LAUNCH]: json({ configurations }) }), [line], json(configurations));
  }
  assert.deepEqual(problems({ [LAUNCH]: json({}) }), []);
  assert.deepEqual(problems({ [LAUNCH]: json({ configurations: [] }) }), []);
});

test('final wave round 2 M-1: a launch.json key other than version and configurations cannot be read', () => {
  const line = `${LAUNCH} has a key Wideawake does not know, and Wideawake cannot read what it runs`;
  for (const extra of [{ setup: { runtimeExecutable: 'make' } }, { configuration: [CONFIG] }, { autoPort: true }]) {
    assert.deepEqual(problems({ [LAUNCH]: json({ version: '0.0.1', configurations: [], ...extra }) }), [line], json(extra));
  }
  assert.deepEqual(problems({ [LAUNCH]: json({ version: '0.0.1', configurations: [] }) }), []);
});

test('task 2b: a name that only holds a loader name inside it needs the same plain cover line as any other env entry', () => {
  assert.deepEqual(problems({ [SETTINGS]: json({ env: { MY_JAVA_OPTIONS_NOTE: 'v' } }) }), [`${SETTINGS} sets MY_JAVA_OPTIONS_NOTE (value_sha256 ${decls.valueSha256('v')}), which no hook_scripts_cover: line covers`]);
});

const ALIAS_LINE = (key) => `${SKILL} has a front matter block ${key} with a YAML alias, anchor or merge key, which Wideawake cannot read`;
const aliasFiles = (block, extra = '') => ({ [SKILL]: `---\nname: a\n${extra}${block}\n---\nbody\n` });

test('task 2b: an alias, a merge key or a used anchor in a hooks or mcpServers block cannot be read', () => {
  const rows = [
    ['hooks', 'hooks:\n  a:\n    command: *cmd', ''],
    ['mcpServers', 'mcpServers:\n  - *srv', ''],
    ['hooks', 'hooks:\n  <<: *base', ''],
    ['hooks', 'hooks:\n  - <<: {type: command}', ''],
    ['hooks', 'hooks:\n  a: &h {type: command}', 'x: *h\n'],
    ['hooks', 'hooks:\n  a: [*one, b]', ''],
    ['hooks', 'hooks:\n  a: {k: *one}', ''],
    ['hooks', 'hooks:\n  a: {k: v, j: *one}', ''],
    ['hooks', 'hooks:\n  a:\n    - *one', ''],
    ['hooks', 'hooks:\n  <<  : x', ''],
    ['hooks', 'hooks:\n  a: *one', ''],
    ['hooks', 'hooks:\n  *one : x', ''],
  ];
  for (const [key, block, extra] of rows) {
    const files = aliasFiles(block, extra);
    assert.deepEqual(read(files).problems, [ALIAS_LINE(key)], block);
    assert.deepEqual(read(files).commands, [], block);
    assert.deepEqual(problems(files), [ALIAS_LINE(key)], block);
    assert.deepEqual(problems(files, { hook_scripts_cover: [{ file: SKILL, command: block }] }), [ALIAS_LINE(key)], block);
  }
});

const NBSP = String.fromCharCode(0xa0);
{
  const rows = [
    ['I1 no-break space in a name', 'hooks:\n  PreToolUse:\n    - hooks:\n        - *' + NBSP + 'c', `x: &${NBSP}c {type: command, command: touch y}\n`],
    ['I2 explicit key, alias as key', 'hooks:\n  ? *ev\n  : [x]', 'y: &ev PreToolUse\n'],
    ['I2 explicit key, merge key', 'hooks:\n  a:\n    ? <<\n    : {type: command, command: touch y}', ''],
    ['I2 list item explicit key, alias', 'hooks:\n  - ? *a\n    : x', ''],
    ['I2 explicit key, anchor', 'hooks:\n  ? &a k\n  : v', 'x: *a\n'],
    ['I3 flow value right after a quoted key', 'hooks:\n  a: {"command":*c}', 'x: &c touch y\n'],
    ['M1 tag before an anchor', 'hooks:\n  a: !!map &h {type: command}', 'x: *h\n'],
    ['M1 tagged merge key', 'hooks:\n  !!merge <<: {type: command}', ''],
    ['M1 quoted merge key', 'hooks:\n  "<<": {type: command}', ''],
    ['M1 merge key in a flow list', 'hooks:\n  - [<<: {type: command}]', ''],
    ['M2 use of an anchor after an explicit key outside the block', 'hooks:\n  a: &h b', 'x:\n  ? *h\n  : v\n'],
  ];
  for (const [label, block, extra] of rows) {
    test(`task 2b fix round 1: ${label} cannot be read`, () => {
      const files = aliasFiles(block, extra);
      assert.deepEqual(read(files).problems, [ALIAS_LINE('hooks')]);
      assert.deepEqual(read(files).commands, []);
      assert.deepEqual(problems(files), [ALIAS_LINE('hooks')]);
    });
  }
}

test('task 2b: the key is named as written, and only the bad block is dropped', () => {
  const files = { [SKILL]: '---\n"mcpServers":\n  - *srv\nhooks:\n  a: b\n---\n' };
  assert.deepEqual(read(files).problems, [ALIAS_LINE('mcpServers')]);
  assert.deepEqual(read(files).commands.map((c) => c.text), ['hooks:\n  a: b']);
});

test('task 2b: an anchor with no use, a quoted star, a star inside a word and an ampersand inside a word are no alias', () => {
  const rows = [
    'hooks:\n  a:\n    command: "ls *.md"',
    'hooks:\n  a:\n    command: ls *.md',
    'hooks:\n  a:\n    command: echo a&b',
    'hooks:\n  a: &h b',
  ];
  for (const block of rows) {
    const files = aliasFiles(block);
    assert.deepEqual(read(files).problems, [], block);
    assert.deepEqual(problems(files), [`${SKILL} runs ${json(block)}, which no hook_scripts_cover: line covers`], block);
    assert.deepEqual(problems(files, { hook_scripts_cover: [{ file: SKILL, command: block }] }), [], block);
  }
});
