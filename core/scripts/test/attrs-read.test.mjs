// The other readers of the working tree: `status` and `check` read the checkout through fsTree, as
// raw utf8 files. In a repository whose attributes change what a checkout holds (eol, autocrlf, ident,
// working-tree-encoding, filter), they must give the same results as in a plain repository with the same
// records: byte-equal status.json and status.md from a write, and the same stdout, stderr and exit from
// `status --check` and `check`, with only the repository paths masked. Kit repositories, made-up data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { cleanTree } from '../lib/attrs.mjs';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { withFiltered } from '../status.mjs';
import { mkTmp, sh, write, makeRepo, landYaml, turn, brief } from './land-kit.mjs';
import { tmpHome, versionCopy, wideawakeRepo, kitGit, newRepo, initAnswers } from './install-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const CORE_SCRIPTS = fileURLToPath(new URL('..', import.meta.url));
const RECORD = 'docs/product/briefs/order-form.md';
const STATUS_FILES = ['docs/product/status.json', 'docs/product/status.md'];

// `check` also wants the rule block in CLAUDE.md, as the project file generates it.
const RULE_PAGE = placeRuleBlock('# Rules\n\nPlain text of the project.\n', readProject(landYaml()).value).value;

// A home of its own for every run, so no real global or XDG attributes file is read.
const ownHome = () => ({ HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });

// Each [dir, label] is replaced where the text holds the dir or its real path.
function mask(text, dir) {
  let s = text;
  for (const p of new Set([fs.realpathSync(dir), dir])) s = s.split(p).join('<repo>');
  return s;
}

// A core command on a repository: exit, stdout and stderr, with the repository path masked.
function core(file, dir, args = []) {
  const r = spawnSync(process.execPath, [path.join(CORE_SCRIPTS, file), ...args], { cwd: dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), ...ownHome() } });
  assert.equal(r.error, undefined, String(r.error));
  return { status: r.status, stdout: mask(r.stdout, dir), stderr: mask(r.stderr, dir) };
}

// ---- the repositories (as attrs-land builds them) ----

// Files committed on main after the build, by path, so an attribute is not in force for the first commit.
function lateCommit(dir, files) {
  write(dir, files);
  sh(dir, 'add', '--', ...Object.keys(files));
  sh(dir, 'commit', '-q', '-m', 'attributes');
}
// Files older than the index, so git does not treat them as racily clean and run a filter to look.
function age(dir, paths) {
  const t = new Date(Date.now() - 3600 * 1000);
  for (const p of paths) fs.utimesSync(path.join(dir, p), t, t);
  try {
    sh(dir, 'update-index', '--refresh');
  } catch {
    // a path that needs updating is listed, and the exit is 1
  }
}
// The files git would write now, as a checkout writes them (smudge, eol, encoding, ident).
function remake(dir, paths) {
  for (const p of paths) fs.rmSync(path.join(dir, p), { force: true });
  if (paths.length > 0) sh(dir, 'checkout', '--', ...paths);
  age(dir, paths);
}
const tracked = (dir) => sh(dir, 'ls-files', '-z').split('\0').filter(Boolean);

// The fake filter driver, in the repository's own config. Smudge puts `S:` first; clean takes it off.
// The commands are one script the test writes under its own temporary folder, outside every work
// tree; each filter value is the script's path and one word, so the landing's filter-command rule
// can judge it. The script chooses by its first argument.
function driver(dir) {
  const log = path.join(mkTmp('driverlog-'), 'log');
  fs.writeFileSync(log, '');
  const script = path.join(mkTmp('driverbin-'), 'driver.sh');
  fs.writeFileSync(
    script,
    [
      '#!/bin/sh',
      'if [ "$1" = clean ]; then',
      `  echo clean >> "${log}"; x=$(cat; printf .); x=\${x%.}; case "$x" in S:*) printf "%s" "\${x#S:}";; *) printf "%s" "$x";; esac`,
      'elif [ "$1" = smudge ]; then',
      `  echo smudge >> "${log}"; printf "S:"; cat`,
      'fi',
      '',
    ].join('\n'),
  );
  fs.chmodSync(script, 0o755);
  sh(dir, 'config', 'filter.fake.clean', `${script} clean`);
  sh(dir, 'config', 'filter.fake.smudge', `${script} smudge`);
}

// The settings, one repository each. attrs: the .gitattributes committed late; files: other files
// committed with it; main: files on main from the start; cfg: repository config; realign: the paths a
// checkout writes again once the settings are in force ('all' or a list); driver: a fake filter driver.
const SETTINGS = {
  'eol=crlf': { attrs: '* text=auto eol=crlf\nscripts/check eol=lf\n.gitattributes eol=lf\n', realign: 'all' },
  'core.autocrlf=true': { attrs: 'scripts/check eol=lf\n.gitattributes eol=lf\n', cfg: [['core.autocrlf', 'true']], realign: 'all' },
  'core.autocrlf=input': { cfg: [['core.autocrlf', 'input']] },
  ident: { attrs: 'src/id.txt ident\n', main: { 'src/id.txt': 'k $Id$\n' }, realign: ['src/id.txt'] },
  'working-tree-encoding=UTF-16': {
    attrs: 'src/u.txt working-tree-encoding=UTF-16\n',
    files: { 'src/u.txt': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hello\n', 'utf16le')]) },
    plainFiles: { 'src/u.txt': 'hello\n' },
  },
  'filter=fake': { attrs: '*.bin filter=fake\n', main: { 'big.bin': 'big' }, driver: true, realign: ['big.bin'] },
};

const VARIANTS = {
  'the default records': {},
  'a question open for the principal': { turns: [turn(1, { needs: 'Marlo', answer: '' })] },
};

// o.plain: the same records with no setting in force. o.noRealign: the settings in force, but the
// checkout left as the plain one is (LF on disk).
function repo(setting, variant, { plain = false, noRealign = false } = {}) {
  const s = SETTINGS[setting];
  const extra = { 'CLAUDE.md': RULE_PAGE, ...(s.main ?? {}), ...(plain ? (s.plainFiles ?? s.files ?? {}) : {}) };
  const dir = makeRepo({ ...variant, extra });
  if (plain) return dir;
  const late = { ...(s.attrs ? { '.gitattributes': s.attrs } : {}), ...(s.files ?? {}) };
  if (Object.keys(late).length > 0) lateCommit(dir, late);
  for (const [k, v] of s.cfg ?? []) sh(dir, 'config', k, v);
  if (s.driver) driver(dir);
  if (!noRealign) {
    if (s.realign === 'all') remake(dir, tracked(dir));
    else if (Array.isArray(s.realign)) remake(dir, s.realign);
  }
  return dir;
}

const read = (dir, p) => fs.readFileSync(path.join(dir, p), 'utf8');
const dropStatus = (dir) => {
  for (const p of STATUS_FILES) fs.rmSync(path.join(dir, p));
};

// ---- status, writing ----

for (const setting of Object.keys(SETTINGS)) {
  for (const [name, variant] of Object.entries(VARIANTS)) {
    test(`${setting}: status writes byte-equal status.json and status.md, and gives the same output as a plain repository: ${name}`, () => {
      const a = repo(setting, variant);
      const b = repo(setting, variant, { plain: true });
      dropStatus(a);
      dropStatus(b);
      const ra = core('status.mjs', a);
      const rb = core('status.mjs', b);
      assert.equal(rb.status, 0, `${rb.stdout}${rb.stderr}`);
      assert.deepEqual(ra, rb);
      for (const f of STATUS_FILES) {
        assert.ok(read(b, f).length > 0, f);
        assert.equal(read(a, f), read(b, f), f);
      }
    });
  }
}

// ---- status --check and check ----

// What a row does to the checkout after it is made, the same in both repositories.
const CHECK_VARIANTS = [
  ['clean', () => {}, 0],
  ['a status file that differs from a fresh run', (dir) => fs.appendFileSync(path.join(dir, 'docs/product/status.md'), 'drift\n'), 1],
];

for (const setting of Object.keys(SETTINGS)) {
  for (const [command, file, args] of [['status --check', 'status.mjs', ['--check']], ['check', 'check.mjs', []]]) {
    for (const [name, change, expected] of CHECK_VARIANTS) {
      test(`${setting}: ${command} gives the same stdout, stderr and exit as a plain repository: ${name}`, () => {
        const a = repo(setting, {});
        const b = repo(setting, {}, { plain: true });
        change(a);
        change(b);
        const rb = core(file, b, args);
        assert.equal(rb.status, expected, `the plain repository: ${rb.stdout}${rb.stderr}`);
        const ra = core(file, a, args);
        assert.deepEqual(ra, rb);
      });
    }
  }
}

// ---- CRLF on disk ----

test('eol=crlf: the records written with CRLF on disk read the same as with LF (status write, status --check, check)', () => {
  const crlf = repo('eol=crlf', {});
  const lf = repo('eol=crlf', {}, { noRealign: true });
  assert.match(read(crlf, RECORD), /\r\n/, 'the records are CRLF on disk');
  assert.doesNotMatch(read(lf, RECORD), /\r/, 'the records are LF on disk');
  for (const [file, args] of [['status.mjs', ['--check']], ['check.mjs', []]]) {
    const rl = core(file, lf, args);
    assert.equal(rl.status, 0, `the LF checkout: ${rl.stdout}${rl.stderr}`);
    assert.deepEqual(core(file, crlf, args), rl, `${file} ${args.join(' ')}`);
  }
  dropStatus(crlf);
  dropStatus(lf);
  const wl = core('status.mjs', lf);
  assert.equal(wl.status, 0, `${wl.stdout}${wl.stderr}`);
  assert.deepEqual(core('status.mjs', crlf), wl);
  for (const f of STATUS_FILES) assert.equal(read(crlf, f), read(lf, f), f);
});

// ---- what the working tree read meets: odd names, CRLF blobs, large or unreadable files, no commits, a filter ----

const COMMANDS = [['status.mjs', ['--check']], ['check.mjs', []]];

// A name git quotes, or one that ends in a carriage return, reads like any other file.
for (const [label, name] of [['a name with quotes', '"draft".md'], ['a name ending in a carriage return', 'draft\r']]) {
  test(`eol=crlf: an untracked file with ${label} gives the same status --check and check as in the plain repository`, () => {
    const a = repo('eol=crlf', {});
    const b = repo('eol=crlf', {}, { plain: true });
    write(a, { [name]: 'text\n' });
    write(b, { [name]: 'text\n' });
    for (const [file, args] of COMMANDS) {
      const rb = core(file, b, args);
      assert.equal(rb.status, 0, `the plain repository: ${rb.stdout}${rb.stderr}`);
      assert.deepEqual(core(file, a, args), rb, `${file} ${args.join(' ')}`);
    }
  });
}

// A blob committed holding CRLF is kept when core.autocrlf=true, as `git add` keeps it.
test('core.autocrlf=true: a status.md blob committed with CRLF reads as that blob, and status --check and check give what a repository without autocrlf gives', () => {
  const STATUS_MD = 'docs/product/status.md';
  const build = (autocrlf) => {
    const dir = repo('core.autocrlf=input', {}, { plain: true });
    sh(dir, 'config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(dir, STATUS_MD), read(dir, STATUS_MD).replace(/\r?\n/g, '\r\n'));
    sh(dir, 'add', '--', STATUS_MD);
    sh(dir, 'commit', '-q', '-m', 'status with CRLF');
    if (autocrlf) sh(dir, 'config', 'core.autocrlf', 'true');
    return dir;
  };
  const a = build(true);
  const b = build(false);
  const blob = sh(a, 'cat-file', 'blob', `HEAD:${STATUS_MD}`);
  assert.match(blob, /\r\n/, 'the committed blob holds CRLF');
  const saved = { HOME: process.env.HOME, XDG: process.env.XDG_CONFIG_HOME };
  Object.assign(process.env, ownHome());
  try {
    assert.equal(cleanTree(a).read(STATUS_MD), blob, 'the CRLF blob is kept');
  } finally {
    process.env.HOME = saved.HOME;
    if (saved.XDG === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved.XDG;
  }
  for (const [file, args] of COMMANDS) {
    assert.deepEqual(core(file, a, args), core(file, b, args), `${file} ${args.join(' ')}`);
  }
});

// A very large untracked file changes nothing.
test('eol=crlf: an untracked 70 MiB file at the root changes neither status --check nor check', () => {
  const a = repo('eol=crlf', {});
  const before = COMMANDS.map(([file, args]) => core(file, a, args));
  const big = path.join(a, 'big-untracked.dat');
  try {
    fs.writeFileSync(big, Buffer.alloc(70 << 20));
    COMMANDS.forEach(([file, args], i) => assert.deepEqual(core(file, a, args), before[i], `${file} ${args.join(' ')}`));
  } finally {
    fs.rmSync(big, { force: true });
  }
});

// The cleanTree rows below call it directly, under a home of their own.
function withOwnHome(fn) {
  const saved = { HOME: process.env.HOME, XDG: process.env.XDG_CONFIG_HOME };
  Object.assign(process.env, ownHome());
  try {
    return fn();
  } finally {
    process.env.HOME = saved.HOME;
    if (saved.XDG === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved.XDG;
  }
}

// A file over 64 MiB is not cleaned: it reads null, and a small sibling still reads its text.
test('cleanTree: a listed 65 MiB file, tracked or untracked, reads null and a small sibling in the folder reads its text', () => {
  const dir = repo('eol=crlf', {}, { plain: true });
  write(dir, { 'big-tracked.dat': Buffer.alloc(65 << 20) });
  sh(dir, 'add', '--', 'big-tracked.dat');
  sh(dir, 'commit', '-q', '-m', 'big');
  write(dir, { 'big-untracked.dat': Buffer.alloc(65 << 20), 'small.txt': 'small\n' });
  withOwnHome(() => {
    const t = cleanTree(dir);
    assert.ok(t.list('').includes('big-tracked.dat') && t.list('').includes('big-untracked.dat'), 'both are listed');
    assert.equal(t.read('big-tracked.dat'), null);
    assert.equal(t.read('big-untracked.dat'), null);
    assert.equal(t.read('small.txt'), 'small\n');
  });
});

// One path that git cannot read does not fail the others.
test('cleanTree: an unreadable file reads null and its sibling in the folder reads its text', { skip: process.getuid?.() === 0 }, () => {
  const dir = repo('eol=crlf', {}, { plain: true });
  write(dir, { 'locked.txt': 'locked\n', 'open.txt': 'open\n' });
  const locked = path.join(dir, 'locked.txt');
  fs.chmodSync(locked, 0o000);
  try {
    withOwnHome(() => {
      const t = cleanTree(dir);
      assert.equal(t.read('locked.txt'), null);
      assert.equal(t.read('open.txt'), 'open\n');
    });
  } finally {
    fs.chmodSync(locked, 0o644);
  }
});

// Only an unborn HEAD reads against the empty tree.
test('cleanTree: with no commits a file reads its text; a branch file that holds no id throws "git could not read HEAD" on the first read', () => {
  const fresh = mkTmp('unborn-');
  sh(fresh, 'init', '-q', '-b', 'main');
  write(fresh, { 'a.txt': 'a\n' });
  withOwnHome(() => assert.equal(cleanTree(fresh).read('a.txt'), 'a\n'));

  const broken = mkTmp('brokenref-');
  sh(broken, 'init', '-q', '-b', 'main');
  write(broken, { 'a.txt': 'a\n', '.git/refs/heads/main': 'not an id\n' });
  withOwnHome(() => {
    const t = cleanTree(broken);
    assert.throws(() => t.read('a.txt'), { message: 'git could not read HEAD' });
  });
});

// No filter driver runs in status, status --check or check.
test('filter=fake: the driver log is unchanged across status, status --check and check', () => {
  const dir = repo('filter=fake', {});
  const log = />> "([^"]+)"/.exec(fs.readFileSync(sh(dir, 'config', 'filter.fake.clean').split(' ')[0], 'utf8'))[1];
  const before = fs.readFileSync(log, 'utf8');
  for (const [file, args] of [['status.mjs', []], ...COMMANDS]) {
    const r = core(file, dir, args);
    assert.equal(r.status, 0, `${file} ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.equal(fs.readFileSync(log, 'utf8'), before, `the driver ran in ${file} ${args.join(' ')}`);
  }
});

// ---- filtered records, and what a refusal prints ----

const FILTERED_LINE = `${RECORD} has a filter attribute, and Wideawake does not read filtered records`;
// Nothing a user should not see: an account folder, a file URL, a stack, and any folder of the test's
// own (every repository here lives under the temporary folder, as do its real path and /private/ form).
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TMP_ROOTS = [os.tmpdir(), fs.realpathSync(os.tmpdir())].map(escapeRe).join('|');
const HOMES = escapeRe(`${path.dirname(os.userInfo().homedir)}/`);
const LEAK = new RegExp(`${HOMES}|file://|^ {4}at |/private/|/var/folders/|${TMP_ROOTS}`, 'm');

// A repository whose main sets filter=fake on the briefs, the driver configured, a brief committed.
function filteredRecordRepo(more = {}, pattern = 'docs/product/briefs/*.md') {
  const dir = makeRepo({ extra: { 'CLAUDE.md': RULE_PAGE, ...more } });
  lateCommit(dir, { '.gitattributes': `${pattern} filter=fake\n` });
  driver(dir);
  age(dir, tracked(dir));
  return dir;
}
const driverLog = (dir) => /echo clean >> "([^"]+)"/.exec(fs.readFileSync(sh(dir, 'config', 'filter.fake.clean').split(' ')[0], 'utf8'))[1];

test('a record with a filter attribute: check and status --check print its one problem line and exit 1, status refuses and writes nothing, and no driver runs', () => {
  const dir = filteredRecordRepo();
  const log = driverLog(dir);
  const before = fs.readFileSync(log, 'utf8');
  for (const [file, args] of COMMANDS) {
    const r = core(file, dir, args);
    assert.equal(r.status, 1, `${file} ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    const lines = r.stdout.split('\n').filter((l) => l.includes(RECORD));
    assert.deepEqual(lines, [FILTERED_LINE], `${file} ${args.join(' ')}: ${r.stdout}`);
    // a record that is unread makes the fresh run mean nothing: the status files are not compared
    assert.doesNotMatch(r.stdout, /differs from a fresh run/, `${file} ${args.join(' ')}`);
    assert.doesNotMatch(r.stderr, new RegExp(RECORD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'stderr does not name the record');
    assert.equal(fs.readFileSync(log, 'utf8'), before, `the driver ran in ${file} ${args.join(' ')}`);
  }
  dropStatus(dir);
  const w = core('status.mjs', dir);
  assert.equal(w.status, 2, `${w.stdout}${w.stderr}`);
  assert.equal(w.stdout, '');
  assert.equal(w.stderr, `status: refused: ${FILTERED_LINE}\n`);
  for (const f of STATUS_FILES) assert.equal(fs.existsSync(path.join(dir, f)), false, `${f} was not written`);
  assert.equal(fs.readFileSync(log, 'utf8'), before, 'the driver ran in status');
});

// A line is dropped only when its subject is a collected path: it starts with `<path>:`.
test('withFiltered drops the lines about a collected path, and keeps a line that only mentions it', () => {
  const lines = ['a.md: broken', 'a.md differs', 'a.md on main: x', 'b.md: a piece named "a.md" is not "b"', 'a.mdx: other', 'see a.md'];
  assert.deepEqual(withFiltered(lines, new Set(['a.md'])), ['a.md differs', 'a.md on main: x', 'b.md: a piece named "a.md" is not "b"', 'a.mdx: other', 'see a.md', 'a.md has a filter attribute, and Wideawake does not read filtered records']);
});

test('wideawake.yaml filtered at HEAD and broken on main: check prints the "wideawake.yaml on main: " line as well as the filtered line', () => {
  const dir = makeRepo({ extra: { 'CLAUDE.md': RULE_PAGE } });
  lateCommit(dir, { '.gitattributes': 'wideawake.yaml filter=fake\n', 'wideawake.yaml': 'wideawake: nonsense\n' });
  const r = core('check.mjs', dir);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  const lines = r.stdout.split('\n');
  assert.ok(lines.some((l) => l.startsWith('wideawake.yaml on main: ')), `the main line is kept: ${r.stdout}`);
  assert.equal(lines.filter((l) => l === 'wideawake.yaml has a filter attribute, and Wideawake does not read filtered records').length, 1);
});

// status write: a status file that cannot be written is one fixed line with the system's code only.
test('status write: a status.json that cannot be written prints "status: error: EACCES" and exits 2', { skip: process.getuid?.() === 0 }, () => {
  const dir = repo('core.autocrlf=input', {}, { plain: true });
  const file = path.join(dir, STATUS_FILES[0]);
  fs.chmodSync(file, 0o444);
  try {
    const r = core('status.mjs', dir);
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
    assert.equal(r.stderr, 'status: error: EACCES\n');
  } finally {
    fs.chmodSync(file, 0o644);
  }
});

// The hand-over's own status, with the real core behind it, on a refusal.
test('the hand-over\'s scripts/status in a repository with core.eol=foo prints one "status: refused: " line, exit 2, no stack', () => {
  const BRANCH = 'piece/wideawake-install';
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repoDir = newRepo('project-', BRANCH);
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repoDir, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${kitGit(repoDir, 'show', `${BRANCH}:wideawake.yaml`)}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const landed = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file], { cwd: repoDir, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(landed.status, 0, `install: exit ${landed.status}, stderr ${landed.stderr}`);
  kitGit(repoDir, 'config', 'core.eol', 'foo');
  const r = spawnSync(path.join(repoDir, 'scripts', 'status'), [], { cwd: repoDir, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.equal(r.stdout, '');
  const lines = r.stderr.split('\n').filter((l) => l !== '');
  assert.equal(lines.length, 1, r.stderr);
  assert.match(lines[0], /^status: refused: /);
  assert.doesNotMatch(r.stderr, LEAK);
});

test('a filtered brief and a second brief whose problem line names the first by its path: check and status --check keep the second line', () => {
  const other = 'docs/product/briefs/other.md';
  const text = brief({ name: 'other' }).replace('piece: other', `piece: ${RECORD}`);
  const dir = filteredRecordRepo({ [other]: text }, RECORD);
  const kept = `${other}: a piece brief is named for its piece; "other" is not "${RECORD}"`;
  for (const [file, args] of COMMANDS) {
    const r = core(file, dir, args);
    assert.equal(r.status, 1, `${file}: ${r.stdout}${r.stderr}`);
    const lines = r.stdout.split('\n');
    assert.ok(lines.includes(kept), `${file}: the second brief's line is kept: ${r.stdout}`);
    assert.equal(lines.filter((l) => l === FILTERED_LINE).length, 1, `${file}: one filtered line`);
    assert.deepEqual(lines.filter((l) => l.startsWith(`${RECORD}:`) || l.startsWith(`${RECORD} `)), [FILTERED_LINE], file);
  }
});

// A refusal with nothing else printed: status and status --check give one stderr line and exit 2;
// check gives its stage lines on stdout and nothing on stderr; none of them holds a path or a stack.
const REFUSED_SETTINGS = [
  ['core.eol=foo', () => {
    const dir = repo('core.autocrlf=input', {}, { plain: true });
    sh(dir, 'config', 'core.eol', 'foo');
    return { dir, env: {} };
  }],
];
for (const [name, make] of REFUSED_SETTINGS) {
  test(`${name}: status and status --check print one "status: refused: " line to stderr and exit 2; check gives its stage lines; none holds a path or a stack`, () => {
    const { dir, env } = make();
    const core = (file, d, args = []) => core2(file, d, args, env);
    for (const args of [[], ['--check']]) {
      const r = core('status.mjs', dir, args);
      assert.equal(r.status, 2, `status ${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.equal(r.stdout, '', `status ${args.join(' ')}: stdout`);
      const lines = r.stderr.split('\n').filter((l) => l !== '');
      assert.equal(lines.length, 1, `status ${args.join(' ')}: ${r.stderr}`);
      assert.match(lines[0], /^status: refused: /);
      assert.doesNotMatch(r.stdout + r.stderr, LEAK);
    }
    const c = core('check.mjs', dir);
    assert.equal(c.status, 1, `${c.stdout}${c.stderr}`);
    assert.equal(c.stderr, '');
    assert.match(c.stdout, /^check: the record checks could not be done: refused: /m);
    assert.match(c.stdout, /^check: reading the working tree could not be done: refused: /m);
    assert.doesNotMatch(c.stdout + c.stderr, LEAK);
  });
}

// The compatibility format set only in the HOME config is not read: status, status --check and check
// give the same status, stdout and stderr as with no such setting.
test('extensions.compatObjectFormat set only in the HOME config has no effect: status, status --check and check give what they give without it', () => {
  const home = mkTmp('home-');
  fs.writeFileSync(path.join(home, '.gitconfig'), '[extensions]\n\tcompatObjectFormat = sha1\n');
  for (const [file, args] of [['status.mjs', []], ['status.mjs', ['--check']], ['check.mjs', []]]) {
    // a repository of its own for each run: a status write changes the checkout
    const without = core2(file, repo('core.autocrlf=input', {}, { plain: true }), args, {});
    const set = core2(file, repo('core.autocrlf=input', {}, { plain: true }), args, { HOME: home });
    assert.deepEqual(set, without, `${file} ${args.join(' ')}`);
    assert.doesNotMatch(set.stdout + set.stderr, /compatObjectFormat|^status: refused: /m);
  }
});

// The other entry points: an error that is not a refusal (here, git's working folder cannot be
// made because TMPDIR names a folder that is not there) is one fixed line with no path in it.
function core2(file, dir, args, env) {
  const r = spawnSync(process.execPath, [path.join(CORE_SCRIPTS, file), ...args], { cwd: dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), ...ownHome(), ...env } });
  assert.equal(r.error, undefined, String(r.error));
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
test('a working folder that cannot be made: status and status --check print one "status: error: " line with no path and no stack, exit 2; check gives stage lines with no path', () => {
  const dir = repo('core.autocrlf=input', {}, { plain: true });
  const gone = path.join(mkTmp('gone-'), 'not-there');
  for (const args of [[], ['--check']]) {
    const r = core2('status.mjs', dir, args, { TMPDIR: gone });
    assert.equal(r.status, 2, `status ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    const lines = r.stderr.split('\n').filter((l) => l !== '');
    assert.equal(lines.length, 1, r.stderr);
    assert.match(lines[0], /^status: error: /);
    assert.equal(r.stderr.includes(gone), false, 'the folder is not named');
    assert.doesNotMatch(r.stdout + r.stderr, LEAK);
  }
  const c = core2('check.mjs', dir, [], { TMPDIR: gone });
  assert.equal(c.status, 1, `${c.stdout}${c.stderr}`);
  assert.equal(c.stderr, '');
  assert.equal((c.stdout + c.stderr).includes(gone), false, 'the folder is not named');
  assert.doesNotMatch(c.stdout + c.stderr, LEAK);
});
