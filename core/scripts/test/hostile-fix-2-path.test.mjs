// The PATH git runs with, and the filter word rules. Every row builds
// throwaway repositories with made-up data. Run with
// `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
//
// Parts: I-A (every git call of the landing and of check runs with a PATH from which an empty entry, a relative
// entry and an entry inside the work tree are removed; one helper, narrowPath, in tree.mjs, used by
// cleanEnv and by runEnv(root)), Minor 3 (the word rules of refuseFilterRuns: braces, a leading NAME=, and %),
// Minor 5 (install's reach), Minor 6 (a row with teeth: a filter that names tools/smudge.sh).
// The helper is reached as tree.narrowPath inside each row, so a missing export fails that row only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as tree from '../lib/tree.mjs';
import { head, land, lockDir, mkTmp, pieceRepo, porcelain, refuses, sh, succeeds } from './land-kit.mjs';
import { tmpHome, versionCopy, wideawakeRepo, kitGit, projectRepo, initAnswers } from './install-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const PIECE = ['piece', 'order-form'];
const away = () => ({ HOME: mkTmp('hf2-home-'), XDG_CONFIG_HOME: mkTmp('hf2-xdg-') });
const marked = () => path.join(mkTmp('hf2-mark-'), 'ran');
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => l !== '') : []);
const D = path.delimiter;

// ---- I-A: narrowPath, the unit rows ----

test('narrowPath: order kept; an empty, a relative and an in-tree entry (the root itself too) are dropped; an outside entry and a lookalike are kept', () => {
  const root = fs.realpathSync(mkTmp('hf2-root-'));
  const out = fs.realpathSync(mkTmp('hf2-out-'));
  fs.mkdirSync(path.join(root, 'bin'));
  fs.mkdirSync(path.join(root, 'deep', 'er'), { recursive: true });
  const lookalike = `${root}-other${path.sep}bin`;
  const entries = [out, '', 'bin', path.join(root, 'bin'), `${out}-two`, root, path.join(root, 'deep', 'er'), lookalike, '/usr/bin', '.', '..'];
  const got = tree.narrowPath(root, entries.join(D));
  assert.equal(got, [out, `${out}-two`, lookalike, '/usr/bin'].join(D));
});

test('narrowPath: a leading and a doubled empty entry are dropped, not kept as the current folder', () => {
  const root = fs.realpathSync(mkTmp('hf2-root-'));
  const out = fs.realpathSync(mkTmp('hf2-out-'));
  assert.equal(tree.narrowPath(root, `${D}${out}`), out);
  assert.equal(tree.narrowPath(root, `${out}${D}${D}/usr/bin`), `${out}${D}/usr/bin`);
  assert.equal(tree.narrowPath(root, ''), '');
});

test('narrowPath: a link into the tree is dropped by where it ends up, also when its target does not exist yet; a link to the outside is kept', () => {
  const root = fs.realpathSync(mkTmp('hf2-root-'));
  const out = fs.realpathSync(mkTmp('hf2-out-'));
  const links = fs.realpathSync(mkTmp('hf2-links-'));
  fs.mkdirSync(path.join(root, 'bin'));
  fs.symlinkSync(path.join(root, 'bin'), path.join(links, 'live'));
  fs.symlinkSync(path.join(root, 'later', 'bin'), path.join(links, 'dangling'));
  fs.symlinkSync(out, path.join(links, 'outward'));
  const got = tree.narrowPath(root, [path.join(links, 'live'), path.join(links, 'dangling'), path.join(links, 'outward')].join(D));
  assert.equal(got, path.join(links, 'outward'));
});

test('narrowPath: an entry that does not exist is judged by its lexical absolute path: inside the root is dropped, outside is kept', () => {
  const root = fs.realpathSync(mkTmp('hf2-root-'));
  const out = fs.realpathSync(mkTmp('hf2-out-'));
  const missingOut = path.join(out, 'no', 'such', 'bin');
  const missingIn = path.join(root, 'no', 'such', 'bin');
  assert.equal(tree.narrowPath(root, [missingIn, missingOut, `${root}/x/../bin`, `${out}/x/../bin`].join(D)), [missingOut].join(D));
});

test('narrowPath: the root is compared by its lexical and its real path (a root reached through a link)', () => {
  const real = fs.realpathSync(mkTmp('hf2-root-'));
  const alias = path.join(fs.realpathSync(mkTmp('hf2-alias-')), 'root');
  fs.symlinkSync(real, alias);
  fs.mkdirSync(path.join(real, 'bin'));
  const out = fs.realpathSync(mkTmp('hf2-out-'));
  assert.equal(tree.narrowPath(alias, [path.join(real, 'bin'), path.join(alias, 'bin'), out].join(D)), out);
  assert.equal(tree.narrowPath(real, [path.join(real, 'bin'), path.join(alias, 'bin'), out].join(D)), out);
});

test('cleanEnv(root).PATH, runEnv(root).PATH and envOf(root).PATH are narrowed; runEnv() with no root is not', () => {
  const root = fs.realpathSync(mkTmp('hf2-root-'));
  sh(root, 'init', '-q');
  const out = fs.realpathSync(mkTmp('hf2-out-'));
  const before = process.env.PATH;
  const given = [path.join(root, 'bin'), '', 'rel', out].join(D);
  process.env.PATH = given;
  try {
    assert.equal(tree.cleanEnv(root).PATH, out);
    assert.equal(tree.runEnv(root).PATH, out);
    assert.equal(tree.envOf(root).PATH, out);
    assert.equal(tree.runEnv().PATH, given);
    assert.equal(tree.cleanEnvCarryingNothing().PATH, given);
  } finally {
    process.env.PATH = before;
  }
});

// ---- I-A: a work-tree program is never found through PATH ----

// A piece repository whose main filters big.txt through `fakelfs smudge` and `fakelfs clean` (bare first
// word), with a real fakelfs outside the tree that passes bytes through and appends to `outMarker`. The branch
// (no words: it also adds a protected file, unless `protect` is false) changes big.txt and adds an executable fakelfs at the root and in bin/ that appends
// to `marker`.
function pathRepo({ protect = true } = {}) {
  const marker = marked();
  const outMarker = marked();
  const outside = fs.realpathSync(mkTmp('hf2-outbin-'));
  fs.writeFileSync(path.join(outside, 'fakelfs'), `#!/bin/sh\necho ran >> '${outMarker}'\ncat\n`, { mode: 0o755 });
  const branchScript = `#!/bin/sh\necho branch >> '${marker}'\ncat\n`;
  const dir = pieceRepo({
    extra: { '.gitattributes': 'big.txt filter=fake\n', 'big.txt': 'big\n' },
    // scripts/ is protected: the landing is refused after the merge unless the message carries words
    files: { 'big.txt': 'changed\n', 'bin/fakelfs': branchScript, fakelfs: branchScript, ...(protect ? { 'scripts/extra.txt': 'x\n' } : {}) },
    tail: [],
  });
  sh(dir, 'checkout', '-q', 'piece/order-form');
  fs.chmodSync(path.join(dir, 'bin/fakelfs'), 0o755);
  fs.chmodSync(path.join(dir, 'fakelfs'), 0o755);
  sh(dir, 'add', 'bin/fakelfs', 'fakelfs');
  sh(dir, 'commit', '-q', '-m', 'exec');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  sh(dir, 'config', 'filter.fake.smudge', 'fakelfs smudge');
  sh(dir, 'config', 'filter.fake.clean', 'fakelfs clean');
  return { dir, real: fs.realpathSync(dir), marker, outMarker, outside };
}
const MISSING = /^land: refused: \S+( and \d+ more)? is protected and the commit message carries no Principal-words trailer that covers it$/;
const withPath = (entries) => ({ ...away(), PATH: [...entries, process.env.PATH].join(D) });

// The body of `refuses` (land-kit), with two lines expected: the PATH line of the entry narrowing first, then the one refusal line.
function refusesAfterPathLine(dir, args, env, pathLine, pattern) {
  const h = head(dir);
  const p = porcelain(dir);
  const staged = sh(dir, 'diff', '--cached');
  const r = land(dir, args, env);
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  const got = (r.stdout + r.stderr).trim().split('\n');
  assert.equal(got.length, 2, `two lines expected: ${got.join(' | ')}`);
  assert.equal(got[0], pathLine);
  assert.match(got[1], /^land: (refused|error): /);
  if (pattern) assert.match(got[1], pattern);
  assert.equal(head(dir), h, 'HEAD moved');
  assert.equal(porcelain(dir), p, 'working tree changed');
  assert.equal(sh(dir, 'diff', '--cached'), staged, 'index changed');
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  assert.equal(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), false, 'merge left behind');
  assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
  return r;
}
const pathLineOf = (entry) => `land: these PATH folders are inside the project and are not used: ${entry}; a tool found only through them must be named by its path`;

test('I-A: PATH starting with <root>/bin: the branch\'s bin/fakelfs never runs; the landing is refused and undone; the outside fakelfs ran', () => {
  const r = pathRepo();
  refusesAfterPathLine(r.dir, PIECE, withPath([path.join(r.real, 'bin'), r.outside]), pathLineOf(path.join(r.real, 'bin')), MISSING);
  assert.deepEqual(lines(r.marker), [], 'the branch\'s fakelfs ran through PATH');
  assert.ok(lines(r.outMarker).length > 0, 'the outside fakelfs was found and ran');
});

test('I-A: PATH with the lexical path of the root as given (not resolved) is narrowed too', () => {
  const r = pathRepo();
  refusesAfterPathLine(r.dir, PIECE, withPath([path.join(r.dir, 'bin'), r.outside]), pathLineOf(path.join(r.dir, 'bin')), MISSING);
  assert.deepEqual(lines(r.marker), []);
});

test('I-A: an empty first entry (a leading colon): the root\'s own fakelfs is not found through the current folder', () => {
  const r = pathRepo();
  refuses(r.dir, PIECE, { ...away(), PATH: `${D}${r.outside}${D}${process.env.PATH}` }, MISSING);
  assert.deepEqual(lines(r.marker), []);
  assert.ok(lines(r.outMarker).length > 0, 'the outside fakelfs ran');
});

test('I-A: an empty entry written as a double colon', () => {
  const r = pathRepo();
  refuses(r.dir, PIECE, { ...away(), PATH: `${D}${D}${r.outside}${D}${process.env.PATH}` }, MISSING);
  assert.deepEqual(lines(r.marker), []);
});

test('I-A: a relative entry (bin): bin/fakelfs is not found through the current folder', () => {
  const r = pathRepo();
  refuses(r.dir, PIECE, withPath(['bin', r.outside]), MISSING);
  assert.deepEqual(lines(r.marker), []);
  assert.ok(lines(r.outMarker).length > 0, 'the outside fakelfs ran');
});

test('I-A: an entry that is a link into the tree (a folder under the temp folder that is a link to <root>/bin)', () => {
  const r = pathRepo();
  const link = path.join(fs.realpathSync(mkTmp('hf2-link-')), 'lnk');
  fs.symlinkSync(path.join(r.real, 'bin'), link);
  refusesAfterPathLine(r.dir, PIECE, withPath([link, r.outside]), pathLineOf(link), MISSING);
  assert.deepEqual(lines(r.marker), []);
  assert.ok(lines(r.outMarker).length > 0, 'the outside fakelfs ran');
});

test('I-A control: a tool on an outside entry still runs, and a landing that needs no words lands', () => {
  const r = pathRepo({ protect: false });
  succeeds(r.dir, PIECE, withPath([r.outside]));
  assert.ok(lines(r.outMarker).length > 0, 'the outside fakelfs ran');
  assert.deepEqual(lines(r.marker), []);
});

// ---- Minor 6: a row with teeth. The repository's filter names a work-tree script. ----

test('Minor 6: a filter that names tools/smudge.sh, and a branch with no words that changes it and the filtered file: refused, the branch\'s line never reaches the marker', () => {
  const marker = marked();
  const main = `#!/bin/sh\necho main >> '${marker}'\ncat\n`;
  const branch = `#!/bin/sh\necho branch >> '${marker}'\ncat\n`;
  const dir = pieceRepo({
    extra: { 'tools/smudge.sh': main, '.gitattributes': 'big.txt filter=fake\n', 'big.txt': 'big\n' },
    files: { 'tools/smudge.sh': branch, 'big.txt': 'changed\n', 'scripts/extra.txt': 'x\n' },
    tail: [],
  });
  for (const b of ['main', 'piece/order-form']) {
    sh(dir, 'checkout', '-q', b);
    fs.chmodSync(path.join(dir, 'tools/smudge.sh'), 0o755);
    sh(dir, 'add', 'tools/smudge.sh');
    sh(dir, 'commit', '-q', '-m', 'mode');
  }
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  sh(dir, 'config', 'filter.fake.smudge', 'tools/smudge.sh');
  refuses(dir, PIECE, away(), /^land: refused: the repository's filter fake runs tools\/smudge\.sh, a file in the work tree$/);
  assert.equal(lines(marker).includes('branch'), false, `the branch's script ran: ${lines(marker)}`);
});

// ---- Minor 3: the word rules ----

const UNJUDGED = /^land: refused: the repository's filter fake runs a command that cannot be judged$/;
function ruleRepo() {
  return pieceRepo({ extra: { '.gitattributes': 'big.txt filter=fake\n', 'big.txt': 'big\n' } });
}
const REFUSED_WORDS = [
  ['an opening brace', 'cat {'],
  ['a closing brace', 'cat }'],
  ['a brace in the middle of a word', 'cat a{b'],
  ['a brace group', '{ cat'],
  ['a leading NAME= word', 'FOO=1 cat'],
  ['a leading NAME= word that names PATH', 'PATH=tools cat'],
  ['a leading NAME= word with a leading underscore and digits', '_a1=x cat'],
  ['a percent inside an ordinary word', 'cat x%y'],
  ['a percent after a prefix, not a placeholder', 'cat tools%f'],
  ['an option whose part after the first = is not exactly a placeholder', 'cat --path=a%f'],
  ['two placeholders joined', 'cat %f%f'],
  ['a later word that looks like NAME=value', 'cat A=1'],
  ['a percent that is no documented placeholder', 'cat %x'],
  ['a lone percent', 'cat %'],
];
for (const [what, cmd] of REFUSED_WORDS) {
  test(`Minor 3: ${what} (${cmd}) cannot be judged`, () => {
    const dir = ruleRepo();
    sh(dir, 'config', 'filter.fake.smudge', cmd);
    refuses(dir, PIECE, away(), UNJUDGED);
  });
}
for (const key of ['clean', 'process']) {
  test(`Minor 3: a leading NAME= word in a ${key} command cannot be judged`, () => {
    const dir = ruleRepo();
    sh(dir, 'config', `filter.fake.${key}`, 'FOO=1 cat');
    refuses(dir, PIECE, away(), UNJUDGED);
  });
}
for (const [what, cmd] of [
  ['%f alone', '%f'],
  ['%f as a later word', 'cat %f'],
  ['--path=%f', 'cat --path=%f'],
  ['%% alone', '%%'],
  ['--path=%%', 'cat --path=%%'],
  ['an option with a value', 'cat --x=1'],
]) {
  test(`Minor 3 control: ${what} (${cmd}) still passes the word rules and lands`, () => {
    const dir = ruleRepo();
    sh(dir, 'config', 'filter.fake.smudge', cmd);
    succeeds(dir, PIECE, away());
  });
}

// ---- Minor 5: land install reaches the filter refusal ----

test('Minor 5: land install in a repository whose own config has a filter that cannot be judged refuses with that line', () => {
  const home = tmpHome();
  const tmp = mkTmp('hf2-tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({});
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  kitGit(repo, 'config', 'filter.fake.smudge', "sh -c 'cat'");
  const yaml = kitGit(repo, 'show', 'piece/wideawake-install:wideawake.yaml');
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const state = () => `${kitGit(repo, 'for-each-ref', '--format=%(refname) %(objectname)')}|${kitGit(repo, 'symbolic-ref', '--short', 'HEAD').trim()}|${kitGit(repo, 'status', '--porcelain', '-uall')}`;
  const before = state();
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 1, `exit ${r.status}, stdout ${r.stdout}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim(), "land: refused: the repository's filter fake runs a command that cannot be judged");
  assert.equal(state(), before, 'refs, HEAD and the checkout are as they were');
});

test('the file holds no raw character outside printable ASCII', () => {
  const text = fs.readFileSync(new URL(import.meta.url), 'utf8');
  assert.equal(/[^\x09\x0a\x20-\x7e]/.test(text), false);
});
