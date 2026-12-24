// The landing's own git environment (landingEnv) and the comparison of git's configuration during a
// landing (configList, requireConfigSame). The repository's own config is still read, so a program
// that config names (a merge driver, a filter, a hook command, a signing program, a gc hook) must
// never run in a landing. Every row builds made-up repositories; a marker program logs each run.
// Run with `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { Refusal } from '../lib/refusal.mjs';
import { landingEnv, configList, requireConfigSame, filterValues } from '../lib/landing.mjs';
import { mkTmp, sh, write, commit, land, head, refuses, succeeds, makeRepo, pieceRepo, hook, show, BRIEF, PRD, KIT_FORMAT, lockDir } from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, versionCopy, wideawakeRepo } from './install-kit.mjs';

const PIECE = ['piece', 'order-form'];

// A program that leaves a mark when git runs it: its first argument goes to the log, and with a
// second argument `cat` it passes standard input through (a filter that changes nothing).
function markers() {
  const dir = mkTmp('le-mark-');
  const log = path.join(dir, 'ran');
  const script = path.join(dir, 'mark');
  fs.writeFileSync(script, `#!/bin/sh\necho "$1" >> '${log}'\n[ "$2" = cat ] && cat\nexit 0\n`, { mode: 0o755 });
  return { dir, script, ran: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '') };
}

const cfg = (dir, key, value) => sh(dir, 'config', key, value);
const setTime = (file, ms) => fs.utimesSync(file, new Date(ms), new Date(ms));
// Gives a tracked file an old mtime and lets git refresh its index entry, so a later status finds it
// unchanged and hashes nothing. Done before any program is put in the config.
function settle(dir, rel) {
  setTime(path.join(dir, rel), Date.UTC(2020, 0, 1));
  sh(dir, 'status', '--porcelain');
}
const pairsOf = (env) => Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]);
const lastOf = (env, key) => pairsOf(env).filter(([k]) => k === key).map(([, v]) => v).at(-1);
const refusalOf = (fn) => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return null;
};
// The landing refused with one line, and left main as it was.
function refusedWith(dir, r, pattern) {
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr.trim(), pattern);
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  assert.equal(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), false, 'merge left behind');
  assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
}
// Landed, or refused by some rule: never an error from git itself.
const landedOrRefused = (r) => assert.ok(r.status === 0 || /^land: refused: /.test(r.stderr), `${r.stdout}${r.stderr}`);

// ---- landingEnv ----

test('landingEnv(root): every switch of the spec, on top of cleanEnv(root)', () => {
  const dir = makeRepo();
  cfg(dir, 'filter.fake.clean', 'x clean');
  cfg(dir, 'filter.fake.smudge', 'x smudge');
  cfg(dir, 'filter.fake.process', 'x process');
  cfg(dir, 'filter.fake.required', 'true');
  cfg(dir, 'merge.fake.driver', 'x merge');
  cfg(dir, 'merge.other.driver', 'x merge');
  cfg(dir, 'hook.hk.event', 'pre-commit');
  cfg(dir, 'hook.hk.command', 'x hook');
  const env = landingEnv(dir);
  assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null');
  assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(env.GIT_ATTR_NOSYSTEM, '1');
  assert.equal(lastOf(env, 'core.fsmonitor'), 'false');
  assert.equal(lastOf(env, 'core.attributesFile'), '/dev/null');
  assert.equal(lastOf(env, 'user.email'), 'lead@example.test', 'the carried identity stays');
  for (const [key, value] of [
    ['filter.fake.clean', ''], ['filter.fake.smudge', ''], ['filter.fake.process', ''], ['filter.fake.required', 'false'],
    ['merge.fake.driver', 'false'], ['merge.other.driver', 'false'],
    ['hook.hk.enabled', 'false'],
    ['commit.gpgsign', 'false'], ['merge.verifySignatures', 'false'], ['log.showSignature', 'false'],
    ['gc.auto', '0'], ['maintenance.auto', 'false'],
  ]) assert.equal(lastOf(env, key), value, key);
  // and git itself reads them so
  const read = (key) => spawnSync('git', ['config', '--get', key], { cwd: dir, encoding: 'utf8', env }).stdout.trim();
  assert.equal(read('merge.fake.driver'), 'false');
  assert.equal(read('hook.hk.enabled'), 'false');
  assert.equal(read('filter.fake.required'), 'false');
});

test('landingEnv(root) with no filter, driver or hook configured still sets the fixed switches and nothing for names that are absent', () => {
  const dir = makeRepo();
  const env = landingEnv(dir);
  for (const [key, value] of [['commit.gpgsign', 'false'], ['merge.verifySignatures', 'false'], ['log.showSignature', 'false'], ['gc.auto', '0'], ['maintenance.auto', 'false']]) assert.equal(lastOf(env, key), value, key);
  assert.deepEqual(pairsOf(env).filter(([k]) => /^(filter|merge|hook)\./.test(k) && k !== 'merge.verifySignatures'), []);
});

// ---- the config comparison ----

test("configList(root): [scope, key, value] triples of git's effective list, without the command scope and without branch.* keys", () => {
  const dir = makeRepo();
  cfg(dir, 'branch.zz.remote', 'origin');
  cfg(dir, 'remote.zz.url', 'https://example.invalid/r.git');
  const list = configList(dir);
  assert.ok(Array.isArray(list) && list.length > 0, 'the list is not empty');
  for (const row of list) assert.equal(row.length, 3);
  assert.ok(list.some(([scope, key, value]) => scope === 'local' && key === 'user.email' && value === 'lead@example.test'));
  assert.ok(list.some(([scope, key]) => scope === 'local' && key === 'remote.zz.url'), 'remote.* keys stay in');
  assert.equal(list.some(([scope]) => scope === 'command'), false, 'no command-scope entry (the core\'s own -c values)');
  assert.equal(list.some(([, key]) => key.startsWith('branch.')), false, 'no branch.* key');
  assert.deepEqual(configList(dir), list, 'the same list twice');
});

test('requireConfigSame(c): passes on an unchanged config and on a changed branch.* key; refuses naming the key and never the value', () => {
  const dir = makeRepo();
  const c = { root: dir, config: configList(dir) };
  requireConfigSame(c);
  cfg(dir, 'branch.zz.remote', 'origin');
  requireConfigSame(c);
  cfg(dir, 'upstream.x', 'secretvalue77');
  const e = refusalOf(() => requireConfigSame(c));
  assert.ok(e instanceof Refusal, 'a Refusal');
  assert.equal(e.message, "refused: git's configuration changed during the landing: upstream.x");
  assert.doesNotMatch(e.message, /secretvalue77/);
});

test('requireConfigSame(c): a changed value of an existing key and a remote.* key are refused, each naming its key only', () => {
  const dir = makeRepo();
  const c = { root: dir, config: configList(dir) };
  cfg(dir, 'user.name', 'Changed Name');
  const a = refusalOf(() => requireConfigSame(c));
  assert.ok(a instanceof Refusal, 'a Refusal');
  assert.equal(a.message, "refused: git's configuration changed during the landing: user.name");
  assert.doesNotMatch(a.message, /Changed Name/);
  sh(dir, 'config', 'user.name', 'Test Lead');
  requireConfigSame(c);
  cfg(dir, 'remote.zz.url', 'https://example.invalid/r.git');
  const b = refusalOf(() => requireConfigSame(c));
  assert.equal(b?.message, "refused: git's configuration changed during the landing: remote.*.url");
});

// ---- the landing runs nothing that the repository's config names ----

// x.txt is changed on the piece branch (first line) and on main after the branch was cut. With
// `lines` both sides change the same line, so a driver is needed.
function mergeRepo({ attrs, sameLine = false }) {
  const dir = pieceRepo({ extra: { '.gitattributes': attrs, 'x.txt': 'one\ntwo\nthree\n' }, files: { 'x.txt': 'ONE\ntwo\nthree\n' } });
  commit(dir, { 'x.txt': sameLine ? 'uno\ntwo\nthree\n' : 'one\ntwo\nTHREE\n' }, 'main edit');
  return dir;
}

test('a merge driver named by the repository config leaves no marker; the path conflicts and the landing refuses', () => {
  const m = markers();
  const dir = mergeRepo({ attrs: 'x.txt merge=fake\n', sameLine: true });
  cfg(dir, 'merge.fake.driver', `${m.script} merge`);
  const r = land(dir, PIECE);
  assert.equal(m.ran(), '', 'the driver never ran');
  refusedWith(dir, r, /^land: refused: merging piece\/order-form into main has conflicts$/);
});

// git config cannot be given every such name, so the section is appended to the file as bytes
function addDriver(dir, name, command) {
  fs.appendFileSync(path.join(dir, '.git', 'config'), Buffer.concat([Buffer.from('[merge "'), Buffer.from(name), Buffer.from(`"]\n\tdriver = ${command}\n`)]));
}

for (const [label, driver] of [['the empty name', ''], ['a name holding U+2028', 'a\u2028b']]) {
  test(`a merge driver with ${label} leaves no marker; the landing refuses`, () => {
    const m = markers();
    const dir = mergeRepo({ attrs: `x.txt merge=${driver}\n` });
    addDriver(dir, driver, `${m.script} merge`);
    const h = head(dir);
    const r = land(dir, PIECE);
    assert.equal(m.ran(), '', 'the driver never ran');
    refusedWith(dir, r, /^land: refused: merging piece\/order-form into main has conflicts$/);
    assert.equal(head(dir), h, 'main unmoved');
  });
}

test('a merge driver whose name is not UTF-8 refuses the landing before it changes anything', () => {
  const m = markers();
  const driver = Buffer.from([0xff]);
  const dir = mergeRepo({ attrs: Buffer.concat([Buffer.from('x.txt merge='), driver, Buffer.from('\n')]) });
  addDriver(dir, driver, `${m.script} merge`);
  refuses(dir, PIECE, {}, /^land: refused: a merge driver in the repository's git configuration has a name that is not UTF-8$/);
  assert.equal(m.ran(), '', 'the driver never ran');
});

test('a merge driver whose name really holds U+FFFD is not refused as one that is not UTF-8', () => {
  const dir = pieceRepo();
  addDriver(dir, 'a\uFFFDb', 'false');
  succeeds(dir, PIECE);
});

test('a filter named by the repository config leaves no marker at the real merge of a filtered path', () => {
  const m = markers();
  const dir = mergeRepo({ attrs: 'x.txt filter=fake\n' });
  settle(dir, 'x.txt');
  cfg(dir, 'filter.fake.clean', `${m.script} clean cat`);
  cfg(dir, 'filter.fake.smudge', `${m.script} smudge cat`);
  const r = land(dir, PIECE);
  assert.equal(m.ran(), '', 'no filter ran');
  landedOrRefused(r);
});

test('a hook.<n>.command with event pre-commit leaves no marker, while a pre-commit in the hooks folder still runs', () => {
  const m = markers();
  const dir = makeRepo();
  write(dir, { 'docs/product/lead.md': '# Lead\n' });
  hook(dir, 'pre-commit', `'${m.script}' folder-hook`);
  cfg(dir, 'hook.fake.event', 'pre-commit');
  cfg(dir, 'hook.fake.command', `${m.script} config-hook`);
  succeeds(dir, ['pages', 'Edit a page']);
  assert.equal(m.ran(), 'folder-hook\n', 'only the hooks-folder hook ran');
});

test('commit.gpgsign with a marker gpg.program, log.showSignature and merge.verifySignatures leave no marker', () => {
  const m = markers();
  const dir = pieceRepo();
  cfg(dir, 'commit.gpgsign', 'true');
  cfg(dir, 'gpg.program', m.script);
  cfg(dir, 'log.showSignature', 'true');
  cfg(dir, 'merge.verifySignatures', 'true');
  const r = land(dir, PIECE);
  assert.equal(m.ran(), '', 'no signing program ran');
  // verifySignatures would stop the merge of an unsigned branch, and gpgsign would fail the commit
  // of a program that signs nothing: with both off the landing lands
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

// ---- the config must not change during a landing ----

const checkRepo = (body) => pieceRepo({ repo: { check: body } });

test('a check that runs git config upstream.x is refused naming the key, never the value', () => {
  const dir = checkRepo('git config upstream.x secretvalue77');
  const r = refuses(dir, PIECE, {}, /^land: refused: git's configuration changed during the landing: upstream\.x$/);
  assert.doesNotMatch(r.stdout + r.stderr, /secretvalue77/);
});

test('a check that changes a remote.* key is refused', () => {
  const dir = checkRepo('git config remote.zz.url https://example.invalid/r.git');
  refuses(dir, PIECE, {}, /^land: refused: git's configuration changed during the landing: remote\.\*\.url$/);
});

test('a check that adds a branch.* key (another owner opening a tracking branch) still lands', () => {
  const dir = checkRepo('git config branch.zz.remote origin');
  succeeds(dir, PIECE);
});

// ---- the undo runs the user's filters as they were at the start ----

const filteredRepo = (check) => pieceRepo({ repo: { check }, extra: { '.gitattributes': 'big.bin filter=fake\n', 'big.bin': 'big' } });

test("a check adds a repository filter with a marker smudge and fails: the undo never runs that marker", () => {
  const m = markers();
  const dir = filteredRepo(`git config filter.fake.smudge '${m.script} smudge cat'\nprintf other > big.bin\nexit 1`);
  const r = land(dir, PIECE);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /^land: refused: /);
  assert.equal(m.ran(), '', 'the filter the check added never ran, in the undo or anywhere');
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
});

test("a check changes a repository smudge to a marker command and fails: the undo runs the start value, not the marker", () => {
  const start = markers();
  const m = markers();
  const dir = filteredRepo(`git config filter.fake.smudge '${m.script} smudge cat'\nprintf other > big.bin\nexit 1`);
  settle(dir, 'big.bin');
  cfg(dir, 'filter.fake.clean', 'cat');
  cfg(dir, 'filter.fake.smudge', `${start.script} smudge cat`);
  const r = land(dir, PIECE);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.equal(m.ran(), '', "the check's marker never ran");
  assert.match(start.ran(), /smudge/, "the undo ran the repository's own smudge as it was at the start");
  assert.equal(fs.readFileSync(path.join(dir, 'big.bin'), 'utf8'), 'big', 'the file is back');
});

test('a check moves HEAD to another branch behind an includeIf onbranch:main filter and fails: the undo never runs that marker', () => {
  const m = markers();
  const incl = path.join(mkTmp('le-incl-'), 'inc.gitconfig');
  fs.writeFileSync(incl, `[filter "x"]\n\tsmudge = ${m.script} smudge cat\n\tclean = cat\n`);
  const dir = pieceRepo({
    repo: {
      check: [
        `printf '[includeIf "onbranch:main"]\\n\\tpath = ${incl}\\n' >> .git/config`,
        "printf '* filter=x\\n' >> .git/info/attributes",
        'echo x >> src/a.txt',
        'git symbolic-ref HEAD refs/heads/piece/order-form',
        'exit 1',
      ].join('\n'),
    },
  });
  const r = land(dir, PIECE);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /^land: refused: /);
  assert.equal(m.ran(), '', 'the filter the check made reachable never ran, in the undo or anywhere');
});

const STAND_IN_LINE = "land: refused: the landing could not be undone safely; main's checkout may differ from main";
test('the undo env cannot be built: the steps that write the checkout are skipped, one line says so, and no marker runs', () => {
  const m = markers();
  const armed = path.join(mkTmp('le-armed-'), 'armed');
  const bin = mkTmp('le-bin-');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" --list "*) [ -e '${armed}' ] && exit 128;; esac\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
  const dir = filteredRepo(`: > '${armed}'\nprintf other > big.bin\nexit 1`);
  settle(dir, 'big.bin');
  cfg(dir, 'filter.fake.clean', 'cat');
  cfg(dir, 'filter.fake.smudge', `${m.script} smudge cat`);
  const r = land(dir, PIECE, { PATH: `${bin}:${process.env.PATH}` });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.ok(r.stderr.split('\n').includes(STAND_IN_LINE), r.stderr);
  assert.equal(m.ran(), '', 'the start filter did not run in a checkout write either');
  assert.equal(fs.readFileSync(path.join(dir, 'big.bin'), 'utf8'), 'other', 'the checkout write was skipped');
});

// ---- a submodule's own config ----

// A parent whose main holds a submodule `sub`, with a filter in the submodule's own config and its
// file stat-changed (same bytes), so a status that recurses into it would run the filter.
function submoduleRepo(m, repo = {}, filters = true) {
  const src = mkTmp('le-sub-');
  sh(src, 'init', '-q', '-b', 'main', `--object-format=${KIT_FORMAT}`);
  write(src, { 'f.txt': 'f\n', '.gitattributes': 'f.txt filter=fake\n' });
  sh(src, 'add', '-A');
  sh(src, '-c', 'user.name=Sub', '-c', 'user.email=sub@example.test', 'commit', '-q', '-m', 'sub');
  const dir = pieceRepo({ repo });
  sh(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', src, 'sub');
  sh(dir, 'commit', '-q', '-m', 'add the submodule');
  const sub = path.join(dir, 'sub');
  if (!filters) return { dir, sub };
  settle(sub, 'f.txt');
  sh(sub, 'config', 'filter.fake.clean', `${m.script} clean cat`);
  sh(sub, 'config', 'filter.fake.smudge', `${m.script} smudge cat`);
  setTime(path.join(sub, 'f.txt'), Date.now() + 60_000);
  return { dir, sub };
}

test("a checked-out submodule's own clean filter leaves no marker in a landing's status and diff reads", () => {
  const m = markers();
  const { dir } = submoduleRepo(m);
  const r = land(dir, PIECE);
  assert.equal(m.ran(), '', "the submodule's filter never ran");
  landedOrRefused(r);
});

test("a listed submodule with its own clean filter and a project check: no marker after the check's own comparison", () => {
  const m = markers();
  const ranFile = path.join(mkTmp('le-ran-'), 'check-ran');
  const { dir } = submoduleRepo(m, { check: `echo ran > '${ranFile}'`, yaml: { extra: 'submodules:\n  - sub\n' } });
  const r = land(dir, PIECE);
  assert.equal(fs.existsSync(ranFile), true, 'the check ran, so the comparison after it ran too');
  assert.equal(m.ran(), '', "the submodule's filter never ran");
  assert.ok(r.status === 0 || (/^land: refused: /.test(r.stderr) && !/not clean/.test(r.stderr)), `${r.stdout}${r.stderr}`);
});

test("a check sets submodule.recurse and plants a marker filter in the submodule's own config, edits it and fails: the undo never runs the marker", () => {
  const m = markers();
  const { dir } = submoduleRepo(m, {
    check: [
      'git config submodule.recurse true',
      `printf '[filter "x"]\\n\\tsmudge = ${m.script} smudge cat\\n\\tclean = ${m.script} clean cat\\n' >> .git/modules/sub/config`,
      'mkdir -p .git/modules/sub/info',
      "printf '* filter=x\\n' >> .git/modules/sub/info/attributes",
      'echo y >> sub/f.txt',
      'exit 1',
    ].join('\n'),
  }, false);
  const r = land(dir, PIECE);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.equal(m.ran(), '', 'no marker ran, in the undo or anywhere');
});

test('a failing check plants a reference-transaction hook: no hook runs during the undo, and the hooks are put back', () => {
  const m = markers();
  const dir = pieceRepo({ repo: { check: `printf '#!/bin/sh\\n${m.script} planted\\n' > .git/hooks/reference-transaction\nchmod +x .git/hooks/reference-transaction\nexit 1` } });
  const r = land(dir, PIECE);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.equal(m.ran(), '', 'the planted hook never ran');
  assert.equal(fs.existsSync(path.join(dir, '.git', 'hooks', 'reference-transaction')), false, 'the hooks folder is put back');
  assert.match(r.stderr, /put back: .*reference-transaction/);
});

test("a submodule checked out at a commit other than the gitlink still makes main unclean", () => {
  const m = markers();
  const { dir, sub } = submoduleRepo(m);
  sh(sub, '-c', 'user.name=Sub', '-c', 'user.email=sub@example.test', 'commit', '-q', '--allow-empty', '-m', 'moved on');
  refuses(dir, PIECE, {}, /^land: refused: the working tree on main is not clean$/);
});

// ---- land install ----

test('land install with a filter named by the repository config leaves no marker at its status reads and checkout', () => {
  const m = markers();
  const home = mkTmp('le-home-');
  const tmp = mkTmp('le-tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({ files: { 'src/a.txt': 'a\n', '.gitattributes': 'big.txt filter=fake\n', 'big.txt': 'big\n' } });
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: ${init.stderr}`);
  kitGit(repo, 'checkout', '-q', 'main');
  const yaml = kitGit(repo, 'show', 'piece/wideawake-install:wideawake.yaml');
  // the file is unchanged but its stat is not, so a status would hash it through the filter
  setTime(path.join(repo, 'big.txt'), Date.UTC(2020, 0, 1));
  kitGit(repo, 'status', '--porcelain');
  kitGit(repo, 'config', 'filter.fake.clean', `${m.script} clean cat`);
  kitGit(repo, 'config', 'filter.fake.smudge', `${m.script} smudge cat`);
  setTime(path.join(repo, 'big.txt'), Date.now() + 60_000);
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(m.ran(), '', 'no filter ran');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

test("land install whose undo env cannot be built: main's ref is put back, the checkout steps are skipped, and the line says so", () => {
  const home = mkTmp('le-home-');
  const tmp = mkTmp('le-tmp-');
  const bin = mkTmp('le-bin-');
  const armed = path.join(tmp, 'armed');
  // arms itself at the checkout write, then fails every config listing
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" read-tree "*" -u "*) : > '${armed}';; esac\ncase " $* " in *" --list "*) [ -e '${armed}' ] && exit 128;; esac\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({ files: { 'src/a.txt': 'a\n' } });
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: ${init.stderr}`);
  kitGit(repo, 'checkout', '-q', 'main');
  const yaml = kitGit(repo, 'show', 'piece/wideawake-install:wideawake.yaml');
  const before = kitGit(repo, 'rev-parse', 'main').trim();
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file], { cwd: repo, env: { ...env, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8', timeout: 120_000 });
  assert.ok(fs.existsSync(armed), 'the checkout write was reached');
  assert.ok(r.stderr.split('\n').includes(STAND_IN_LINE), `${r.stdout}${r.stderr}`);
  assert.equal(kitGit(repo, 'rev-parse', 'main').trim(), before, "main's ref is back where it was");
});

// ---- a broken global config ----

test("with a broken global config file, land refuses with the one fixed line, not with 'not in a git repository'", () => {
  const dir = pieceRepo();
  const home = mkTmp('le-broken-');
  fs.writeFileSync(path.join(home, '.gitconfig'), '[user\n\tname = broken\n');
  const r = land(dir, PIECE, { HOME: home });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.equal(r.stderr.trim(), "land: refused: git cannot read the user's configuration");
  assert.equal(r.stdout, '');
});

// ---- broken configs, merge options and what the refusal line prints ----

const SCRIPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const [name, args] of [['check', []], ['status', ['--check']]]) {
  test(`with a broken global config file, ${name} refuses with the one fixed line and exit 2`, () => {
    const dir = makeRepo();
    const home = mkTmp('le-broken-');
    fs.writeFileSync(path.join(home, '.gitconfig'), '[user\n\tname = broken\n');
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, `${name}.mjs`), ...args], { cwd: dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), HOME: home } });
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
    assert.equal(r.stderr.trim(), `${name}: refused: git cannot read the user's configuration`);
  });
}

test("branch.main.mergeOptions=--verify-signatures in the repository config does not stop the merge", () => {
  const dir = pieceRepo();
  cfg(dir, 'branch.main.mergeOptions', '--verify-signatures');
  const r = land(dir, PIECE);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

test("branch.main.mergeOptions=-s <strategy> names no program the merge runs", () => {
  const m = markers();
  fs.copyFileSync(m.script, path.join(m.dir, 'git-merge-mark'));
  fs.chmodSync(path.join(m.dir, 'git-merge-mark'), 0o755);
  const dir = pieceRepo();
  cfg(dir, 'branch.main.mergeOptions', '-s mark');
  const r = land(dir, PIECE, { PATH: `${m.dir}:${process.env.PATH}` });
  assert.equal(m.ran(), '', 'the strategy program never ran');
  landedOrRefused(r);
});

test('landingEnv sets branch.main.mergeOptions to the empty value', () => {
  assert.equal(lastOf(landingEnv(makeRepo()), 'branch.main.mergeOptions'), '');
});

// ---- the landing merges its own way ----

test("pull.twohead=ours in the repository config does not drop the branch's changes", () => {
  const dir = pieceRepo();
  cfg(dir, 'pull.twohead', 'ours');
  succeeds(dir, PIECE);
  assert.equal(show(dir, 'HEAD', 'src/b.txt'), 'b\n');
});

test('pull.twohead=resolve does not stop a merge that is clean only when a rename is followed', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}\n`).join('');
  const changed = lines.replace('line 6\n', 'line six\n');
  const dir = pieceRepo({ extra: { 'src/long.txt': lines }, files: { 'src/long.txt': null, 'src/moved.txt': lines } });
  commit(dir, { 'src/long.txt': changed }, 'main edit');
  cfg(dir, 'pull.twohead', 'resolve');
  succeeds(dir, PIECE);
  assert.equal(show(dir, 'HEAD', 'src/moved.txt'), changed);
});

test('pull.twohead=<strategy> names no program the merge runs', () => {
  const m = markers();
  fs.copyFileSync(m.script, path.join(m.dir, 'git-merge-mark'));
  fs.chmodSync(path.join(m.dir, 'git-merge-mark'), 0o755);
  const dir = pieceRepo();
  cfg(dir, 'pull.twohead', 'mark');
  succeeds(dir, PIECE, { PATH: `${m.dir}:${process.env.PATH}` });
  assert.equal(m.ran(), '', 'the strategy program never ran');
});

test('merge.default=union in the repository config does not land a conflict', () => {
  const dir = mergeRepo({ attrs: '', sameLine: true });
  cfg(dir, 'merge.default', 'union');
  refusedWith(dir, land(dir, PIECE), /^land: refused: merging piece\/order-form into main has conflicts$/);
});

test('merge.default naming a driver of the repository config runs nothing and stops no clean merge', () => {
  const m = markers();
  const dir = mergeRepo({ attrs: '' });
  cfg(dir, 'merge.default', 'fake');
  cfg(dir, 'merge.fake.driver', `${m.script} merge`);
  succeeds(dir, PIECE);
  assert.equal(show(dir, 'HEAD', 'x.txt'), 'ONE\ntwo\nTHREE\n');
  assert.equal(m.ran(), '', 'the driver never ran');
});

test('merge=union in a tracked .gitattributes still merges both lines', () => {
  const dir = mergeRepo({ attrs: 'x.txt merge=union\n', sameLine: true });
  succeeds(dir, PIECE);
  const lines = show(dir, 'HEAD', 'x.txt').split('\n');
  assert.ok(lines.includes('ONE') && lines.includes('uno'), lines.join(' | '));
});

test("merge.renames=false is still the project's own: a moved file that main changed conflicts", () => {
  const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}\n`).join('');
  const dir = pieceRepo({ extra: { 'src/long.txt': lines }, files: { 'src/long.txt': null, 'src/moved.txt': lines } });
  commit(dir, { 'src/long.txt': lines.replace('line 6\n', 'line six\n') }, 'main edit');
  cfg(dir, 'merge.renames', 'false');
  refusedWith(dir, land(dir, PIECE), /^land: refused: merging piece\/order-form into main has conflicts$/);
});

test('merge.renormalize=true is still honoured over a change of line endings', () => {
  const dir = pieceRepo({ extra: { 'x.txt': 'a\r\nb\r\nc\r\n' }, files: { 'x.txt': 'a\r\nB\r\nc\r\n' } });
  commit(dir, { '.gitattributes': '* text=auto\n', 'x.txt': 'a\nb\nc\n' }, 'main line endings');
  refusedWith(dir, land(dir, PIECE), /^land: refused: merging piece\/order-form into main has conflicts$/);
  cfg(dir, 'merge.renormalize', 'true');
  succeeds(dir, PIECE);
  assert.equal(show(dir, 'HEAD', 'x.txt'), 'a\nB\nc\n');
});

test('merge.directoryRenames=true is still honoured: a file added to a moved folder lands in the new one', () => {
  const dir = pieceRepo({ extra: { 'old/one.txt': 'one\n', 'old/two.txt': 'two\n' }, files: { 'old/one.txt': null, 'old/two.txt': null, 'new/one.txt': 'one\n', 'new/two.txt': 'two\n' } });
  commit(dir, { 'old/three.txt': 'three\n' }, 'main adds a file');
  cfg(dir, 'merge.directoryRenames', 'true');
  const mt = spawnSync('git', ['merge-tree', '--write-tree', '--no-messages', 'main', 'piece/order-form'], { cwd: dir, encoding: 'utf8', env: landingEnv(dir) });
  assert.equal(mt.status, 0, `${mt.stdout}${mt.stderr}`);
  succeeds(dir, PIECE);
  assert.equal(show(dir, 'HEAD', 'new/three.txt'), 'three\n');
  // the landing itself writes the brief, the status files and the piece's row in the stream after the merge
  const tree = mt.stdout.trim();
  const own = [BRIEF, PRD, 'docs/product/status.json', 'docs/product/status.md'];
  const differ = sh(dir, 'diff', '--no-renames', '--name-only', tree, 'HEAD').split('\n').filter(Boolean);
  assert.deepEqual(differ.filter((p) => !own.includes(p)), []);
  assert.equal(show(dir, 'HEAD', PRD), show(dir, tree, PRD).replace('| order-form | agreed |', '| order-form | landed |'));
});

test('the refusal line is one clean line: a key holding ESC prints as one line with its middle part as *', () => {
  const dir = makeRepo();
  const c = { root: dir, config: configList(dir) };
  cfg(dir, `upstream.a${String.fromCharCode(27)}b.k`, 'v');
  const e = refusalOf(() => requireConfigSame(c));
  assert.ok(e instanceof Refusal);
  assert.doesNotMatch(e.message, /\p{Cc}/u);
  assert.match(e.message, /^refused: git's configuration changed during the landing: upstream\.\*\.k$/);
});

test('the refusal line prints a subsection holding @ or : as *, so no part of a url key leaks', () => {
  const dir = makeRepo();
  const c = { root: dir, config: configList(dir) };
  cfg(dir, 'url.https://u:t@h/.insteadof', 'x');
  const e = refusalOf(() => requireConfigSame(c));
  assert.ok(e instanceof Refusal);
  assert.doesNotMatch(e.message, /t@h|u:t/);
  assert.equal(e.message, "refused: git's configuration changed during the landing: url.*.insteadof");
});

const refusalAfterAdding = (key) => {
  const dir = makeRepo();
  const c = { root: dir, config: configList(dir) };
  cfg(dir, key, 'v');
  const e = refusalOf(() => requireConfigSame(c));
  assert.ok(e instanceof Refusal);
  return e.message;
};

test('the refusal line prints the middle part of a filter, merge or diff key whose name is plain', () => {
  const head = "refused: git's configuration changed during the landing: ";
  assert.equal(refusalAfterAdding('filter.Lfs_x-1.2.clean'), `${head}filter.Lfs_x-1.2.clean`);
  assert.equal(refusalAfterAdding('merge.ours2.driver'), `${head}merge.ours2.driver`);
  const long = 'a'.repeat(64);
  assert.equal(refusalAfterAdding(`diff.${long}.textconv`), `${head}diff.${long}.textconv`);
});

test('the refusal line prints every other middle part as *, though it holds no @ or :', () => {
  const head = "refused: git's configuration changed during the landing: ";
  const m1 = refusalAfterAdding('filter.tok~en.clean');
  assert.equal(m1, `${head}filter.*.clean`);
  assert.doesNotMatch(m1, /tok/);
  assert.equal(refusalAfterAdding(`diff.${'a'.repeat(65)}.textconv`), `${head}diff.*.textconv`);
  const m3 = refusalAfterAdding('remote.s3cr3tname.url');
  assert.equal(m3, `${head}remote.*.url`);
  assert.doesNotMatch(m3, /s3cr3t/);
  assert.equal(refusalAfterAdding('merge.a/b.driver'), `${head}merge.*.driver`);
  assert.equal(refusalAfterAdding('diff.x+y.textconv'), `${head}diff.*.textconv`);
  const other = refusalAfterAdding('upstream.s3cr3tname.k');
  assert.equal(other, `${head}upstream.*.k`);
  assert.doesNotMatch(other, /s3cr3t/);
});

test('requireConfigSame names a key that really changed: of two keys added, the first in sorted order', () => {
  const dir = makeRepo();
  const c = { root: dir, config: configList(dir) };
  cfg(dir, 'upstream.zz', '1');
  cfg(dir, 'upstream.aa', '1');
  const e = refusalOf(() => requireConfigSame(c));
  assert.equal(e?.message, "refused: git's configuration changed during the landing: upstream.aa");
});

test('requireConfigSame refuses when the landing recorded no configuration', () => {
  const dir = makeRepo();
  const e = refusalOf(() => requireConfigSame({ root: dir }));
  assert.ok(e instanceof Refusal);
  assert.equal(e.message, "refused: git's configuration changed during the landing: (unknown)");
});

test("configList names a broken repository config as the repository's, not the user's", () => {
  const dir = makeRepo();
  landingEnv(dir); // the carried values are read (and cached) while the config is sound
  fs.appendFileSync(path.join(dir, '.git', 'config'), '[broken\n');
  const e = refusalOf(() => configList(dir));
  assert.ok(e instanceof Refusal);
  assert.equal(e.message, "refused: git cannot read the repository's configuration");
});

test("a repository config git cannot read gives the old line (not in a git repository); a broken global config gives the user line", () => {
  const dir = makeRepo();
  fs.appendFileSync(path.join(dir, '.git', 'config'), '[broken\n');
  const home = mkTmp('le-fine-');
  const run = (cwd, h) => spawnSync(process.execPath, [path.join(SCRIPTS, 'check.mjs')], { cwd, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), HOME: h } });
  const repoBroken = run(dir, home);
  assert.equal(repoBroken.status, 2, `${repoBroken.stdout}${repoBroken.stderr}`);
  assert.equal(repoBroken.stderr.trim(), 'check: not in a git repository');
  const dir2 = makeRepo();
  const home2 = mkTmp('le-broken2-');
  fs.writeFileSync(path.join(home2, '.gitconfig'), '[user\n\tname = broken\n');
  const userBroken = run(dir2, home2);
  assert.equal(userBroken.status, 2, `${userBroken.stdout}${userBroken.stderr}`);
  assert.equal(userBroken.stderr.trim(), "check: refused: git cannot read the user's configuration");
});

test('a linked worktree whose main repository config is broken gives the old line, not the user line', () => {
  const dir = makeRepo();
  const wt = path.join(mkTmp('le-wt-'), 'work');
  sh(dir, 'worktree', 'add', '-q', '-b', 'side', wt);
  fs.appendFileSync(path.join(dir, '.git', 'config'), '[broken\n');
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'check.mjs')], { cwd: wt, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), HOME: mkTmp('le-fine-') } });
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.equal(r.stderr.trim(), 'check: not in a git repository');
});

test('a global config that includes an unreadable file gives the user line', () => {
  const dir = makeRepo();
  const home = mkTmp('le-inc-');
  const secret = path.join(home, 'secret.gitconfig');
  fs.writeFileSync(secret, '[user]\n\tname = x\n');
  fs.chmodSync(secret, 0o000);
  fs.writeFileSync(path.join(home, '.gitconfig'), `[include]\n\tpath = ${secret}\n`);
  try {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'check.mjs')], { cwd: dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), HOME: home } });
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
    assert.equal(r.stderr.trim(), "check: refused: git cannot read the user's configuration");
  } finally {
    fs.chmodSync(secret, 0o600);
  }
});

test("filterValues names a broken repository config as the repository's", () => {
  const dir = makeRepo();
  landingEnv(dir);
  fs.appendFileSync(path.join(dir, '.git', 'config'), '[broken\n');
  const e = refusalOf(() => filterValues(dir));
  assert.ok(e instanceof Refusal);
  assert.equal(e.message, "refused: git cannot read the repository's configuration");
});

test("a check that breaks .git/config is refused with the repository's line", () => {
  const dir = pieceRepo({ repo: { check: "printf '[broken\\n' >> .git/config" } });
  const r = land(dir, PIECE);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  // the undo runs first (the clean-up is in a finally) and cannot build its environment from the broken
  // config, so its line comes before the landing's own refusal
  // and the undo then names what it put back in the hooks folder (a list that depends on git's templates)
  const lines = r.stderr.trim().split('\n');
  assert.deepEqual(lines.slice(0, 2), [STAND_IN_LINE, "land: refused: git cannot read the repository's configuration"]);
  assert.equal(lines.length, 3, r.stderr);
  assert.match(lines[2], /^put back: /);
  assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
});
