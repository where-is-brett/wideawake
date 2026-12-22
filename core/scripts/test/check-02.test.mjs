// `check` reports what a landing would protect and what it would refuse,
// from the working tree, with no driver run and nothing written to the repository. Each row runs the
// command in-process on a throwaway repository with made-up data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../check.mjs';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { RULE_PAGE } from '../lib/rule-block.mjs';
import { canonical } from '../lib/hook-decls.mjs';
import { KIT_FORMAT, commit, landYaml, makeRepo, mkTmp, sh, write } from './land-kit.mjs';

// Runs check in-process, catching what it writes to stdout and stderr.
async function call(argv, opts) {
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
}

const lines = (s) => s.split('\n').filter((l) => l !== '');
const blockPage = (yaml) => placeRuleBlock('intro\n', readProject(landYaml(yaml)).value).value;
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// A sound project on main with its rule page; `yaml` is landYaml's options, `extra` more files on main.
function repo({ yaml = {}, extra = {} } = {}) {
  return makeRepo({ yaml, extra: { [RULE_PAGE]: blockPage(yaml), ...extra } });
}

// One run of check, with what every output of this file must hold: no absolute path, no `Error`, no
// stack frame.
async function checked(dir) {
  const r = await call([], { cwd: dir });
  const all = r.out + r.err;
  for (const p of new Set([dir, fs.realpathSync(dir), os.tmpdir(), fs.realpathSync(os.tmpdir())])) {
    assert.ok(!all.includes(p), `an absolute path in the output: ${all}`);
  }
  assert.doesNotMatch(all, /(^|[\s"'(])\/(?:Users|home|private|var|tmp)\//m, all);
  assert.ok(!all.includes('Error'), all);
  assert.doesNotMatch(all, /\n\s+at \S+/, all);
  return { ...r, ls: lines(r.out) };
}

const PROT = (p) => `protected: ${p} (lands only with the principal's dated words naming it)`;
const protLines = (r) => r.ls.filter((l) => l.startsWith('protected:'));
const SET = '.claude/settings.json';
const HOOK = '.claude/hooks/x.sh';
const hookSettings = (...cmds) => JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: cmds.map((command) => ({ type: 'command', command })) }] } });
const UNCOVERED = (file, text) => `${file} runs ${JSON.stringify(text)}, which no hook_scripts_cover: line covers`;

// ---- protected lines ----

const CHANGES = [
  ['staged', true, (d) => {
    write(d, { [HOOK]: 'two\n' });
    sh(d, 'add', HOOK);
  }],
  ['unstaged', true, (d) => write(d, { [HOOK]: 'two\n' })],
  ['untracked', false, (d) => write(d, { [HOOK]: 'two\n' })],
  ['deleted', true, (d) => write(d, { [HOOK]: null })],
];
for (const [name, onMain, change] of CHANGES) {
  test(`a ${name} change to ${HOOK} is one protected line, and check still passes`, async () => {
    const dir = repo({ extra: onMain ? { [HOOK]: 'one\n' } : {} });
    change(dir);
    const r = await checked(dir);
    assert.equal(r.code, 0, r.out + r.err);
    assert.deepEqual(protLines(r), [PROT(HOOK)]);
    assert.equal(r.ls.at(-1), 'check: passed');
  });
}

test('the rule page: a changed block is a line, changed text outside the block is none', async () => {
  const yaml = { protectedList: ['scripts/'] };
  const inside = repo({ yaml });
  const page = fs.readFileSync(path.join(inside, RULE_PAGE), 'utf8');
  write(inside, { [RULE_PAGE]: page.replace(/(<!-- wideawake: begin generated block, do not edit -->\n)/, '$1extra ') });
  const a = await checked(inside);
  assert.deepEqual(protLines(a), [PROT(RULE_PAGE)]);

  const outside = repo({ yaml });
  write(outside, { [RULE_PAGE]: `${fs.readFileSync(path.join(outside, RULE_PAGE), 'utf8')}\nMore words of the project.\n` });
  const b = await checked(outside);
  assert.equal(b.code, 0, b.out + b.err);
  assert.deepEqual(protLines(b), []);
});

test('an unprotected path and an ignored path under .claude/ are no line', async () => {
  const dir = repo({ extra: { '.gitignore': '.claude/cache/\n' } });
  write(dir, { 'src/a.txt': 'changed\n', '.claude/cache/c.txt': 'c\n' });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(protLines(r), []);
  assert.equal(r.ls.at(-1), 'check: passed');
});

test('a .gitattributes line reaching wideawake.yaml is its protected line', async () => {
  const dir = repo();
  write(dir, { '.gitattributes': 'wideawake.yaml eol=crlf\n' });
  const r = await checked(dir);
  assert.ok(protLines(r).includes(PROT('wideawake.yaml')), r.out);
});

test('a branch behind main whose main moved scripts/check after the fork has no protected line', async () => {
  const dir = repo();
  sh(dir, 'checkout', '-q', '-b', 'topic');
  sh(dir, 'checkout', '-q', 'main');
  commit(dir, { 'scripts/check': '#!/bin/sh\nexit 0 # moved\n' }, 'main moves');
  sh(dir, 'checkout', '-q', 'topic');
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(protLines(r), []);
  assert.equal(r.ls.at(-1), 'check: passed');
});

test("a branch both ahead of and behind main lists its own protected change, not main's later one", async () => {
  const dir = repo();
  sh(dir, 'checkout', '-q', '-b', 'topic');
  commit(dir, { [HOOK]: 'own\n' }, 'topic work');
  sh(dir, 'checkout', '-q', 'main');
  commit(dir, { 'scripts/check': '#!/bin/sh\nexit 0 # moved\n' }, 'main moves');
  sh(dir, 'checkout', '-q', 'topic');
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(protLines(r), [PROT(HOOK)]);
  assert.equal(r.ls.at(-1), 'check: passed');
});

test('a branch behind main whose main added a .gitattributes line on a protected path after the fork has no line for it', async () => {
  const dir = repo();
  sh(dir, 'checkout', '-q', '-b', 'topic');
  sh(dir, 'checkout', '-q', 'main');
  commit(dir, { '.gitattributes': 'scripts/check eol=crlf\n' }, 'main moves attributes');
  sh(dir, 'checkout', '-q', 'topic');
  const r = await checked(dir);
  assert.deepEqual(protLines(r), []);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.ls.at(-1), 'check: passed');
});

test('a main-side unknown settings key that the working tree lists as inert is no line', async () => {
  const dir = repo({ extra: { [SET]: JSON.stringify({ zzNew: 1 }) } });
  const yaml = { extra: 'settings_keys_inert: [zzNew]\n' };
  write(dir, { 'wideawake.yaml': landYaml(yaml), [RULE_PAGE]: blockPage(yaml) });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!r.out.includes('zzNew'), r.out);
  assert.equal(r.ls.at(-1), 'check: passed');
});

// ---- the landing's own refusals, each one row ----

// Exit 1, and every expected line is in the output, as its own line.
async function refused(dir, expected) {
  const r = await checked(dir);
  assert.equal(r.code, 1, r.out + r.err);
  for (const l of expected) assert.ok(r.ls.includes(l), `${l}\n---\n${r.out}`);
  assert.match(r.ls.at(-1), /^check: \d+ problem\(s\)$/);
  return r;
}

test('an uncovered hook command is refused with the landing\'s line', async () => {
  const dir = repo();
  write(dir, { [SET]: hookSettings('make first') });
  await refused(dir, [UNCOVERED(SET, 'make first')]);
});

test('two uncovered commands give both lines, sorted', async () => {
  const dir = repo();
  write(dir, { [SET]: hookSettings('make second', 'make first') });
  const want = [UNCOVERED(SET, 'make first'), UNCOVERED(SET, 'make second')].sort(byCode);
  const r = await refused(dir, want);
  assert.deepEqual(r.ls.filter((l) => want.includes(l)), want);
});

test('an uncovered env entry is refused', async () => {
  const dir = repo();
  write(dir, { [SET]: JSON.stringify({ env: { BASH_ENV: 'tools/env.sh' } }) });
  await refused(dir, [`${SET} sets BASH_ENV (value_sha256 73cb919bf86fa346113ce9431325f36d1bb3e9888f36ad2230f20e5d14a1c6d6), which no hook_scripts_cover: line covers`]);
});

test('an unknown settings key is refused', async () => {
  const dir = repo();
  write(dir, { [SET]: JSON.stringify({ zzNew: 1 }) });
  await refused(dir, [`${SET} sets zzNew, a settings key this version does not know; list it under settings_keys_inert: if it runs nothing`]);
});

test('a settings file that does not parse is refused', async () => {
  const dir = repo();
  write(dir, { [SET]: '{ nope' });
  await refused(dir, [`${SET} does not parse as JSON, and Wideawake cannot read what it runs`]);
});

test('a front matter that cannot be read is refused', async () => {
  const skill = '.claude/skills/a/SKILL.md';
  const front = '---\nname: a\nhooks: {Stop: [{hooks: [{type: command,\ncommand: "make evil"}]}]}\n---\nBody.\n';
  const dir = repo();
  write(dir, { [skill]: front });
  await refused(dir, [`${skill} has a front matter Wideawake cannot read`]);
});

test('a declaring path that is a link is refused', async () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.symlinkSync('{}', path.join(dir, SET));
  await refused(dir, [`${SET} is a link, and Wideawake cannot read what it runs`]);
});

test('an unlisted gitlink is refused', async () => {
  const dir = repo();
  const lib = path.join(dir, 'vendor/lib');
  fs.mkdirSync(lib, { recursive: true });
  sh(lib, 'init', '-q', '-b', 'main', `--object-format=${KIT_FORMAT}`);
  sh(lib, 'config', 'user.email', '');
  sh(lib, 'config', 'user.name', 't');
  sh(lib, 'commit', '-q', '--allow-empty', '-m', 'inner');
  await refused(dir, ['vendor/lib is a submodule that submodules: does not list']);
});

test('a marketplace folder under the records, named by a covered settings file on main, is refused with the records line', async () => {
  const market = { m: { source: { source: 'directory', path: './docs/product/plug' } } };
  const cover = `hook_scripts_cover:\n  - file: ${SET}\n    command: ${JSON.stringify(canonical(market))}\n`;
  const dir = repo({
    yaml: { extra: cover },
    extra: { [SET]: JSON.stringify({ extraKnownMarketplaces: market }), 'docs/product/plug/x.json': '{}\n' },
  });
  await refused(dir, ['docs/product/plug is run by a hook and lies under docs/product, which every piece writes']);
});

test('core.hooksPath inside the repository with no git_hooks: is a stage problem', async () => {
  const dir = repo();
  sh(dir, 'config', 'core.hooksPath', '.githooks');
  await refused(dir, ['check: the hooks folder could not be done: refused: core.hooksPath names .githooks, a folder in the repository that no git_hooks: entry covers']);
});

test('info/attributes holding a rule is a stage problem', async () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'info', 'attributes'), '*.zzz text\n');
  const want = 'check: the attribute files could not be done: refused: info/attributes holds attribute rules; empty or move it, since Wideawake reads attributes from the tree only';
  const r = await checked(dir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.equal(r.ls.filter((l) => l === want).length, 1, r.out);
  assert.equal(r.ls.filter((l) => l.includes('info/attributes')).length, 1, r.out);
});

test('an untracked, not-ignored path under .claude/worktrees/ is refused with the landing\'s line', async () => {
  const dir = repo();
  write(dir, { '.claude/worktrees/x/f': 'f\n' });
  await refused(dir, ['.claude/worktrees/x/f is under .claude/worktrees/, which no landing may track']);
});

test('a tracked path under .claude/worktrees/ is refused with the landing\'s line', async () => {
  const dir = repo({ extra: { '.claude/worktrees/x/f': 'f\n' } });
  await refused(dir, ['.claude/worktrees/x/f is under .claude/worktrees/, which no landing may track']);
});

test('an ignored path under .claude/worktrees/ is not listed', async () => {
  const dir = repo({ extra: { '.gitignore': '.claude/worktrees/\n' } });
  write(dir, { '.claude/worktrees/x/f': 'f\n' });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!r.out.includes('worktrees'), r.out);
});

// ---- the hook lines and cover-ready text ----

import * as cp from '../lib/check-protected.mjs';

const BS = String.fromCharCode(92);
const NBSP = String.fromCharCode(0xa0);
const LS = String.fromCharCode(0x2028);
const INFO_UNWATCHED = 'information: a hook script that loads a file outside hook_scripts: is not watched; list each file it loads';
const TO_COVER = (file) => `information: to cover it, under hook_scripts_cover: file: ${file} command: `;
const INFO_KINDS = ['protected:', 'hook runs:', 'hook env:', 'hook script:', 'information:'];
const isInfo = (l) => INFO_KINDS.some((k) => l.startsWith(k));
const coverItem = (file, cmd) => `  - file: ${file}\n    command: ${JSON.stringify(cmd)}\n`;
const scriptsOf = (r) => r.ls.filter((l) => l.startsWith('hook script:'));
const runsOf = (r) => r.ls.filter((l) => l.startsWith('hook runs:'));
const infoOf = (r) => r.ls.filter((l) => l.startsWith('information:'));

test('coverText gives the text as the project reader reads a double-quoted scalar, and null for a carriage return', () => {
  assert.equal(cp.coverText('a"b'), `"a${BS}"b"`);
  assert.equal(cp.coverText(`a${BS}b`), `"a${BS}${BS}b"`);
  assert.equal(cp.coverText('a\nb\tc'), `"a${BS}nb${BS}tc"`);
  const same = `a  b${NBSP}c\u0085d\u007Fe`;
  assert.equal(cp.coverText(same), `"${same}"`);
  assert.equal(cp.coverText(`a${LS}b`), null);
  assert.equal(cp.coverText(`a${String.fromCharCode(0x2029)}b`), null);
  assert.equal(cp.coverText('a\rb'), null);
});

test('two cover lines and two hook_scripts: entries give two hook runs lines, two hook script lines and one information line', async () => {
  const extra = `hook_scripts: [scripts/a.sh, scripts/b.sh]\nhook_scripts_cover:\n${coverItem(SET, 'make first')}${coverItem(SET, 'make second')}`;
  const dir = repo({ yaml: { extra }, extra: { [SET]: hookSettings('make first', 'make second'), 'scripts/a.sh': 'a\n', 'scripts/b.sh': 'b\n' } });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(runsOf(r), [`hook runs: "make first" (from ${SET})`, `hook runs: "make second" (from ${SET})`]);
  assert.deepEqual(scriptsOf(r), ['hook script: scripts/a.sh', 'hook script: scripts/b.sh']);
  assert.deepEqual(infoOf(r), [INFO_UNWATCHED]);
  assert.equal(r.ls.at(-1), 'check: passed');
});

test('an env cover line gives its hook env line', async () => {
  const extra = `hook_scripts_cover:\n  - file: ${SET}\n    env: BASH_ENV\n    value_sha256: "73cb919bf86fa346113ce9431325f36d1bb3e9888f36ad2230f20e5d14a1c6d6"\n`;
  const dir = repo({ yaml: { extra }, extra: { [SET]: JSON.stringify({ env: { BASH_ENV: 'tools/env.sh' } }) } });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(r.ls.filter((l) => l.startsWith('hook env:')), [`hook env: BASH_ENV value_sha256 73cb919bf86fa346113ce9431325f36d1bb3e9888f36ad2230f20e5d14a1c6d6 (from ${SET})`]);
  assert.equal(r.ls.at(-1), 'check: passed');
});

test('a plugin folder that a settings file names gives its hook script line', async () => {
  const market = { m: { source: { source: 'directory', path: './plugs/m' } } };
  const extra = `hook_scripts_cover:\n  - file: ${SET}\n    command: ${JSON.stringify(canonical(market))}\n`;
  const dir = repo({ yaml: { extra }, extra: { [SET]: JSON.stringify({ extraKnownMarketplaces: market }), 'plugs/m/x.json': '{}\n' } });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(scriptsOf(r), ['hook script: plugs/m']);
});

test('with no cover line there is no information line, and no hook runs line', async () => {
  const dir = repo({ yaml: { extra: 'hook_scripts: [scripts/a.sh]\n' }, extra: { 'scripts/a.sh': 'a\n' } });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(scriptsOf(r), ['hook script: scripts/a.sh']);
  assert.deepEqual(infoOf(r), []);
  assert.deepEqual(runsOf(r), []);
  assert.equal(r.ls.at(-1), 'check: passed');
});

// One uncovered command: the printed cover text, pasted into the project file under the file's own
// hook_scripts: entry, covers it.
const PASTE = [
  ['two spaces', 'make a  b'],
  ['a tab', 'make a\tb'],
  ['a no-break space', `make a${NBSP}b`],
  ['a next-line control', 'make a\u0085b'],
  ['a delete control', 'make a\u007Fb'],
  ['a double quote', 'make "q"'],
  ['a backslash', `make a${BS}b`],
];
async function pastedBack(dir, file) {
  const first = await refusedWithCover(dir, file);
  const yaml = { extra: `hook_scripts: [${file}]\nhook_scripts_cover:\n  - file: ${file}\n    command: ${first}\n` };
  write(dir, { 'wideawake.yaml': landYaml(yaml), [RULE_PAGE]: blockPage(yaml) });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!r.ls.some((l) => l.includes('which no hook_scripts_cover: line covers')), r.out);
  assert.equal(r.ls.at(-1), 'check: passed');
}
// The first run: refused, with exactly one cover-ready line; returns the text it prints after "command: ".
async function refusedWithCover(dir, file) {
  const r = await checked(dir);
  assert.equal(r.code, 1, r.out + r.err);
  const mine = r.ls.filter((l) => l.startsWith(TO_COVER(file)));
  assert.equal(mine.length, 1, r.out);
  return mine[0].slice(TO_COVER(file).length);
}
for (const [name, text] of PASTE) {
  test(`paste-back: a command holding ${name}, as printed, covers it`, async () => {
    const dir = repo();
    write(dir, { [SET]: hookSettings(text) });
    await pastedBack(dir, SET);
  });
}

test('paste-back: a multi-line fenced body, as printed, covers it', async () => {
  const md = '.claude/commands/a.md';
  const dir = repo();
  write(dir, { [md]: 'Body.\n```!\nmake one\n  make  two\n```\n' });
  await pastedBack(dir, md);
});

test('a command holding a carriage return keeps the landing\'s problem line and gets the cannot-carry line, no cover-ready line', async () => {
  const dir = repo();
  write(dir, { [SET]: hookSettings('make a\rb') });
  const r = await refused(dir, [UNCOVERED(SET, 'make a\rb'), `information: ${SET} runs a command holding a character no cover line can carry`]);
  assert.ok(!r.ls.some((l) => l.startsWith('information: to cover it')), r.out);
});

const PS = String.fromCharCode(0x2029);
for (const [name, ch, printed] of [['a line separator', LS, `make a${BS}u2028b`], ['a paragraph separator', PS, `make a${BS}u2029b`]]) {
  test(`a command holding ${name} gets the cannot-carry line, no cover-ready line`, async () => {
    const text = `make a${ch}b`;
    const dir = repo();
    write(dir, { [SET]: hookSettings(text) });
    const r = await refused(dir, [`${SET} runs "${printed}", which no hook_scripts_cover: line covers`, `information: ${SET} runs a command holding a character no cover line can carry`]);
    assert.ok(!r.ls.some((l) => l.startsWith('information: to cover it')), r.out);
  });
}

test('a working-tree project file that does not load: its load problem, and main\'s cover lines shown', async () => {
  const extra = `hook_scripts: [scripts/a.sh]\nhook_scripts_cover:\n${coverItem(SET, 'make first')}`;
  const dir = repo({ yaml: { extra }, extra: { [SET]: hookSettings('make first'), 'scripts/a.sh': 'a\n' } });
  write(dir, { 'wideawake.yaml': 'key: [unclosed\n' });
  const r = await checked(dir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(r.ls.some((l) => l.startsWith('wideawake.yaml:')), r.out);
  assert.ok(r.ls.includes("information: wideawake.yaml does not load; the cover lines shown are main's"), r.out);
  assert.deepEqual(runsOf(r), [`hook runs: "make first" (from ${SET})`]);
  assert.deepEqual(scriptsOf(r), ['hook script: scripts/a.sh']);
});

const DROPPED = (entry) => `information: hook_scripts: no longer lists ${entry}, which main's lists; once this lands it changes without the principal's words`;
test('a hook_scripts: entry that the working tree drops, with a cover line, is its information line', async () => {
  const cover = `hook_scripts_cover:\n${coverItem(SET, 'make first')}`;
  const dir = repo({
    yaml: { extra: `hook_scripts: [scripts/a.sh, scripts/b.sh]\n${cover}` },
    extra: { [SET]: hookSettings('make first'), 'scripts/a.sh': 'a\n', 'scripts/b.sh': 'b\n' },
  });
  const yaml = { extra: `hook_scripts: [scripts/a.sh]\n${cover}` };
  write(dir, { 'wideawake.yaml': landYaml(yaml), [RULE_PAGE]: blockPage(yaml) });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.ls.includes(DROPPED('scripts/b.sh')), r.out);
  assert.ok(!r.ls.includes(DROPPED('scripts/a.sh')), r.out);
  assert.deepEqual(scriptsOf(r), ['hook script: scripts/a.sh']);
});

test('a hook_scripts: entry that differs only by a trailing slash is not dropped', async () => {
  const cover = `hook_scripts_cover:\n${coverItem(SET, 'make first')}`;
  const dir = repo({
    yaml: { extra: `hook_scripts: [scripts/d/]\n${cover}` },
    extra: { [SET]: hookSettings('make first'), 'scripts/d/a.sh': 'a\n' },
  });
  const yaml = { extra: `hook_scripts: [scripts/d]\n${cover}` };
  write(dir, { 'wideawake.yaml': landYaml(yaml), [RULE_PAGE]: blockPage(yaml) });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!r.ls.some((l) => l.includes('no longer lists')), r.out);
});

test('probe: a hook_scripts: entry holding an escaped line feed prints as one hook script line', async () => {
  const extra = `hook_scripts: ["a${BS}nb"]\nhook_scripts_cover:\n${coverItem(SET, 'make first')}`;
  const dir = repo({ yaml: { extra }, extra: { [SET]: hookSettings('make first') } });
  const r = await checked(dir);
  assert.ok(!r.ls.some((l) => l.startsWith('b')), r.out);
  assert.equal(scriptsOf(r).length, 1, r.out);
});

// Characters no cover line carries, file names that need quotes, and values shown escaped.
for (const [name, code, printed] of [['an escape control', 0x1b, `make a${BS}u001bb`], ['a null control', 0, `make a${BS}u0000b`], ['a C1 control', 0x9b, `make a${BS}u009bb`], ['a right-to-left override', 0x202e, `make a${BS}u202eb`], ['a right-to-left isolate', 0x2067, `make a${BS}u2067b`], ['a lone surrogate', 0xd800, `make a${BS}ud800b`]]) {
  test(`a command holding ${name} gets the cannot-carry line, no cover-ready line`, async () => {
    const text = `make a${String.fromCharCode(code)}b`;
    const dir = repo();
    write(dir, { [SET]: hookSettings(text) });
    const r = await refused(dir, [`${SET} runs "${printed}", which no hook_scripts_cover: line covers`, `information: ${SET} runs a command holding a character no cover line can carry`]);
    assert.ok(!r.ls.some((l) => l.startsWith('information: to cover it')), r.out);
  });
}

const TO_COVER_ANY = 'information: to cover it, under hook_scripts_cover: file: ';
for (const [name, file] of [['": "', '.claude/commands/a: b.md'], ['" #"', '.claude/commands/a #b.md']]) {
  test(`paste-back: a command file whose name holds ${name}, as printed, covers it`, async () => {
    const dir = repo();
    write(dir, { [file]: 'Body.\n```!\nmake one\n```\n' });
    const first = await checked(dir);
    assert.equal(first.code, 1, first.out + first.err);
    const mine = first.ls.filter((l) => l.startsWith(TO_COVER_ANY));
    assert.equal(mine.length, 1, first.out);
    const rest = mine[0].slice(TO_COVER_ANY.length);
    const at = rest.lastIndexOf(' command: ');
    const yaml = { extra: `hook_scripts: [${JSON.stringify(file)}]\nhook_scripts_cover:\n  - file: ${rest.slice(0, at)}\n    command: ${rest.slice(at + ' command: '.length)}\n` };
    write(dir, { 'wideawake.yaml': landYaml(yaml), [RULE_PAGE]: blockPage(yaml) });
    const r = await checked(dir);
    assert.equal(r.code, 0, r.out + r.err);
    assert.ok(!r.ls.some((l) => l.includes('which no hook_scripts_cover: line covers')), r.out);
    assert.equal(r.ls.at(-1), 'check: passed');
  });
}

test('a hook_scripts: entry holding a line feed prints JSON-escaped on one line', async () => {
  const extra = `hook_scripts: ["a${BS}nb"]\nhook_scripts_cover:\n${coverItem(SET, 'make first')}`;
  const dir = repo({ yaml: { extra }, extra: { [SET]: hookSettings('make first') } });
  const r = await checked(dir);
  assert.deepEqual(scriptsOf(r), [`hook script: ${JSON.stringify('a\nb')}`]);
});

test('an env cover line whose name holds a line feed prints its name JSON-escaped', async () => {
  const extra = `hook_scripts_cover:\n  - file: ${SET}\n    env: "A${BS}nB"\n    value_sha256: "4c94485e0c21ae6c41ce1dfe7b6bfaceea5ab68e40a2476f50208e526f506080"\n`;
  const dir = repo({ yaml: { extra }, extra: { [SET]: hookSettings('make first') } });
  const r = await checked(dir);
  assert.ok(r.ls.includes(`hook env: ${JSON.stringify('A\nB')} value_sha256 4c94485e0c21ae6c41ce1dfe7b6bfaceea5ab68e40a2476f50208e526f506080 (from ${SET})`), r.out);
});

test('a cover line whose file holds a line feed prints the file JSON-escaped', async () => {
  const extra = `hook_scripts_cover:\n  - file: "x${BS}ny.json"\n    command: "make first"\n`;
  const dir = repo({ yaml: { extra }, extra: { [SET]: hookSettings('make first') } });
  const r = await checked(dir);
  assert.ok(r.ls.includes(`hook runs: "make first" (from ${JSON.stringify('x\ny.json')})`), r.out);
});

test('a dropped hook_scripts: entry holding a line feed prints JSON-escaped', async () => {
  const cover = `hook_scripts_cover:\n${coverItem(SET, 'make first')}`;
  const dir = repo({ yaml: { extra: `hook_scripts: ["a${BS}nb", scripts/a.sh]\n${cover}` }, extra: { [SET]: hookSettings('make first'), 'scripts/a.sh': 'a\n' } });
  const yaml = { extra: `hook_scripts: [scripts/a.sh]\n${cover}` };
  write(dir, { 'wideawake.yaml': landYaml(yaml), [RULE_PAGE]: blockPage(yaml) });
  const r = await checked(dir);
  assert.ok(r.ls.includes(DROPPED(JSON.stringify('a\nb'))), r.out);
});

test('a dropped hook_scripts: entry with no cover line anywhere is no information line', async () => {
  const dir = repo({ yaml: { extra: 'hook_scripts: [scripts/a.sh, scripts/b.sh]\n' }, extra: { 'scripts/a.sh': 'a\n', 'scripts/b.sh': 'b\n' } });
  const yaml = { extra: 'hook_scripts: [scripts/a.sh]\n' };
  write(dir, { 'wideawake.yaml': landYaml(yaml), [RULE_PAGE]: blockPage(yaml) });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!r.ls.some((l) => l.includes('no longer lists')), r.out);
});

test('every information line prints before every problem, in the order protected, hook runs, hook script, information', async () => {
  const extra = `hook_scripts: [scripts/a.sh]\nhook_scripts_cover:\n${coverItem(SET, 'make first')}`;
  const dir = repo({ yaml: { extra }, extra: { [SET]: hookSettings('make first'), 'scripts/a.sh': 'a\n', [HOOK]: 'one\n' } });
  write(dir, { [HOOK]: 'two\n', [SET]: hookSettings('make first', 'make second') });
  const r = await refused(dir, [UNCOVERED(SET, 'make second')]);
  const firstOther = r.ls.findIndex((l) => !isInfo(l));
  const lastInfo = r.ls.map(isInfo).lastIndexOf(true);
  assert.ok(lastInfo >= 0 && lastInfo < firstOther, r.out);
  const kinds = r.ls.slice(0, firstOther).map((l) => INFO_KINDS.find((k) => l.startsWith(k)));
  assert.deepEqual([...new Set(kinds)], ['protected:', 'hook runs:', 'hook script:', 'information:']);
  assert.deepEqual(kinds, [...kinds].sort((a, b) => INFO_KINDS.indexOf(a) - INFO_KINDS.indexOf(b)));
});

// ---- answer keys and the outside hooks folder ----

const KEYS = (p) => `information: ${p} is tracked and is named like an answer-keys file; signed answers read keys only from the administrator's keys file, never from the repository`;
const keysOf = (r) => r.ls.filter((l) => l.includes('is named like an answer-keys file'));
const OUTSIDE = 'information: core.hooksPath names a folder outside the repository, which Wideawake does not protect';
const outsideOf = (r) => r.ls.filter((l) => l.includes('core.hooksPath names a folder outside'));

for (const p of ['scripts/answer-keys.json', 'keys/Answer_Keys.yaml', 'x/answerkey']) {
  test(`a tracked ${p} is one answer-keys information line, and check still passes`, async () => {
    const dir = repo({ extra: { [p]: 'k\n' } });
    const r = await checked(dir);
    assert.equal(r.code, 0, r.out + r.err);
    assert.deepEqual(keysOf(r), [KEYS(p)], r.out);
    assert.equal(r.ls.at(-1), 'check: passed');
  });
}

test('an untracked answer-keys.json is no answer-keys line', async () => {
  const dir = repo();
  write(dir, { 'answer-keys.json': 'k\n' });
  const r = await checked(dir);
  assert.deepEqual(keysOf(r), [], r.out);
});

test('an ignored answer-keys.json is no answer-keys line', async () => {
  const dir = repo({ extra: { '.gitignore': 'answer-keys.json\n' } });
  write(dir, { 'answer-keys.json': 'k\n' });
  const r = await checked(dir);
  assert.deepEqual(keysOf(r), [], r.out);
});

test('a tracked answers.json is no answer-keys line', async () => {
  const dir = repo({ extra: { 'answers.json': 'k\n' } });
  const r = await checked(dir);
  assert.deepEqual(keysOf(r), [], r.out);
});

for (const how of ['absolute', 'relative']) {
  test(`core.hooksPath set (${how}) to a folder outside the repository is the one outside line, exit 0, and the folder is not printed`, async () => {
    const dir = repo();
    sh(dir, 'config', 'user.email', '');
    const folder = mkTmp('outside-hooks-');
    sh(dir, 'config', 'core.hooksPath', how === 'absolute' ? folder : path.relative(dir, folder));
    const r = await checked(dir);
    assert.equal(r.code, 0, r.out + r.err);
    assert.deepEqual(outsideOf(r), [OUTSIDE], r.out);
    assert.ok(!r.out.includes(path.basename(folder)), r.out);
    assert.equal(r.ls.at(-1), 'check: passed');
  });
}

test('core.hooksPath inside the repository (the default) is no outside line', async () => {
  const dir = repo();
  const r = await checked(dir);
  assert.deepEqual(outsideOf(r), [], r.out);
});

// ---- gitlinks and the answer-keys name ----

// A nested repository at `rel` with one commit, made in the object format the kit uses.
function nested(dir, rel, msg) {
  const inner = path.join(dir, rel);
  fs.mkdirSync(inner, { recursive: true });
  sh(inner, 'init', '-q', '-b', 'main', `--object-format=${KIT_FORMAT}`);
  sh(inner, 'config', 'user.email', '');
  sh(inner, 'config', 'user.name', 't');
  sh(inner, 'commit', '-q', '--allow-empty', '-m', msg);
  return inner;
}

test('a listed gitlink under .claude/worktrees/ is refused with the landing\'s worktrees line', async () => {
  const rel = '.claude/worktrees/x';
  const dir = repo({ yaml: { extra: `submodules: [${rel}]\n` } });
  nested(dir, rel, 'inner');
  sh(dir, 'add', '--', rel);
  sh(dir, 'commit', '-q', '-m', 'add the nested repository');
  await refused(dir, [`${rel} is under .claude/worktrees/, which no landing may track`]);
});

test('a listed submodule whose commit moves on the branch is one protected line, and check still passes', async () => {
  const rel = 'vendor/lib';
  const dir = repo({ yaml: { extra: `submodules: [${rel}]\n` } });
  const inner = nested(dir, rel, 'inner one');
  sh(dir, 'add', '--', rel);
  sh(dir, 'commit', '-q', '-m', 'add the submodule');
  sh(inner, 'commit', '-q', '--allow-empty', '-m', 'inner two');
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(protLines(r), [PROT(rel)], r.out);
  assert.equal(r.ls.at(-1), 'check: passed');
});

test('a listed submodule marked ignore = all in the committed .gitmodules, whose commit moves, is still one protected line', async () => {
  const rel = 'vendor/lib';
  const dir = repo({ yaml: { extra: `submodules: [${rel}]\n` } });
  const inner = nested(dir, rel, 'inner one');
  write(dir, { '.gitmodules': `[submodule "${rel}"]\n\tpath = ${rel}\n\turl = ./${rel}\n\tignore = all\n` });
  sh(dir, 'add', '--', rel, '.gitmodules');
  sh(dir, 'commit', '-q', '-m', 'add the submodule');
  sh(inner, 'commit', '-q', '--allow-empty', '-m', 'inner two');
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(protLines(r), [PROT(rel)], r.out);
  assert.equal(r.ls.at(-1), 'check: passed');
});

test('a tracked answer-keysx is no answer-keys line', async () => {
  const dir = repo({ extra: { 'answer-keysx': 'k\n' } });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(keysOf(r), [], r.out);
});

test('a tracked file inside a folder named answer-keys is no answer-keys line', async () => {
  const dir = repo({ extra: { 'answer-keys/data.txt': 'k\n' } });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(keysOf(r), [], r.out);
});

test('every information line prints before every problem, in the order protected, hook runs, hook env, hook script, information', async () => {
  const cover = `${coverItem(SET, 'make first')}  - file: ${SET}\n    env: BASH_ENV\n    value_sha256: "73cb919bf86fa346113ce9431325f36d1bb3e9888f36ad2230f20e5d14a1c6d6"\n`;
  const extra = `hook_scripts: [scripts/a.sh]\nhook_scripts_cover:\n${cover}`;
  const dir = repo({ yaml: { extra }, extra: { [SET]: JSON.stringify({ env: { BASH_ENV: 'tools/env.sh' }, hooks: JSON.parse(hookSettings('make first')).hooks }), 'scripts/a.sh': 'a\n', [HOOK]: 'one\n' } });
  write(dir, { [HOOK]: 'two\n', [SET]: JSON.stringify({ env: { BASH_ENV: 'tools/env.sh' }, hooks: JSON.parse(hookSettings('make first', 'make second')).hooks }) });
  const r = await refused(dir, [UNCOVERED(SET, 'make second')]);
  const firstOther = r.ls.findIndex((l) => !isInfo(l));
  const lastInfo = r.ls.map(isInfo).lastIndexOf(true);
  assert.ok(lastInfo >= 0 && lastInfo < firstOther, r.out);
  const kinds = r.ls.slice(0, firstOther).map((l) => INFO_KINDS.find((k) => l.startsWith(k)));
  assert.deepEqual([...new Set(kinds)], ['protected:', 'hook runs:', 'hook env:', 'hook script:', 'information:']);
  assert.deepEqual(kinds, [...kinds].sort((a, b) => INFO_KINDS.indexOf(a) - INFO_KINDS.indexOf(b)));
});

test('a protected file whose name holds a line feed prints its protected line escaped, on one line', async () => {
  const name = '.claude/hooks/a\nb.sh';
  const dir = repo();
  write(dir, { [name]: 'two\n' });
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(protLines(r), [PROT(JSON.stringify(name))], r.out);
  assert.ok(!r.ls.some((l) => l === 'b.sh' || l.startsWith('b.sh')), r.out);
});
