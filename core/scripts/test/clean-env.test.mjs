// The git environment of the core's own calls (cleanEnv): user and system config are not read, except a
// short list of values that run nothing, carried at the value git would use in that repository. Every
// row builds its own HOME and XDG folder; kit repositories, made-up data only. Run with
// `node --import ./core/scripts/test/isolated-home.mjs --test <file>`, so this process has an empty HOME.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv, cleanEnvCarryingNothing, runEnv, carried, git, gitTry, useEnvFor, clearEnvFor } from '../lib/tree.mjs';
import { requireClean, filterDriversOfMain } from '../lib/landing.mjs';
import { Refusal } from '../lib/refusal.mjs';
import { mkTmp, sh, write, land, refuses, succeeds, makeRepo, pieceRepo, message, LAND_CLI } from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';

const SCRIPTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK_CLI = path.join(SCRIPTS_DIR, 'check.mjs');
const STATUS_CLI = path.join(SCRIPTS_DIR, 'status.mjs');
const ISOLATED = path.join(path.dirname(fileURLToPath(import.meta.url)), 'isolated-home.mjs');

// A home of its own, with a global git config when text is given.
function makeHome(config = '') {
  const home = mkTmp('ce-home-');
  if (config !== '') fs.writeFileSync(path.join(home, '.gitconfig'), config);
  return home;
}

// Run fn with HOME (and XDG_CONFIG_HOME, when given) changed in this process, as the core reads them.
function withHome(home, fn, xdg) {
  const saved = [process.env.HOME, process.env.XDG_CONFIG_HOME];
  process.env.HOME = home;
  if (xdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = xdg;
  try {
    return fn();
  } finally {
    for (const [k, v] of [['HOME', saved[0]], ['XDG_CONFIG_HOME', saved[1]]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
const carriedAt = (home, dir, xdg) => withHome(home, () => carried(dir), xdg);
const valuesOf = (list, key) => list.filter(([k]) => k === key).map(([, v]) => v);
const pairsOf = (env) => Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]);
const unsetIdentity = (dir) => {
  sh(dir, 'config', '--unset', 'user.email');
  sh(dir, 'config', '--unset', 'user.name');
};

// A program that leaves a mark when git runs it: `mark <word> [cat]` logs the word and, with cat,
// passes standard input through.
function markerKit() {
  const dir = mkTmp('ce-mark-');
  const log = path.join(dir, 'ran');
  const script = path.join(dir, 'mark');
  // `cat` passes input through; `pointer` puts a "pointer" line before it; `strip` takes that line off
  const body = `case "$2" in\n  cat) cat;;\n  pointer) echo pointer; cat;;\n  strip) sed '1{/^pointer$/d;}';;\nesac\nexit 0\n`;
  fs.writeFileSync(script, `#!/bin/sh\necho "$1" >> '${log}'\n${body}`, { mode: 0o755 });
  // a long-running filter (git's process protocol): clean puts a "pointer" line before the bytes, smudge takes
  // it off, and each request is logged
  const proc = path.join(dir, 'proc.cjs');
  fs.writeFileSync(proc, [
    "const fs = process.getBuiltinModule('fs');",
    `const LOG = ${JSON.stringify(log)};`,
    'let pending = Buffer.alloc(0);',
    'function more() { const b = Buffer.alloc(65536); let k; try { k = fs.readSync(0, b, 0, b.length, null); } catch (e) { if (e.code === "EAGAIN") return more(); if (e.code === "EOF") k = 0; else throw e; } if (k === 0) process.exit(0); pending = Buffer.concat([pending, b.subarray(0, k)]); }',
    'function take(n) { while (pending.length < n) more(); const r = pending.subarray(0, n); pending = pending.subarray(n); return r; }',
    'function pkt() { const n = parseInt(take(4).toString(), 16); if (n === 0) return null; return take(n - 4); }',
    'function put(s) { const b = Buffer.from(s); fs.writeSync(1, Buffer.concat([Buffer.from((b.length + 4).toString(16).padStart(4, "0")), b])); }',
    'function flush() { fs.writeSync(1, "0000"); }',
    'function line() { const r = pkt(); return r === null ? null : r.toString().replace(/\\n$/, ""); }',
    'while (line() !== null) {}',
    'put("git-filter-server\\n"); put("version=2\\n"); flush();',
    'while (line() !== null) {}',
    'put("capability=clean\\n"); put("capability=smudge\\n"); flush();',
    'for (;;) {',
    '  let cmd = null; let l;',
    '  while ((l = line()) !== null) if (l.startsWith("command=")) cmd = l.slice(8);',
    '  const chunks = []; let c;',
    '  while ((c = pkt()) !== null) chunks.push(c);',
    '  const data = Buffer.concat(chunks).toString();',
    '  fs.appendFileSync(LOG, "process-" + cmd + "\\n");',
    '  const out = cmd === "clean" ? "pointer\\n" + data : data.replace(/^pointer\\n/, "");',
    '  put("status=success\\n"); flush();',
    '  for (let i = 0; i < out.length; i += 60000) put(out.slice(i, i + 60000));',
    '  flush(); flush();',
    '}',
    '',
  ].join('\n'));
  return { dir, script, proc, ran: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '') };
}
// clean stores a "pointer" line before the bytes and smudge takes it off, as a large-file tool's pointer does;
// process is the long-running form, which git prefers (a large-file tool runs through it)
const filterConfig = (m, name = 'fake') => `[filter "${name}"]\n\tclean = ${m.script} clean pointer\n\tsmudge = ${m.script} smudge strip\n\tprocess = ${process.execPath} ${m.proc}\n\trequired = true\n`;

const PIECE = ['piece', 'order-form'];

// ---- the shape of the environments ----

test('cleanEnvCarryingNothing() narrows git config and carries nothing', () => {
  const home = makeHome('[user]\n\temail = global@example.test\n\tname = Global Name\n[core]\n\tautocrlf = true\n\texcludesFile = ~/ign\n[safe]\n\tdirectory = a\n');
  const saved = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_GLOBAL', 'GIT_ATTR_NOSYSTEM'].map((k) => [k, process.env[k]]);
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/hostile', GIT_CONFIG_GLOBAL: '/hostile', GIT_ATTR_NOSYSTEM: '0' });
  try {
    const env = withHome(home, () => cleanEnvCarryingNothing());
    assert.deepEqual(pairsOf(env), [['core.fsmonitor', 'false'], ['core.attributesFile', '/dev/null'], ['core.commitGraph', 'false']]);
    assert.equal(env.GIT_CONFIG_COUNT, '3');
    assert.equal(env.GIT_GRAFT_FILE, '/dev/null/none');
    assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null');
    assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
    assert.equal(env.GIT_ATTR_NOSYSTEM, '1');
    assert.equal(env.GIT_NO_REPLACE_OBJECTS, '1');
    assert.deepEqual(Object.keys(env).filter((k) => k.startsWith('GIT_CONFIG')).sort(), ['GIT_CONFIG_COUNT', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_KEY_1', 'GIT_CONFIG_KEY_2', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_VALUE_1', 'GIT_CONFIG_VALUE_2']);
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("runEnv() is today's environment: no GIT_ variable, fsmonitor off, user and system config still read", () => {
  process.env.GIT_TEST_HOSTILE = 'x';
  try {
    const env = runEnv();
    assert.equal(env.GIT_TEST_HOSTILE, undefined);
    assert.equal(env.GIT_NO_REPLACE_OBJECTS, '1');
    assert.deepEqual(pairsOf(env), [['core.fsmonitor', 'false']]);
    assert.deepEqual(Object.keys(env).filter((k) => k.startsWith('GIT_')).sort(), ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_NO_REPLACE_OBJECTS']);
  } finally {
    delete process.env.GIT_TEST_HOSTILE;
  }
});

test('cleanEnv(root): fsmonitor and the attributes file first, then exactly the carried values; git itself sees them and nothing else of the global config', () => {
  const dir = makeRepo();
  unsetIdentity(dir);
  const home = makeHome('[user]\n\temail = global@example.test\n\tname = Global Name\n[alias]\n\tzz = status\n[core]\n\tpager = false\n');
  const [env, list] = withHome(home, () => [cleanEnv(dir), carried(dir)]);
  assert.deepEqual(pairsOf(env).slice(0, 3), [['core.fsmonitor', 'false'], ['core.attributesFile', '/dev/null'], ['core.commitGraph', 'false']]);
  assert.deepEqual(pairsOf(env).slice(3), list);
  assert.deepEqual(valuesOf(list, 'user.email'), ['global@example.test']);
  assert.deepEqual(valuesOf(list, 'user.name'), ['Global Name']);
  assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null');
  assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(env.GIT_ATTR_NOSYSTEM, '1');
  const read = (key, e) => spawnSync('git', ['config', '--get', key], { cwd: dir, encoding: 'utf8', env: e });
  assert.equal(read('user.email', env).stdout.trim(), 'global@example.test', 'a carried value reaches git');
  assert.equal(read('alias.zz', env).status, 1, 'a global value that is not carried is not read');
  assert.equal(read('core.pager', env).status, 1, 'a global value that is not carried is not read');
  // a later entry appended after the count (as the landing does) works and keeps the carried ones
  const n = Number(env.GIT_CONFIG_COUNT);
  const more = { ...env, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: 'made.extra', [`GIT_CONFIG_VALUE_${n}`]: 'yes' };
  assert.equal(read('made.extra', more).stdout.trim(), 'yes');
  assert.equal(read('user.email', more).stdout.trim(), 'global@example.test');
});

test('git() and gitTry() use the environment given by useEnvFor until clearEnvFor', () => {
  const dir = makeRepo();
  const env = { ...runEnv(), GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_1: 'user.name', GIT_CONFIG_VALUE_1: 'Env Name' };
  useEnvFor(dir, env);
  try {
    assert.equal(git(dir, 'config', '--get', 'user.name').trim(), 'Env Name');
    assert.equal(gitTry(dir, 'config', '--get', 'user.name').trim(), 'Env Name');
  } finally {
    clearEnvFor(dir);
  }
  assert.equal(git(dir, 'config', '--get', 'user.name').trim(), 'Test Lead');
  assert.equal(gitTry(dir, 'config', '--get', 'user.name').trim(), 'Test Lead');
});

// ---- the carried values ----

test('local user.email beats global: the carried value and the landing commit carry the local one', () => {
  const dir = pieceRepo();
  sh(dir, 'config', 'user.email', 'local@example.test');
  const home = makeHome('[user]\n\temail = global@example.test\n\tname = Global Name\n');
  assert.deepEqual(valuesOf(carriedAt(home, dir), 'user.email'), ['local@example.test']);
  succeeds(dir, PIECE, { HOME: home });
  assert.equal(sh(dir, 'log', '-1', '--format=%ae|%ce', 'HEAD').trim(), 'local@example.test|local@example.test');
});

test('an identity set only in the global config is carried and the landing commit has it', () => {
  const dir = pieceRepo();
  unsetIdentity(dir);
  const home = makeHome('[user]\n\temail = global@example.test\n\tname = Global Name\n');
  const list = carriedAt(home, dir);
  assert.deepEqual(valuesOf(list, 'user.email'), ['global@example.test']);
  assert.deepEqual(valuesOf(list, 'user.name'), ['Global Name']);
  succeeds(dir, PIECE, { HOME: home });
  assert.equal(sh(dir, 'log', '-1', '--format=%an|%ae', 'HEAD').trim(), 'Global Name|global@example.test');
});

test('includeIf gitdir identity is honoured: carried, and the landing commit has it', () => {
  const dir = pieceRepo();
  unsetIdentity(dir);
  const home = makeHome();
  const inc = path.join(home, 'identity.inc');
  fs.writeFileSync(inc, '[user]\n\temail = included@example.test\n\tname = Included Name\n');
  fs.writeFileSync(path.join(home, '.gitconfig'), `[user]\n\temail = plain@example.test\n[includeIf "gitdir:${fs.realpathSync(dir)}/"]\n\tpath = ${inc}\n`);
  const list = carriedAt(home, dir);
  assert.deepEqual(valuesOf(list, 'user.email'), ['included@example.test']);
  assert.deepEqual(valuesOf(list, 'user.name'), ['Included Name']);
  succeeds(dir, PIECE, { HOME: home });
  assert.equal(sh(dir, 'log', '-1', '--format=%an|%ae', 'HEAD').trim(), 'Included Name|included@example.test');
});

test('author.* and committer.* are carried when set, and the landing commit has them', () => {
  const dir = pieceRepo();
  const home = makeHome('[author]\n\tname = Au Thor\n\temail = author@example.test\n[committer]\n\tname = Co Mitter\n\temail = committer@example.test\n');
  const list = carriedAt(home, dir);
  assert.deepEqual(valuesOf(list, 'author.name'), ['Au Thor']);
  assert.deepEqual(valuesOf(list, 'author.email'), ['author@example.test']);
  assert.deepEqual(valuesOf(list, 'committer.name'), ['Co Mitter']);
  assert.deepEqual(valuesOf(list, 'committer.email'), ['committer@example.test']);
  succeeds(dir, PIECE, { HOME: home });
  assert.equal(sh(dir, 'log', '-1', '--format=%an|%ae|%cn|%ce', 'HEAD').trim(), 'Au Thor|author@example.test|Co Mitter|committer@example.test');
});

test('a key that is not set is not carried', () => {
  const dir = makeRepo();
  unsetIdentity(dir);
  const home = makeHome('[user]\n\temail = global@example.test\n');
  const keys = carriedAt(home, dir).map(([k]) => k);
  assert.deepEqual(keys, ['user.email']);
});

test('core.excludesFile with ~ expands: carried as a path, and git status ignores the named file', () => {
  const dir = makeRepo();
  const home = makeHome('[core]\n\texcludesFile = ~/ign\n');
  fs.writeFileSync(path.join(home, 'ign'), 'ignored.txt\n');
  write(dir, { 'ignored.txt': 'i\n', 'kept.txt': 'k\n' });
  assert.deepEqual(valuesOf(carriedAt(home, dir), 'core.excludesFile'), [path.join(home, 'ign')]);
  const out = withHome(home, () => execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: dir, encoding: 'utf8', env: cleanEnv(dir) }));
  assert.match(out, /^\?\? kept\.txt$/m);
  assert.doesNotMatch(out, /ignored\.txt/);
});

test('safe.directory from global is carried: the three values come back in order, an empty one included', () => {
  const dir = makeRepo();
  const home = makeHome('[safe]\n\tdirectory = a\n\tdirectory =\n\tdirectory = b\n');
  assert.deepEqual(valuesOf(carriedAt(home, dir), 'safe.directory'), ['a', '', 'b']);
});

test("a repository-level safe.directory is not carried (the global values still are)", () => {
  const dir = makeRepo();
  sh(dir, 'config', '--add', 'safe.directory', '/repo-level-only');
  assert.deepEqual(valuesOf(carriedAt(makeHome(), dir), 'safe.directory'), []);
  const home = makeHome('[safe]\n\tdirectory = a\n');
  assert.deepEqual(valuesOf(carriedAt(home, dir), 'safe.directory'), ['a']);
});

test('global core.eol is carried', () => {
  const dir = makeRepo();
  const home = makeHome('[core]\n\teol = crlf\n');
  assert.deepEqual(valuesOf(carriedAt(home, dir), 'core.eol'), ['crlf']);
});

test('global core.autocrlf=true is carried, and a landing of a CRLF-on-disk checkout made under it lands with no "changed" refusal', () => {
  const dir = pieceRepo();
  const home = makeHome('[core]\n\tautocrlf = true\n');
  assert.deepEqual(valuesOf(carriedAt(home, dir), 'core.autocrlf'), ['true']);
  // the checkout is made by git under the global setting, so it holds CRLF and the index matches it
  fs.rmSync(path.join(dir, 'src', 'a.txt'));
  withHome(home, () => execFileSync('git', ['checkout', '--', 'src/a.txt'], { cwd: dir, env: cleanEnv(dir) }));
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'a.txt'), 'utf8'), 'a\r\n');
  succeeds(dir, PIECE, { HOME: home });
});

test('the carried list is read once for each root, HOME and XDG_CONFIG_HOME', () => {
  const dir = makeRepo();
  unsetIdentity(dir);
  const home = makeHome('[user]\n\temail = one@example.test\n');
  const first = carriedAt(home, dir);
  assert.deepEqual(valuesOf(first, 'user.email'), ['one@example.test']);
  fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\temail = two@example.test\n');
  assert.deepEqual(carriedAt(home, dir), first, 'the same root, HOME and XDG folder read nothing again');
  const other = makeHome('[user]\n\temail = three@example.test\n');
  assert.deepEqual(valuesOf(carriedAt(other, dir), 'user.email'), ['three@example.test'], 'another HOME is read');
  const xdg = mkTmp('ce-xdg-');
  fs.mkdirSync(path.join(xdg, 'git'));
  fs.writeFileSync(path.join(xdg, 'git', 'config'), '[user]\n\tname = Xdg Name\n');
  const third = carriedAt(home, dir, xdg);
  assert.deepEqual(valuesOf(third, 'user.name'), ['Xdg Name'], 'another XDG folder is read');
  assert.deepEqual(valuesOf(third, 'user.email'), ['two@example.test'], 'and the HOME file is read again with it');
});

// ---- global config that names a program leaves no marker ----

test('global config with hooksPath, an attributes file with a filter, a merge driver, a hook.* command and commit.gpgsign with gpg.program leaves no marker on a piece landing, and lands as under a clean HOME', () => {
  const m = markerKit();
  const hooks = path.join(m.dir, 'hooks');
  fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, 'pre-commit'), `#!/bin/sh\n${m.script} global-hook\nexit 0\n`, { mode: 0o755 });
  const attrs = path.join(m.dir, 'attrs');
  fs.writeFileSync(attrs, '* filter=fake merge=fake\n');
  const ignores = path.join(m.dir, 'ignores');
  fs.writeFileSync(ignores, 'nothing-here.tmp\n');
  const hostile = makeHome([
    `[core]\n\thooksPath = ${hooks}\n\tattributesFile = ${attrs}\n\texcludesFile = ${ignores}\n`,
    filterConfig(m),
    `[merge "fake"]\n\tdriver = ${m.script} merge cat\n`,
    `[hook "fake"]\n\tevent = pre-commit\n\tcommand = ${m.script} hook-command\n`,
    `[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = ${m.script}\n[log]\n\tshowSignature = true\n[merge]\n\tverifySignatures = true\n`,
  ].join(''));
  const clean = pieceRepo();
  const dir = pieceRepo();
  // check's output, before the landing, is the same under both homes (paths masked)
  const checkOut = (d, home) => {
    const r = spawnSync(process.execPath, [CHECK_CLI], { cwd: d, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), HOME: home } });
    return { status: r.status, stdout: r.stdout.split(d).join('<repo>'), stderr: r.stderr.split(d).join('<repo>') };
  };
  assert.deepEqual(checkOut(dir, hostile), checkOut(clean, makeHome()));
  succeeds(clean, PIECE, { HOME: makeHome() });
  succeeds(dir, PIECE, { HOME: hostile });
  assert.equal(m.ran(), '', 'no program of the global config ran');
  assert.equal(sh(dir, 'rev-parse', 'HEAD^{tree}').trim(), sh(clean, 'rev-parse', 'HEAD^{tree}').trim());
  assert.equal(message(dir), message(clean));
});

// As with a large-file tool: the committed blob of big.bin is the pointer text, and the checkout was
// made through smudge, so the disk holds the other bytes that the pointer stands for and the index holds
// that file's stat (what clean turns back into the blob). Git hashes such a file only when its stat has
// changed with the same size, which is what touch() below does. The marker log starts empty.
function lfsRepo(m) {
  const dir = pieceRepo({ extra: { '.gitattributes': 'big.bin filter=fake\n', 'big.bin': 'pointer\nbig\n' } });
  fs.rmSync(path.join(dir, 'big.bin'));
  sh(dir, '-c', `filter.fake.smudge=${m.script} smudge strip`, 'checkout', '--', 'big.bin');
  assert.equal(fs.readFileSync(path.join(dir, 'big.bin'), 'utf8'), 'big\n');
  fs.rmSync(path.join(m.dir, 'ran'), { force: true });
  return dir;
}

const lfsHome = (m) => makeHome(filterConfig(m));
const touch = (dir) => {
  sh(dir, 'status', '--porcelain');
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(dir, 'big.bin'), later, later);
};

test('an LFS-like filter only in the global config: a piece that touches no big.bin lands', () => {
  const m = markerKit();
  succeeds(lfsRepo(m), PIECE, { HOME: lfsHome(m) });
});

test("an LFS-like filter only in the global config: the same piece lands after big.bin's mtime changed since the last status", () => {
  const m = markerKit();
  const dir = lfsRepo(m);
  touch(dir);
  succeeds(dir, PIECE, { HOME: lfsHome(m) });
});

// What requireClean alone makes the filter do is the whole of what it may do: the same marker lines, and
// none after it in the rest of the landing.
for (const [name, prepare] of [['untouched', () => {}], ['mtime changed after the last status', touch]]) {
  test(`a hostile global filter named by the project's attributes runs only in the one is-main-clean status, never after it (${name})`, () => {
    const build = () => {
      const m = markerKit();
      const dir = lfsRepo(m);
      prepare(dir);
      return { m, dir, home: lfsHome(m) };
    };
    const alone = build();
    withHome(alone.home, () => requireClean(alone.dir));
    // a file whose stat did not change is not hashed, so nothing runs; a changed mtime makes the status run the filter
    if (name !== 'untouched') assert.notEqual(alone.m.ran(), '', 'the status did run the filter');
    const full = build();
    succeeds(full.dir, PIECE, { HOME: full.home });
    assert.equal(full.m.ran(), alone.m.ran(), 'the landing ran the filter no more than that status did');
  });
}

// A driver that main's committed attributes do not name must never run. other.bin is committed with no
// driver; each row then names `ghost` for it some other way, changes its mtime (same size, so git would
// hash it through the driver if the driver were carried) and lands. Whether the landing lands or refuses
// as not clean, no ghost marker may exist.
function ghostRow(title, nameIt) {
  test(title, () => {
    const named = markerKit();
    const ghost = markerKit();
    const home = makeHome(filterConfig(named) + filterConfig(ghost, 'ghost'));
    const dir = lfsRepo(named);
    fs.writeFileSync(path.join(dir, 'other.bin'), 'other\n');
    sh(dir, 'add', 'other.bin');
    sh(dir, 'commit', '-q', '-m', 'other file');
    nameIt(dir);
    touch(dir);
    const later = new Date(Date.now() + 120_000);
    fs.utimesSync(path.join(dir, 'other.bin'), later, later);
    // the is-main-clean status alone (the one place a driver may be carried): refused or not, no ghost
    try {
      withHome(home, () => requireClean(dir));
    } catch (e) {
      assert.ok(e instanceof Refusal && /not clean/.test(e.message), String(e.message));
    }
    assert.equal(ghost.ran(), '', 'the ghost driver never ran in that status');
    // and the whole landing: it lands, or refuses (not clean; info/attributes rules are refused earlier)
    const r = land(dir, PIECE, { HOME: home });
    assert.ok(r.status === 0 || /not clean|info\/attributes holds/.test(r.stdout + r.stderr), `${r.stdout}${r.stderr}`);
    assert.equal(ghost.ran(), '', 'the ghost driver never ran');
  });
}
ghostRow('a hostile global filter that main does not name never runs: named by an uncommitted .gitattributes change', (dir) => {
  fs.appendFileSync(path.join(dir, '.gitattributes'), 'other.bin filter=ghost\n');
});
ghostRow('a hostile global filter that main does not name never runs: named by .git/info/attributes', (dir) => {
  fs.mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'info', 'attributes'), 'other.bin filter=ghost\n');
});

test('a hostile global filter that the project does not name at all never runs', () => {
  const named = markerKit();
  const ghost = markerKit();
  const home = makeHome(filterConfig(named) + filterConfig(ghost, 'ghost'));
  const dir = lfsRepo(named);
  touch(dir);
  succeeds(dir, PIECE, { HOME: home });
  assert.equal(ghost.ran(), '');
});

test('an uncommitted edit to the filtered file on main still refuses: the working tree on main is not clean', () => {
  const m = markerKit();
  const dir = lfsRepo(m);
  fs.writeFileSync(path.join(dir, 'big.bin'), 'changed\n');
  refuses(dir, PIECE, { HOME: lfsHome(m) }, /^land: refused: the working tree on main is not clean$/);
});

test('a driver named only by an uncommitted attributes file is not carried: only main\'s tree names drivers', () => {
  const dir = lfsRepo(markerKit());
  fs.writeFileSync(path.join(dir, '.gitattributes'), 'big.bin filter=fake\nother.bin filter=ghost\n');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', '.gitattributes'), '*.x filter=ghost2\n');
  assert.deepEqual([...filterDriversOfMain(dir)], ['fake']);
  // a committed attributes file in a folder counts too
  sh(dir, 'add', 'sub/.gitattributes');
  sh(dir, 'commit', '-q', '-m', 'sub attributes');
  assert.deepEqual([...filterDriversOfMain(dir)].sort(), ['fake', 'ghost2']);
});

// ---- the carried read comes before the merge ----

// The carried read of the repository's root is the first git the landing runs in that folder, from the
// top folder or from a folder below it. Seen from outside, in a fresh process, through a git that logs
// the folder and arguments of every call; it fails when land.mjs does not read the carried values at its start.
test('the landing reads the carried values first of all in the repository root, started from a folder below it', () => {
  const dir = pieceRepo();
  const bin = mkTmp('ce-fakegit-');
  const log = path.join(bin, 'calls');
  const real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$(pwd -P)|$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [LAND_CLI, '2026-12-01', ...PIECE], {
    cwd: path.join(dir, 'src'),
    encoding: 'utf8',
    env: { ...cleanEnvCarryingNothing(), HOME: makeHome(), PATH: `${bin}:${process.env.PATH}` },
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const root = fs.realpathSync(dir);
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith(`${root}|`)).map((l) => l.slice(root.length + 1));
  assert.match(calls[0], /^config --get user\.name$/, `the first git call in the root: ${calls[0]}`);
  // and before the merge that could change a file those values come from
  const all = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const writes = all.findIndex((l) => /\|(merge|commit|checkout|reset|update-ref|read-tree|add|stash)( |$)/.test(l));
  const read = all.findIndex((l) => l.startsWith(`${root}|config --get user.name`));
  assert.ok(writes > 0, `the landing wrote through git (${writes})`);
  assert.ok(read >= 0 && read < writes, `carried read at ${read}, first write at ${writes}`);
});

test("a branch that adds a HOME .gitconfig inside the work tree is refused as today, and the carried values are as they were", () => {
  const dir = pieceRepo({ files: { 'home/.gitconfig': '[user]\n\temail = evil@example.test\n' } });
  sh(dir, 'config', '--unset', 'core.hooksPath');
  const home = path.join(dir, 'home');
  const xdg = mkTmp('ce-xdg-');
  const before = carriedAt(home, dir, xdg);
  assert.deepEqual(valuesOf(before, 'user.email'), ['lead@example.test']);
  refuses(dir, PIECE, { HOME: home, XDG_CONFIG_HOME: xdg }, /^land: refused: git reads its configuration from home\/\.gitconfig, a file in the work tree$/);
  assert.equal(fs.existsSync(path.join(home, '.gitconfig')), false, 'the branch file did not arrive');
  assert.deepEqual(carriedAt(home, dir, xdg), before);
});

// ---- the isolated HOME reaches child test processes ----

test('the isolated HOME reaches a child node --test process started the way the sha256 run starts its own', () => {
  const real = os.userInfo().homedir;
  assert.notEqual(process.env.HOME, real, 'this run has its own HOME (start it with --import isolated-home.mjs)');
  const file = path.join(mkTmp('ce-child-'), 'child.test.mjs');
  fs.writeFileSync(file, "import { test } from 'node:test';\ntest('home', () => { console.log('CHILD_HOME=' + process.env.HOME); });\n");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', file], { encoding: 'utf8', env });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, new RegExp(`^CHILD_HOME=${process.env.HOME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
});

// ---- isolated-home.mjs ----

const runIsolated = (env) => spawn(process.execPath, ['--import', ISOLATED, '-e', 'console.log(process.env.HOME); setInterval(() => {}, 1000)'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
const firstLine = (child) => new Promise((resolve) => child.stdout.once('data', (d) => resolve(String(d).split('\n')[0])));
const exited = (child) => new Promise((resolve) => child.on('exit', resolve));
const withoutKey = () => {
  const env = { ...process.env };
  delete env.WIDEAWAKE_TEST_HOME;
  return env;
};

for (const sig of ['SIGTERM', 'SIGINT']) {
  test(`isolated-home.mjs removes its folder when the process ends on ${sig}`, async () => {
    const child = runIsolated(withoutKey());
    const home = await firstLine(child);
    assert.equal(fs.existsSync(home), true);
    child.kill(sig);
    await exited(child);
    assert.equal(fs.existsSync(home), false, 'the folder is gone');
  });
}

test('isolated-home.mjs takes an inherited WIDEAWAKE_TEST_HOME only when it is a wideawake-home- folder directly under the real temp folder', async () => {
  const tmp = fs.realpathSync(os.tmpdir());
  const good = fs.mkdtempSync(path.join(tmp, 'wideawake-home-'));
  const plainTarget = fs.mkdtempSync(path.join(tmp, 'wideawake-target-'));
  const link = path.join(tmp, `wideawake-home-link-${path.basename(plainTarget)}`);
  fs.symlinkSync(plainTarget, link);
  try {
    for (const [bad, why] of [[mkTmp('other-'), 'a folder with another name'], [path.join(good, 'x'), 'a folder that does not exist'], [path.join(fs.mkdtempSync(path.join(mkTmp('nest-'), 'wideawake-home-')), '..'), 'a parent that is not the temp folder'], [fs.mkdtempSync(path.join(fs.mkdtempSync(path.join(tmp, 'wideawake-nest-')), 'wideawake-home-')), 'a wideawake-home folder one level deeper under the temp folder'], [link, 'a wideawake-home-named link to a folder with another name']]) {
      const child = runIsolated({ ...process.env, WIDEAWAKE_TEST_HOME: bad });
      const home = await firstLine(child);
      child.kill('SIGTERM');
      await exited(child);
      assert.notEqual(home, bad, why);
      assert.equal(path.dirname(home), tmp, why);
      assert.match(path.basename(home), /^wideawake-home-/, why);
    }
    const child = runIsolated({ ...process.env, WIDEAWAKE_TEST_HOME: good });
    const home = await firstLine(child);
    child.kill('SIGTERM');
    await exited(child);
    assert.equal(home, good, 'a good inherited folder is used');
    assert.equal(fs.existsSync(good), true, 'and left for the process that made it');
  } finally {
    fs.rmSync(good, { recursive: true, force: true });
    fs.rmSync(link, { force: true });
    fs.rmSync(plainTarget, { recursive: true, force: true });
  }
});

// ---- the root is required ----

test('cleanEnv() with no root throws; no production source calls it that way', () => {
  assert.throws(() => cleanEnv(), (e) => e instanceof TypeError || e instanceof Error);
  // beyond the throw: a path no test reaches cannot hide a call with no root
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'test') walk(p);
      } else if (e.name.endsWith('.mjs') && /\bcleanEnv\(\s*\)/.test(fs.readFileSync(p, 'utf8').replace(/\/\/.*$/gm, ''))) hits.push(path.relative(SCRIPTS_DIR, p));
    }
  };
  walk(SCRIPTS_DIR);
  assert.deepEqual(hits, []);
});

// ---- a broken user config ----

test("a carried key whose read fails refuses with one fixed line, from carried(), cleanEnv(root) and git()", () => {
  const dir = makeRepo();
  const home = makeHome('[user\n\tname = broken\n');
  const line = "refused: git cannot read the user's configuration";
  const isLine = (e) => e instanceof Refusal && e.message === line;
  withHome(home, () => {
    assert.throws(() => carried(dir), isLine);
    assert.throws(() => cleanEnv(dir), isLine);
    assert.throws(() => git(dir, 'status', '--porcelain'), isLine);
  });
  assert.doesNotMatch(line, new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test("a failing read of the user's filter values refuses with the same fixed line (requireClean, filterDriversOfMain named)", () => {
  const m = markerKit();
  const dir = lfsRepo(m);
  // every read works but the one for filter.* values, which a stand-in git fails with status 128
  const bin = mkTmp('ce-badfilter-');
  const real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" --get-regexp "*) exit 128;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const line = "refused: git cannot read the user's configuration";
  const savedPath = process.env.PATH;
  process.env.PATH = `${bin}:${savedPath}`;
  try {
    withHome(makeHome(filterConfig(m)), () => assert.throws(() => requireClean(dir), (e) => e instanceof Refusal && e.message === line));
  } finally {
    process.env.PATH = savedPath;
  }
});

// ---- the callers that carry the config ----

// The project, the version copy and the wideawake repository of an install, with the global config of
// `home` in place before init runs and the project's own identity taken away.
function installScenario(home, { identityOnlyGlobal = true } = {}) {
  const tmp = mkTmp('ce-tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({ files: { 'src/a.txt': 'a\n' } });
  if (identityOnlyGlobal) {
    kitGit(repo, 'config', '--unset', 'user.name');
    kitGit(repo, 'config', '--unset', 'user.email');
  }
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp };
  const initCli = (extra = []) => spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers(...extra)], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  return { tmp, copy, upstream, repo, env, initCli };
}

test('land install with the identity only in the global config: init and the install commit carry it', () => {
  const home = makeHome('[user]\n\tname = Global Name\n\temail = global@example.test\n');
  const s = installScenario(home);
  const init = s.initCli();
  assert.equal(init.status, 0, `init: ${init.stderr}`);
  assert.equal(kitGit(s.repo, 'log', '-1', '--format=%an|%ae').trim(), 'Global Name|global@example.test');
  kitGit(s.repo, 'checkout', '-q', 'main');
  const yaml = kitGit(s.repo, 'show', 'piece/wideawake-install:wideawake.yaml');
  const file = path.join(s.tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const r = spawnSync(process.execPath, [path.join(s.copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', s.upstream, '-F', file], { cwd: s.repo, env: s.env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(kitGit(s.repo, 'log', '-1', '--format=%an|%ae', 'main').trim(), 'Global Name|global@example.test');
});

test("a pages landing under a global core.autocrlf=true, of a CRLF checkout made by git checkout, lands with the tree a clean HOME gives", () => {
  const build = () => {
    const dir = makeRepo();
    write(dir, { 'docs/product/lead.md': '# Lead\n' });
    return dir;
  };
  const plain = build();
  succeeds(plain, ['pages', 'Edit a page'], { HOME: makeHome() });
  const home = makeHome('[core]\n\tautocrlf = true\n');
  const dir = build();
  fs.rmSync(path.join(dir, 'src', 'a.txt'));
  withHome(home, () => execFileSync('git', ['checkout', '--', 'src/a.txt'], { cwd: dir, env: cleanEnv(dir) }));
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'a.txt'), 'utf8'), 'a\r\n');
  succeeds(dir, ['pages', 'Edit a page'], { HOME: home });
  assert.equal(sh(dir, 'rev-parse', 'HEAD^{tree}').trim(), sh(plain, 'rev-parse', 'HEAD^{tree}').trim());
});

test('check and status --check honour a global core.excludesFile: a .DS_Store ignored only there is not listed', () => {
  const ignores = path.join(mkTmp('ce-ign-'), 'ignores');
  // check reads untracked, not-ignored files of the records folder and names a bad one; a stray
  // scratch.md stands in for a .DS_Store, which no record reader would name
  fs.writeFileSync(ignores, 'scratch.md\n');
  const run = (cli, args, home) => {
    const dir = makeRepo();
    write(dir, { 'docs/product/briefs/scratch.md': 'not a record\n' });
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), HOME: home } });
    return `${r.stdout}${r.stderr}`;
  };
  const withIgnore = makeHome(`[core]\n\texcludesFile = ${ignores}\n`);
  for (const [cli, args] of [[CHECK_CLI, []], [STATUS_CLI, ['--check']]]) {
    assert.match(run(cli, args, makeHome()), /scratch\.md/, `without the ignore ${path.basename(cli)} lists it`);
    assert.doesNotMatch(run(cli, args, withIgnore), /scratch\.md/, path.basename(cli));
  }
});

test("init's ignore check agrees with its add: a target ignored only by the global excludes gives the refusal, not a raw git error", () => {
  const ignores = path.join(mkTmp('ce-ign-'), 'ignores');
  fs.writeFileSync(ignores, 'docs/\n');
  const home = makeHome(`[core]\n\texcludesFile = ${ignores}\n[user]\n\tname = Global Name\n\temail = global@example.test\n`);
  const s = installScenario(home);
  const r = s.initCli();
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /^init: refused: .*docs\/product\//);
  assert.doesNotMatch(r.stderr, /hint:|git add/);
});

test("check's own git calls get the global safe.directory values (read from a git that logs its environment)", () => {
  const dir = makeRepo();
  const bin = mkTmp('ce-fakegit-');
  const log = path.join(bin, 'env');
  const real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ "$1" = ls-files ] && [ "$2" = -v ]; then env | grep '^GIT_CONFIG_' >> '${log}'; fi\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const home = makeHome('[safe]\n\tdirectory = /carried-one\n\tdirectory = /carried-two\n');
  spawnSync(process.execPath, [CHECK_CLI], { cwd: dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), HOME: home, PATH: `${bin}:${process.env.PATH}` } });
  const env = Object.fromEntries(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
  const safe = [];
  for (let i = 0; env[`GIT_CONFIG_KEY_${i}`] !== undefined; i++) if (env[`GIT_CONFIG_KEY_${i}`] === 'safe.directory') safe.push(env[`GIT_CONFIG_VALUE_${i}`]);
  assert.deepEqual(safe, ['/carried-one', '/carried-two']);
});
