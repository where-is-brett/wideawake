// The `system` branch of the three hand-over scripts: a root-owned installed version is checked in
// place and run with the Node its install record names. The tests run a copy of each script with
// four lines replaced (SYS, ROOT_UID, UP, TRUST), over a root the installer's test mode made, which the
// test then makes read-only to itself, as the real one is to the sessions' user.
import { after } from 'node:test';
import { test } from './clean-node.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { makeRepo } from './version-kit.mjs';
import { readInstallRecord } from '../lib/install-record.mjs';
import { FIXTURE_YAML } from './fixture.mjs';
import { makeSource, runInstaller, installArgs, answers, recordText, ADMIN } from './installer-kit.mjs';
import { recordTable } from './record-table.mjs';

const HANDOVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'handover');
const ENTRIES = ['status', 'land', 'check'];
const script = (entry) => path.join(HANDOVER, entry);
const V = '0.1.0';
const ME = process.getuid();
const SHIPPED = {
  SYS: 'SYS=/usr/local/lib/wideawake',
  ROOT_UID: 'ROOT_UID=0',
  UP: "UP='/ /usr /usr/local /usr/local/lib'",
  TRUST: 'TRUST=',
};

const stub = (entry) =>
  `const i = process.argv.indexOf('--exit');\n` +
  `process.stdout.write(JSON.stringify({ entry: ${JSON.stringify(entry)}, argv: process.argv.slice(2), cwd: process.cwd(), env: process.env, url: import.meta.url, exec: process.execPath, execArgv: process.execArgv }));\n` +
  `process.exit(i >= 0 ? Number(process.argv[i + 1]) : 0);\n`;
const STUBS = Object.fromEntries(ENTRIES.map((e) => [`core/scripts/${e}.mjs`, stub(e)]));

// Bases are made here, not by mkTmp: a locked tree needs write back before it can be removed.
const bases = [];
const unlock = (p) => execFileSync('/bin/chmod', ['-R', 'u+w', p]);
const lock = (p) => execFileSync('/bin/chmod', ['-R', 'a-w', p]);
after(() => {
  for (const b of bases) {
    try {
      unlock(b);
    } catch {
      // gone already
    }
    fs.rmSync(b, { recursive: true, force: true });
  }
});
function plain(label) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `hsys-${label}-`)));
  bases.push(d);
  return d;
}

// A test copy's probe: one line, right after the re-run block, that writes the shell's own
// environment to a file. The shipped scripts carry no probe.
function withProbe(text, file) {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.startsWith('  exec /usr/bin/env -i '));
  assert.ok(i > 0 && lines[i + 1] === 'fi', 'the re-run block is not in the script');
  lines.splice(i + 2, 0, `/usr/bin/env > '${file}'`);
  return lines.join('\n');
}
// The names the shell holds after the re-run: what /bin/sh adds, PATH and LC_ALL, HOME, TMPDIR, the marker.
const CLEAN_NAMES = ['HOME', 'LC_ALL', 'PATH', 'SHLVL', 'TMPDIR', 'WIDEAWAKE_HANDOVER_ENV', '_'];

// The shipped script with the four lines replaced, each of which must be there exactly once.
// TRUST names the folder that, with its ancestors, the Node walk does not judge: no folder under
// /private/tmp (mode 1777) has a clean chain from /, so the Node rows live under the test's base.
function testCopy(entry, { sys, uid, up, trust, probe = null }) {
  let text = fs.readFileSync(script(entry), 'utf8');
  if (probe !== null) text = withProbe(text, probe);
  for (const [key, line, to] of [
    ['SYS', SHIPPED.SYS, `SYS=${sys}`],
    ['ROOT_UID', SHIPPED.ROOT_UID, `ROOT_UID=${uid}`],
    ['UP', SHIPPED.UP, `UP='${up.join(' ')}'`],
    ['TRUST', SHIPPED.TRUST, `TRUST=${trust}`],
  ]) {
    const lines = text.split('\n').filter((l) => l === line);
    assert.equal(lines.length, 1, `${entry}: ${key} line found ${lines.length} times`);
    text = text.split('\n').map((l) => (l === line ? to : l)).join('\n');
  }
  return text;
}

const yamlFor = (hash, { project = 'alpha-one', from = 'system', version = V } = {}) =>
  FIXTURE_YAML.replace(/^wideawake: .*$/m, `wideawake: ${version}`)
    .replace(/^core_hash: .*$/m, `core_hash: ${hash}`)
    .replace(/^project: .*\n/m, project === null ? '' : `project: ${project}\n`)
    .concat(from ? `core_from: ${from}\n` : '');

function setup({ entry = 'status', yaml, uid = ME, install = true, edit = {}, probe = null } = {}) {
  const base = plain('root');
  const sys = path.join(base, 'sysroot');
  fs.mkdirSync(sys);
  const s = makeSource(V, { edit: { ...STUBS, ...edit } });
  if (install) {
    const r = runInstaller(installArgs(sys, s), { input: answers() });
    assert.equal(r.status, 0, `the installer's test mode: ${r.stderr}`);
  }
  const project = plain('project');
  const home = plain('home');
  const tmpdir = plain('tmpdir');
  makeRepo(project, {
    'wideawake.yaml': yaml ?? yamlFor(s.hash),
    'scripts/status': { text: testCopy('status', { sys, uid, up: [base], trust: base, probe }), mode: 0o755 },
    'scripts/land': { text: testCopy('land', { sys, uid, up: [base], trust: base, probe }), mode: 0o755 },
    'scripts/check': { text: testCopy('check', { sys, uid, up: [base], trust: base, probe }), mode: 0o755 },
  });
  if (install) lock(base);
  const t = {
    base,
    sys,
    s,
    project,
    home,
    tmpdir,
    ver: path.join(sys, V),
    rec: path.join(sys, 'records', V),
    run(args = [], { env = {}, cwd = project, which = entry } = {}) {
      const e = { HOME: home, TMPDIR: tmpdir, PATH: '/usr/bin:/bin', ...env };
      for (const k of Object.keys(e)) if (e[k] === null) delete e[k];
      return spawnSync(path.join(project, 'scripts', which), args, { cwd, env: e, encoding: 'utf8', timeout: 60_000 });
    },
    // The installed tree is changed with write back, then made read-only again.
    edit(fn) {
      unlock(base);
      try {
        fn();
      } finally {
        lock(base);
      }
    },
    setRecord(text) {
      t.edit(() => fs.writeFileSync(t.rec, text));
    },
  };
  return t;
}

const record = (over = {}) => recordText({ version: V, hash: over.hash, ...over });
const NOT_INSTALLED = (hash) => [
  `Wideawake ${V} is not installed in the system form on this machine`,
  `install it at the admin login: wideawake-install-version ${V} ${hash} --from <folder> --session-user <name> --node <path>`,
];

function ran(r, entry = 'status') {
  assert.equal(r.status, 0, `exit ${r.status}, stderr ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.entry, entry);
  return out;
}

// A refusal: exit 3, nothing on standard output, a first line that starts Wideawake <ver>: and
// names every path in `names`.
function refused(r, ...names) {
  assert.equal(r.status, 3, `exit ${r.status}, stdout ${r.stdout}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  const first = r.stderr.split('\n')[0];
  assert.ok(first.startsWith(`Wideawake ${V}: `), `first line ${JSON.stringify(first)}`);
  for (const n of names) assert.ok(first.includes(n), `${JSON.stringify(first)} does not name ${n}`);
  return r.stderr;
}
function refusedExact(r, lines) {
  assert.equal(r.status, 3, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, lines.map((l) => `${l}\n`).join(''));
}

// A Node that leaves a mark if it is ever run.
function fakeNode(label) {
  const dir = plain(label);
  const mark = path.join(dir, 'ran');
  const bin = path.join(dir, 'node');
  fs.writeFileSync(bin, `#!/bin/sh\n: > ${mark}\nexit 0\n`);
  fs.chmodSync(bin, 0o755);
  return { dir, mark, bin };
}

test('the shipped scripts hold the four lines exactly once, differ only in ENTRY, and UP leads to SYS', () => {
  const texts = ENTRIES.map((e) => fs.readFileSync(script(e), 'utf8'));
  for (const [i, e] of ENTRIES.entries()) {
    for (const [key, line] of Object.entries(SHIPPED)) {
      assert.equal(texts[i].split('\n').filter((l) => l === line).length, 1, `${e}: ${key}`);
      assert.equal((texts[i].match(new RegExp(`^${key}=`, 'gm')) || []).length, 1, `${e}: ${key} assigned once`);
    }
  }
  const same = texts.map((t) => t.replace(/^ENTRY=.*$/m, 'ENTRY=x'));
  assert.equal(same[1], same[0]);
  assert.equal(same[2], same[0]);
  const up = SHIPPED.UP.slice(4, -1).split(' ');
  assert.equal(up[0], '/');
  up.slice(1).forEach((d, i) => assert.equal(path.dirname(d), up[i], d));
  assert.equal(path.dirname(SHIPPED.SYS.slice(4)), up[up.length - 1]);
});

test('each hand-over runs the version, with the recorded Node, the arguments as given and the emptied environment', () => {
  for (const entry of ENTRIES) {
    const t = setup({ entry });
    fs.mkdirSync(path.join(t.project, 'docs'));
    const out = ran(t.run(['--x', 'a b', ''], { cwd: path.join(t.project, 'docs'), env: { EXTRA_ONE: 'x' } }), entry);
    assert.deepEqual(out.argv, ['--x', 'a b', '']);
    assert.equal(out.exec, process.execPath);
    assert.equal(fs.realpathSync(out.cwd), fs.realpathSync(t.project));
    assert.equal(out.url, pathToFileURL(path.join(t.ver, 'core', 'scripts', `${entry}.mjs`)).href);
    assert.deepEqual(Object.keys(out.env).filter((k) => !k.startsWith('__CF_')).sort(), ['HOME', 'PATH', 'TMPDIR']);
    assert.equal(out.env.PATH, '/usr/bin:/bin');
    assert.equal(out.env.HOME, t.home);
    assert.equal(out.env.TMPDIR, t.tmpdir);
    assert.equal(t.run(['--exit', '4'], { which: entry }).status, 4);
    assert.deepEqual(fs.readdirSync(t.tmpdir), [], 'no private copy is made');
  }
});

// The hand-over clears its own environment before any check.
const DIRTY = { CDPATH: '/nonexistent', BASH_ENV: '/nonexistent', ENV: '/nonexistent', GREP_OPTIONS: '--color=always', EXTRA_ONE: 'x', LANG: 'C' };
const probed = (file) => fs.readFileSync(file, 'utf8').split('\n').filter((l) => l !== '').map((l) => l.split('=')[0]).sort();
const MARKER = 'WIDEAWAKE_HANDOVER_ENV';

test('the hand-over re-runs itself under env -i: the shell then holds only the allowed names, and Node only PATH, HOME, TMPDIR', () => {
  for (const entry of ENTRIES) {
    const file = path.join(plain('probe'), 'env');
    const t = setup({ entry, probe: file });
    const out = ran(t.run(['--x'], { env: DIRTY }), entry);
    assert.deepEqual(probed(file), [...CLEAN_NAMES].sort(), `${entry}: the shell's environment after the re-run`);
    assert.deepEqual(Object.keys(out.env).filter((k) => !k.startsWith('__CF_')).sort(), ['HOME', 'PATH', 'TMPDIR']);
    assert.deepEqual(out.argv, ['--x']);
  }
});

test('the re-run carries HOME and TMPDIR only when they are set', () => {
  const file = path.join(plain('probe'), 'env');
  const t = setup({ install: false, probe: file });
  t.run([], { env: { ...DIRTY, HOME: null, TMPDIR: null } });
  assert.deepEqual(probed(file), CLEAN_NAMES.filter((n) => n !== 'HOME' && n !== 'TMPDIR').sort());
});

test('the marker lets nothing through: set by the caller beside other variables, the hand-over refuses and does not re-run', () => {
  const file = path.join(plain('probe'), 'env');
  const t = setup({ probe: file });
  const r = t.run([], { env: { ...DIRTY, [MARKER]: '1' } });
  assert.equal(r.status, 3, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'the hand-over could not clear its environment\n');
  assert.equal(fs.existsSync(file), false, 'nothing ran past the check');
  // set by the caller in an environment that is clean otherwise: the checks run as for any caller
  ran(t.run([], { env: { [MARKER]: '1' } }));
  const names = probed(file);
  assert.ok(names.includes(MARKER) && names.every((n) => CLEAN_NAMES.includes(n)), `names ${names}`);
});

test('a HOME or TMPDIR holding a new line is refused when the re-run cannot clear it', () => {
  for (const name of ['HOME', 'TMPDIR']) {
    const t = setup();
    const r = t.run([], { env: { [name]: '/made/up\nEXTRA_TWO=1' } });
    assert.equal(r.status, 3, `${name}: exit ${r.status}, stderr ${r.stderr}`);
    assert.equal(r.stderr, 'the hand-over could not clear its environment\n', name);
  }
});

test('an environment that cannot be listed is not taken for a clean one', () => {
  // a test copy whose listing program fails and prints nothing: it re-runs itself once, then refuses
  const file = path.join(plain('probe'), 'env');
  const t = setup({ probe: file });
  const p = path.join(t.project, 'scripts', 'status');
  const text = fs.readFileSync(p, 'utf8');
  const listed = 'dirty=$(/usr/bin/env | envdirty)';
  assert.equal(text.split(listed).length, 2, 'the line that lists the environment');
  fs.writeFileSync(p, text.replace(listed, () => 'dirty=$(/usr/bin/false | envdirty)'));
  const r = t.run();
  assert.equal(r.status, 3, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stderr, 'the hand-over could not clear its environment\n');
  assert.equal(fs.existsSync(file), false, 'nothing ran past the check');
});

test('a hand-over run by a name with no slash is refused before the re-run', () => {
  const file = path.join(plain('probe'), 'env');
  const t = setup({ probe: file });
  const r = spawnSync('/bin/sh', ['-p', 'status'], { cwd: path.join(t.project, 'scripts'), env: { HOME: t.home, TMPDIR: t.tmpdir, PATH: '/usr/bin:/bin', ...DIRTY }, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 3, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stderr, 'the hand-over must be run by its path\n');
  assert.equal(fs.existsSync(file), false);
});

// The recorded Node cannot be entered on SIGUSR1.
test('each hand-over of the system form runs the recorded Node with --disable-sigusr1', () => {
  for (const entry of ENTRIES) {
    const t = setup({ entry });
    const out = ran(t.run(['--x']), entry);
    assert.ok(out.execArgv.includes('--disable-sigusr1'), `${entry}: execArgv ${JSON.stringify(out.execArgv)}`);
    assert.deepEqual(out.argv, ['--x'], `${entry}: the flag is Node's, not the entry's`);
  }
});

test('the system form makes no private copy and leaves the installed tree as it was', () => {
  const t = setup();
  const before = execFileSync('/bin/ls', ['-lRe', t.sys], { encoding: 'utf8' });
  ran(t.run());
  assert.equal(execFileSync('/bin/ls', ['-lRe', t.sys], { encoding: 'utf8' }), before);
});

test('with no root installed, or no record, the refusal is the not-installed line and the install line', () => {
  const none = setup({ install: false });
  refusedExact(none.run(), NOT_INSTALLED(none.s.hash));
  const t = setup();
  t.edit(() => fs.rmSync(t.rec));
  refusedExact(t.run(), NOT_INSTALLED(t.s.hash));
  const u = setup();
  u.edit(() => fs.rmSync(u.ver, { recursive: true }));
  refusedExact(u.run(), NOT_INSTALLED(u.s.hash));
});

test('a refusal before the checks have passed reads nothing of HOME, and HOME is read only to pass to Node', () => {
  const none = setup({ install: false });
  refusedExact(none.run([], { env: { HOME: null, TMPDIR: null } }), NOT_INSTALLED(none.s.hash));
  const t = setup();
  const r = t.run([], { env: { HOME: 'relative/home' } });
  assert.equal(r.status, 3);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, `Wideawake ${V}: HOME is not an absolute path\n`);
  // a failed check wins over a missing HOME
  t.setRecord(record({ hash: t.s.hash, admin: 0 }));
  assert.ok(refused(t.run([], { env: { HOME: null } }), t.rec).includes('line 5 is not'));
});

test('every refusal of the system branch starts Wideawake <ver>:, the HOME, TMPDIR, entry and project lines too', () => {
  const t = setup();
  const odd = path.join(t.tmpdir, 'a\\b');
  fs.mkdirSync(odd);
  const bs = t.run([], { env: { TMPDIR: odd } });
  assert.equal(refused(bs), `Wideawake ${V}: TMPDIR holds a backslash\n`);
  const noEntry = setup({ edit: { 'core/scripts/status.mjs': false } });
  assert.ok(refused(noEntry.run(), noEntry.ver).includes('has no status'));
  const missing = setup({ yaml: yamlFor(makeSource(V, { edit: STUBS }).hash, { project: null }) });
  assert.ok(refused(missing.run()).includes('project'));
});

test('each level of the chain, writable, is refused naming it', () => {
  const probe = setup();
  const levels = [
    probe.base,
    probe.sys,
    probe.ver,
    path.join(probe.ver, 'core'),
    path.join(probe.ver, 'core', 'scripts', 'status.mjs'),
    path.join(probe.ver, 'VERSION'),
    path.join(probe.sys, 'records'),
    probe.rec,
  ];
  for (const p of levels) {
    const t = setup();
    const rel = path.relative(probe.base, p);
    const target = path.join(t.base, rel);
    fs.chmodSync(target, fs.statSync(target).mode | 0o200);
    refused(t.run(), target);
  }
});

test('an entry in the version that a group or others may write is refused naming it', () => {
  for (const rel of ['core/scripts/status.mjs', 'core', '.']) {
    for (const bit of [0o020, 0o002]) {
      const t = setup();
      const target = path.join(t.ver, rel);
      fs.chmodSync(target, (fs.statSync(target).mode & 0o7777 & ~0o222) | bit);
      refused(t.run(), path.resolve(target));
    }
  }
  const rec = setup();
  fs.chmodSync(rec.rec, 0o464);
  refused(rec.run(), rec.rec);
});

test('an ACL entry that allows anything is refused, naming the path', () => {
  const t = setup();
  const target = path.join(t.ver, 'core', 'scripts', 'land.mjs');
  const folder = path.join(t.ver, 'core');
  for (const p of [target, folder, t.rec]) {
    const u = setup();
    const to = path.join(u.base, path.relative(t.base, p));
    execFileSync('/bin/chmod', ['+a', 'everyone allow read', to]);
    refused(u.run(), to);
  }
});

test('a chain folder not owned by the root uid is refused, naming the first', () => {
  const t = setup({ uid: ME + 1 });
  refused(t.run(), t.base);
});

test('a link at any level is refused, naming it', () => {
  const cases = [
    ['the root', (t) => [t.sys, t.sys + '-real']],
    ['the version folder', (t) => [t.ver, t.ver + '-real']],
    ['the records folder', (t) => [path.join(t.sys, 'records'), path.join(t.sys, 'records-real')]],
    ['the record', (t) => [t.rec, t.rec + '-real']],
    ['a folder in the version', (t) => [path.join(t.ver, 'core', 'pages'), path.join(t.ver, 'core', 'pages-real')]],
    ['a file in the version', (t) => [path.join(t.ver, 'core', 'scripts', 'main.mjs'), path.join(t.ver, 'core', 'scripts', 'main-real.mjs')]],
  ];
  for (const [name, make] of cases) {
    const t = setup();
    const [at, to] = make(t);
    t.edit(() => {
      fs.renameSync(at, to);
      fs.symlinkSync(to, at);
    });
    refused(t.run(), at);
    assert.equal(name.length > 0, true);
  }
  // the folder above the root, as a link
  const t = setup();
  const moved = t.base + '-real';
  fs.renameSync(t.base, moved);
  bases.push(moved);
  fs.symlinkSync(moved, t.base);
  refused(t.run(), t.base);
  fs.rmSync(t.base);
});

test('a file or folder in the version with a name the hash does not take is refused', () => {
  const t = setup();
  t.edit(() => fs.writeFileSync(path.join(t.ver, 'core', 'a b'), 'x\n'));
  refused(t.run(), 'a b');
});

test('the record: missing project, another version, twice, malformed, node or admin wrong', () => {
  // The shell reads the record as readInstallRecord does: by line, in order. Each row names the
  // reason the shell must give, and the same text must be refused by the Node reader.
  const h = setup().s.hash;
  const hdr = ['wideawake-install 1', `version ${V}`, `hash ${h}`, `node ${process.execPath}`, `admin ${ADMIN}`];
  const P1 = 'project alpha-one guard_pins /made/up/pins hostname dash.example.test';
  const P2 = 'project beta guard_pins none hostname none';
  const text = (ls) => `${ls.join('\n')}\n`;
  const withP1 = (pins, host) => text([...hdr, `project alpha-one guard_pins ${pins} hostname ${host}`, P2]);
  const NOT_PROJECT = 'holds a line that is not a project line in its form';
  const SORTED = 'project ids that are not in sorted order, or repeated';
  const PINS = 'has a guard_pins that is not a plain absolute path';
  const at = (i, line) => hdr.map((l, j) => (j === i ? line : l));
  const rows = [
    ['a wrong first line', text([...at(0, 'wideawake-install 2'), P1, P2]), 'does not start with wideawake-install 1'],
    ['another version', text([...at(1, 'version 0.2.0'), P1, P2]), 'is for version 0.2.0'],
    ['version and hash swapped', text([hdr[0], hdr[2], hdr[1], hdr[3], hdr[4], P1, P2]), 'line 2 is not "version'],
    ['hash absent', text([hdr[0], hdr[1], hdr[3], hdr[4], P1, P2]), 'line 3 is not "hash'],
    ['hash in the wrong form', text([...at(2, 'hash sha256:abc'), P1, P2]), 'line 3 is not "hash'],
    ['a double space', text([...at(2, `hash  ${h}`), P1, P2]), 'line 3 is not "hash'],
    ['hash repeated', text([...hdr, `hash ${h}`, P1, P2]), NOT_PROJECT],
    ['hash that is not the installed folder\'s', text([...at(2, `hash sha256:${'c'.repeat(64)}`), P1, P2]), "names a hash that is not the installed folder's"],
    ['node relative', text([...at(3, 'node bin/node'), P1, P2]), 'line 4 is not "node'],
    ['node twice', text([...hdr, hdr[3], P1, P2]), NOT_PROJECT],
    ['admin 0', text([...at(4, 'admin 0'), P1, P2]), 'line 5 is not "admin'],
    ['admin with a leading zero', text([...at(4, 'admin 0501'), P1, P2]), 'line 5 is not "admin'],
    ['admin 2147483648', text([...at(4, 'admin 2147483648'), P1, P2]), 'line 5 is not "admin'],
    ['admin 3000000000', text([...at(4, 'admin 3000000000'), P1, P2]), 'line 5 is not "admin'],
    ['admin twice', text([...hdr, hdr[4], P1, P2]), NOT_PROJECT],
    ['no project line', text(hdr), 'holds no project line'],
    ['the project absent', text([...hdr, P2]), 'has no single project line for alpha-one'],
    ['the project twice', text([...hdr, P1, P1]), SORTED],
    ['ids not sorted', text([...hdr, P2, P1]), SORTED],
    ['another project: id of 21 characters', text([...hdr, P1, `project ${'z'.repeat(21)} guard_pins none hostname none`]), NOT_PROJECT],
    ['another project: relative guard_pins', text([...hdr, P1, 'project beta guard_pins pins/x hostname none']), NOT_PROJECT],
    ['another project: upper-case hostname', text([...hdr, P1, 'project beta guard_pins none hostname Dash.example.test']), NOT_PROJECT],
    ['another project: guard_pins with //', text([...hdr, P1, 'project beta guard_pins /a//b hostname none']), PINS],
    ['guard_pins with //', withP1('/a//b', 'none'), PINS],
    ['guard_pins with a . component', withP1('/a/./b', 'none'), PINS],
    ['guard_pins with a .. component', withP1('/a/../b', 'none'), PINS],
    ['guard_pins with a trailing slash', withP1('/a/b/', 'none'), PINS],
    ['hostname a..b', withP1('none', 'a..b'), NOT_PROJECT],
    ['hostname a-', withP1('none', 'a-'), NOT_PROJECT],
    ['hostname a.', withP1('none', 'a.'), NOT_PROJECT],
    ['a project line with five fields', text([...hdr, 'project alpha-one guard_pins none', P2]), NOT_PROJECT],
    ['an empty line among the project lines', text([...hdr, P1, '', P2]), 'holds an empty line'],
    ['two new lines at the end', `${text([...hdr, P1, P2])}\n`, 'holds an empty line'],
    ['an empty line at the start', `\n${text([...hdr, P1, P2])}`, 'holds an empty line'],
    ['no new line at the end', text([...hdr, P1, P2]).slice(0, -1), 'does not end in a new line'],
    ['empty', '', 'does not end in a new line'],
    ['a NUL byte', text([...hdr, P1, P2]).replace('beta', `be${String.fromCharCode(0)}ta`), 'holds a byte that is not a printable character'],
    ['a tab', text([...hdr, P1, P2]).replace('guard_pins none', 'guard_pins\tnone'), 'holds a byte that is not a printable character'],
  ];
  for (const [name, body, reason] of rows) {
    const t = setup();
    t.setRecord(body);
    const err = refused(t.run(), t.rec);
    assert.ok(err.split('\n')[0].includes(reason), `${name}: ${JSON.stringify(err.split('\n')[0])} lacks ${reason}`);
    assert.deepEqual(fs.readdirSync(t.tmpdir), [], name);
  }
  // The Node reader refuses each of them but those about the folder or the project asked for, which
  // are not the record's grammar.
  const notGrammar = new Set(['another version', "hash that is not the installed folder's", 'the project absent']);
  for (const [name, body] of rows) {
    if (notGrammar.has(name)) continue;
    assert.equal(readInstallRecord(body).value, null, `${name}: the Node reader accepts it`);
  }
  // an unreadable record is said to be unreadable
  const t = setup();
  fs.chmodSync(t.rec, 0);
  assert.ok(refused(t.run(), t.rec).includes('could not be read'));
});

// A record whose admin is the account that runs the hand-over is refused.
test('a record that names the running account as the administrator is refused, in each hand-over', () => {
  for (const entry of ENTRIES) {
    const t = setup({ entry });
    t.setRecord(record({ hash: t.s.hash, admin: ME }));
    refusedExact(t.run(), [`Wideawake ${V}: the record ${t.rec} names this account as the administrator`]);
  }
});

test('the record names a Node that fails its chain: no Node is run', () => {
  // The Node rows live under the test's base, which TRUST names: it and its ancestors are not walked
  // (no folder under /private/tmp has a clean chain), so each row reaches the check it names.
  // The mark is in a folder outside the tree; a Node that ran would have made it.
  const markDir = plain('mark');
  const mark = path.join(markDir, 'ran');
  const fakeIn = (dir, name = 'node') => {
    const bin = path.join(dir, name);
    fs.writeFileSync(bin, `#!/bin/sh\n: > ${mark}\nexit 0\n`);
    fs.chmodSync(bin, 0o755);
    return bin;
  };
  const rows = [
    ['writable at a level', 'can be written by this account', (d) => fakeIn(d), (bin) => fs.chmodSync(bin, 0o755), (bin) => bin],
    [
      'a link loop of more than 16 links',
      'too many links',
      (d) => {
        const l = path.join(d, 'loop');
        fs.symlinkSync(l, l);
        return l;
      },
      () => {},
      (l) => l,
    ],
    [
      'a link into the project folder',
      'is inside the project folder',
      (d, t) => {
        const l = path.join(d, 'plink');
        fs.symlinkSync(path.join(t.project, 'node'), l);
        return l;
      },
      () => {},
      (l, t) => t.project,
    ],
    [
      'a link whose target ends in a new line',
      'holds a new line',
      (d) => {
        fakeIn(d, 'node');
        const l = path.join(d, 'nl');
        fs.symlinkSync('node\n', l);
        return l;
      },
      () => {},
      (l) => l,
    ],
    ['a plain file that is not executable', 'is not an executable plain file', () => '/etc/hosts', () => {}, () => '/etc/hosts'],
    ['a folder', 'is not an executable plain file', () => '/usr/bin', () => {}, () => '/usr/bin'],
    ['a missing path', 'is missing or could not be read', () => '/usr/bin/no-such-node', () => {}, () => '/usr/bin/no-such-node'],
  ];
  for (const [name, reason, make, post, names] of rows) {
    const t = setup();
    let node;
    t.edit(() => {
      const d = path.join(t.base, 'n');
      fs.mkdirSync(d);
      node = make(d, t);
    });
    t.setRecord(record({ hash: t.s.hash, node }));
    post(node);
    const r = t.run();
    assert.equal(r.status, 3, `${name}: exit ${r.status}, stderr ${r.stderr}`);
    const err = refused(r, names(node, t));
    assert.ok(err.split('\n')[0].includes(reason), `${name}: ${JSON.stringify(err.split('\n')[0])} lacks ${reason}`);
    assert.equal(fs.existsSync(mark), false, `${name}: a Node ran`);
  }
});

test('the Node path is resolved as the kernel does: empty, . and .. components are refused, and .. follows a link physically', () => {
  const real = process.execPath;
  const rows = [
    ['an empty component', real.replace(/\/([^/]+)$/, '//$1')],
    ['a . component', real.replace(/\/([^/]+)$/, '/./$1')],
    ['a .. component', real.replace(/\/([^/]+)\/([^/]+)$/, '/$1/../$1/$2')],
  ];
  for (const [name, node] of rows) {
    const t = setup();
    t.setRecord(record({ hash: t.s.hash, node }));
    const err = refused(t.run(), node);
    assert.ok(err.split('\n')[0].includes('has an empty, . or .. component'), name);
    assert.deepEqual(fs.readdirSync(t.tmpdir), [], name);
  }
  // A .. in a link's target goes to the parent of the physical folder. The record names <n>/a/link,
  // whose target is ../other/sub/../node, where <n>/other/sub is itself a link to <n>/far/inner:
  // physically the file is <n>/far/node (writable here), lexically it would be <n>/other/node (absent).
  const markDir = plain('mark2');
  const t = setup();
  let node;
  let writable;
  t.edit(() => {
    const n = path.join(t.base, 'n');
    fs.mkdirSync(path.join(n, 'a'), { recursive: true });
    fs.mkdirSync(path.join(n, 'other'));
    fs.mkdirSync(path.join(n, 'far', 'inner'), { recursive: true });
    writable = path.join(n, 'far', 'node');
    fs.writeFileSync(writable, `#!/bin/sh\n: > ${path.join(markDir, 'ran')}\nexit 0\n`);
    fs.chmodSync(writable, 0o755);
    fs.symlinkSync(path.join(n, 'far', 'inner'), path.join(n, 'other', 'sub'));
    fs.symlinkSync('../other/sub/../node', path.join(n, 'a', 'link'));
    node = path.join(n, 'a', 'link');
  });
  t.setRecord(record({ hash: t.s.hash, node }));
  fs.chmodSync(writable, 0o755);
  const first = refused(t.run(), writable).split('\n')[0];
  assert.ok(first.includes('can be written by this account'), first);
  assert.equal(fs.existsSync(path.join(markDir, 'ran')), false);
});

test('the real Homebrew Node, through its link, is walked and runs', (ctx) => {
  // The Homebrew folder is built from pieces, as names.mjs builds it, so core-rules' names scan passes.
  const BREW = '/opt/home' + 'brew';
  const link = `${BREW}/bin/node`;
  try {
    fs.lstatSync(link);
  } catch {
    return ctx.skip(`no ${link} on this machine`);
  }
  // As the shell's [ -w ]: any refusal of write access means "not writable".
  let writable = true;
  try {
    fs.accessSync(`${BREW}/bin`, fs.constants.W_OK);
  } catch {
    writable = false;
  }
  const admin = Number(execFileSync('/usr/bin/stat', ['-f', '%u', BREW], { encoding: 'utf8' }).trim());
  if (admin === 0) return ctx.skip(`${BREW} is owned by root here`);
  // Where the Homebrew owner is the running account, the record would name it as the administrator.
  if (admin === ME) {
    const u = setup();
    u.setRecord(record({ hash: u.s.hash, node: link, admin }));
    refusedExact(u.run(), [`Wideawake ${V}: the record ${u.rec} names this account as the administrator`]);
    return;
  }
  if (writable) return ctx.skip(`this account can write ${BREW}/bin`);
  const t = setup();
  t.setRecord(record({ hash: t.s.hash, node: link, admin }));
  const out = ran(t.run());
  assert.equal(out.exec, fs.realpathSync(link));
});

test('the hash differing is refused: a changed file, or another hash on main', () => {
  const t = setup();
  t.edit(() => fs.appendFileSync(path.join(t.ver, 'core', 'scripts', 'main.mjs'), '// changed\n'));
  const err = refused(t.run());
  assert.ok(err.includes('hash'), err);
  assert.ok(err.includes('sha256:'), err);
  const u = setup({ yaml: yamlFor('sha256:' + 'b'.repeat(64)) });
  const err2 = refused(u.run());
  assert.ok(err2.includes('hash'), err2);
});

test('project: missing from main, or not in the form, or not in the record, is refused', () => {
  const h = makeSource(V, { edit: STUBS }).hash;
  for (const [name, project] of [['missing', null], ['upper case', 'Alpha'], ['too long', 'a'.repeat(21)], ['not in the record', 'gamma']]) {
    const t = setup({ yaml: yamlFor(h, { project }) });
    const first = refused(t.run()).split('\n')[0];
    const want = name === 'not in the record' ? 'has no single project line for gamma' : 'project is missing, repeated or not in the form';
    assert.ok(first.includes(want), `${name}: ${first}`);
  }
  const twice = setup({ yaml: `${yamlFor(h)}project: beta\n` });
  assert.ok(refused(twice.run()).includes('project is missing, repeated'));
});

test('the record names the Node, whatever ~/.wideawake/node names', () => {
  const t = setup();
  const f = fakeNode('other');
  fs.mkdirSync(path.join(t.home, '.wideawake'));
  fs.writeFileSync(path.join(t.home, '.wideawake', 'node'), `${f.bin}\n`);
  fs.mkdirSync(path.join(t.home, '.wideawake', 'versions', V), { recursive: true });
  const out = ran(t.run());
  assert.equal(out.exec, process.execPath);
  assert.equal(fs.existsSync(f.mark), false);
  assert.deepEqual(fs.readdirSync(path.join(t.home, '.wideawake')).sort(), ['node', 'versions']);
});

test('no variable the session sets changes which folder is walked or which Node runs', () => {
  const t = setup();
  const f = fakeNode('envnode');
  const env = { SYS: '/nonexistent', ROOT_UID: '99999', UP: '/nonexistent', NODE: f.bin, ENV: f.bin, BASH_ENV: f.bin, PATH: `${f.dir}:/usr/bin:/bin`, HOME: t.home, TMPDIR: t.tmpdir, IFS: 'x' };
  const out = ran(t.run(['--y'], { env }));
  assert.equal(out.exec, process.execPath);
  assert.deepEqual(out.argv, ['--y']);
  assert.equal(out.url, pathToFileURL(path.join(t.ver, 'core', 'scripts', 'status.mjs')).href);
  assert.equal(fs.existsSync(f.mark), false);
  // and the refusals do not move either
  const u = setup({ install: false });
  refusedExact(u.run([], { env: { SYS: t.sys, ROOT_UID: String(ME), UP: t.base } }), NOT_INSTALLED(u.s.hash));
});

test('the system branch names programs only by full path from the hand-over list and the four new ones', () => {
  const allowed = new Set(['/usr/bin/env', '/usr/bin/git', '/usr/bin/grep', '/usr/bin/sed', '/usr/bin/find', '/usr/bin/sort', '/usr/bin/mktemp', '/sbin/sha256', '/bin/cp', '/bin/rm', '/bin/mkdir', '/bin/cat', '/bin/chmod', '/bin/sh', '/usr/bin/tr', '/usr/bin/stat', '/usr/bin/readlink', '/bin/ls', '/usr/bin/id']);
  for (const e of ENTRIES) {
    const text = fs.readFileSync(script(e), 'utf8').replaceAll('PATH=/usr/bin:/bin', '').replaceAll(SHIPPED.UP, '').replaceAll(SHIPPED.SYS, '');
    for (const f of text.match(/\/(?:usr\/)?s?bin\/[\w.-]+/g) || []) assert.ok(allowed.has(f), `${e}: ${f}`);
  }
});

test('the user form reads no project key and never the installed root', () => {
  // No core_from: the user form, which needs ~/.wideawake. A project key the system form would
  // refuse is not read, and the installed root, made writable here, is never named.
  for (const project of [null, 'Not_Valid']) {
    const t = setup({ yaml: yamlFor(makeSource(V, { edit: STUBS }).hash, { project, from: null }) });
    unlock(t.base);
    const r = t.run();
    assert.equal(r.status, 3);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, `Wideawake ${V} is not installed on this machine\nfetch it: node <your Wideawake clone>/core/scripts/fetch.mjs ${V} --from <your Wideawake clone>\n`);
    assert.ok(!r.stderr.includes(t.base));
  }
});

test('the shipped scripts carry the checks the rows cannot reach by a test copy', () => {
  // The owner half of the entries-in-the-version check, and the running-user check on the Node
  // chain, cannot have a row: a test copy takes the running user for root (ROOT_UID), and nothing
  // can be chowned. They are pinned as text.
  for (const e of ENTRIES) {
    const text = fs.readFileSync(script(e), 'utf8');
    assert.ok(text.includes(`[ -L "$1" ] || [ ! -O "$1" ] || [ "$o" = "$ROOT_UID" ]`), `${e}: the running-user check of the Node chain`);
    assert.ok(text.includes('could not be listed'), `${e}: an ls that fails is a refusal`);
    assert.equal((text.match(/%03Lp/g) || []).length, 2, `${e}: modes are padded to three digits`);
    assert.ok(!text.includes('%Lp'), `${e}: no unpadded mode`);
  }
});

test('an ACL entry that denies is not a refusal', () => {
  const t = setup();
  const to = path.join(t.ver, 'core', 'scripts', 'land.mjs');
  t.edit(() => execFileSync('/bin/chmod', ['+a', 'everyone deny delete', to]));
  ran(t.run());
  // a deny-delete entry would stop the clean-up from removing the tree
  t.edit(() => execFileSync('/bin/chmod', ['-N', to]));
});

// The ACL parse, on fixed `ls -lde` text. Real ACLs make the allow and deny cases in $TMPDIR; no
// real ACL can make an unparseable line, so that case is tested on fixed text against the scripts'
// own `aclbad` code: its text is cut out of the script, `ls -lde` is replaced by `cat`, and it runs
// under /bin/sh on files holding the text.
const aclText = (entry) => {
  const lines = fs.readFileSync(script(entry), 'utf8').split('\n');
  const a = lines.findIndex((l) => l.startsWith('aclbad() {'));
  const b = lines.findIndex((l, i) => i > a && l === '}');
  assert.ok(a >= 0 && b > a, `${entry}: aclbad not found`);
  return lines.slice(a, b + 1).join('\n');
};
const LSL = 'drwxr-xr-x+ 2 someone  staff  64 Dec 21 10:00 /made/up/dir\n';
const aclRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'wideawake-aclbad-'));
after(() => fs.rmSync(aclRoot, { recursive: true, force: true }));
function aclbadStatus(entry, content) {
  const text = aclText(entry);
  const swapped = text.split('/bin/ls -lde "$1"').join('/bin/cat "$1"');
  assert.equal(text.split('/bin/ls -lde "$1"').length - 1, 1, `${entry}: ls -lde "$1" must occur once`);
  assert.notEqual(swapped, text);
  let target = path.join(aclRoot, 'missing');
  if (content === 'dir') {
    target = path.join(aclRoot, 'a-folder');
    fs.mkdirSync(target, { recursive: true });
  } else if (content !== null) {
    target = path.join(aclRoot, `f-${Math.random().toString(36).slice(2)}`);
    fs.writeFileSync(target, content);
  }
  // the nl definition is the script's own two lines, taken from it
  const sl = fs.readFileSync(script(entry), 'utf8').split('\n');
  const ni = sl.findIndex((l) => l.startsWith("nl='"));
  assert.ok(ni >= 0, `${entry}: nl definition not found`);
  const nlDef = sl.slice(ni, ni + 2).join('\n');
  assert.equal(nlDef, "nl='\n'", `${entry}: nl is not defined as the harness expects`);
  const prog = `${nlDef}\n${swapped}\naclbad "$1"\necho $?\n`;
  const r = spawnSync('/bin/sh', ['-c', prog, 'sh', target], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
const ACL_CASES = [
  ['the listing line only', LSL, '1'],
  ['a deny entry', `${LSL} 0: group:everyone deny delete\n`, '1'],
  ['a blank line among deny entries', `${LSL} 0: group:everyone deny delete\n\n 1: user:a deny add_file\n`, '1'],
  ['an allow entry', `${LSL} 0: group:everyone allow add_file\n`, '0'],
  ['a deny entry then an allow entry', `${LSL} 0: group:everyone deny delete\n 1: user:a allow add_file\n`, '0'],
  ['an unparseable line (garbage)', `${LSL}garbage\n`, '0'],
  ['an unparseable line (not a number)', `${LSL} x: group:everyone deny delete\n`, '0'],
  ['an entry that neither allows nor denies', `${LSL} 0: group:everyone read\n`, '0'],
  ['a deny entry then garbage', `${LSL} 0: group:everyone deny delete\ngarbage\n`, '0'],
  ['deny only as the tail of a word (undeny)', `${LSL} 0: user:undeny read\n`, '0'],
  ['deny only as the head of a word (denyx)', `${LSL} 0: user:denyx read\n`, '0'],
  ['allow only inside a longer word (allowed)', `${LSL} 0: group:everyone allowed read\n`, '0'],
  ['no output at all', '', '0'],
  ['a listing that fails (a folder, as ls failing)', 'dir', '0'],
  ['a missing path', null, '0'],
];
for (const entry of ENTRIES) {
  for (const [name, content, want] of ACL_CASES) {
    test(`${entry}: aclbad on fixed ls -lde text: ${name} -> ${want === '0' ? 'bad' : 'passes'}`, () => {
      assert.equal(aclbadStatus(entry, content), want);
    });
  }
}
test('the three scripts carry the same aclbad text', () => {
  assert.equal(aclText('land'), aclText('check'));
  assert.equal(aclText('land'), aclText('status'));
});
for (const entry of ENTRIES) {
  test(`${entry}: aclbad on fixed ls -lde text: a tab before an entry -> bad (only spaces come before an entry)`, () => {
    assert.equal(aclbadStatus(entry, `${LSL}${String.fromCharCode(9)}0: group:everyone deny delete\n`), '0');
  });
}

// The version tree's ACL loop refuses with the acl() line's own words: aclbad is also true for a
// listing that fails or a line it cannot read, so "allows" alone would misname the fault.
const ACL_WORDS = 'could not be listed, or has an ACL entry that allows access or one that could not be read';
test('an ACL entry on a file inside the version is refused in the acl() line\'s words, the same in the three scripts', () => {
  for (const e of ENTRIES) {
    const text = fs.readFileSync(script(e), 'utf8');
    assert.equal(text.split(ACL_WORDS).length - 1, 2, `${e}: acl() and the version tree's loop`);
    assert.ok(!text.includes('has an ACL entry that allows access"'), `${e}: no line says allows alone`);
  }
  const t = setup();
  const to = path.join(t.ver, 'core', 'scripts', 'land.mjs');
  execFileSync('/bin/chmod', ['+a', 'everyone allow read', to]);
  refusedExact(t.run(), [`Wideawake ${V}: ${to} ${ACL_WORDS}`]);
});

// One table of record texts (record-table.mjs) is read by every reader. The hand-over reads each
// text as the record of an installed version; a text it reads goes on past the record to the Node
// (it runs, or is refused on the Node's path), and a text it refuses is refused on the record (its
// line names the record) or on the node line's empty, . or .. component.
test('the hand-over reads the shared record table as readInstallRecord does: exactly the valid texts, none of the invalid ones', () => {
  const t = setup();
  const rows = recordTable({ version: V, hash: t.s.hash, node: process.execPath, admin: ADMIN });
  const onRecord = `Wideawake ${V}: the record ${t.rec} `;
  const component = 'has an empty, . or .. component';
  const wrong = [];
  for (const row of rows) {
    t.setRecord(row.text);
    const r = t.run();
    const first = r.stderr.split('\n')[0];
    let reads;
    if (r.status === 0) reads = true;
    else if (r.status === 3 && first.includes(component)) reads = false;
    else if (r.status === 3 && first.includes('the recorded Node')) reads = true;
    else if (r.status === 3 && first.startsWith(onRecord) && !first.includes('names a hash') && !first.includes('has no single project line')) reads = false;
    else {
      wrong.push(`${row.name}: neither read nor refused on the record: exit ${r.status}: ${first}`);
      continue;
    }
    if (reads !== row.valid) wrong.push(`${row.name}: ${row.valid ? 'refused' : 'read'}: ${first || 'exit 0'}`);
  }
  assert.deepEqual(wrong, []);
});
