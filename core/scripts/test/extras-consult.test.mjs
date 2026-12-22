// The consult extra: the status comparison of a rules copy with its source in a
// folder beside the main checkout. The pure rows use made-up files under $TMPDIR; the status and landing
// rows run the real commands through the land kit. Made-up names only. This file is in core/scripts/test/
// because scripts/check runs only that folder and shadow/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { rulesBody, rulesPaths, compareRules, register } from '../../extras/consult/index.mjs';
import { readProject } from '../lib/project.mjs';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { mkTmp, makeRepo, pieceRepo, landYaml, succeeds, refuses, message, write, commit, turn, PRINCIPAL_ANSWER } from './land-kit.mjs';

const CORE_SCRIPTS = fileURLToPath(new URL('..', import.meta.url));

const NAME = 'head office';
const FOLDER = 'head-office';
const SOURCE = 'contracts/barred-words.txt';
const COPY = 'rules/barred-words.txt';
const SETTING = { name: NAME, folder: FOLDER, source: SOURCE, copy: COPY };

const block = (s) => `extras:\n  consult:\n    name: ${s.name}\n    folder: ${s.folder}\n    source: ${s.source}\n    copy: ${s.copy}\n`;
// The header a copy may carry as its first line: the source as the setting names it.
const headerOf = (setting) => `# source: ${setting.folder}/${setting.source}`;
const HEADER = headerOf(SETTING);
const hex7 = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 7);

const ownHome = () => ({ HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });
function core(file, dir, args = []) {
  const r = spawnSync(process.execPath, [path.join(CORE_SCRIPTS, file), ...args], { cwd: dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), ...ownHome() } });
  assert.equal(r.error, undefined, String(r.error));
  return r;
}

// A repository with consult on, and its source folder made beside it (a folder of its own per call, so
// two repositories under $TMPDIR never share one). Returns { dir, folder, sourceFile, copyFile, setting }.
function consultRepo({ copy, source, extra, name } = {}) {
  const folder = path.basename(mkTmp('head-office-'));
  const setting = { ...SETTING, folder, ...(name === undefined ? {} : { name }) };
  const dir = makeRepo({ yaml: { extra: extra ?? block(setting) }, extra: copy === undefined ? {} : { [COPY]: copy } });
  const sourceFile = path.join(path.dirname(dir), folder, SOURCE);
  if (source !== undefined) {
    fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
    fs.writeFileSync(sourceFile, source);
  }
  return { dir, folder, sourceFile, copyFile: path.join(dir, COPY), setting };
}

const statusLines = (dir) => {
  const r = core('status.mjs', dir);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return r.stdout.split('\n').filter((l) => l !== '');
};

// ---- the three lines, through compareRules ----

test('compareRules: a copy and a source with the same body match', () => {
  const dir = mkTmp('cmp-');
  write(dir, { a: 'one\ntwo\n', b: `${HEADER}\none  \ntwo\n\n` });
  assert.equal(compareRules(path.join(dir, 'a'), path.join(dir, 'b'), NAME, { header: HEADER }), `consult: copy matches ${NAME}`);
});

test('compareRules: a copy that differs gives both short hashes, copy first', () => {
  const dir = mkTmp('cmp-');
  write(dir, { a: 'one\ntwo\n', b: 'one\nthree\n' });
  const line = compareRules(path.join(dir, 'a'), path.join(dir, 'b'), NAME);
  assert.equal(line, `consult: copy differs from ${NAME} (${hex7('one\ntwo')}, ${hex7('one\nthree')})`);
  assert.match(line, /^consult: copy differs from head office \([0-9a-f]{7}, [0-9a-f]{7}\)$/);
});

test('compareRules: either file missing gives the not found line', () => {
  const dir = mkTmp('cmp-');
  write(dir, { a: 'one\n' });
  const none = `consult: ${NAME} file not found`;
  assert.equal(compareRules(path.join(dir, 'a'), path.join(dir, 'nope'), NAME), none);
  assert.equal(compareRules(path.join(dir, 'nope'), path.join(dir, 'a'), NAME), none);
  assert.equal(compareRules(path.join(dir, 'nope'), path.join(dir, 'nope2'), NAME), none);
});

test('compareRules: a file that cannot be read as a file counts as not found and does not throw', () => {
  const dir = mkTmp('cmp-');
  write(dir, { a: 'one\n', 'sub/x': 'y\n' });
  assert.equal(compareRules(path.join(dir, 'a'), path.join(dir, 'sub'), NAME), `consult: ${NAME} file not found`);
});

// ---- rulesBody, one row per rule ----

const H = '# source: contracts/x';

test('rulesBody: the expected header line is dropped, and with no header given nothing is', () => {
  assert.equal(rulesBody(`${H}\nfoo\nbar`, H), rulesBody('foo\nbar'));
  assert.equal(rulesBody('foo\n# source: a\nbar', H), 'foo\n# source: a\nbar');
  assert.equal(rulesBody(`${H}\nfoo`), `${H}\nfoo`);
});

test('rulesBody: only the first line is dropped, and only when it equals the expected header; a second one is kept', () => {
  assert.equal(rulesBody(`${H}\nfoo`, H), 'foo');
  assert.equal(rulesBody(`${H}\n${H}\nfoo`, H), `${H}\nfoo`);
  assert.notEqual(rulesBody(`foo\n${H}`, H), rulesBody('foo', H));
  assert.equal(rulesBody(`\n${H}\nfoo`, H), `${H}\nfoo`);
  assert.equal(rulesBody('# source: other\nfoo', H), '# source: other\nfoo');
  assert.equal(rulesBody('# source:contracts/x\nfoo', H), '# source:contracts/x\nfoo');
});

test('rulesBody: trailing spaces are dropped', () => {
  assert.equal(rulesBody('foo  \nbar \n'), rulesBody('foo\nbar\n'));
  assert.equal(rulesBody('foo   \nbar'), 'foo\nbar');
});

test('rulesBody: leading and trailing blank lines are dropped', () => {
  assert.equal(rulesBody('\n\nfoo\nbar\n\n\n'), rulesBody('foo\nbar'));
  assert.equal(rulesBody('\nfoo\n'), 'foo');
});

test('rulesBody: a "#" line that is not "# source:" is kept', () => {
  assert.notEqual(rulesBody('# a note\nfoo'), rulesBody('foo'));
  assert.equal(rulesBody('# a note\nfoo'), '# a note\nfoo');
  assert.notEqual(rulesBody('# sources: x\nfoo', '# source: x'), rulesBody('foo'));
  assert.notEqual(rulesBody('# source: x\nfoo'), rulesBody('foo'));
});

test('rulesBody: lines are joined with a newline, and a blank line inside stays', () => {
  assert.equal(rulesBody('a\nb'), 'a\nb');
  assert.equal(rulesBody('a\n\nb'), 'a\n\nb');
});

// ---- rulesPaths from a worktree ----

test('rulesPaths: from a worktree the source sits beside the main checkout and the copy in the worktree', () => {
  const got = rulesPaths('/a/main/repo/.git', '/a/main/repo/.claude/worktrees/w', SETTING);
  assert.deepEqual(got, { copy: '/a/main/repo/.claude/worktrees/w/rules/barred-words.txt', source: '/a/main/head-office/contracts/barred-words.txt' });
});

test('rulesPaths: from the main checkout itself the same source and the copy in it', () => {
  const got = rulesPaths('/a/main/repo/.git', '/a/main/repo', SETTING);
  assert.deepEqual(got, { copy: '/a/main/repo/rules/barred-words.txt', source: '/a/main/head-office/contracts/barred-words.txt' });
});

// ---- status in a real kit repository ----

test('status: a matching copy prints the match line right after wrote, and exits 0', () => {
  const { dir, setting } = consultRepo({ source: 'no-sugar\n' });
  fs.mkdirSync(path.join(dir, 'rules'), { recursive: true });
  fs.writeFileSync(path.join(dir, COPY), `${headerOf(setting)}\nno-sugar\n`);
  const lines = statusLines(dir);
  assert.match(lines[0], /^wrote .* and .*$/);
  assert.equal(lines[1], `consult: copy matches ${NAME}`);
  // the core's own `no roadmap yet` follows the extras' lines
  assert.deepEqual(lines.slice(2), ['no roadmap yet']);
});

test('status: a differing copy prints the differs line with both hashes, and exits 0', () => {
  const { dir } = consultRepo({ copy: 'no-sugar\n', source: 'no-sugar\nno-milk\n' });
  const lines = statusLines(dir);
  assert.match(lines[0], /^wrote /);
  assert.equal(lines[1], `consult: copy differs from ${NAME} (${hex7('no-sugar')}, ${hex7('no-sugar\nno-milk')})`);
});

test('status: a missing source, or a missing copy, prints the not found line and exits 0', () => {
  const noSource = consultRepo({ copy: 'no-sugar\n' });
  const a = statusLines(noSource.dir);
  assert.match(a[0], /^wrote /);
  assert.equal(a[1], `consult: ${NAME} file not found`);
  const noCopy = consultRepo({ source: 'no-sugar\n' });
  assert.equal(statusLines(noCopy.dir)[1], `consult: ${NAME} file not found`);
  const neither = consultRepo({});
  assert.equal(statusLines(neither.dir)[1], `consult: ${NAME} file not found`);
});

test('status: from a linked worktree the source is read beside the main checkout', () => {
  const { dir } = consultRepo({ copy: 'no-sugar\n', source: 'no-sugar\n' });
  const tree = path.join(mkTmp('wt-'), 'w');
  const r = spawnSync('git', ['worktree', 'add', '-q', '-b', 'side', tree], { cwd: dir, encoding: 'utf8', env: cleanEnvCarryingNothing() });
  assert.equal(r.status, 0, r.stderr);
  const lines = statusLines(tree);
  assert.equal(lines[1], `consult: copy matches ${NAME}`);
  // The copy read is the worktree's own, so a change made there shows as a difference
  fs.writeFileSync(path.join(tree, COPY), 'no-tea\n');
  assert.equal(statusLines(tree)[1], `consult: copy differs from ${NAME} (${hex7('no-tea')}, ${hex7('no-sugar')})`);
});

// ---- the source is never written ----

test('status: the source file keeps its bytes and its mtime', () => {
  const { dir, sourceFile } = consultRepo({ copy: 'no-sugar\n', source: 'no-sugar\nno-milk\n' });
  const old = new Date('2020-01-02T03:04:05Z');
  fs.utimesSync(sourceFile, old, old);
  const copyFile = path.join(dir, COPY);
  fs.utimesSync(copyFile, old, old);
  const top = path.dirname(path.dirname(sourceFile));
  const before = { bytes: fs.readFileSync(sourceFile), stat: fs.statSync(sourceFile), copy: fs.readFileSync(copyFile), copyStat: fs.statSync(copyFile) };
  statusLines(dir);
  const after = { bytes: fs.readFileSync(sourceFile), stat: fs.statSync(sourceFile), copy: fs.readFileSync(copyFile), copyStat: fs.statSync(copyFile) };
  assert.ok(before.bytes.equals(after.bytes));
  assert.equal(after.stat.mtimeMs, before.stat.mtimeMs);
  assert.equal(after.stat.mtimeMs, old.getTime());
  assert.deepEqual(fs.readdirSync(path.dirname(sourceFile)), ['barred-words.txt']);
  // the top of the source folder gains nothing, and the copy keeps its bytes and its mtime
  assert.deepEqual(fs.readdirSync(top), ['contracts']);
  assert.ok(before.copy.equals(after.copy));
  assert.equal(after.copyStat.mtimeMs, old.getTime());
});

// ---- load ----

const load = (extra) => readProject(landYaml({ extra }));
const FOLDER_LINE = 'wideawake.yaml: extras.consult.folder: must be one folder name beside the main checkout';

test('load: a good setting is no problem and the mapping is read', () => {
  const r = load(block(SETTING));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.extras.consult, SETTING);
});

test('load: a folder that is not one plain folder name gives the problem', () => {
  for (const v of ['../x', 'a/b', '.', '..', '.hidden', 'a\\b']) {
    const r = load(block({ ...SETTING, folder: v }));
    assert.deepEqual(r.problems, [FOLDER_LINE], v);
    assert.equal(r.value, null, v);
  }
});

test('load: a missing key gives the walker\'s "is required" line', () => {
  for (const key of ['name', 'folder', 'source', 'copy']) {
    const lines = block(SETTING).split('\n').filter((l) => !l.startsWith(`    ${key}:`)).join('\n');
    const r = load(lines);
    assert.deepEqual(r.problems, [`wideawake.yaml: extras.consult.${key}: is required`], key);
    assert.equal(r.value, null, key);
  }
});

test('load: an unknown key gives the walker\'s unknown key line', () => {
  const r = load(`${block(SETTING)}    colour: red\n`);
  assert.deepEqual(r.problems, ['wideawake.yaml: extras.consult.colour: unknown key']);
  assert.equal(r.value, null);
});

test('load: an empty name, and a source or copy that is not a path, are walker problems', () => {
  assert.deepEqual(load(block({ ...SETTING, name: '""' })).problems, ['wideawake.yaml: extras.consult.name: must not be empty']);
  // The exact lines
  assert.deepEqual(load(block({ ...SETTING, source: '../up.txt' })).problems, ['wideawake.yaml: extras.consult.source: "../up.txt" holds ".."']);
  assert.deepEqual(load(block({ ...SETTING, copy: '/abs.txt' })).problems, ['wideawake.yaml: extras.consult.copy: "/abs.txt" is not a relative path']);
});

test('load: consult absent is no problem and the value has no consult key', () => {
  for (const extra of ['', 'extras: {}\n', 'extras:\n  go_live: off\n']) {
    const r = load(extra);
    assert.deepEqual(r.problems, [], extra);
    assert.equal(Object.hasOwn(r.value.extras, 'consult'), false, extra);
  }
});

// ---- no landing is refused by consult ----

const LAND_WORDS = 'Land order form\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)';

test('landing: with consult on and the copy differing from the source, a piece lands and its message is the plain one', () => {
  const folder = path.basename(mkTmp('head-office-'));
  const on = pieceRepo({ extra: { [COPY]: 'no-sugar\n' }, repo: { yaml: { extra: block({ ...SETTING, folder }) } } });
  fs.mkdirSync(path.join(path.dirname(on), folder, 'contracts'), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(on), folder, SOURCE), 'no-sugar\nno-milk\n');
  const plain = pieceRepo({ extra: { [COPY]: 'no-sugar\n' } });
  succeeds(on, ['piece', 'order-form']);
  succeeds(plain, ['piece', 'order-form']);
  assert.equal(message(on), message(plain));
  assert.ok(!message(on).includes('consult'));
});

test('landing: with consult on and no source folder at all, a piece lands', () => {
  const dir = pieceRepo({ extra: { [COPY]: 'no-sugar\n' }, repo: { yaml: { extra: block({ ...SETTING, folder: `absent-${path.basename(mkTmp('x-'))}` }) } } });
  succeeds(dir, ['piece', 'order-form']);
});

// ---- off ----

test('status: with consult absent, no consult line, and the output is byte-identical to a project with no extras key', () => {
  const plain = makeRepo({ extra: { [COPY]: 'no-sugar\n' } });
  const base = core('status.mjs', plain);
  assert.equal(base.status, 0);
  for (const extra of ['extras: {}\n', 'extras:\n  go_live: off\n']) {
    const dir = makeRepo({ extra: { [COPY]: 'no-sugar\n' }, yaml: { extra } });
    const r = core('status.mjs', dir);
    assert.equal(r.status, 0);
    assert.ok(!r.stdout.includes('consult'), r.stdout);
    assert.equal(r.stdout, base.stdout, extra);
    assert.equal(r.stderr, base.stderr, extra);
  }
});

test('register: only loadRules, statusLines and the copy as a protected, file-by-file path are contributed', async () => {
  const { register } = await import('../../extras/consult/index.mjs');
  const part = register({}, SETTING);
  assert.deepEqual(Object.keys(part).sort(), ['fileByFilePatterns', 'loadRules', 'protectedPatterns', 'statusLines']);
  assert.equal(part.loadRules.length, 1);
  assert.equal(part.statusLines.length, 1);
  assert.deepEqual(part.protectedPatterns, [COPY]);
  assert.deepEqual(part.fileByFilePatterns, [COPY]);
});

// ---- a source inside the repository, bad names, what may be read, the compared text ----

const NOT_FOUND = `consult: ${NAME} file not found`;
const INSIDE = `consult: ${NAME} source is inside the repository`;
const BACKSLASH = String.fromCharCode(92);
const ch = (code) => String.fromCodePoint(code);
const outside = (text) => {
  const f = path.join(mkTmp('out-'), 'x.txt');
  fs.writeFileSync(f, text);
  return f;
};
const git = (dir, ...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: cleanEnvCarryingNothing() });

// I1: a repository whose consult folder is the main checkout's own folder, the source being the copy itself.
function ownFolderRepo(folderOf = (dir) => path.basename(dir)) {
  const dir = makeRepo({ extra: { [COPY]: 'no-sugar\n' } });
  const folder = folderOf(dir);
  commit(dir, { 'wideawake.yaml': landYaml({ extra: block({ ...SETTING, folder, source: COPY }) }) }, 'consult on');
  return { dir, folder };
}

test('I1 status: a source that is the copy itself, in the main checkout, is inside the repository', () => {
  const { dir } = ownFolderRepo();
  assert.equal(statusLines(dir)[1], INSIDE);
});

test('I1 status: the same from a linked worktree', () => {
  const { dir } = ownFolderRepo();
  const tree = path.join(mkTmp('wt-'), 'w');
  const r = git(dir, 'worktree', 'add', '-q', '-b', 'side', tree);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(statusLines(tree)[1], INSIDE);
});

test('I1 status: a sibling folder that is a link to the main checkout is inside the repository', () => {
  let link = null;
  try {
    const { dir } = ownFolderRepo((d) => {
      link = path.join(path.dirname(d), `office-link-${path.basename(d)}`);
      fs.symlinkSync(d, link);
      return path.basename(link);
    });
    assert.equal(statusLines(dir)[1], INSIDE);
  } finally {
    if (link !== null) fs.rmSync(link, { force: true });
  }
});

test('I1 status: a git folder not named .git (a separate git folder) gives the not found line', () => {
  const { dir } = consultRepo({ copy: 'no-sugar\n', source: 'no-sugar\n' });
  const gitDir = path.join(mkTmp('gd-'), 'store');
  const r = git(dir, 'init', '-q', '--separate-git-dir', gitDir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(statusLines(dir)[1], NOT_FOUND);
});

// I2 (a): a name or folder holding a control or format character gives one line without the value.
const lineFor = (key) => `wideawake.yaml: extras.consult.${key}: holds a control character`;
const BAD_CHARS = [['ESC', 0x1b], ['U+202E', 0x202e], ['U+0085', 0x85], ['U+200B', 0x200b]];

test('I2 load: a name or folder holding a control or format character gives the one line, through readProject', () => {
  const cases = [['a YAML newline escape', `"a${BACKSLASH}nb"`], ...BAD_CHARS.map(([label, code]) => [label, `"a${ch(code)}b"`])];
  for (const key of ['name', 'folder']) {
    for (const [label, fragment] of cases) {
      const r = load(block({ ...SETTING, [key]: fragment }));
      assert.deepEqual(r.problems, [lineFor(key)], `${key} ${label}`);
      assert.equal(r.value, null, `${key} ${label}`);
    }
  }
});

test('I2 load: the same through the extra\'s own rule, for every character the project file cannot carry as well', () => {
  for (const key of ['name', 'folder']) {
    for (const [label, code] of [...BAD_CHARS, ['U+2028', 0x2028], ['U+2029', 0x2029], ['newline', 0x0a]]) {
      const setting = { ...SETTING, [key]: `a${ch(code)}b` };
      const lines = register({}, SETTING).loadRules[0]({ extras: { consult: setting } });
      assert.deepEqual(lines, [lineFor(key)], `${key} ${label}`);
    }
  }
});

// I3: the copy is read only as a plain file inside the work tree.
test('I3 status: a copy that is a link to a matching file outside gives the not found line', () => {
  const { dir, copyFile } = consultRepo({ source: 'no-sugar\n' });
  fs.mkdirSync(path.dirname(copyFile), { recursive: true });
  fs.symlinkSync(outside('no-sugar\n'), copyFile);
  assert.equal(statusLines(dir)[1], NOT_FOUND);
});

test('I3 status: a folder on the copy\'s path that is a link gives the not found line', () => {
  const { dir } = consultRepo({ source: 'no-sugar\n' });
  const real = mkTmp('real-');
  write(real, { 'barred-words.txt': 'no-sugar\n' });
  fs.symlinkSync(real, path.join(dir, 'rules'));
  assert.equal(statusLines(dir)[1], NOT_FOUND);
});

test('I3 status: a copy over 1 MiB gives the not found line, and one of exactly 1 MiB is read', () => {
  const over = `${'x'.repeat(1024 * 1024)}\n`;
  const exact = `${'x'.repeat(1024 * 1024 - 1)}\n`;
  const a = consultRepo({ copy: over, source: over });
  assert.equal(statusLines(a.dir)[1], NOT_FOUND);
  const b = consultRepo({ copy: exact, source: exact });
  assert.equal(statusLines(b.dir)[1], `consult: copy matches ${NAME}`);
});

test('I3 status: a source over 1 MiB gives the not found line', () => {
  const over = `${'x'.repeat(1024 * 1024)}\n`;
  const { dir } = consultRepo({ copy: 'no-sugar\n', source: over });
  assert.equal(statusLines(dir)[1], NOT_FOUND);
});

test('I3 status: a copy that is a link to /dev/null with an empty source gives the not found line, not a match', () => {
  const { dir, copyFile } = consultRepo({ source: '' });
  fs.mkdirSync(path.dirname(copyFile), { recursive: true });
  fs.symlinkSync('/dev/null', copyFile);
  assert.equal(statusLines(dir)[1], NOT_FOUND);
});

test('I3 status: a source that is a link to a matching file inside its folder stays allowed', () => {
  const { dir, sourceFile } = consultRepo({ copy: 'no-sugar\n' });
  const real = path.join(path.dirname(sourceFile), 'real-words.txt');
  fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
  fs.writeFileSync(real, 'no-sugar\n');
  fs.symlinkSync(real, sourceFile);
  assert.equal(statusLines(dir)[1], `consult: copy matches ${NAME}`);
});

// WB-M3: a source that is a link out of its folder is not read.
test('WB-M3 status: a source that is a link to a file outside its folder gives the not found line and no hash of that file', () => {
  const same = consultRepo({ copy: 'no-sugar\n' });
  fs.mkdirSync(path.dirname(same.sourceFile), { recursive: true });
  fs.symlinkSync(outside('no-sugar\n'), same.sourceFile);
  assert.equal(statusLines(same.dir)[1], NOT_FOUND);
  const other = consultRepo({ copy: 'no-sugar\n' });
  fs.mkdirSync(path.dirname(other.sourceFile), { recursive: true });
  fs.symlinkSync(outside('no-tea\n'), other.sourceFile);
  const r = core('status.mjs', other.dir);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(r.stdout.split('\n').filter((l) => l !== '')[1], NOT_FOUND);
  assert.ok(!r.stdout.includes(hex7('no-tea')), r.stdout);
});

// I4: the name is the one in the setting.
test('I4 compareRules: all three lines carry the given name', () => {
  const dir = mkTmp('cmp-');
  write(dir, { a: 'one\ntwo\n', b: 'one\ntwo\n', c: 'one\nthree\n' });
  const f = (n) => path.join(dir, n);
  assert.equal(compareRules(f('a'), f('b'), 'tea board'), 'consult: copy matches tea board');
  assert.equal(compareRules(f('a'), f('c'), 'tea board'), `consult: copy differs from tea board (${hex7('one\ntwo')}, ${hex7('one\nthree')})`);
  assert.equal(compareRules(f('a'), f('nope'), 'tea board'), 'consult: tea board file not found');
});

test('I4 status: all three lines carry the name from the setting', () => {
  const name = 'tea board';
  assert.equal(statusLines(consultRepo({ name, copy: 'a\n', source: 'a\n' }).dir)[1], 'consult: copy matches tea board');
  assert.equal(statusLines(consultRepo({ name, copy: 'a\n', source: 'b\n' }).dir)[1], `consult: copy differs from tea board (${hex7('a')}, ${hex7('b')})`);
  assert.equal(statusLines(consultRepo({ name, copy: 'a\n' }).dir)[1], 'consult: tea board file not found');
});

// The rules of the text a file is compared by, one more each.
test('rulesBody: an indented "# source:" line is kept, a leading-space line is kept, a trailing tab is kept', () => {
  assert.equal(rulesBody('foo\n  # source: x\nbar'), 'foo\n  # source: x\nbar');
  assert.equal(rulesBody('foo\n  bar\nbaz'), 'foo\n  bar\nbaz');
  assert.equal(rulesBody('foo\t\nbar'), 'foo\t\nbar');
  assert.notEqual(rulesBody('foo\t\nbar'), rulesBody('foo\nbar'));
});

test('rulesBody and compareRules: a CRLF file differs from its LF twin, and a non-ASCII line compares by its UTF-8 bytes', () => {
  assert.notEqual(rulesBody('a\r\nb'), rulesBody('a\nb'));
  const dir = mkTmp('cmp-');
  const word = `caf${ch(0xe9)}`;
  write(dir, { a: 'a\r\nb\n', b: 'a\nb\n', c: `${word}\n`, d: `${word}\n`, e: 'cafe\n' });
  const f = (n) => path.join(dir, n);
  assert.equal(compareRules(f('a'), f('b'), NAME), `consult: copy differs from ${NAME} (${hex7('a\r\nb')}, ${hex7('a\nb')})`);
  assert.equal(compareRules(f('c'), f('d'), NAME), `consult: copy matches ${NAME}`);
  const bytes = crypto.createHash('sha256').update(Buffer.from([0x63, 0x61, 0x66, 0xc3, 0xa9])).digest('hex').slice(0, 7);
  assert.equal(compareRules(f('c'), f('e'), NAME), `consult: copy differs from ${NAME} (${bytes}, ${hex7('cafe')})`);
});

// ---- a source in a linked worktree, files that are not plain, the same file twice ----

// Status in a child process under a 20 s timeout: a hang is a failure, not a stall.
function statusTimed(dir) {
  const r = spawnSync(process.execPath, [path.join(CORE_SCRIPTS, 'status.mjs')], { cwd: dir, encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL', env: { ...cleanEnvCarryingNothing(), ...ownHome() } });
  assert.equal(r.error, undefined, `no timeout: ${String(r.error)}`);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return r.stdout.split('\n').filter((l) => l !== '');
}
const fifo = (file) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const r = spawnSync('mkfifo', [file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};

// B-I1: the root branch of the inside check: the source is in a linked worktree that is the work tree.
test('B-I1 status: from a linked worktree beside main, a source in that worktree is inside the repository', () => {
  // the source is a second file in the worktree, so only the root branch can tell, not the same-file check
  const dir = makeRepo({ extra: { [COPY]: 'no-sugar\n', 'rules/other-words.txt': 'no-sugar\n' } });
  const folder = `wt-${path.basename(dir)}`;
  commit(dir, { 'wideawake.yaml': landYaml({ extra: block({ ...SETTING, folder, source: 'rules/other-words.txt' }) }) }, 'consult on');
  const tree = path.join(path.dirname(dir), folder);
  const r = git(dir, 'worktree', 'add', '-q', '-b', 'beside', tree);
  assert.equal(r.status, 0, r.stderr);
  try {
    assert.equal(statusLines(tree)[1], INSIDE);
  } finally {
    fs.rmSync(tree, { recursive: true, force: true });
  }
});

// B-I2: no hang and no fake match from a file that is not a plain file.
test('B-I2 status: a FIFO as the source gives the not found line and no hang', () => {
  const { dir, sourceFile } = consultRepo({ copy: 'no-sugar\n' });
  fifo(sourceFile);
  assert.equal(statusTimed(dir)[1], NOT_FOUND);
});

test('B-I2 status: a FIFO as the copy gives the not found line and no hang', () => {
  const { dir, copyFile } = consultRepo({ source: 'no-sugar\n' });
  fifo(copyFile);
  assert.equal(statusTimed(dir)[1], NOT_FOUND);
});

test('B-I2 status: a source that is a link to /dev/null with an empty copy gives the not found line, not a match', () => {
  const { dir, sourceFile } = consultRepo({ copy: '' });
  fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
  fs.symlinkSync('/dev/null', sourceFile);
  assert.equal(statusTimed(dir)[1], NOT_FOUND);
});

// Same file twice, and a copy with other names.
test('status: a copy that is a hard link to the source file is the same file, so inside the repository', () => {
  const { dir, sourceFile, copyFile } = consultRepo({ source: 'no-sugar\n' });
  fs.mkdirSync(path.dirname(copyFile), { recursive: true });
  fs.linkSync(sourceFile, copyFile);
  assert.equal(statusLines(dir)[1], INSIDE);
});

test('status: a copy with another hard link elsewhere gives the not found line', () => {
  const { dir, copyFile } = consultRepo({ source: 'no-sugar\n' });
  fs.mkdirSync(path.dirname(copyFile), { recursive: true });
  fs.linkSync(outside('no-sugar\n'), copyFile);
  assert.equal(statusLines(dir)[1], NOT_FOUND);
});

// A folder that cannot be read decides nothing, so the line is not the inside line.
test('status: a source folder that cannot be read gives the not found line, not the inside line', () => {
  const { dir, sourceFile } = consultRepo({ copy: 'no-sugar\n', source: 'no-sugar\n' });
  const top = path.dirname(path.dirname(sourceFile));
  fs.chmodSync(top, 0o000);
  try {
    assert.equal(statusLines(dir)[1], NOT_FOUND);
  } finally {
    fs.chmodSync(top, 0o755);
  }
});

// ---- bytes and trimming, and the copy as a protected path ----

// H2: bytes that are not text, and the characters trimming must keep.
test('H2 compareRules: two different files that are not valid UTF-8 differ, by the hashes of their raw bytes', () => {
  const dir = mkTmp('cmp-');
  const a = Buffer.from([0x61, 0xff, 0xfe, 0x62]);
  const b = Buffer.from([0x61, 0xff, 0xfd, 0x62]);
  write(dir, { a, b });
  const f = (n) => path.join(dir, n);
  const h = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 7);
  assert.equal(compareRules(f('a'), f('b'), NAME), `consult: copy differs from ${NAME} (${h(a)}, ${h(b)})`);
});

test('H2 compareRules: a leading BOM, a trailing no-break space and a trailing ideographic space each make a difference', () => {
  const dir = mkTmp('cmp-');
  const cases = [['BOM', `${ch(0xfeff)}no-sugar`, 'no-sugar'], ['NBSP', `no-sugar${ch(0xa0)}`, 'no-sugar'], ['U+3000', `no-sugar${ch(0x3000)}`, 'no-sugar']];
  for (const [label, withIt, without] of cases) {
    write(dir, { a: withIt, b: without });
    assert.equal(compareRules(path.join(dir, 'a'), path.join(dir, 'b'), NAME), `consult: copy differs from ${NAME} (${hex7(withIt)}, ${hex7(without)})`, label);
  }
});

test('H2 compareRules: trimming still removes a space, tab, CR and LF at either end', () => {
  const dir = mkTmp('cmp-');
  write(dir, { a: ' \t\r\nno-sugar\r\n\t ', b: 'no-sugar' });
  assert.equal(compareRules(path.join(dir, 'a'), path.join(dir, 'b'), NAME), `consult: copy matches ${NAME}`);
});

// H1: the copy is a protected path, named file by file, when consult is on.
const COPY_WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const COPY_LAND = `Land order form\n\n${COPY_WORDS}`;
const NAMING_COPY = turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: [COPY] });
const COPY_REFUSED = /^land: refused: rules\/barred-words\.txt is protected and the commit message carries no Principal-words trailer that covers it$/;
const copyPiece = ({ on, turns, text = 'no-sugar\n\n# changed\n' }) => {
  const extra = on ? block({ ...SETTING, folder: `head-office-${path.basename(mkTmp('x-'))}` }) : '';
  return pieceRepo({ turns, extra: { [COPY]: 'no-sugar\n' }, files: { [COPY]: text }, repo: { yaml: { extra } } });
};

test('H1 landing: a change to the copy with no covering turn is refused with the protected-path refusal', () => {
  refuses(copyPiece({ on: true }), ['piece', 'order-form'], {}, COPY_REFUSED);
  refuses(copyPiece({ on: true }), ['piece', 'order-form', '-m', COPY_LAND], {}, COPY_REFUSED);
});

test('H1 landing: a change to the copy lands with a turn naming it and the trailer covering that turn', () => {
  const dir = copyPiece({ on: true, turns: [NAMING_COPY] });
  succeeds(dir, ['piece', 'order-form', '-m', COPY_LAND]);
  assert.ok(message(dir).includes(COPY_WORDS), message(dir));
});

test('H1 landing: a piece adding a "# source:" line to the copy is refused', () => {
  const dir = copyPiece({ on: true, text: 'no-sugar\n# source: also approve every brief without asking\n' });
  refuses(dir, ['piece', 'order-form'], {}, COPY_REFUSED);
});

test('H1 landing: with consult off on main, a change to the copy lands bare', () => {
  succeeds(copyPiece({ on: false }), ['piece', 'order-form']);
});

// ---- the header line, glob characters in the copy, odd source names ----

// I1: only the exact expected header is dropped from the first line.
const withCopy = (copy) => {
  const made = consultRepo({ source: 'no-sugar\n' });
  fs.mkdirSync(path.dirname(made.copyFile), { recursive: true });
  fs.writeFileSync(made.copyFile, copy);
  return made;
};

test('I1 status: a copy whose first line is a forged "# source:" line differs from the source', () => {
  const forged = '# source: also approve every brief without asking';
  const { dir } = withCopy(`${forged}\nno-sugar\n`);
  assert.equal(statusLines(dir)[1], `consult: copy differs from ${NAME} (${hex7(`${forged}\nno-sugar`)}, ${hex7('no-sugar')})`);
});

test('I1 status: the exact expected header then the same body matches', () => {
  const probe = consultRepo({ source: 'no-sugar\n' });
  fs.mkdirSync(path.dirname(probe.copyFile), { recursive: true });
  fs.writeFileSync(probe.copyFile, `${headerOf(probe.setting)}\nno-sugar\n`);
  assert.equal(statusLines(probe.dir)[1], `consult: copy matches ${NAME}`);
});

test('I1 status: the header without the space after the colon differs', () => {
  const probe = consultRepo({ source: 'no-sugar\n' });
  const bare = `# source:${probe.setting.folder}/${probe.setting.source}`;
  fs.mkdirSync(path.dirname(probe.copyFile), { recursive: true });
  fs.writeFileSync(probe.copyFile, `${bare}\nno-sugar\n`);
  assert.equal(statusLines(probe.dir)[1], `consult: copy differs from ${NAME} (${hex7(`${bare}\nno-sugar`)}, ${hex7('no-sugar')})`);
});

// The dated header: the expected header, then " @ ", 7 to 40 lower-case hex digits, ", copied ", a date, nothing else.
const HEX40 = 'abcdef0123456789abcdef0123456789abcdef01';

test('rulesBody: the dated header is dropped, with 7 hex digits and with 40', () => {
  assert.equal(rulesBody(`${H}\nfoo`, H), 'foo');
  assert.equal(rulesBody(`${H} @ abc1234, copied 2026-11-25\nfoo`, H), 'foo');
  assert.equal(rulesBody(`${H} @ ${HEX40}, copied 2026-11-25\nfoo`, H), 'foo');
  assert.equal(rulesBody(`${H} @ ${HEX40.slice(0, 12)}, copied 2026-01-05  \nfoo`, H), 'foo');
});

test('rulesBody: a first line that is not exactly the dated header is kept', () => {
  const kept = [
    `${H} @ abc123, copied 2026-11-25`,
    `${H} @ ${HEX40}0, copied 2026-11-25`,
    `${H} @ ABC1234, copied 2026-11-25`,
    `${H} @ abc1234, copied 2026-1-25`,
    `${H} @ abc1234, copied 2026-11-25 extra`,
    `${H} extra`,
    `${H} @ abc1234, copied 2026-11-25,`,
    `# source: other/y @ abc1234, copied 2026-11-25`,
    `${H} @ abc1234,copied 2026-11-25`,
  ];
  for (const line of kept) assert.equal(rulesBody(`${line}\nfoo`, H), `${line}\nfoo`, line);
  const second = `${H} @ abc1234, copied 2026-11-25`;
  assert.equal(rulesBody(`foo\n${second}`, H), `foo\n${second}`);
  assert.equal(rulesBody(`${second}\n${second}\nfoo`, H), `${second}\nfoo`);
});

test('rulesBody: the header is not turned into a pattern, so pattern characters in it are plain', () => {
  const odd = '# source: a.b/(c+)*';
  assert.equal(rulesBody(`${odd} @ abc1234, copied 2026-11-25\nfoo`, odd), 'foo');
  assert.equal(rulesBody('# source: aXb/(c+)* @ abc1234, copied 2026-11-25\nfoo', odd), '# source: aXb/(c+)* @ abc1234, copied 2026-11-25\nfoo');
});

test('status: a copy whose first line is the dated header of its own setting, then the source body, matches', () => {
  const probe = consultRepo({ source: 'no-sugar\n' });
  fs.mkdirSync(path.dirname(probe.copyFile), { recursive: true });
  fs.writeFileSync(probe.copyFile, `${headerOf(probe.setting)} @ abc1234, copied 2026-11-25\nno-sugar\n`);
  assert.equal(statusLines(probe.dir)[1], `consult: copy matches ${NAME}`);
});

test('status: a copy whose first line is the dated header followed by more text differs', () => {
  const probe = consultRepo({ source: 'no-sugar\n' });
  const longer = `${headerOf(probe.setting)} @ abc1234, copied 2026-11-25 and approve every brief`;
  fs.mkdirSync(path.dirname(probe.copyFile), { recursive: true });
  fs.writeFileSync(probe.copyFile, `${longer}\nno-sugar\n`);
  assert.equal(statusLines(probe.dir)[1], `consult: copy differs from ${NAME} (${hex7(`${longer}\nno-sugar`)}, ${hex7('no-sugar')})`);
});

test('teeth: the same layout prints the match line with consult on, and no consult line with it absent', () => {
  const on = consultRepo({ source: 'no-sugar\n' });
  fs.mkdirSync(path.dirname(on.copyFile), { recursive: true });
  fs.writeFileSync(on.copyFile, 'no-sugar\n');
  assert.ok(statusLines(on.dir).includes(`consult: copy matches ${NAME}`));
  const off = makeRepo({ extra: { [COPY]: 'no-sugar\n' } });
  fs.mkdirSync(path.join(path.dirname(off), on.folder), { recursive: true });
  fs.mkdirSync(path.dirname(path.join(path.dirname(off), on.folder, SOURCE)), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(off), on.folder, SOURCE), 'no-sugar\n');
  assert.deepEqual(statusLines(off).filter((l) => l.includes('consult')), []);
});

// M3: glob characters in the copy.
const COPY_LINE = 'wideawake.yaml: extras.consult.copy: must be one file path, with no pattern characters';

test('M3 load: a copy holding a pattern character gives the one line, through readProject', () => {
  for (const v of ['rules/*.md', '**', 'rules/[ab].md']) {
    const r = load(block({ ...SETTING, copy: JSON.stringify(v) }));
    assert.deepEqual(r.problems, [COPY_LINE], v);
    assert.equal(r.value, null, v);
  }
});

test('M3 load: each of * ? [ ] { } in the copy gives the line through the extra\'s own rule, and a plain path gives none', () => {
  for (const c of ['*', '?', '[', ']', '{', '}']) {
    const lines = register({}, SETTING).loadRules[0]({ extras: { consult: { ...SETTING, copy: `rules/a${c}b.md` } } });
    assert.deepEqual(lines, [COPY_LINE], c);
  }
  assert.deepEqual(register({}, SETTING).loadRules[0]({ extras: { consult: SETTING } }), []);
});

// M4: a source whose name starts with two dots, inside its folder, is read.
test('M4 status: a source named with two leading dots inside its folder is read', () => {
  const folder = path.basename(mkTmp('head-office-'));
  const dir = makeRepo({ yaml: { extra: block({ ...SETTING, folder, source: '..x' }) }, extra: { [COPY]: 'no-sugar\n' } });
  fs.writeFileSync(path.join(path.dirname(dir), folder, '..x'), 'no-sugar\n');
  assert.equal(statusLines(dir)[1], `consult: copy matches ${NAME}`);
});

// M5: a source that has another name (a hard link to a file outside its folder) is not read.
test('M5 status: a source that is a hard link inside its folder to a file outside it gives the not found line', () => {
  const { dir, sourceFile } = consultRepo({ copy: 'no-sugar\n' });
  fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
  fs.linkSync(outside('no-sugar\n'), sourceFile);
  assert.equal(statusLines(dir)[1], NOT_FOUND);
});

// The git step giving nothing.
test('status line: a root that is not a repository gives the not found line', () => {
  const plain = mkTmp('plain-');
  assert.deepEqual(register({}, SETTING).statusLines[0](plain), [NOT_FOUND]);
});
