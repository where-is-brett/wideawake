// The rows of attrs-land.test.mjs about ident, working-tree-encoding and filters. A file of its own, so
// that the long rows run side by side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkTmp, sh, succeeds, pieceRepo, turn, PRINCIPAL_ANSWER } from './land-kit.mjs';
import {
  MARKER, CHECK, ownHome, CHECK_CHANGED, CHECKED, lateCommit, remake, driver, prepare, passes, refusesLine,
} from './attrs-land-kit.mjs';

const FILTERED_CHANGED = /^land: refused: the check scripts\/check changed a filtered file$/;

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
