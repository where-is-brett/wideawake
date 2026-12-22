// The comparison after a check reads attributes at the final tree: a repository per setting, run for
// every form that runs a check (prd, piece, outside, upgrade; `land design` runs no check, so it is
// only in the rows about records and about branches). Filtered paths are compared by a byte snapshot,
// and no filter driver runs between the start of the check and the decision. Kit repositories, made-up data.
//
// Each repository's check is one fixed script: it runs `.git/test-do` when that file exists. So a row
// says what its check does by writing that file, and a control repository (no such file) has the same
// scripts/check and so lands the same tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import {
  mkTmp, sh, write, land, head, lockDir, succeeds, makeRepo, designRepo, pieceRepo, prdBranchRepo, branch,
  landYaml, turn, brief, BRIEF, PRINCIPAL_ANSWER, principalTurn,
} from './land-kit.mjs';
import { spawnSync } from 'node:child_process';
import { tmpHome, versionCopy, wideawakeRepo, kitGit, projectRepo, initAnswers } from './install-kit.mjs';

// ---- the fixed check, and what a row has it do ----

// The check first writes a marker line into the driver log (when the repository names one), so a row
// can tell what the landing's git commands did before the check from what ran after it started.
const MARKER = 'CHECK-START';
const CHECK = `l=$(git config wideawake-kit.driverlog)\nif [ -n "$l" ]; then echo ${MARKER} >> "$l"; fi\nif [ -f .git/test-do ]; then sh .git/test-do; fi`;
// A home of its own for every landing, so no real global or XDG attributes file is read.
const ownHome = () => ({ HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });
const doing = (dir, text) => fs.writeFileSync(path.join(dir, '.git', 'test-do'), `${text}\ntrue\n`);

const CHECK_CHANGED = /^land: refused: the check scripts\/check changed the checkout$/;
const FILTERED_CHANGED = /^land: refused: the check scripts\/check changed a filtered file$/;
const filteredLine = (p) => `${p} has a filter attribute, and the landing does not write or read filtered files`;

// ---- repositories ----

const OUTSIDE_MESSAGE = 'Add the proof of concept\n\nReviewed-by: Test Lead';
const UPGRADE_MESSAGE = 'Move to a new version\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)\n';
const yamlOn = (version, hash) => landYaml()
  .replace(/^wideawake: .*$/m, `wideawake: ${version}   # pinned here`)
  .replace(/^core_hash: .*$/m, `core_hash: ${hash}  # of that version`);

// o.main: files on main from the start. o.branch: files the form's branch adds (not for upgrade, which
// has no branch). o.outsideEntries: extra `outside:` entries of main's project file.
// Returns { dir, args, env, skip }; skip is the paths a realign leaves alone.
function build(form, o) {
  switch (form) {
    case 'prd':
      return { dir: prdBranchRepo(o.branch, { check: CHECK, extra: o.main }), args: ['prd', 'tea-stand'], env: ownHome(), skip: [] };
    case 'design':
      return { dir: designRepo({ repo: { check: CHECK, extra: o.main }, files: o.branch }), args: ['design', 'order-form'], env: ownHome(), skip: [] };
    case 'piece':
      return { dir: pieceRepo({ extra: o.main, repo: { check: CHECK }, files: o.branch }), args: ['piece', 'order-form'], env: ownHome(), skip: [] };
    case 'outside': {
      const yaml = { extra: `outside:\n  - poc/\n${(o.outsideEntries ?? []).map((e) => `  - ${e}\n`).join('')}` };
      const page = placeRuleBlock('intro\n', readProject(landYaml(yaml)).value).value;
      const dir = makeRepo({ yaml, check: CHECK, extra: { 'CLAUDE.md': page, ...o.main } });
      branch(dir, 'outside/tweak', [{ files: { 'poc/a.js': 'a\n', ...o.branch }, msg: 'outside work' }]);
      return { dir, args: ['outside', 'tweak', '-m', OUTSIDE_MESSAGE], env: ownHome(), skip: [] };
    }
    case 'upgrade': {
      const home = tmpHome();
      const tmp = mkTmp('tmp-');
      const copy = versionCopy(home, '0.1.1');
      const upstream = wideawakeRepo([{ version: '0.1.1', hash: copy.hash }]);
      const yaml = yamlOn('0.1.0', `sha256:${'a'.repeat(64)}`);
      const page = placeRuleBlock('# Rules\n\nPlain text of the project.\n', readProject(yaml).value).value;
      const dir = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] })], check: CHECK, extra: { 'wideawake.yaml': yaml, 'CLAUDE.md': page, ...o.main } });
      write(dir, { [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] })], state: 'closed' }) });
      const file = path.join(mkTmp('msg-'), 'message.txt');
      fs.writeFileSync(file, UPGRADE_MESSAGE);
      return { dir, args: ['upgrade', '0.1.1', '--from', upstream, '-F', file], env: { HOME: home, TMPDIR: tmp }, skip: [BRIEF] };
    }
    default:
      throw new Error(form);
  }
}

const FORMS = ['prd', 'design', 'piece', 'outside', 'upgrade'];
// `land design` runs no check (landDesign never calls runProjectCheck), so the rows about what a
// check does cannot be set up for it; it stays in the rows about records and about branches.
const CHECKED = FORMS.filter((f) => f !== 'design');
// The rows about a branch that changes the attributes: `land prd` refuses any path but the stream's
// PRD, and `land upgrade` has no branch, so neither can carry a .gitattributes.
const WITH_BRANCH = FORMS.filter((f) => f !== 'upgrade' && f !== 'prd');

// Files committed on main after the build, by path, so an attribute is not in force for the first commit.
function lateCommit(dir, files) {
  write(dir, files);
  sh(dir, 'add', '--', ...Object.keys(files));
  sh(dir, 'commit', '-q', '-m', 'attributes');
}
// The files git would write now, as a checkout writes them (smudge, eol, encoding, ident).
function remake(dir, paths) {
  for (const p of paths) fs.rmSync(path.join(dir, p), { force: true });
  if (paths.length > 0) sh(dir, 'checkout', '--', ...paths);
  age(dir, paths);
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
const tracked = (dir) => sh(dir, 'ls-files', '-z').split('\0').filter(Boolean);

// The fake filter driver, in the repository's own config. Smudge puts `S:` first; clean takes it off
// when it is there. Each run appends one line to a log in the test's own folder.
// `kind` is the driver's name ('fake', or a dotted one), or 'process': a driver with only a
// `process` command (a stub that logs and exits 1) that is required.
// The commands are one script the test writes under its own temporary folder, outside every work
// tree; each filter value is the script's path and one word, so the landing's filter-command rule
// can judge it. The script chooses by its first argument.
function driver(dir, kind = 'fake') {
  const log = path.join(mkTmp('driverlog-'), 'log');
  fs.writeFileSync(log, '');
  sh(dir, 'config', 'wideawake-kit.driverlog', log);
  const script = path.join(mkTmp('driverbin-'), 'driver.sh');
  fs.writeFileSync(
    script,
    [
      '#!/bin/sh',
      'if [ "$1" = process ]; then',
      `  echo process >> "${log}"; exit 1`,
      'elif [ "$1" = clean ]; then',
      `  echo clean >> "${log}"; ps -o command= -p $(ps -o ppid= -p $PPID) >> "${log}"; x=$(cat; printf .); x=\${x%.}; case "$x" in S:*) printf "%s" "\${x#S:}";; *) printf "%s" "$x";; esac`,
      'elif [ "$1" = smudge ]; then',
      `  echo smudge >> "${log}"; printf "S:"; cat`,
      'fi',
      '',
    ].join('\n'),
  );
  fs.chmodSync(script, 0o755);
  if (kind === 'process') {
    sh(dir, 'config', 'filter.fake.process', `${script} process`);
    sh(dir, 'config', 'filter.fake.required', 'true');
    return log;
  }
  sh(dir, 'config', `filter.${kind}.clean`, `${script} clean`);
  sh(dir, 'config', `filter.${kind}.smudge`, `${script} smudge`);
  return log;
}
const logLen = (log) => fs.readFileSync(log, 'utf8').length;

// o.late: files committed on main after the build. o.cfg: repository config. o.driver: a fake driver.
// o.realign: 'all' or a list of paths rewritten as a checkout writes them. o.age: paths made old.
function prepare(form, o = {}) {
  const b = build(form, o);
  if (o.late && Object.keys(o.late).length > 0) lateCommit(b.dir, o.late);
  for (const [k, v] of o.cfg ?? []) sh(b.dir, 'config', k, v);
  const log = o.driver ? driver(b.dir, o.driver === true ? 'fake' : o.driver) : null;
  if (o.realign === 'all') remake(b.dir, tracked(b.dir).filter((p) => !b.skip.includes(p)));
  else if (Array.isArray(o.realign)) remake(b.dir, o.realign);
  if (o.age) age(b.dir, o.age);
  return { ...b, log, checks: form !== 'design', does: (text) => doing(b.dir, text) };
}

// ---- landings ----

// A passing landing: no driver line after the check's marker (the lines git's own merge wrote through
// the repository's configured driver, before the check, are not counted).
function passes(f) {
  const before = f.log ? logLen(f.log) : 0;
  const text = f.log ? fs.readFileSync(f.log, 'utf8') : null;
  const r = succeeds(f.dir, f.args, f.env);
  // a form that runs no check has no marker to count from: nothing at all may reach the driver
  if (f.log && !f.checks) assert.equal(fs.readFileSync(f.log, 'utf8'), text, 'a filter driver ran in a landing that runs no check');
  if (f.log) {
    const lines = fs.readFileSync(f.log, 'utf8').split('\n').filter(Boolean).slice(before === 0 ? 0 : fs.readFileSync(f.log, 'utf8').slice(0, before).split('\n').filter(Boolean).length);
    const at = lines.lastIndexOf(MARKER);
    if (f.checks) assert.ok(at >= 0, `the check wrote no marker: ${lines.join(',')}`);
    assert.deepEqual(at < 0 ? [] : lines.slice(at + 1), [], 'a filter driver ran after the check started');
  }
  return r;
}
// A refusal after a check ran: one line (the `left untracked` lines an undo adds are set aside), HEAD
// and the index as they were, no lock and no merge left. What the check itself did to the working
// tree is not asserted: a form that writes in place does not undo a check's edits.
function refusesLine(f, pattern) {
  const h = head(f.dir);
  const staged = sh(f.dir, 'diff', '--cached');
  const r = land(f.dir, f.args, f.env);
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  const lines = (r.stdout + r.stderr).trim().split('\n').filter((l) => !l.startsWith('land: left untracked: '));
  assert.equal(lines.length, 1, lines.join(' | '));
  assert.match(lines[0], pattern);
  assert.equal(head(f.dir), h, 'HEAD moved');
  assert.equal(sh(f.dir, 'diff', '--cached'), staged, 'index changed');
  assert.equal(sh(f.dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  assert.equal(fs.existsSync(lockDir(f.dir)), false, 'lock left behind');
  assert.equal(fs.existsSync(path.join(f.dir, '.git', 'MERGE_HEAD')), false, 'merge left behind');
}

// One exact refusal line, with nothing moved and the driver log untouched by the landing itself.
function refusesExact(f, line) {
  const h = head(f.dir);
  const before = f.log ? logLen(f.log) : 0;
  const r = land(f.dir, f.args, f.env);
  const after = f.log ? logLen(f.log) : 0;
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  const lines = (r.stdout + r.stderr).trim().split('\n');
  assert.equal(lines.length, 1, lines.join(' | '));
  assert.equal(lines[0], `land: refused: ${line}`);
  assert.equal(after, before, 'a filter driver ran during the landing');
  assert.equal(head(f.dir), h, 'HEAD moved');
  assert.equal(fs.existsSync(lockDir(f.dir)), false, 'lock left behind');
  assert.equal(fs.existsSync(path.join(f.dir, '.git', 'MERGE_HEAD')), false, 'merge left behind');
}

// Two repositories built alike, one whose check does something: the committed trees are equal, so
// what landed is what the rules read, byte for byte.
function sameTreeAsControl(form, spec, text) {
  const a = prepare(form, spec);
  a.does(text);
  passes(a);
  const b = prepare(form, spec);
  passes(b);
  assert.equal(sh(a.dir, 'rev-parse', 'HEAD^{tree}').trim(), sh(b.dir, 'rev-parse', 'HEAD^{tree}').trim());
  const listing = sh(a.dir, 'ls-tree', '-r', '-z', 'HEAD');
  assert.equal(listing, sh(b.dir, 'ls-tree', '-r', '-z', 'HEAD'));
  for (const entry of listing.split('\0').filter(Boolean)) {
    const p = entry.slice(entry.indexOf('\t') + 1);
    assert.equal(sh(a.dir, 'show', `HEAD:${p}`), sh(b.dir, 'show', `HEAD:${p}`), `${p} differs`);
  }
}

// ---- line endings ----

// crlf: the checkout writes CRLF, so the byte-level changes are CRLF to LF (normalised) and a changed letter.
const SETTINGS = {
  'eol=crlf': {
    spec: { late: { '.gitattributes': '* text=auto eol=crlf\nscripts/check eol=lf\n.gitattributes eol=lf\n' }, realign: 'all' },
    crlf: true,
  },
  'core.autocrlf=true': {
    spec: { late: { '.gitattributes': 'scripts/check eol=lf\n.gitattributes eol=lf\n' }, cfg: [['core.autocrlf', 'true']], realign: 'all' },
    crlf: true,
  },
  'core.autocrlf=input': {
    spec: { cfg: [['core.autocrlf', 'input']] },
    crlf: false,
  },
};

for (const [name, { spec, crlf }] of Object.entries(SETTINGS)) {
  const oneByte = crlf ? "printf 'b\\r\\n' > src/a.txt" : "printf 'b\\n' > src/a.txt";
  // a change git normalises: CRLF to LF where the checkout wrote CRLF, LF to CRLF where it wrote LF
  const normalised = crlf ? "printf 'a\\n' > src/a.txt" : "printf 'a\\r\\n' > src/a.txt";
  const onDisk = crlf ? 'a\r\n' : 'a\n';
  for (const form of CHECKED) {
    test(`${name} (${form}): a landing passes`, () => {
      const f = prepare(form, spec);
      assert.equal(fs.readFileSync(path.join(f.dir, 'src', 'a.txt'), 'utf8'), onDisk, 'the checkout is written as git would write it');
      passes(f);
    });

    test(`${name} (${form}): a check that changes one byte of a text file is refused`, () => {
      const f = prepare(form, spec);
      f.does(oneByte);
      refusesLine(f, CHECK_CHANGED);
    });

    test(`${name} (${form}): line endings git normalises are not seen (known limit)`, () => {
      const f = prepare(form, spec);
      assert.equal(fs.readFileSync(path.join(f.dir, 'src', 'a.txt'), 'utf8'), onDisk);
      f.does(normalised);
      passes(f);
    });

    test(`${name} (${form}): after that, the committed tree is the tree the rules read, every blob byte for byte`, () => {
      sameTreeAsControl(form, spec, normalised);
    });
  }
}

// ---- ident ----

const IDENT = { late: { '.gitattributes': 'src/id.txt ident\n' }, main: { 'src/id.txt': 'k $Id$\n' }, realign: ['src/id.txt'] };
for (const form of CHECKED) {
  test(`ident (${form}): a landing passes`, () => {
    const f = prepare(form, IDENT);
    assert.match(fs.readFileSync(path.join(f.dir, 'src', 'id.txt'), 'utf8'), /^k \$Id: [0-9a-f]+ \$\n$/, 'the checkout expanded the keyword');
    passes(f);
  });
  test(`ident (${form}): an edit inside an expanded keyword is not seen (known limit)`, () => {
    const f = prepare(form, IDENT);
    f.does("printf 'k $Id: 123 $\\n' > src/id.txt");
    passes(f);
  });
}

// ---- working-tree-encoding ----

// The file is UTF-16 on disk (a mark, then little-endian text) and UTF-8 in the repository.
const UTF16 = { late: { '.gitattributes': 'src/u.txt working-tree-encoding=UTF-16\n', 'src/u.txt': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hello\n', 'utf16le')]) } };
for (const form of CHECKED) {
  test(`working-tree-encoding=UTF-16 (${form}): a landing passes`, () => {
    const f = prepare(form, UTF16);
    assert.equal(sh(f.dir, 'show', 'HEAD:src/u.txt'), 'hello\n', 'the blob is UTF-8');
    passes(f);
  });
  test(`working-tree-encoding=UTF-16 (${form}): a check that changes one byte is refused`, () => {
    const f = prepare(form, UTF16);
    f.does("printf 'Z' | dd of=src/u.txt bs=1 seek=3 conv=notrunc 2>/dev/null");
    refusesLine(f, CHECK_CHANGED);
  });
}

// ---- filters ----

const FILTER = { late: { '.gitattributes': '*.bin filter=fake\n' }, main: { 'big.bin': 'big' }, driver: true, realign: ['big.bin'] };
const bigOnDisk = (f) => fs.readFileSync(path.join(f.dir, 'big.bin'), 'utf8');

for (const form of CHECKED) {
  test(`filter=fake (${form}): a landing passes, and the driver log has no line from the landing`, () => {
    const f = prepare(form, FILTER);
    assert.equal(bigOnDisk(f), 'S:big', 'the checkout was smudged');
    passes(f);
  });
  test(`filter=fake (${form}): a check that changes big.bin is refused as a changed filtered file`, () => {
    const f = prepare(form, FILTER);
    f.does("printf 'S:other' > big.bin");
    refusesLine(f, FILTERED_CHANGED);
  });
  test(`filter=fake (${form}): a check that deletes big.bin is refused as a changed filtered file`, () => {
    const f = prepare(form, FILTER);
    f.does('rm big.bin');
    refusesLine(f, FILTERED_CHANGED);
  });
  test(`filter=fake (${form}): a check that adds a new file matching the filtered pattern is refused as a changed filtered file`, () => {
    const f = prepare(form, FILTER);
    f.does("printf 'S:new' > new.bin");
    refusesLine(f, FILTERED_CHANGED);
  });
  test(`filter=fake (${form}): a check that replaces big.bin with a link is refused as a changed filtered file`, () => {
    const f = prepare(form, FILTER);
    // the link text is the file's bytes, so only the type and mode differ
    f.does("rm big.bin\nln -s 'S:big' big.bin");
    refusesLine(f, FILTERED_CHANGED);
  });
  test(`filter=fake (${form}): a check that replaces big.bin with a folder is refused as a changed filtered file`, () => {
    const f = prepare(form, FILTER);
    f.does('rm big.bin\nmkdir big.bin');
    refusesLine(f, FILTERED_CHANGED);
  });
  test(`filter=fake (${form}): a check that deletes big.bin and recreates it with the same bytes passes`, () => {
    const f = prepare(form, FILTER);
    f.does("rm big.bin\nprintf 'S:big' > big.bin");
    passes(f);
  });
}

// A driver with only a `process` command, and one whose name holds a dot: the landing runs neither.
// (No realign or age for the process one: its command exits 1 and is required, so any git command
// that reached it would fail.)
const FILTER_PROCESS = { late: { '.gitattributes': '*.bin filter=fake\n' }, main: { 'big.bin': 'big' }, driver: 'process' };
const FILTER_DOTTED = { late: { '.gitattributes': '*.bin filter=fa.ke\n' }, main: { 'big.bin': 'big' }, driver: 'fa.ke', realign: ['big.bin'] };
test('filter=fake with a process-only required driver (piece): a check that deletes big.bin and recreates it with the same bytes passes, no driver line after the marker', () => {
  // the file is aged and the index refreshed first, with no driver yet, so git has no reason to read it
  const f = prepare('piece', { ...FILTER_PROCESS, driver: undefined, age: ['big.bin'] });
  f.log = driver(f.dir, 'process');
  assert.equal(bigOnDisk(f), 'big');
  f.does("rm big.bin\nprintf 'big' > big.bin");
  passes(f);
});
test('filter=fa.ke, a dotted driver name (piece): a check that deletes big.bin and recreates it with the same bytes passes, no driver line after the marker', () => {
  const f = prepare('piece', FILTER_DOTTED);
  assert.equal(bigOnDisk(f), 'S:big', 'the checkout was smudged');
  f.does("rm big.bin\nprintf 'S:big' > big.bin");
  passes(f);
});

// ---- the snapshot of a filtered file ----

// A filter attribute with no driver in the config is enough for the path to be a filtered one.
const FILTER_ATTR = { late: { '.gitattributes': '*.bin filter=fake\n' }, main: { 'big.bin': 'big' } };

test('the snapshot of a file is taken by stream: a check that changes one byte in the last, partial chunk of a (3 MiB + 7)-byte filtered file is refused (piece)', () => {
  const size = 3 * 1024 * 1024 + 7;
  const f = prepare('piece', { late: FILTER_ATTR.late, main: { 'big.bin': 'x'.repeat(size) } });
  // the chunks are 1 MiB: the last one holds the final 7 bytes, and the changed byte is in it
  f.does(`printf 'Z' | dd of=big.bin bs=1 seek=${3 * 1024 * 1024 + 3} conv=notrunc 2>/dev/null`);
  refusesLine(f, FILTERED_CHANGED);
});

test('a filtered file in a folder that cannot be searched is refused as a changed filtered file, even when the check does nothing (piece)', { skip: process.getuid?.() === 0 }, () => {
  const f = prepare('piece', { late: FILTER_ATTR.late, main: { 'assets/big.bin': 'big' } });
  const folder = path.join(f.dir, 'assets');
  fs.chmodSync(folder, 0o000);
  try {
    refusesLine(f, FILTERED_CHANGED);
  } finally {
    fs.chmodSync(folder, 0o755);
  }
});

test('a filtered file that cannot be read is refused as a changed filtered file, even when the check does nothing (piece)', { skip: process.getuid?.() === 0 }, () => {
  // git's own stat settings kept loose, so the landing's early git commands do not read the file
  const f = prepare('piece', { ...FILTER_ATTR, age: ['big.bin'], cfg: [['core.trustctime', 'false'], ['core.checkStat', 'minimal']] });
  const file = path.join(f.dir, 'big.bin');
  fs.chmodSync(file, 0o000);
  try {
    refusesLine(f, FILTERED_CHANGED);
  } finally {
    fs.chmodSync(file, 0o644);
  }
});

test('an ignored file the check writes is not watched (ignored files are never landed) (piece)', () => {
  const f = prepare('piece', FILTER_ATTR);
  f.does("mkdir -p sub\nprintf 'new.bin\\n' > sub/.gitignore\nprintf 'x' > sub/new.bin");
  passes(f);
});

// The repository's own ignore rules count as the landing's: each of these ignores new.bin, which the
// filtered pattern matches, and nothing else does.
test('a file ignored only by the repository\'s .git/info/exclude is not watched (piece)', () => {
  const f = prepare('piece', FILTER_ATTR);
  fs.mkdirSync(path.join(f.dir, '.git', 'info'), { recursive: true });
  fs.appendFileSync(path.join(f.dir, '.git', 'info', 'exclude'), 'new.bin\n');
  f.does("printf 'x' > new.bin");
  passes(f);
});

test('a file ignored only by the file core.excludesFile names in the repository config is not watched (piece)', () => {
  const ignore = path.join(mkTmp('ignore-'), 'ignore');
  fs.writeFileSync(ignore, 'new.bin\n');
  const f = prepare('piece', { ...FILTER_ATTR, cfg: [['core.excludesFile', ignore]] });
  f.does("printf 'x' > new.bin");
  passes(f);
});

test('a file ignored only by the default global ignore file under the landing\'s own XDG_CONFIG_HOME is not watched (piece)', () => {
  const f = prepare('piece', FILTER_ATTR);
  fs.mkdirSync(path.join(f.env.XDG_CONFIG_HOME, 'git'), { recursive: true });
  fs.writeFileSync(path.join(f.env.XDG_CONFIG_HOME, 'git', 'ignore'), 'new.bin\n');
  f.does("printf 'x' > new.bin");
  passes(f);
});

test('core.excludesFile naming a file that does not exist ignores nothing: the new filtered file is refused as a changed filtered file (piece)', () => {
  const missing = path.join(mkTmp('ignore-'), 'not-there');
  const f = prepare('piece', { ...FILTER_ATTR, cfg: [['core.excludesFile', missing]] });
  f.does("printf 'x' > new.bin");
  refusesLine(f, FILTERED_CHANGED);
});

test('core.excludesFile set replaces the default global ignore file: new.bin named only there is not ignored, so it is refused as a changed filtered file (piece)', () => {
  const other = path.join(mkTmp('ignore-'), 'ignore');
  fs.writeFileSync(other, 'something-else\n');
  const f = prepare('piece', { ...FILTER_ATTR, cfg: [['core.excludesFile', other]] });
  fs.mkdirSync(path.join(f.env.XDG_CONFIG_HOME, 'git'), { recursive: true });
  fs.writeFileSync(path.join(f.env.XDG_CONFIG_HOME, 'git', 'ignore'), 'new.bin\n');
  f.does("printf 'x' > new.bin");
  refusesLine(f, FILTERED_CHANGED);
});

test('.git/info/exclude outranks core.excludesFile: `!new.bin` there un-ignores what the file ignores, so it is refused as a changed filtered file (piece)', () => {
  const ignore = path.join(mkTmp('ignore-'), 'ignore');
  fs.writeFileSync(ignore, '*.bin\n');
  const f = prepare('piece', { ...FILTER_ATTR, cfg: [['core.excludesFile', ignore]] });
  fs.mkdirSync(path.join(f.dir, '.git', 'info'), { recursive: true });
  fs.appendFileSync(path.join(f.dir, '.git', 'info', 'exclude'), '!new.bin\n');
  f.does("printf 'x' > new.bin");
  refusesLine(f, FILTERED_CHANGED);
});

test('.gitignore outranks .git/info/exclude: `!new.bin` committed there un-ignores what info/exclude ignores, so it is refused as a changed filtered file (piece)', () => {
  const f = prepare('piece', { late: { '.gitattributes': '*.bin filter=fake\n', '.gitignore': '!new.bin\n' }, main: { 'big.bin': 'big' } });
  fs.mkdirSync(path.join(f.dir, '.git', 'info'), { recursive: true });
  fs.appendFileSync(path.join(f.dir, '.git', 'info', 'exclude'), '*.bin\n');
  f.does("printf 'x' > new.bin");
  refusesLine(f, FILTERED_CHANGED);
});

test('a tracked filtered file that also matches an ignore rule is still covered: a check that changes it is refused as a changed filtered file (piece)', () => {
  const f = prepare('piece', { late: { '.gitattributes': '*.bin filter=fake\n', '.gitignore': '*.bin\n' }, main: { 'big.bin': 'big' } });
  assert.match(sh(f.dir, 'ls-files', '--', 'big.bin'), /big\.bin/, 'big.bin is tracked');
  f.does("printf 'other' > big.bin");
  refusesLine(f, FILTERED_CHANGED);
});

test('a refused landing leaves a filtered file as a fresh checkout of main writes it (piece)', () => {
  const f = prepare('piece', FILTER);
  f.does("printf 'S:other' > big.bin");
  refusesLine(f, FILTERED_CHANGED);
  const left = bigOnDisk(f);
  assert.equal(left, 'S:big', 'the committed content, smudged');
  fs.rmSync(path.join(f.dir, 'big.bin'));
  sh(f.dir, 'checkout', '--', 'big.bin');
  assert.equal(left, bigOnDisk(f), 'the same as a fresh checkout writes');
});

// ---- main's own copy of the check ----

test('main\'s own copy of a changed check is extracted without the driver: the landing passes, and no driver line follows the first marker (piece)', () => {
  const dir = pieceRepo({
    extra: { 'scripts/a.bin': 'a' },
    repo: { check: CHECK, turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: ['scripts/check'] })] },
    files: { 'scripts/check': `#!/bin/sh\n${CHECK}\n# edited on the branch\n` },
  });
  lateCommit(dir, { '.gitattributes': 'scripts/*.bin filter=fake\n' });
  const log = driver(dir);
  remake(dir, ['scripts/a.bin']);
  const r = succeeds(dir, ['piece', 'order-form', '-m', 'Land order form\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)'], ownHome());
  assert.equal(r.status, 0);
  const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.filter((l) => l === MARKER).length, 2, `both checks ran: ${lines.join(',')}`);
  const first = lines.indexOf(MARKER);
  assert.deepEqual(lines.slice(first).filter((l) => l !== MARKER), [], 'a filter driver ran after the first check started');
});

test('a folder above a filtered file replaced by a link to a copy with the same bytes is refused as a changed filtered file (piece)', () => {
  const f = prepare('piece', { late: FILTER_ATTR.late, main: { 'assets/big.bin': 'big' } });
  // the copy lives inside .git, so it is no file of the working tree
  f.does('cp -R assets .git/assets-copy\nrm -rf assets\nln -s .git/assets-copy assets');
  refusesLine(f, FILTERED_CHANGED);
});

// ---- land install writes records ----

test('land install in a repository whose main filters the status record path is refused with the exact line, and the driver log is unchanged', () => {
  const record = 'docs/product/status.json';
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({ files: { 'src/a.txt': 'a\n', '.gitattributes': `${record} filter=fake\n` } });
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  const log = driver(repo);
  kitGit(repo, 'checkout', '-q', 'main');
  const yaml = kitGit(repo, 'show', 'piece/wideawake-install:wideawake.yaml');
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const main = kitGit(repo, 'rev-parse', 'refs/heads/main');
  const logBefore = fs.readFileSync(log, 'utf8');
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim(), `land: refused: ${filteredLine(record)}`);
  assert.equal(fs.readFileSync(log, 'utf8'), logBefore, 'a filter driver ran during the landing');
  assert.equal(kitGit(repo, 'rev-parse', 'refs/heads/main'), main, 'main moved');
});

// ---- a branch that changes the attributes ----

for (const form of WITH_BRANCH) {
  const entries = form === 'outside' ? ['.gitattributes'] : undefined;
  // `* text eol=crlf` changes eol at every protected path, so it is a protected change
  if (form === 'design') {
    test(`a branch that adds \`* text eol=crlf\` to .gitattributes passes (${form})`, () => {
      const f = prepare(form, { branch: { '.gitattributes': '* text eol=crlf\n' }, outsideEntries: entries });
      passes(f);
    });
  } else if (form === 'piece') {
    test(`a branch that adds \`* text eol=crlf\` to .gitattributes is refused without words and lands with them (${form})`, () => {
      const PROTECTED_LINE = /^land: refused: \S+( and \d+ more)? is protected and the commit message carries no Principal-words trailer that covers it$/;
      const make = () => {
        const dir = pieceRepo({ turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: ['scripts/check', 'wideawake.yaml'] })], repo: { check: CHECK }, files: { '.gitattributes': '* text eol=crlf\n' } });
        return { dir, args: ['piece', 'order-form'], env: ownHome() };
      };
      refusesLine(make(), PROTECTED_LINE);
      const g = make();
      succeeds(g.dir, [...g.args, '-m', 'Land order form\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)'], g.env);
    });
  } else {
    test(`a branch that adds \`* text eol=crlf\` to .gitattributes is refused as protected (${form}: the form takes no words)`, () => {
      const f = prepare(form, { branch: { '.gitattributes': '* text eol=crlf\n' }, outsideEntries: entries });
      refusesLine(f, /^land: refused: \S+( and \d+ more)? is protected and the commit message carries no Principal-words trailer that covers it$/);
    });
  }
  test(`a branch that adds filter=fake to an existing file passes, with no driver line (${form})`, () => {
    const f = prepare(form, { branch: { '.gitattributes': 'big.bin filter=fake\n' }, main: { 'big.bin': 'big' }, driver: true, outsideEntries: entries });
    passes(f);
  });
}

// A driver the attributes name but the repository's config does not: nothing runs, in the whole
// landing. The fake driver's log exists, and gets no line at all.
test('a branch whose .gitattributes names a driver with no config entry lands, and the driver log gets no line (piece)', () => {
  const f = prepare('piece', { branch: { '.gitattributes': 'x.bin filter=absent\n', 'x.bin': 'x' }, driver: true });
  const lines = () => fs.readFileSync(f.log, 'utf8').split('\n').filter(Boolean);
  const before = lines();
  succeeds(f.dir, f.args, f.env);
  const after = lines();
  assert.equal(after.includes(MARKER), true, 'the check ran and wrote its marker');
  assert.deepEqual(after.filter((l) => l !== MARKER), before, 'a driver line was written during the landing');
});

// ---- a filtered path the landing would write or read ----

test('a pages landing of a page whose path is filtered is refused with the exact line, and no driver runs', () => {
  const dir = makeRepo({ check: CHECK });
  lateCommit(dir, { '.gitattributes': 'docs/product/lead.md filter=fake\n', 'docs/product/lead.md': '# Lead\n' });
  const log = driver(dir);
  const page = 'docs/product/lead.md';
  fs.appendFileSync(path.join(dir, page), '\nOne more line.\n');
  const t = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(path.join(dir, page), t, t);
  sh(dir, 'add', '--', page);
  const before = fs.readFileSync(path.join(dir, page), 'utf8');
  refusesExact({ dir, args: ['pages', '-m', 'Edit the top page'], env: ownHome(), log }, filteredLine(page));
  assert.equal(fs.readFileSync(path.join(dir, page), 'utf8'), before, 'the lead\'s edit is untouched');
});

for (const form of FORMS) {
  test(`a record the lander writes, in a repository that filters it, is refused with the exact line, and no driver runs (${form})`, () => {
    const record = 'docs/product/status.json';
    const f = prepare(form, { late: { '.gitattributes': `${record} filter=fake\n` }, driver: true, age: [record] });
    refusesExact(f, filteredLine(record));
  });
}

// ---- a record is written raw, and the commit is what the rules read ----

for (const form of FORMS) {
  test(`eol=crlf (${form}): a landing that writes a record commits the tree the rules read, and the record is LF on disk`, () => {
    const crlf = prepare(form, SETTINGS['eol=crlf'].spec);
    passes(crlf);
    const control = prepare(form, {});
    passes(control);
    // the same tree, but for the attributes file the crlf repository carries
    // `land design` stamps the branch tip's short id into the PRD, and that id differs between two
    // repositories built at different moments, so for design those two files are left out of the compare.
    const leftOut = form === 'design' ? ['docs/product/status.json', 'docs/product/streams/tea-stand.md'] : [];
    const without = (dir) => sh(dir, 'ls-tree', '-r', '-z', 'HEAD').split('\0')
      .filter((e) => e !== '' && !e.endsWith('\t.gitattributes') && !leftOut.some((p) => e.endsWith(`\t${p}`)));
    assert.deepEqual(without(crlf.dir), without(control.dir));
    for (const p of ['docs/product/status.json', 'docs/product/status.md'].filter((q) => !leftOut.includes(q))) {
      assert.equal(sh(crlf.dir, 'show', `HEAD:${p}`), sh(control.dir, 'show', `HEAD:${p}`), `${p} is the same blob`);
      assert.doesNotMatch(fs.readFileSync(path.join(crlf.dir, p), 'utf8'), /\r/, `${p} is LF on disk`);
    }
  });
}
