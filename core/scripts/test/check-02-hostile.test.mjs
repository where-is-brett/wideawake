// Hostile cases for check: one output function, hidden index bits, the merged
// after-tree for the refusal reading, filtered status files, no absolute path from a stage failure, and
// the Unicode format characters. Each row runs the command in-process on a throwaway repository with
// made-up data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../check.mjs';
import * as cp from '../lib/check-protected.mjs';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { RULE_PAGE } from '../lib/rule-block.mjs';
import { commit, landYaml, makeRepo, mkTmp, sh, write } from './land-kit.mjs';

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

// A sound project on main with its rule page; the git user's email is empty.
function repo({ yaml = {}, extra = {} } = {}) {
  const dir = makeRepo({ yaml, extra: { [RULE_PAGE]: blockPage(yaml), ...extra } });
  sh(dir, 'config', 'user.email', '');
  return dir;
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

const BS = String.fromCharCode(92);
const LF = String.fromCharCode(0x0a);
const CR = String.fromCharCode(0x0d);
const ESC = String.fromCharCode(0x1b);
const SET = '.claude/settings.json';
const PROT = (p) => `protected: ${p} (lands only with the principal's dated words naming it)`;
const hookSettings = (...cmds) => JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: cmds.map((command) => ({ type: 'command', command })) }] } });
const CANNOT_CARRY = (file) => `information: ${file} runs a command holding a character no cover line can carry`;
const hex = (c) => `U+${c.toString(16).toUpperCase().padStart(4, '0')}`;

// The output holds no raw character below 0x20 but the line feed that ends each line, and no line starts
// with `check: passed` but the real last line of a passing run.
function oneLinePerLine(r) {
  const all = r.out + r.err;
  for (const ch of all) {
    const c = ch.codePointAt(0);
    assert.ok(c === 0x0a || c >= 0x20, `a raw ${hex(c)} in the output: ${JSON.stringify(all)}`);
  }
  const outLines = r.out.split('\n');
  assert.equal(outLines.at(-1), '', `the output does not end with a line feed: ${JSON.stringify(r.out)}`);
  const printed = outLines.slice(0, -1);
  printed.forEach((l, i) => {
    if (l.startsWith('check: passed')) {
      assert.ok(r.code === 0 && i === printed.length - 1 && l === 'check: passed', `a forged passed line: ${JSON.stringify(r.out)}`);
    }
  });
  for (const l of r.err.split('\n')) assert.ok(!l.startsWith('check: passed'), JSON.stringify(r.err));
}

// ---- C1: one output function ----

test('C1: a settings key holding a line feed, a carriage return and ESC prints on one line, forges no passed line, exit 1', async () => {
  const key = `zz${LF}check: passed${CR}${ESC}[8m${LF}check: passed`;
  const dir = repo();
  write(dir, { [SET]: JSON.stringify({ [key]: 1 }) });
  const r = await checked(dir);
  oneLinePerLine(r);
  assert.equal(r.code, 1, r.out + r.err);
});

test('C1: a tracked path under .claude/ holding a line feed, a carriage return and ESC prints on one line, forges no passed line, exit 1', async () => {
  const file = `.claude/commands/a${LF}check: passed${CR}${ESC}[8m${LF}check: passed.md`;
  const dir = repo();
  sh(dir, 'checkout', '-q', '-b', 'topic');
  commit(dir, { [file]: 'Body.\n```!\nmake one\n```\n' }, 'a command file');
  const r = await checked(dir);
  oneLinePerLine(r);
  assert.equal(r.code, 1, r.out + r.err);
});

// ---- I1: hidden index bits ----

const HIDDEN = (f) => `${f} is hidden from git (skip-worktree or assume-unchanged), so check cannot read it as the next commit; clear it with: git update-index --no-skip-worktree --no-assume-unchanged -- ${f}`;

// A branch that commits an uncovered hook command in the settings file.
function hookBranch() {
  const dir = repo();
  sh(dir, 'checkout', '-q', '-b', 'topic');
  commit(dir, { [SET]: hookSettings('make first') }, 'a hook');
  return dir;
}

test('I1: a skip-worktree file missing on disk is its hidden line, exit 1', async () => {
  const dir = hookBranch();
  sh(dir, 'update-index', '--skip-worktree', '--', SET);
  fs.rmSync(path.join(dir, SET));
  const r = await checked(dir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(r.ls.includes(HIDDEN(SET)), r.out);
});

test('I1: an assume-unchanged file edited on disk is its hidden line, exit 1', async () => {
  const dir = hookBranch();
  sh(dir, 'update-index', '--assume-unchanged', '--', SET);
  write(dir, { [SET]: '{}' });
  const r = await checked(dir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(r.ls.includes(HIDDEN(SET)), r.out);
});

// ---- I2: the merged after-tree for the refusal reading ----

const LOCAL = '.claude/settings.local.json';
const LOCAL_LINES = [
  `${LOCAL} does not parse as JSON, and Wideawake cannot read what it runs`,
  `${LOCAL} is a link, and Wideawake cannot read what it runs`,
];
const NOT_CLEAN = 'main and this branch do not merge cleanly; bring main into the branch first';

// Main commits a settings file that is a link (refused there).
function breakMain(dir) {
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.symlinkSync('x.json', path.join(dir, LOCAL));
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'main takes a link');
}

test('I2: a branch behind a main that is refused gives exit 1 with main\'s lines', async () => {
  const dir = repo();
  sh(dir, 'branch', 'topic');
  breakMain(dir);
  sh(dir, 'checkout', '-q', 'topic');
  const r = await checked(dir);
  assert.equal(r.code, 1, r.out + r.err);
  for (const l of LOCAL_LINES) assert.ok(r.ls.includes(l), `${l}\n---\n${r.out}`);
});

test('I2: a branch that repairs a refused main gives exit 0', async () => {
  const dir = repo();
  breakMain(dir);
  sh(dir, 'checkout', '-q', '-b', 'topic');
  sh(dir, 'rm', '-q', '--', LOCAL);
  sh(dir, 'commit', '-q', '-m', 'repair');
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.ls.at(-1), 'check: passed');
});

test('I2: a branch that conflicts with main gives exit 1 with the merge line', async () => {
  const dir = repo();
  sh(dir, 'checkout', '-q', '-b', 'topic');
  commit(dir, { 'src/a.txt': 'topic\n' }, 'topic changes a');
  sh(dir, 'checkout', '-q', 'main');
  commit(dir, { 'src/a.txt': 'main\n' }, 'main changes a');
  sh(dir, 'checkout', '-q', 'topic');
  const r = await checked(dir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(r.ls.includes(NOT_CLEAN), r.out);
});

test('I2: the merge runs no merge driver that the repository\'s config names', async () => {
  const dir = repo({ extra: { '.gitattributes': 'f merge=zz\n', f: 'one\ntwo\nthree\n' } });
  const folder = mkTmp('driver-mark-');
  const marker = path.join(folder, 'ran');
  sh(dir, 'config', 'merge.zz.driver', `touch '${marker}'`);
  sh(dir, 'checkout', '-q', '-b', 'topic');
  commit(dir, { f: 'ONE\ntwo\nthree\n' }, 'topic changes f');
  sh(dir, 'checkout', '-q', 'main');
  commit(dir, { f: 'one\ntwo\nTHREE\n' }, 'main changes f');
  sh(dir, 'checkout', '-q', 'topic');
  await call([], { cwd: dir });
  assert.equal(fs.existsSync(marker), false, 'check ran the merge driver');
  // The control: git's own merge in the repository does run it, so the fixture would show a run.
  sh(dir, 'merge-tree', '--write-tree', '--no-messages', 'main', 'topic');
  assert.equal(fs.existsSync(marker), true, 'the fixture does not reach the driver');
});

// The loose objects in the repository's own object store.
function looseObjects(dir) {
  let n = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'pack' || e.name === 'info') continue;
      if (e.isDirectory()) walk(path.join(d, e.name));
      else n++;
    }
  };
  walk(path.join(dir, '.git', 'objects'));
  return n;
}

test('I2: the working tree\'s commit and the merge leave no new object in the repository', async () => {
  const dir = repo();
  sh(dir, 'checkout', '-q', '-b', 'topic');
  commit(dir, { 'src/b.txt': 'topic\n' }, 'topic adds b');
  sh(dir, 'checkout', '-q', 'main');
  commit(dir, { 'src/c.txt': 'main\n' }, 'main adds c');
  sh(dir, 'checkout', '-q', 'topic');
  write(dir, { 'src/d.txt': 'not committed\n' });
  const before = looseObjects(dir);
  const r = await checked(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(looseObjects(dir), before);
});

// ---- I3: filtered status files ----

test('I3: a branch .gitattributes putting a filter on the status page gives exit 1 with the landing\'s line', async () => {
  const dir = repo();
  sh(dir, 'checkout', '-q', '-b', 'topic');
  commit(dir, { '.gitattributes': 'docs/product/status.md filter=zz\n' }, 'a filter');
  const r = await checked(dir);
  assert.equal(r.code, 1, r.out + r.err);
  const want = 'docs/product/status.md has a filter attribute, and the landing does not write or read filtered files';
  assert.ok(r.ls.some((l) => l.includes(want)), r.out);
});

// ---- M2: no absolute path from a stage failure ----

test('M2: a hooks folder that cannot be read prints the error code only, with no path', async () => {
  const dir = repo();
  const hooks = path.join(dir, '.git', 'hooks');
  fs.chmodSync(hooks, 0o444);
  let r;
  try {
    r = await call([], { cwd: dir });
  } finally {
    fs.chmodSync(hooks, 0o755);
  }
  const all = r.out + r.err;
  assert.equal(r.code, 1, all);
  assert.ok(lines(r.out).includes('check: the hooks folder could not be done: EACCES'), all);
  for (const l of lines(all)) {
    for (const bad of [dir, fs.realpathSync(dir), '/private/', '/tmp']) assert.ok(!l.includes(bad), `${bad} in: ${l}`);
  }
});

// ---- M3: the Unicode format characters ----

test('M3: a path holding U+200B prints it escaped', async () => {
  const zw = String.fromCharCode(0x200b);
  const dir = repo();
  write(dir, { [`scripts/check${zw}`]: 'x\n' });
  const r = await checked(dir);
  assert.ok(!(r.out + r.err).includes(zw), JSON.stringify(r.out));
  assert.ok(r.ls.includes(PROT(`"scripts/check${BS}u200b"`)), r.out);
});

test('M3: a path holding U+E0041 prints it as a JSON surrogate pair', async () => {
  const tag = String.fromCodePoint(0xe0041);
  const dir = repo();
  write(dir, { [`scripts/check${tag}`]: 'x\n' });
  const r = await checked(dir);
  assert.ok(!(r.out + r.err).includes(tag), JSON.stringify(r.out));
  assert.ok(r.ls.includes(PROT(`"scripts/check${BS}udb40${BS}udc41"`)), r.out);
});

// A command holding `ch`: the cannot-carry line, no cover-ready line, exit 1, and the character not raw.
async function cannotCarry(ch) {
  const dir = repo();
  write(dir, { [SET]: hookSettings(`make a${ch}b`) });
  const r = await checked(dir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(r.ls.includes(CANNOT_CARRY(SET)), r.out);
  assert.ok(!r.ls.some((l) => l.startsWith('information: to cover it')), r.out);
  assert.ok(!(r.out + r.err).includes(ch), JSON.stringify(r.out));
}

for (const code of [0x200e, 0x061c, 0xfeff]) {
  test(`M3: a command holding ${hex(code)} gets the cannot-carry line`, async () => {
    await cannotCarry(String.fromCharCode(code));
  });
}

test('M3: a command holding the tag character U+E0041 gets the cannot-carry line', async () => {
  await cannotCarry('\uDB40\uDC41');
});

test('M3: the pinned format-character table is Unicode\'s Cf list', () => {
  assert.ok(Array.isArray(cp.CF_RANGES) && typeof cp.CF_UNICODE === 'string', 'check-protected.mjs exports CF_RANGES and CF_UNICODE');
  const inTable = (c) => cp.CF_RANGES.some(([lo, hi]) => c >= lo && c <= hi);
  const cf = /\p{Cf}/u;
  const differ = [];
  for (let c = 0; c <= 0x10ffff; c++) {
    if (inTable(c) !== cf.test(String.fromCodePoint(c))) differ.push(hex(c));
  }
  assert.deepEqual(differ, [], `the table was made from Unicode ${cp.CF_UNICODE}; this Node runs Unicode ${process.versions.unicode}; update the table (${differ.slice(0, 8).join(', ')})`);
});
