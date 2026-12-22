// Every row builds throwaway repositories and trees with made-up
// data; each secret-looking value (zq-...) occurs nowhere else. Run with
// `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
//
// Parts: C1 (an MCP server env in a front matter, and an env inside any whole-printed value), C2 (the
// include listing reads every level), Minor 1 (a key added between the landing environment and the config
// read: the rows go against requireEnvSame, because land.mjs has no seam that can add a key at that moment),
// Minor 3 (a positive control for the config-hook row), C3 (a filter command that runs something in the
// work tree). No row for the system level: runEnv() drops every GIT_ variable, so GIT_CONFIG_SYSTEM in the
// child's environment never reaches git and the system level cannot be pointed at a scratch file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { run } from '../check.mjs';
import { overlay, cleanEnvCarryingNothing, requireEnvSame } from '../lib/tree.mjs';
import * as decls from '../lib/hook-decls.mjs';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { RULE_PAGE } from '../lib/rule-block.mjs';
import { Refusal } from '../lib/refusal.mjs';
import { landingEnv } from '../lib/landing.mjs';
import { AGREED, DOC, landYaml, makeRepo, mkTmp, pieceRepo, refuses, row, sh, succeeds, write } from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const json = (v) => JSON.stringify(v);
const read = (files) => decls.readDeclarations(tree(files));
const problems = (files, project = {}) => decls.hookProblems(tree(files), project, null);
const sha = (v) => decls.valueSha256(v);
const everyText = (files, project = {}) => json([problems(files, project), read(files).commands.map((c) => c.text)]);

// ---- C1 (part): an MCP server env in a skill or agent front matter ----

const AGENT = '.claude/agents/x.md';
const SKILL = '.claude/skills/x/SKILL.md';
const fmLine = (file) => `${file} sets an MCP server env in a front matter, which cannot be read server by server`;
const definition = (file, block) => ({ [file]: `---\nname: x\n${block}\n---\nbody\n` });

const FM_ROWS = [
  ['env:', (v) => `mcpServers:\n  s:\n    command: node\n    env:\n      T: ${v}`],
  ['"env":', (v) => `mcpServers:\n  s:\n    command: node\n    "env":\n      T: ${v}`],
  ["'env':", (v) => `mcpServers:\n  s:\n    command: node\n    'env':\n      T: ${v}`],
  ['a flow map', (v) => `mcpServers:\n  s: { command: node, env: { T: ${v} } }`],
  ['env two levels deeper', (v) => `mcpServers:\n  s:\n    command: node\n    opts:\n      inner:\n        env:\n          T: ${v}`],
  ['ENV: in capitals', (v) => `mcpServers:\n  s:\n    command: node\n    ENV:\n      T: ${v}`],
];

for (const file of [AGENT, SKILL]) {
  FM_ROWS.forEach(([what, make], i) => {
    test(`C1 front matter, ${file}: ${what} is refused with the exact line, no command, no value, no cover clears it`, () => {
      const value = `zq-fm-secret-${i + 1}`;
      const block = make(value);
      const files = definition(file, block);
      assert.ok(read(files).problems.includes(fmLine(file)), json(read(files).problems));
      assert.deepEqual(read(files).commands, []);
      assert.ok(!everyText(files).includes('zq-'), everyText(files));
      const covers = { hook_scripts_cover: [{ file, command: block }, { file, env: 'T', value_sha256: sha(value) }] };
      assert.ok(problems(files, covers).includes(fmLine(file)), 'a cover line cleared the refusal');
      assert.ok(!everyText(files, covers).includes('zq-'), everyText(files, covers));
    });
  });

  test(`C1 front matter, ${file}: a backslash with no env in the chunk gives the same line`, () => {
    const block = 'mcpServers:\n  s:\n    command: "a\\tb"';
    const files = definition(file, block);
    assert.ok(read(files).problems.includes(fmLine(file)), json(read(files).problems));
    assert.deepEqual(read(files).commands, []);
  });

  test(`C1 front matter, ${file}: a control with no env and no backslash is one command, as before`, () => {
    const block = 'mcpServers:\n  s:\n    command: node';
    const files = definition(file, block);
    assert.deepEqual(read(files).problems, []);
    assert.deepEqual(read(files).commands.map((c) => c.text), [block]);
  });
}

// through check: the agent file's env value reaches no output, and no line to paste names its mcpServers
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

test('C1 through check: an agent file with an MCP server env prints no value and no line to cover its mcpServers', async () => {
  const page = placeRuleBlock('intro\n', readProject(landYaml({})).value).value;
  const dir = makeRepo({ yaml: {}, extra: { [RULE_PAGE]: page, ...definition(AGENT, FM_ROWS[0][1]('zq-fm-secret-9')) } });
  const r = await call([], { cwd: dir });
  const all = r.out + r.err;
  assert.ok(!all.includes('zq-'), all);
  const mine = all.split('\n').filter((l) => l.startsWith('information: to cover it') && l.includes('mcpServers'));
  assert.deepEqual(mine, [], all);
});

// ---- C1 (rest): an env anywhere in what is printed whole ----

const SETTINGS = '.claude/settings.json';
const MCP = '.mcp.json';
const LAUNCH = '.claude/launch.json';
const wholeLine = (file) => `${file} sets env inside what it runs, which cannot be read`;

const WHOLE_ROWS = [
  ['managedMcpServers', SETTINGS, (e) => ({ managedMcpServers: { s: { command: 'node', ...e } } })],
  ['pluginConfigs', SETTINGS, (e) => ({ pluginConfigs: { p: { options: { a: 1, ...e } } } })],
  ['sandbox', SETTINGS, (e) => ({ sandbox: { network: { allow: ['a'], ...e } } })],
  ['an enabledPlugins entry', SETTINGS, (e) => ({ enabledPlugins: { 'p@m': { on: true, ...e } } })],
  ['an extraKnownMarketplaces entry', SETTINGS, (e) => ({ extraKnownMarketplaces: { m: { source: { source: 'directory', path: 'x' }, ...e } } })],
  ['an .mcp.json server whose rest nests an object', MCP, (e) => ({ mcpServers: { s: { command: 'node', args: [], extra: { k: 1, ...e } } } })],
  ['a launch.json configuration', LAUNCH, (e) => ({ version: '0.0.1', configurations: [{ name: 'a', runtimeExecutable: 'node', ...e }] })],
];

WHOLE_ROWS.forEach(([what, file, make], i) => {
  test(`C1 whole: ${what} holding an env is refused with the exact line, no command, no value`, () => {
    const value = `zq-whole-secret-${i + 1}`;
    const files = { [file]: json(make({ env: { T: value } })) };
    assert.deepEqual(read(files).problems, [wholeLine(file)]);
    assert.deepEqual(read(files).commands, []);
    assert.ok(!everyText(files).includes('zq-'), everyText(files));
    const covers = { hook_scripts_cover: [{ file, command: json(make({ env: { T: value } })) }, { file, env: 'T', value_sha256: sha(value) }] };
    assert.ok(problems(files, covers).includes(wholeLine(file)), 'a cover line cleared the refusal');
    assert.ok(!everyText(files, covers).includes('zq-'), everyText(files, covers));
  });

  test(`C1 whole control: ${what} without env is read as today`, () => {
    const files = { [file]: json(make({})) };
    assert.deepEqual(read(files).problems, []);
    assert.ok(read(files).commands.length >= 1, 'a command is pushed');
  });
});

// ---- C2: the include listing reads every level again ----

const AGREED_ROWS = { rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })] };
const marked = () => path.join(mkTmp('hf-mark-'), 'ran');
const markHook = (marker) => `#!/bin/sh\necho ran >> '${marker}'\nexit 0\n`;
const PIECE = ['piece', 'order-form'];

function pieceWork(dir, files, executable = []) {
  sh(dir, 'checkout', '-q', '-b', 'piece/order-form');
  write(dir, files);
  for (const f of executable) fs.chmodSync(path.join(dir, f), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'work');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
}

// main tracks team.gitconfig; the branch makes it set core.hooksPath to a folder holding a marker hook.
function teamRig() {
  const marker = marked();
  const dir = makeRepo({ ...AGREED_ROWS, extra: { [DOC]: '# Design\n', 'team.gitconfig': '# shared\n' }, yaml: { check: null } });
  pieceWork(dir, { 'team.gitconfig': '[core]\n\thooksPath = evil\n', 'evil/pre-commit': markHook(marker) }, ['evil/pre-commit']);
  sh(dir, 'config', '--unset', 'core.hooksPath');
  return { dir, marker, real: fs.realpathSync(dir) };
}
const INCLUDE_LINE = /^land: refused: the configuration includes team\.gitconfig, a file in the work tree$/;

test('C2: a scratch HOME .gitconfig that includes a tracked team.gitconfig is refused at the start, and the marker never appears', () => {
  const { dir, marker, real } = teamRig();
  const home = mkTmp('hf-home-');
  fs.writeFileSync(path.join(home, '.gitconfig'), `[include]\n\tpath = ${real}/team.gitconfig\n`);
  refuses(dir, PIECE, { HOME: home, XDG_CONFIG_HOME: mkTmp('hf-xdg-') }, INCLUDE_LINE);
  assert.equal(fs.existsSync(marker), false, 'the branch hook ran');
});

test('C2: the same through an includeIf "gitdir:" in the HOME .gitconfig', () => {
  const { dir, marker, real } = teamRig();
  const home = mkTmp('hf-home-');
  fs.writeFileSync(path.join(home, '.gitconfig'), `[includeIf "gitdir:${real}/"]\n\tpath = ${real}/team.gitconfig\n`);
  refuses(dir, PIECE, { HOME: home, XDG_CONFIG_HOME: mkTmp('hf-xdg-') }, INCLUDE_LINE);
  assert.equal(fs.existsSync(marker), false, 'the branch hook ran');
});

test('C2: the same with the include in $XDG_CONFIG_HOME/git/config', () => {
  const { dir, marker, real } = teamRig();
  const xdg = mkTmp('hf-xdg-');
  fs.mkdirSync(path.join(xdg, 'git'));
  fs.writeFileSync(path.join(xdg, 'git', 'config'), `[include]\n\tpath = ${real}/team.gitconfig\n`);
  refuses(dir, PIECE, { HOME: mkTmp('hf-home-'), XDG_CONFIG_HOME: xdg }, INCLUDE_LINE);
  assert.equal(fs.existsSync(marker), false, 'the branch hook ran');
});

test('C2: the listing and the include walk run with --no-pager and GIT_PAGER=cat, GIT_TERMINAL_PROMPT=0 and the editors off', () => {
  const dir = pieceRepo();
  const home = mkTmp('hf-home-');
  const outer = path.join(mkTmp('hf-outer-'), 'outer.gitconfig');
  fs.writeFileSync(outer, '[user]\n\tname = Outer Name\n');
  fs.writeFileSync(path.join(home, '.gitconfig'), `[include]\n\tpath = ${outer}\n`);
  const log = path.join(mkTmp('hf-log-'), 'calls');
  const bin = mkTmp('hf-bin-');
  const fields = ['GIT_PAGER', 'PAGER', 'GIT_EDITOR', 'VISUAL', 'EDITOR', 'GIT_TERMINAL_PROMPT'].map((n) => `"\${${n}-unset}"`).join(' ');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" config "*) printf '%s|%s|%s|%s|%s|%s|%s\\n' "$*" ${fields} >> '${log}';; esac\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
  const r = spawnSync('node', [path.join(path.dirname(new URL(import.meta.url).pathname), 'land-at.mjs'), '2026-12-01', ...PIECE], {
    cwd: dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), HOME: home, XDG_CONFIG_HOME: mkTmp('hf-xdg-'), PATH: `${bin}:${process.env.PATH}` },
  });
  const calls = (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').split('\n').filter((l) => l !== '');
  assert.ok(calls.length > 0, `the git wrapper was never called: ${r.status} ${r.stdout}${r.stderr}`);
  const mine = calls.filter((l) => l.includes(' --show-origin ') || l.includes(' --file '));
  assert.ok(mine.some((l) => l.includes(' --show-origin ')), `no listing call: ${calls.join(' || ')}`);
  assert.ok(mine.some((l) => l.includes(' --file ')), `no include-walk call: ${calls.join(' || ')}`);
  for (const l of mine) {
    const [args, ...env] = l.split('|');
    assert.ok(args.startsWith('--no-pager config '), l);
    assert.deepEqual(env, ['cat', 'cat', ':', ':', ':', '0'], l);
  }
});

// ---- Minor 1: a key added between building the landing environment and reading the config ----
// land.mjs has no seam that adds a key at that moment, so these rows go against the helper that compares
// the two environments: requireEnvSame(was, now).

const withPair = (env, key, value) => {
  const e = { ...env };
  const n = Number(e.GIT_CONFIG_COUNT);
  e[`GIT_CONFIG_KEY_${n}`] = key;
  e[`GIT_CONFIG_VALUE_${n}`] = value;
  e.GIT_CONFIG_COUNT = String(n + 1);
  return e;
};
const refusalOf = (fn) => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return null;
};
const CHANGED = "refused: git's configuration changed during the landing: ";

test('Minor 1: two equal environments pass; an added key is refused naming that key', () => {
  const env = landingEnv(makeRepo());
  assert.equal(refusalOf(() => requireEnvSame(env, { ...env })), null);
  const e = refusalOf(() => requireEnvSame(env, withPair(env, 'filter.zz.clean', 'zq-env-secret')));
  assert.ok(e instanceof Refusal, 'a Refusal');
  assert.equal(e.message, `${CHANGED}filter.zz.clean`);
});

test('Minor 1: a changed value is refused naming the key only, and a middle part prints as * by the same rule', () => {
  const env = landingEnv(makeRepo());
  const a = refusalOf(() => requireEnvSame(env, withPair(env, 'gc.auto', 'zq-env-secret')));
  assert.equal(a?.message, `${CHANGED}gc.auto`);
  assert.ok(!String(a?.message).includes('zq-'));
  const b = refusalOf(() => requireEnvSame(env, withPair(env, 'upstream.s3cr3tname.k', 'v')));
  assert.equal(b?.message, `${CHANGED}upstream.*.k`);
});

// ---- Minor 3: a positive control for the config-hook row ----

test('Minor 3: a hook.<n> config hook with event pre-commit runs under the narrowed environment (so "no marker" has teeth)', (t) => {
  const dir = mkTmp('hf-ctl-');
  sh(dir, 'init', '-q', '-b', 'main');
  const logDir = mkTmp('hf-ctl-log-');
  const log = path.join(logDir, 'ran');
  const script = path.join(logDir, 'mark');
  fs.writeFileSync(script, `#!/bin/sh\necho ran >> '${log}'\nexit 0\n`, { mode: 0o755 });
  spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'hook.p.event=pre-commit', '-c', `hook.p.command=${script}`, 'commit', '-q', '--allow-empty', '-m', 'x'], {
    cwd: dir, encoding: 'utf8', env: cleanEnvCarryingNothing(),
  });
  if (!fs.existsSync(log)) {
    t.skip('this git did not run a config hook, so the landing-env "no marker" row proves nothing here');
    return;
  }
  assert.equal(fs.readFileSync(log, 'utf8'), 'ran\n');
});

// ---- C3: a filter command that runs something in the work tree refuses at the start ----

const FOR = (d, rest) => new RegExp(`^land: refused: the repository's filter ${d} ${rest}$`);
const UNJUDGED = FOR('fake', 'runs a command that cannot be judged');
const RUNS_IN_TREE = (rel) => FOR('fake', `runs ${rel.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}, a file in the work tree`);

// A piece repository whose main tracks tools/smudge.sh (a marker script), tools/x.sh and a filtered big.txt.
function filterRepo({ files = {} } = {}) {
  const marker = marked();
  const dir = pieceRepo({
    extra: {
      'tools/smudge.sh': `#!/bin/sh\necho ran >> '${marker}'\ncat\n`,
      'tools/x.sh': `#!/bin/sh\necho ran >> '${marker}'\ncat\n`,
      '.gitattributes': 'big.txt filter=fake\n',
      'big.txt': 'big\n',
    },
    files,
  });
  sh(dir, 'checkout', '-q', 'main');
  fs.chmodSync(path.join(dir, 'tools/smudge.sh'), 0o755);
  fs.chmodSync(path.join(dir, 'tools/x.sh'), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'mode');
  return { dir, marker, real: fs.realpathSync(dir) };
}
const setFilter = (dir, cmd, key = 'smudge', name = 'fake') => sh(dir, 'config', `filter.${name}.${key}`, cmd);
const away = () => ({ HOME: mkTmp('hf-home-'), XDG_CONFIG_HOME: mkTmp('hf-xdg-') });

test('C3: a first word tools/smudge.sh is refused at the start, and the marker never runs', () => {
  const { dir, marker } = filterRepo();
  setFilter(dir, 'tools/smudge.sh');
  refuses(dir, PIECE, away(), RUNS_IN_TREE('tools/smudge.sh'));
  assert.equal(fs.existsSync(marker), false);
});

test('C3: a later word, sh tools/smudge.sh, is refused', () => {
  const { dir, marker } = filterRepo();
  setFilter(dir, 'sh tools/smudge.sh');
  refuses(dir, PIECE, away(), RUNS_IN_TREE('tools/smudge.sh'));
  assert.equal(fs.existsSync(marker), false);
});

test('C3: an absolute path into the tree is refused', () => {
  const { dir, marker, real } = filterRepo();
  setFilter(dir, `${real}/tools/smudge.sh`);
  refuses(dir, PIECE, away(), RUNS_IN_TREE('tools/smudge.sh'));
  assert.equal(fs.existsSync(marker), false);
});

test('C3: ~/x with HOME a folder inside the repository is refused; ~/x with HOME outside lands', () => {
  const { dir, real } = filterRepo();
  setFilter(dir, '~/x');
  refuses(dir, PIECE, { HOME: path.join(real, 'home'), XDG_CONFIG_HOME: mkTmp('hf-xdg-') }, RUNS_IN_TREE('home/x'));
  const other = filterRepo();
  setFilter(other.dir, '~/x');
  succeeds(other.dir, PIECE, away());
});

const CLASSES = [
  ['a double quote', 'echo "a"'], ['a single quote', "echo 'a'"], ['a dollar sign', 'echo $HOME'], ['a backtick', 'echo `a`'],
  ['a backslash', 'echo a\\b'], ['a star', 'cat *'], ['a question mark', 'cat ?'], ['a bracket', 'cat [a]'],
  ['a semicolon', 'cat; cat'], ['a pipe', 'cat | cat'], ['an ampersand', 'cat & cat'], ['a less-than', 'cat < f'],
  ['a greater-than', 'cat > f'], ['an opening parenthesis', 'cat (a'], ['a closing parenthesis', 'cat a)'], ['a bare tilde', 'cat ~'],
  ['a tilde that starts no ~/ word', 'cat ~x'],
];
test('C3: each refusing character class gives the cannot-be-judged line', () => {
  const { dir, marker } = filterRepo();
  for (const [what, cmd] of CLASSES) {
    setFilter(dir, cmd);
    refuses(dir, PIECE, away(), UNJUDGED);
    assert.equal(fs.existsSync(marker), false, what);
  }
});

test('C3: %f alone is a placeholder, skipped, and lands', () => {
  const { dir } = filterRepo();
  setFilter(dir, '%f');
  succeeds(dir, PIECE, away());
});

test('C3: --script=tools/x.sh is judged on its part after the equals sign, and refused', () => {
  const { dir, marker } = filterRepo();
  setFilter(dir, 'fakelfs --script=tools/x.sh');
  refuses(dir, PIECE, away(), RUNS_IN_TREE('tools/x.sh'));
  assert.equal(fs.existsSync(marker), false);
});

test("C3: sh helper.sh, where helper.sh exists only in the branch's tree, is refused", () => {
  const { dir } = filterRepo({ files: { 'helper.sh': '#!/bin/sh\ncat\n' } });
  setFilter(dir, 'sh helper.sh');
  refuses(dir, PIECE, away(), RUNS_IN_TREE('helper.sh'));
});

test("C3: a carried global filter naming tools/smudge.sh is refused with the user's text", () => {
  const { dir, marker } = filterRepo();
  const home = mkTmp('hf-home-');
  fs.writeFileSync(path.join(home, '.gitconfig'), '[filter "fake"]\n\tsmudge = tools/smudge.sh\n');
  refuses(dir, PIECE, { HOME: home, XDG_CONFIG_HOME: mkTmp('hf-xdg-') }, /^land: refused: the user's filter fake runs tools\/smudge\.sh, a file in the work tree$/);
  assert.equal(fs.existsSync(marker), false);
});

// ---- C3's reach: the same as the in-tree config include refusal. Land, land install and check's stage
// "the hooks folder" call it from one `prepare` step; status and status --check do not. Two repositories, the
// same in every way but one: (a) a repository-level filter whose command cannot be judged, (b) a
// repository-level include.path naming a work-tree file. ----

const CORE_SCRIPTS = new URL('..', import.meta.url).pathname;

// Both repositories are built the same way; the rule block is left out of CLAUDE.md in both, so check has
// one other thing to report besides the refusal.
function reachRepo(variant) {
  const dir = makeRepo({ yaml: {}, extra: { 'team.gitconfig': '# shared\n' } });
  const real = fs.realpathSync(dir);
  if (variant === 'filter') sh(dir, 'config', 'filter.fake.smudge', "sh -c 'cat'");
  else sh(dir, 'config', 'include.path', `${real}/team.gitconfig`);
  return { dir, real };
}
const masked = (text, { dir, real }) => text.split(real).join('<repo>').split(dir).join('<repo>');
const reachCore = (file, args, r) => {
  const out = spawnSync(process.execPath, [path.join(CORE_SCRIPTS, file), ...args], { cwd: r.dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), HOME: mkTmp('hf-home-'), XDG_CONFIG_HOME: mkTmp('hf-xdg-') } });
  assert.equal(out.error, undefined, String(out.error));
  return { status: out.status, stdout: masked(out.stdout, r), stderr: masked(out.stderr, r) };
};
const FILTER_TEXT = "the repository's filter fake runs a command that cannot be judged";
const INCLUDE_TEXT = 'the configuration includes team.gitconfig, a file in the work tree';

test('C3 reach, check: the filter refusal reaches the stage "the hooks folder" as the include refusal does, and the rest of the report is the same', async () => {
  const a = reachRepo('filter');
  const b = reachRepo('include');
  const ra = await call([], { cwd: a.dir });
  const rb = await call([], { cwd: b.dir });
  const seen = (r, x) => ({ code: r.code, out: masked(r.out, x), err: masked(r.err, x) });
  const sa = seen(ra, a);
  const sb = seen(rb, b);
  assert.ok(sb.out.includes(INCLUDE_TEXT) || sb.err.includes(INCLUDE_TEXT), `${sb.out}${sb.err}`);
  assert.ok(sa.out.includes(FILTER_TEXT) || sa.err.includes(FILTER_TEXT), `${sa.out}${sa.err}`);
  const swap = (s) => ({ ...s, out: s.out.replace(FILTER_TEXT, INCLUDE_TEXT), err: s.err.replace(FILTER_TEXT, INCLUDE_TEXT) });
  assert.deepEqual(swap(sa), sb);
  assert.deepEqual(sa, {
    code: 1,
    err: '',
    out: `CLAUDE.md: is missing\ncheck: the hooks folder could not be done: refused: ${FILTER_TEXT}\ncheck: 2 problem(s)\n`,
  });
});

for (const args of [[], ['--check']]) {
  test(`C3 reach, status${args.length ? ' --check' : ''}: a filter command that cannot be judged gives what an in-tree include gives, and no refusal line`, () => {
    const a = reachRepo('filter');
    const b = reachRepo('include');
    const ra = reachCore('status.mjs', args, a);
    const rb = reachCore('status.mjs', args, b);
    assert.deepEqual(ra, rb);
    assert.equal((ra.stdout + ra.stderr).includes(FILTER_TEXT), false, `${ra.stdout}${ra.stderr}`);
    assert.equal((ra.stdout + ra.stderr).includes(INCLUDE_TEXT), false, `${ra.stdout}${ra.stderr}`);
    assert.equal((ra.stdout + ra.stderr).includes('cannot be judged'), false);
    const stdout = args.length ? '' : 'wrote docs/product/status.json and docs/product/status.md\nno roadmap yet\n';
    assert.deepEqual(ra, { status: 0, stderr: '', stdout });
  });
}

for (const [what, cmd] of [['fakelfs smudge -- %f', 'fakelfs smudge -- %f'], ['an absolute program outside the tree', '/bin/cat'], ['cat', 'cat']]) {
  test(`C3 control: ${what} lands`, () => {
    const { dir } = filterRepo();
    setFilter(dir, cmd);
    succeeds(dir, PIECE, away());
  });
}

test('the file holds no raw character outside printable ASCII', () => {
  const text = fs.readFileSync(new URL(import.meta.url), 'utf8');
  assert.equal(/[^\x09\x0a\x20-\x7e]/.test(text), false);
});
