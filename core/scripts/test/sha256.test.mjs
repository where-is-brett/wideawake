// The object format in the landing: the format of a repository is read once, a repository that sets a
// compatibility format is refused, and the landing's own temporary git directory has the repository's
// format, so a SHA-256 repository lands. Repositories here are made with `git init --object-format`,
// not through the kits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { Refusal } from '../lib/landing.mjs';
import { objectFormat, isObjectId, borrowingGitDir } from '../lib/object-format.mjs';
import {
  mkTmp, sh, write, land, refuses, succeeds, head,
  landYaml, brief, BRIEF, makeRepo, pieceRepo, turn,
} from './land-kit.mjs';
import { askMove } from './move-kit.mjs';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { initAnswers, kitGit, newRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { PROJECT_CHECK, holdScripts } from './handover-kit.mjs';
import { dirHash, versionDir, NODE_RECORD } from '../lib/version.mjs';
import { writeTree, gitIn } from './version-kit.mjs';
import { FIXTURE_YAML } from './fixture.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const COMPAT_LINE = 'refused: the repository sets extensions.compatObjectFormat; Wideawake reads one object format only';
const UNREADABLE_LINE = "refused: git cannot read the repository's configuration";
// Which of the two lines a repository-config key gives depends on how git was built: a git without
// support for a compatibility hash dies on any command in such a repository (config unreadable), and
// one with support answers the read with the value. Either way the repository is refused.
const isEitherLine = (e) => e instanceof Refusal && (e.message === COMPAT_LINE || e.message === UNREADABLE_LINE);
const COMPAT_RE = /^land: refused: the repository sets extensions\.compatObjectFormat; Wideawake reads one object format only$/;
const MODULE = fileURLToPath(new URL('../lib/object-format.mjs', import.meta.url));

// A bare repository of the given format with one commit, made with git directly.
function formatRepo(format) {
  const dir = mkTmp(`fmt-${format}-`);
  sh(dir, 'init', '-q', '-b', 'main', `--object-format=${format}`);
  sh(dir, 'config', 'user.email', 'lead@example.test');
  sh(dir, 'config', 'user.name', 'Test Lead');
  write(dir, { 'a.txt': 'a\n' });
  sh(dir, 'add', 'a.txt');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

// The kit's piece repository, made on SHA-256.
const sha256PieceRepo = ({ check }) => pieceRepo({ repo: { check, format: 'sha256' } });

// ---- objectFormat ----

test('objectFormat returns sha1 and sha256 for a repository of each', () => {
  assert.equal(objectFormat(formatRepo('sha1')), 'sha1');
  assert.equal(objectFormat(formatRepo('sha256')), 'sha256');
});

test('objectFormat refuses a repository that sets extensions.compatObjectFormat, whatever the value', () => {
  const dir = formatRepo('sha256');
  sh(dir, 'config', 'extensions.compatObjectFormat', 'sha1');
  assert.throws(() => objectFormat(dir), isEitherLine);
});

test('objectFormat refuses an empty compatibility value', () => {
  const dir = formatRepo('sha256');
  sh(dir, 'config', 'extensions.compatObjectFormat', '');
  assert.throws(() => objectFormat(dir), isEitherLine);
});

test('objectFormat: a compatibility format set only in the global config (HOME) has no effect', () => {
  const dir = formatRepo('sha256');
  const script = `import { objectFormat } from ${JSON.stringify(MODULE)}; try { console.log(objectFormat(${JSON.stringify(dir)})); } catch (e) { console.log('THROWN ' + e.constructor.name + ': ' + e.message); }`;
  const run = (home) => spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), HOME: home } });
  const without = run(mkTmp('home-'));
  const home = mkTmp('home-');
  fs.writeFileSync(path.join(home, '.gitconfig'), '[extensions]\n\tcompatObjectFormat = sha1\n');
  const r = run(home);
  // the same answer as with no setting: the global config is not read
  assert.equal(without.stdout.trim(), 'sha256', `${without.stdout}${without.stderr}`);
  assert.equal(r.stdout, without.stdout, `${r.stdout}${r.stderr}`);
});

// With the key in the repository's own config, a git built without support for a compatibility hash
// dies on every command there, so the landing may stop before it reads the format (and the kit's own
// helpers cannot read the repository). The stop is pinned exactly: exit status 2 and the one line
// `land: not in a git repository`, with main, status and the config file unchanged and no lock.
for (const [name, value] of [['sha1', 'sha1'], ['empty', '']]) {
  test(`a landing with ${name} compatibility value in the repository config stops with one line and changes nothing`, () => {
    const dir = makeRepo();
    const tip = head(dir);
    const status = sh(dir, 'status', '--porcelain', '-uall');
    const configFile = path.join(dir, '.git', 'config');
    const original = fs.readFileSync(configFile, 'utf8');
    sh(dir, 'config', 'extensions.compatObjectFormat', value);
    const withKey = fs.readFileSync(configFile, 'utf8');
    const r = land(dir, ['pages', 'Change a page']);
    const afterLanding = fs.readFileSync(configFile, 'utf8');
    // git itself refuses to `--unset` an empty value of this key, so the file is put back as it was
    fs.writeFileSync(configFile, original);
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, 'land: not in a git repository\n');
    assert.equal(afterLanding, withKey);
    assert.equal(head(dir), tip);
    assert.equal(sh(dir, 'status', '--porcelain', '-uall'), status);
    assert.equal(fs.existsSync(path.join(dir, '.git', 'land.lock')), false);
  });
}

test('a compatibility format set only in the HOME .gitconfig has no effect on a landing', () => {
  const pageLanding = () => {
    const dir = makeRepo();
    write(dir, { 'docs/product/lead.md': '# Lead\n' });
    return dir;
  };
  const home = mkTmp('home-');
  fs.writeFileSync(path.join(home, '.gitconfig'), '[extensions]\n\tcompatObjectFormat = sha1\n');
  const plain = pageLanding();
  succeeds(plain, ['pages', 'Change a page'], { HOME: mkTmp('home-') });
  const dir = pageLanding();
  succeeds(dir, ['pages', 'Change a page'], { HOME: home });
  assert.equal(sh(dir, 'rev-parse', 'HEAD^{tree}').trim(), sh(plain, 'rev-parse', 'HEAD^{tree}').trim());
});

// ---- isObjectId ----

test('isObjectId: a 40-hex id is an id for sha1 only, a 64-hex id for sha256 only', () => {
  const h40 = 'a1'.repeat(20);
  const h64 = 'b2'.repeat(32);
  assert.equal(isObjectId(h40, 'sha1'), true);
  assert.equal(isObjectId(h40, 'sha256'), false);
  assert.equal(isObjectId(h64, 'sha256'), true);
  assert.equal(isObjectId(h64, 'sha1'), false);
});

test('isObjectId: 39, 41, 63 and 65 characters are not ids for either format', () => {
  for (const n of [39, 41, 63, 65]) {
    const s = 'a'.repeat(n);
    assert.equal(isObjectId(s, 'sha1'), false, `${n} sha1`);
    assert.equal(isObjectId(s, 'sha256'), false, `${n} sha256`);
  }
});

test('isObjectId: upper case, a trailing newline, an empty string, null and a number are not ids', () => {
  const h40 = 'a1'.repeat(20);
  const h64 = 'b2'.repeat(32);
  for (const [s, f] of [[h40.toUpperCase(), 'sha1'], [h64.toUpperCase(), 'sha256'], [`${h40}\n`, 'sha1'], [`${h64}\n`, 'sha256'], ['', 'sha1'], ['', 'sha256'], [null, 'sha1'], [null, 'sha256'], [40, 'sha1'], [64, 'sha256']]) {
    assert.equal(isObjectId(s, f), false, `${JSON.stringify(s)} ${f}`);
  }
});

// ---- borrowingGitDir ----

for (const format of ['sha1', 'sha256']) {
  test(`borrowingGitDir for ${format}: the folder has that format and reads a tree of that format`, () => {
    const repo = formatRepo(format);
    const objects = sh(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').trim();
    const tree = sh(repo, 'rev-parse', 'HEAD^{tree}').trim();
    const tmp = mkTmp('borrow-');
    const gitDir = borrowingGitDir(tmp, format, objects);
    const env = { ...cleanEnvCarryingNothing(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_DIR: gitDir, GIT_INDEX_FILE: path.join(tmp, 'index') };
    const fmt = spawnSync('git', ['rev-parse', '--show-object-format'], { cwd: tmp, encoding: 'utf8', env });
    assert.equal(fmt.stdout.trim(), format, fmt.stderr);
    const rt = spawnSync('git', ['read-tree', tree], { cwd: tmp, encoding: 'utf8', env });
    assert.equal(rt.status, 0, rt.stderr);
  });
}

// ---- the landing on a SHA-256 repository ----

test('a piece landing on a SHA-256 repository whose check changes nothing lands, and main moves', () => {
  const dir = sha256PieceRepo({ check: 'exit 0' });
  assert.equal(sh(dir, 'rev-parse', '--show-object-format').trim(), 'sha256');
  const before = head(dir);
  succeeds(dir, ['piece', 'order-form']);
  assert.notEqual(head(dir), before, 'main moved');
});

test('a piece landing on a SHA-256 repository whose check changes src/a.txt is refused as having changed the checkout', () => {
  const dir = sha256PieceRepo({ check: 'echo changed > src/a.txt' });
  refuses(dir, ['piece', 'order-form'], {}, /^land: refused: the check scripts\/check changed the checkout$/);
});

// ---- a SHA-1 Wideawake with a SHA-256 project ----
// The Wideawake repository is the kit's default (SHA-1 in the default run); the project is SHA-256.
// The setups are copied from install.test.mjs and upgrade.test.mjs.

const SHA1_DEFAULT = process.env.WIDEAWAKE_KIT_FORMAT === undefined || process.env.WIDEAWAKE_KIT_FORMAT === 'sha1';
const WIDEAWAKE_FORMAT_NOTE = { skip: SHA1_DEFAULT ? false : 'the kit default is not SHA-1 in this run' };

test('install lands into a SHA-256 project from a SHA-1 Wideawake', WIDEAWAKE_FORMAT_NOTE, () => {
  const BRANCH = 'piece/wideawake-install';
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  assert.equal(kitGit(upstream, 'rev-parse', '--show-object-format').trim(), 'sha1');
  const repo = newRepo('project-', BRANCH, 'sha256');
  assert.equal(kitGit(repo, 'rev-parse', '--show-object-format').trim(), 'sha256');
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  const yaml = kitGit(repo, 'show', `${BRANCH}:wideawake.yaml`);
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stderr, '');
  assert.equal(kitGit(repo, 'rev-parse', '--show-object-format').trim(), 'sha256');
  assert.match(kitGit(repo, 'rev-parse', '--verify', 'refs/heads/main').trim(), /^[0-9a-f]{64}$/);
  assert.equal(kitGit(repo, 'symbolic-ref', '--short', 'HEAD').trim(), 'main');
  assert.equal(kitGit(repo, 'status', '--porcelain', '-uall'), '');
});

test('upgrade lands into a SHA-256 project from a SHA-1 Wideawake', WIDEAWAKE_FORMAT_NOTE, () => {
  const OLD_HASH = `sha256:${'a'.repeat(64)}`;
  const PAGE = '# Rules\n\nPlain text of the project.\n';
  const WORDS = 'Principal-words: order-form#T1: "yes" (2026-11-22)';
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.1');
  const upstream = wideawakeRepo([{ version: '0.1.1', hash: copy.hash }]);
  assert.equal(kitGit(upstream, 'rev-parse', '--show-object-format').trim(), 'sha1');
  const yaml = landYaml({ check: PROJECT_CHECK })
    .replace(/^wideawake: .*$/m, 'wideawake: 0.1.0   # pinned here')
    .replace(/^core_hash: .*$/m, `core_hash: ${OLD_HASH}  # of that version`);
  const dir = makeRepo({
    format: 'sha256',
    turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] })],
    extra: { 'wideawake.yaml': yaml, 'CLAUDE.md': placeRuleBlock(PAGE, readProject(yaml).value).value },
  });
  holdScripts(dir);
  askMove(dir, { cur: '0.1.0', to: '0.1.1', hash: copy.hash, protectedPaths: ['CLAUDE.md', 'wideawake.yaml'], name: 'order-form', day: '2026-11-22' });
  assert.equal(sh(dir, 'rev-parse', '--show-object-format').trim(), 'sha256');
  const msgs = mkTmp('msg-');
  const file = path.join(msgs, 'message.txt');
  fs.writeFileSync(file, `Move to a new version\n\n${WORDS}\n`);
  const before = head(dir);
  succeeds(dir, ['upgrade', '0.1.1', '--from', upstream, '-F', file], { HOME: home, TMPDIR: tmp });
  assert.notEqual(head(dir), before, 'main moved');
  assert.equal(sh(dir, 'rev-parse', '--show-object-format').trim(), 'sha256');
  assert.match(sh(dir, 'show', 'HEAD:wideawake.yaml'), /^wideawake: 0\.1\.1 {3}# pinned here$/m);
  assert.equal(sh(dir, 'status', '--porcelain', '-uall'), '');
});

// ---- status, check and the hand-over on SHA-256 ----
// The same records are built once on SHA-1 and once on SHA-256; the commands give the same output.
// Only the temporary paths are masked (the two repositories cannot share one); nothing else is.

const CORE_SCRIPTS = fileURLToPath(new URL('..', import.meta.url));
const HANDOVER = fileURLToPath(new URL('../handover/', import.meta.url));
const FORMATS = ['sha1', 'sha256'];

// Each [dir, label] is replaced where the text holds the dir or its real path.
function mask(text, dirs) {
  let s = text;
  for (const [dir, label] of dirs) {
    for (const p of new Set([fs.realpathSync(dir), dir])) s = s.split(p).join(label);
  }
  return s;
}

// A core command on a repository: its exit, stdout and stderr, with the repository path masked.
function coreRun(file, dir, args = []) {
  const r = spawnSync(process.execPath, [path.join(CORE_SCRIPTS, file), ...args], { cwd: dir, encoding: 'utf8', env: cleanEnvCarryingNothing() });
  assert.equal(r.error, undefined, String(r.error));
  return { status: r.status, stdout: mask(r.stdout, [[dir, '<repo>']]), stderr: mask(r.stderr, [[dir, '<repo>']]) };
}

// The same records on each format: build(dir) may then change the checkout the same way in both.
function bothFormats(options, build = () => {}) {
  return FORMATS.map((format) => {
    const dir = makeRepo({ ...options, format });
    assert.equal(sh(dir, 'rev-parse', '--show-object-format').trim(), format);
    build(dir);
    return dir;
  });
}

const RECORD_VARIANTS = [
  ['the default records', {}],
  ['a question open for the principal', { turns: [turn(1, { needs: 'Marlo', answer: '' })] }],
];

for (const [name, options] of RECORD_VARIANTS) {
  test(`status writes byte-equal status.json and status.md on SHA-1 and SHA-256: ${name}`, () => {
    const [a, b] = bothFormats(options, (dir) => {
      fs.rmSync(path.join(dir, 'docs/product/status.json'));
      fs.rmSync(path.join(dir, 'docs/product/status.md'));
    });
    const ra = coreRun('status.mjs', a);
    const rb = coreRun('status.mjs', b);
    assert.equal(ra.status, 0, `${ra.stdout}${ra.stderr}`);
    assert.deepEqual(rb, ra);
    for (const f of ['status.json', 'status.md']) {
      const ta = fs.readFileSync(path.join(a, 'docs/product', f), 'utf8');
      const tb = fs.readFileSync(path.join(b, 'docs/product', f), 'utf8');
      assert.ok(ta.length > 0, f);
      assert.equal(tb, ta, f);
    }
  });
}

// `check` also wants the rule block in CLAUDE.md, as the project file generates it.
const CHECK_OPTIONS = { extra: { 'CLAUDE.md': placeRuleBlock('# Rules\n\nPlain text of the project.\n', readProject(landYaml()).value).value } };
const CHECK_VARIANTS = [
  ['clean', CHECK_OPTIONS, () => {}, 0],
  ['a status file that differs from a fresh run', CHECK_OPTIONS, (dir) => fs.appendFileSync(path.join(dir, 'docs/product/status.md'), 'drift\n'), 1],
  ['a broken record', CHECK_OPTIONS, (dir) => write(dir, { [BRIEF]: brief({ state: 'bogus' }) }), null],
];

for (const [name, options, build, expected] of CHECK_VARIANTS) {
  for (const [command, file, args] of [['status --check', 'status.mjs', ['--check']], ['check', 'check.mjs', []]]) {
    test(`${command} gives the same stdout, stderr and exit on SHA-1 and SHA-256: ${name}`, () => {
      const [a, b] = bothFormats(options, build);
      const ra = coreRun(file, a, args);
      const rb = coreRun(file, b, args);
      if (expected !== null) assert.equal(ra.status, expected, `${ra.stdout}${ra.stderr}`);
      else assert.notEqual(ra.status, 0, `${ra.stdout}${ra.stderr}`);
      assert.deepEqual(rb, ra);
    });
  }
}

// The hand-over's scripts, set up as handover.test.mjs sets them up: an installed version holding
// stub entries, the Node record, and a project repository (of the given format) with the project
// file and the script committed on main.
const stub = (entry) =>
  `const i = process.argv.indexOf('--exit');\n` +
  `process.stdout.write(JSON.stringify({ entry: ${JSON.stringify(entry)}, argv: process.argv.slice(2), cwd: process.cwd(), env: process.env, url: import.meta.url }));\n` +
  `process.exit(i >= 0 ? Number(process.argv[i + 1]) : 0);\n`;
const STUB_TREE = {
  'core/scripts/status.mjs': stub('status'),
  'core/scripts/land.mjs': stub('land'),
  'core/scripts/check.mjs': stub('check'),
  'core/pages/method.md': 'How the tea stand keeps its books.\n',
  '.hidden': 'kept out of sight\n',
  'bin/run': { text: '#!/bin/sh\necho hi\n', mode: 0o755 },
};
const yamlFor = (version, hash) => FIXTURE_YAML.replace(/^wideawake: .*$/m, `wideawake: ${version}`).replace(/^core_hash: .*$/m, `core_hash: ${hash}`);

function handoverSetup({ entry, format, yaml }) {
  const version = '0.1.0';
  const home = mkTmp('handover-home-');
  const tmpdir = mkTmp('handover-tmpdir-');
  const project = mkTmp('handover-project-');
  const vdir = versionDir(home, version);
  writeTree(vdir, STUB_TREE);
  fs.writeFileSync(path.join(home, NODE_RECORD), fs.realpathSync(process.execPath) + '\n');
  const installed = dirHash(vdir).hash;
  writeTree(project, {
    'wideawake.yaml': yaml ? yaml(installed) : yamlFor(version, installed),
    [`scripts/${entry}`]: { text: fs.readFileSync(path.join(HANDOVER, entry), 'utf8'), mode: 0o755 },
  });
  gitIn(project, 'init', `--object-format=${format}`);
  gitIn(project, 'add', '.');
  gitIn(project, 'commit', '-m', 'first');
  assert.equal(gitIn(project, 'rev-parse', '--show-object-format').trim(), format);
  const run = (args) => {
    const env = { HOME: home, TMPDIR: tmpdir, PATH: '/usr/bin:/bin' };
    const r = spawnSync(path.join(project, 'scripts', entry), args, { cwd: project, env, encoding: 'utf8', timeout: 60_000 });
    const dirs = [[home, '<home>'], [tmpdir, '<tmpdir>'], [project, '<project>']];
    // the private copy's folder name ends in six random characters
    const m = (t) => mask(t, dirs).replace(/wideawake\.[A-Za-z0-9]{6}/g, 'wideawake.<random>');
    return { status: r.status, stdout: m(r.stdout), stderr: m(r.stderr), leftovers: fs.readdirSync(tmpdir).filter((n) => n.startsWith('wideawake.')) };
  };
  return { run };
}

// The real core through the hand-over: a version copy of this checkout's core, a project that init
// and `land install` made (so scripts/status and scripts/check are the installed hand-over scripts),
// then `scripts/status --check` and `scripts/check` from it. Setup copied from the install row above
// and from install.test.mjs.
function installedProject(format) {
  const BRANCH = 'piece/wideawake-install';
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = newRepo('project-', BRANCH, format);
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${kitGit(repo, 'show', `${BRANCH}:wideawake.yaml`)}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const landed = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(landed.status, 0, `install: exit ${landed.status}, stderr ${landed.stderr}`);
  assert.equal(kitGit(repo, 'rev-parse', '--show-object-format').trim(), format);
  const dirs = [[home, '<home>'], [tmp, '<tmpdir>'], [repo, '<project>'], [upstream, '<wideawake>']];
  const run = (entry, args) => {
    const r = spawnSync(path.join(repo, 'scripts', entry), args, { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
    const m = (t) => mask(t, dirs).replace(/wideawake\.[A-Za-z0-9]{6}/g, 'wideawake.<random>');
    return { status: r.status, stdout: m(r.stdout), stderr: m(r.stderr), leftovers: fs.readdirSync(tmp).filter((n) => n.startsWith('wideawake.')) };
  };
  return { run };
}

for (const [command, entry, args] of [['scripts/status --check', 'status', ['--check']], ['scripts/check', 'check', []]]) {
  test(`the real core through the hand-over's ${command} gives the same stdout, stderr and exit on a SHA-1 and a SHA-256 project`, () => {
    const [a, b] = FORMATS.map((format) => installedProject(format));
    const ra = a.run(entry, args);
    const rb = b.run(entry, args);
    assert.equal(ra.status, 0, `${ra.stdout}${ra.stderr}`);
    assert.deepEqual(ra.leftovers, []);
    assert.deepEqual(rb, ra);
  });
}

for (const entry of ['status', 'check']) {
  test(`the hand-over's ${entry} gives the same stdout, stderr and exit on a SHA-1 and a SHA-256 project`, () => {
    const [a, b] = FORMATS.map((format) => handoverSetup({ entry, format }));
    for (const args of [[], ['--check', 'a b', ''], ['--exit', '4']]) {
      const ra = a.run(args);
      const rb = b.run(args);
      assert.equal(ra.status, args[0] === '--exit' ? 4 : 0, `${args}: ${ra.stdout}${ra.stderr}`);
      assert.ok(ra.stdout.includes(`"entry":"${entry}"`), ra.stdout);
      assert.deepEqual(rb, ra, `${args}`);
      assert.deepEqual(ra.leftovers, []);
    }
  });

  test(`the hand-over's ${entry} refuses a differing hash in the same words on a SHA-1 and a SHA-256 project`, () => {
    const other = `sha256:${'b'.repeat(64)}`;
    const [a, b] = FORMATS.map((format) => handoverSetup({ entry, format, yaml: () => yamlFor('0.1.0', other) }));
    const ra = a.run([]);
    const rb = b.run([]);
    assert.equal(ra.status, 3, `${ra.stdout}${ra.stderr}`);
    assert.ok(ra.stderr.includes("the installed copy's hash differs"), ra.stderr);
    assert.deepEqual(rb, ra);
  });
}
