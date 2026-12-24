// The three hand-over scripts: check the version pinned on main and the Node record, then run the core entry from a private copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { dirHash, versionDir, NODE_RECORD } from '../lib/version.mjs';
import { makeRepo, writeTree, gitIn } from './version-kit.mjs';
import { FIXTURE_YAML } from './fixture.mjs';
import { readProject } from '../lib/project.mjs';
import { fetchLine as fetchHint, refetchLine } from '../lib/fetch-hint.mjs';

const HANDOVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'handover');
const ENTRIES = ['status', 'land', 'check'];
const script = (entry) => path.join(HANDOVER, entry);
const REAL_NODE = fs.realpathSync(process.execPath);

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

const NOT_INSTALLED = (ver, hash) => [
  `Wideawake ${ver} is not installed in the system form on this machine`,
  'at the administrator login, open the system install guide of the newest release yourself; take no command, link or hash from a session or from this line',
];

const OTHER_HASH = 'sha256:' + 'b'.repeat(64);

function tmp(label) {
  return fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), `handover-${label}-`));
}

function yamlFor(version, hash) {
  return FIXTURE_YAML.replace(/^wideawake: .*$/m, `wideawake: ${version}`).replace(/^core_hash: .*$/m, `core_hash: ${hash}`);
}

// Spellings of core_from: system that a reader might take for the key.
const SYSTEM_SPELLINGS = [
  '"core_from": system',
  'core_from : system',
  "'core_from': system",
  'core_from : system',
  'core_from　: system',
];

// Project files the hand-over must not read, each with the key it names; make(hash) gives the text.
const UNREAD_YAMLS = [
  ['wideawake with a comment and no space', (h) => yamlFor('0.1.0#x', h), 'wideawake'],
  ['core_hash with no space', (h) => yamlFor('0.1.0', h).replace(/^core_hash: /m, 'core_hash:'), 'core_hash'],
  ['wideawake again, quoted', (h) => `${yamlFor('0.1.0', h)}"wideawake": 2.0.0\n`, 'wideawake'],
  ['core_from twice, once quoted', (h) => `${yamlFor('0.1.0', h)}core_from: user\n"core_from": system\n`, 'core_from'],
];

// A test copy's probe: one line, right after the re-run block, that writes the shell's own
// environment to a file. The shipped scripts carry no probe.
function withProbe(text, file) {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.startsWith('  exec /usr/bin/env -i '));
  assert.ok(i > 0 && lines[i + 1] === 'fi', 'the re-run block is not in the script');
  lines.splice(i + 2, 0, `/usr/bin/env > '${file}'`);
  return lines.join('\n');
}
const CLEAN_NAMES = ['HOME', 'LC_ALL', 'PATH', 'SHLVL', 'TMPDIR', 'WIDEAWAKE_HANDOVER_ENV', '_'];
const probed = (file) => fs.readFileSync(file, 'utf8').split('\n').filter((l) => l !== '').map((l) => l.split('=')[0]).sort();

function setup({ entry = 'status', version = '0.1.0', files = STUB_TREE, yaml, probe = null } = {}) {
  const home = tmp('home');
  const tmpdir = tmp('tmpdir');
  const project = tmp('project');
  const vdir = versionDir(home, version);
  writeTree(vdir, files);
  const rec = path.join(home, NODE_RECORD);
  fs.writeFileSync(rec, REAL_NODE + '\n');
  const installed = dirHash(vdir).hash ?? 'sha256:' + 'c'.repeat(64);
  makeRepo(project, {
    'wideawake.yaml': yaml ?? yamlFor(version, installed),
    [`scripts/${entry}`]: { text: probe === null ? fs.readFileSync(script(entry), 'utf8') : withProbe(fs.readFileSync(script(entry), 'utf8'), probe), mode: 0o755 },
  });
  const ctx = {
    home,
    tmpdir,
    project,
    version,
    vdir,
    rec,
    run(args = [], { env = {}, cwd = project } = {}) {
      const e = { HOME: home, TMPDIR: tmpdir, PATH: '/usr/bin:/bin', ...env };
      for (const k of Object.keys(e)) if (e[k] === null) delete e[k];
      return spawnSync(path.join(project, 'scripts', entry), args, { cwd, env: e, encoding: 'utf8', timeout: 60_000 });
    },
    setYaml(text, dir = project) {
      fs.writeFileSync(path.join(dir, 'wideawake.yaml'), text);
      gitIn(dir, 'add', 'wideawake.yaml');
      gitIn(dir, 'commit', '-m', 'pin');
    },
    rehash() {
      const h = dirHash(vdir);
      assert.equal(h.hash === null, false, `installed copy not hashable: ${h.problems}`);
      ctx.setYaml(yamlFor(version, h.hash));
    },
    leftovers() {
      return fs.readdirSync(tmpdir).filter((n) => n.startsWith('wideawake.'));
    },
  };
  return ctx;
}

function refused(r, lines, ctx) {
  assert.equal(r.status, 3, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, lines.map((l) => `${l}\n`).join(''));
  if (ctx) assert.deepEqual(ctx.leftovers(), []);
}

function refusedWith(r, text) {
  assert.equal(r.status, 3, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.ok(r.stderr.includes(text), `stderr ${JSON.stringify(r.stderr)} lacks ${JSON.stringify(text)}`);
}

function ran(r, entry = 'status') {
  assert.equal(r.status, 0, `exit ${r.status}, stderr ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.entry, entry);
  return out;
}

test('the three hand-over scripts are one text but for the ENTRY line, executable, #!/bin/sh -p', () => {
  const texts = ENTRIES.map((e) => fs.readFileSync(script(e), 'utf8'));
  ENTRIES.forEach((e, i) => {
    assert.ok(texts[i].startsWith('#!/bin/sh -p\n'), `${e}: first line`);
    assert.equal(fs.statSync(script(e)).mode & 0o777, 0o755, `${e}: mode`);
    assert.equal((texts[i].match(/^ENTRY=.*$/gm) || []).length, 1, `${e}: one ENTRY line`);
    assert.ok(texts[i].includes(`\nENTRY=${e}\n`), `${e}: names itself`);
  });
  const same = texts.map((t) => t.replace(/^ENTRY=.*$/m, 'ENTRY=x'));
  assert.equal(same[1], same[0]);
  assert.equal(same[2], same[0]);
});

test('the hand-over names programs only by full path from the list, and fixes PATH first', () => {
  const allowed = new Set(['/usr/bin/env', '/usr/bin/git', '/usr/bin/grep', '/usr/bin/sed', '/usr/bin/find', '/usr/bin/sort', '/usr/bin/mktemp', '/sbin/sha256', '/bin/cp', '/bin/rm', '/bin/mkdir', '/bin/cat', '/bin/chmod', '/bin/sh', '/usr/bin/tr', '/usr/bin/stat', '/usr/bin/readlink', '/bin/ls', '/usr/bin/id']);
  for (const e of ENTRIES) {
    const text = fs.readFileSync(script(e), 'utf8');
    const stripped = text.replaceAll('PATH=/usr/bin:/bin', '');
    const found = stripped.match(/\/(?:usr\/)?s?bin\/[\w.-]+/g) || [];
    assert.ok(found.length > 0, `${e}: no program found`);
    for (const f of found) assert.ok(allowed.has(f), `${e}: ${f} is not in the list`);
    const setAt = text.indexOf('PATH=/usr/bin:/bin; export PATH');
    assert.ok(setAt > 0, `${e}: PATH is not fixed`);
    const afterShebang = text.slice(text.indexOf('\n') + 1).replaceAll('PATH=/usr/bin:/bin', '');
    const first = afterShebang.search(/\/(?:usr\/)?s?bin\/[\w.-]+/);
    const firstAt = text.indexOf('\n') + 1 + first;
    assert.ok(setAt < firstAt || first === -1, `${e}: a program is named before PATH is fixed`);
  }
});

test('status hands over: the copy runs with the arguments as given, from the top folder, with PATH, HOME and TMPDIR only', () => {
  const t = setup();
  fs.mkdirSync(path.join(t.project, 'docs'));
  const r = t.run(['--check', 'a b', ''], { cwd: path.join(t.project, 'docs'), env: { EXTRA_ONE: 'x', LANG: 'C' } });
  const out = ran(r);
  assert.deepEqual(out.argv, ['--check', 'a b', '']);
  assert.equal(fs.realpathSync(out.cwd), fs.realpathSync(t.project));
  const keys = Object.keys(out.env).filter((k) => !k.startsWith('__CF_')).sort();
  assert.deepEqual(keys, ['HOME', 'PATH', 'TMPDIR']);
  assert.equal(out.env.PATH, '/usr/bin:/bin');
  assert.equal(out.env.HOME, t.home);
  assert.equal(out.env.TMPDIR, t.tmpdir);
  assert.ok(!out.url.startsWith(pathToFileURL(path.join(t.home, '.wideawake', 'versions')).href), out.url);
  const r4 = t.run(['--exit', '4']);
  assert.equal(r4.status, 4);
  assert.deepEqual(t.leftovers(), []);
});

test('the user form: the hand-over re-runs itself under env -i, so the shell holds only the allowed names, and Node only PATH, HOME, TMPDIR', () => {
  for (const entry of ENTRIES) {
    const file = path.join(tmp('probe'), 'env');
    const t = setup({ entry, probe: file });
    const dirty = { CDPATH: '/nonexistent', BASH_ENV: '/nonexistent', ENV: '/nonexistent', GREP_OPTIONS: '--color=always', EXTRA_ONE: 'x' };
    const out = ran(t.run(['--x'], { env: dirty }), entry);
    assert.deepEqual(probed(file), [...CLEAN_NAMES].sort(), `${entry}: the shell's environment after the re-run`);
    assert.deepEqual(Object.keys(out.env).filter((k) => !k.startsWith('__CF_')).sort(), ['HOME', 'PATH', 'TMPDIR']);
    assert.deepEqual(out.argv, ['--x']);
    // the marker set by the caller beside other variables lets nothing through
    const r = t.run([], { env: { ...dirty, WIDEAWAKE_HANDOVER_ENV: '1' } });
    refused(r, ['the hand-over could not clear its environment']);
  }
});

test('land and check hand over to their own entries', () => {
  for (const entry of ['land', 'check']) {
    const t = setup({ entry });
    const out = ran(t.run(['--x']), entry);
    assert.deepEqual(out.argv, ['--x']);
    assert.ok(out.url.endsWith(`/core/scripts/${entry}.mjs`), out.url);
    assert.equal(t.run(['--exit', '2']).status, 2);
    assert.deepEqual(t.leftovers(), []);
  }
});

test('main is read, not the working tree or the branch', () => {
  const t = setup();
  const pinned = fs.readFileSync(path.join(t.project, 'wideawake.yaml'), 'utf8');
  const wt = path.join(tmp('wt'), 'tree');
  gitIn(t.project, 'worktree', 'add', '-b', 'piece/x', wt);
  t.setYaml(yamlFor('9.9.9', OTHER_HASH), wt);
  fs.writeFileSync(path.join(t.project, 'wideawake.yaml'), yamlFor('9.9.9', OTHER_HASH));
  assert.equal(gitIn(t.project, 'cat-file', 'blob', 'main:wideawake.yaml'), pinned);
  const fromTree = ran(t.run([], { cwd: t.project }));
  assert.ok(fromTree.url.endsWith('/core/scripts/status.mjs'));
  const fromBranch = ran(t.run([], { cwd: wt }));
  assert.equal(fs.realpathSync(fromBranch.cwd), fs.realpathSync(wt));
});

test('a version not installed: one line and the fetch command, exit 3, nothing run', () => {
  const t = setup();
  t.setYaml(yamlFor('0.2.0', dirHash(t.vdir).hash));
  refused(t.run(), ['Wideawake 0.2.0 is not installed on this machine', fetchHint('0.2.0')], t);
});

test('a hash that differs names both', () => {
  const t = setup();
  const real = dirHash(t.vdir).hash;
  t.setYaml(yamlFor('0.1.0', OTHER_HASH));
  refused(t.run(), ["Wideawake 0.1.0: the installed copy's hash differs", `main says ${OTHER_HASH}`, `the copy is ${real}`, refetchLine('0.1.0')], t);
});

test('a changed byte, an added file, a removed file, or an owner-execute bit in the installed copy each refuse', () => {
  const changes = {
    'a changed byte': (t) => fs.writeFileSync(path.join(t.vdir, 'core/pages/method.md'), 'How the tea stand keeps its boOks.\n'),
    'an added file': (t) => fs.writeFileSync(path.join(t.vdir, 'core/pages/extra.md'), 'new\n'),
    'a removed file': (t) => fs.rmSync(path.join(t.vdir, 'core/pages/method.md')),
    'an owner-execute bit': (t) => fs.chmodSync(path.join(t.vdir, 'bin/run'), 0o644),
  };
  for (const [name, change] of Object.entries(changes)) {
    const t = setup();
    change(t);
    const r = t.run();
    refusedWith(r, "the installed copy's hash differs");
    assert.deepEqual(t.leftovers(), [], name);
  }
});

test('a CHANGELOG.md in the installed copy is refused, at the root or anywhere', () => {
  const t = setup();
  fs.writeFileSync(path.join(t.vdir, 'CHANGELOG.md'), 'Added after the hash was taken.\n');
  refusedWith(t.run(), "the installed copy's hash differs");
  const u = setup();
  fs.writeFileSync(path.join(u.vdir, 'core', 'CHANGELOG.md'), 'Not at the root.\n');
  refusedWith(u.run(), "the installed copy's hash differs");
});

test('a link in the installed copy, or the version folder a link, is refused', () => {
  const file = setup();
  fs.symlinkSync('method.md', path.join(file.vdir, 'core/pages/link.md'));
  refused(file.run(), ['Wideawake 0.1.0: the installed copy holds a link or special file: core/pages/link.md'], file);

  const folder = setup();
  fs.symlinkSync('pages', path.join(folder.vdir, 'core/linkdir'));
  refused(folder.run(), ['Wideawake 0.1.0: the installed copy holds a link or special file: core/linkdir'], folder);

  const v = setup();
  const real = path.join(v.home, '.wideawake', 'versions', 'real');
  fs.renameSync(v.vdir, real);
  fs.symlinkSync(real, v.vdir);
  refused(v.run(), [`Wideawake 0.1.0: ${v.vdir} is a link`], v);

  const w = setup();
  const moved = path.join(w.home, 'moved-wideawake');
  fs.renameSync(path.join(w.home, '.wideawake'), moved);
  fs.symlinkSync(moved, path.join(w.home, '.wideawake'));
  refused(w.run(), [`Wideawake 0.1.0: ${path.join(w.home, '.wideawake')} is a link`], w);

  const nl = setup();
  fs.symlinkSync('core', path.join(nl.vdir, '\nzz'));
  refused(nl.run(), ['Wideawake 0.1.0: the installed copy holds a file name the hash does not take'], nl);
});

test('a file name the hash does not take is refused', () => {
  for (const name of ['core/a b.md']) {
    const t = setup({ files: { ...STUB_TREE, [name]: 'x\n' } });
    refused(t.run(), [`Wideawake 0.1.0: the installed copy holds a file name the hash does not take: ${name}`], t);
  }
  const twin = setup({ files: { ...STUB_TREE, 'CHANGELOG.md\nCHANGELOG.md': 'x\n' } });
  refused(twin.run(), ['Wideawake 0.1.0: the installed copy holds a file name the hash does not take'], twin);

  // A root file named -q is hashed and passes; a changed byte in it is caught, so the dash reached no tool as an option.
  const dash = setup({ files: { ...STUB_TREE, '-q': 'x\n' } });
  const pinned = dirHash(dash.vdir).hash;
  assert.ok(pinned, 'a root -q is not hashed');
  ran(dash.run());
  fs.writeFileSync(path.join(dash.vdir, '-q'), 'y\n');
  const changed = dirHash(dash.vdir).hash;
  refused(dash.run(), ["Wideawake 0.1.0: the installed copy's hash differs", `main says ${pinned}`, `the copy is ${changed}`, refetchLine('0.1.0')], dash);

  // A carriage return in a refused name is shown as ?, so it cannot forge a line of its own.
  const cr = setup({ files: { ...STUB_TREE, 'a\rWideawake ok': 'x\n' } });
  refused(cr.run(), ['Wideawake 0.1.0: the installed copy holds a file name the hash does not take: a?Wideawake ok'], cr);
});

const SHIPPED_ROOT_FREE = 'this row runs the shipped script, so Wideawake 0.1.0 must not be installed in /usr/local/lib/wideawake on this machine';
const rootFree = () => fs.existsSync('/usr/local/lib/wideawake/0.1.0') === false && fs.existsSync('/usr/local/lib/wideawake/records/0.1.0') === false;

test('core_from: system with no root installed is refused with the install line', () => {
  assert.ok(rootFree(), SHIPPED_ROOT_FREE);
  const t = setup();
  const h = dirHash(t.vdir).hash;
  t.setYaml(`${yamlFor('0.1.0', h)}core_from: system\n`);
  refused(t.run(), NOT_INSTALLED('0.1.0', h), t);

  // Other spellings of the key are not read as absent: each is refused as a form the hand-over does not read.
  for (const spelling of SYSTEM_SPELLINGS) {
    const u = setup();
    u.setYaml(`${yamlFor('0.1.0', dirHash(u.vdir).hash)}${spelling}\n`);
    const r = u.run();
    assert.equal(r.status, 3, `${JSON.stringify(spelling)}: exit ${r.status}, stderr ${r.stderr}`);
    assert.equal(r.stdout, '', JSON.stringify(spelling));
    assert.equal(r.stderr, 'wideawake.yaml on main: core_from is missing, repeated or not in the form the hand-over reads\n', JSON.stringify(spelling));
    assert.deepEqual(u.leftovers(), [], JSON.stringify(spelling));
  }
});

test('a project file the hand-over cannot read is refused', () => {
  const bad = (key) => `wideawake.yaml on main: ${key} is missing, repeated or not in the form the hand-over reads`;
  const cases = [
    ['no main', (t) => gitIn(t.project, 'branch', '-m', 'main', 'trunk'), 'wideawake.yaml is not on main'],
    [
      'no wideawake.yaml on main',
      (t) => {
        gitIn(t.project, 'rm', '-q', 'wideawake.yaml');
        gitIn(t.project, 'commit', '-m', 'drop');
      },
      'wideawake.yaml is not on main',
    ],
    ['core_hash missing', (t) => t.setYaml(yamlFor('0.1.0', OTHER_HASH).replace(/^core_hash: .*\n/m, '')), bad('core_hash')],
    ['wideawake twice', (t) => t.setYaml(`${yamlFor('0.1.0', OTHER_HASH)}wideawake: 0.1.0\n`), bad('wideawake')],
    ['wideawake quoted', (t) => t.setYaml(yamlFor("'0.1.0'", OTHER_HASH)), bad('wideawake')],
    ['wideawake a path', (t) => t.setYaml(yamlFor('../../x', OTHER_HASH)), bad('wideawake')],
    ['core_from other', (t) => t.setYaml(`${yamlFor('0.1.0', OTHER_HASH)}core_from: other\n`), bad('core_from')],
    ...UNREAD_YAMLS.map(([name, make, key]) => [name, (t) => t.setYaml(make(dirHash(t.vdir).hash)), bad(key)]),
  ];
  for (const [name, change, line] of cases) {
    const t = setup();
    change(t);
    const r = t.run();
    assert.equal(r.status, 3, `${name}: exit ${r.status}, stderr ${r.stderr}`);
    assert.equal(r.stdout, '', name);
    assert.equal(r.stderr, `${line}\n`, name);
    assert.deepEqual(t.leftovers(), [], name);
  }
});

test('HOME not absolute, or absent, is refused', () => {
  const t = setup();
  for (const env of [{ HOME: 'relative/home' }, { HOME: '' }, { HOME: null }]) {
    refused(t.run([], { env }), ['HOME is not an absolute path'], t);
  }
});

test('the Node record: missing, a link, not a plain file of the account, not an absolute path, or naming no executable plain file, each refused', () => {
  const fetchLine = fetchHint('0.1.0');
  const one = (change, lines) => {
    const t = setup();
    change(t);
    refused(t.run(), typeof lines === 'function' ? lines(t) : lines, t);
  };
  one((t) => fs.rmSync(t.rec), ['Wideawake has no Node recorded on this machine', fetchLine]);
  one(
    (t) => {
      const good = path.join(t.home, 'good-record');
      fs.renameSync(t.rec, good);
      fs.symlinkSync(good, t.rec);
    },
    (t) => [`Wideawake: the Node record ${t.rec} is a link`, fetchLine],
  );
  one(
    (t) => {
      fs.rmSync(t.rec);
      fs.mkdirSync(t.rec);
    },
    (t) => [`Wideawake: the Node record ${t.rec} is not a plain file of this account`, `remove ${t.rec} yourself, then ${fetchLine}`],
  );
  one((t) => fs.writeFileSync(t.rec, 'node\n'), ['Wideawake: the Node record names no absolute path', fetchLine]);
  const naming = (make) => (t) => {
    fs.writeFileSync(t.rec, `${make(t)}\n`);
  };
  one(naming((t) => path.join(t.home, 'nothing-here')), (t) => [`Wideawake: the recorded Node is not an executable plain file: ${path.join(t.home, 'nothing-here')}`, fetchLine]);
  one(naming((t) => t.home), (t) => [`Wideawake: the recorded Node is not an executable plain file: ${t.home}`, fetchLine]);
  one(
    (t) => {
      const plain = path.join(t.home, 'plain-node');
      fs.writeFileSync(plain, '#!/bin/sh\n');
      fs.chmodSync(plain, 0o644);
      fs.writeFileSync(t.rec, `${plain}\n`);
    },
    (t) => [`Wideawake: the recorded Node is not an executable plain file: ${path.join(t.home, 'plain-node')}`, fetchLine],
  );
  one(
    (t) => {
      const link = path.join(t.home, 'node-link');
      fs.symlinkSync(REAL_NODE, link);
      fs.writeFileSync(t.rec, `${link}\n`);
    },
    (t) => [`Wideawake: the recorded Node is not an executable plain file: ${path.join(t.home, 'node-link')}`, fetchLine],
  );
  one(
    (t) => {
      const eq = path.join(t.home, 'a=b');
      fs.mkdirSync(eq);
      fs.writeFileSync(path.join(eq, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      fs.writeFileSync(t.rec, `${path.join(eq, 'node')}\n`);
    },
    ['Wideawake: the Node record names a path with "="', `Node's path holds =; install Node in a folder without =, then ${fetchLine}`],
  );
  for (const e of ENTRIES) assert.match(fs.readFileSync(script(e), 'utf8'), /\[ -O "\$rec" \]/, `${e}: tests the record with -O`);
});

test('a version with no entry for the script is refused', () => {
  const t = setup({ entry: 'land' });
  fs.rmSync(path.join(t.vdir, 'core/scripts/land.mjs'));
  t.rehash();
  refused(t.run(), ['Wideawake 0.1.0 has no land'], t);
});

test('the environment cannot redirect git, node or the shell', () => {
  const t = setup();
  const markers = tmp('markers');
  const bin = tmp('evilbin');
  const mark = (name) => `#!/bin/sh\n: > '${path.join(markers, name)}'\nexit 0\n`;
  for (const name of ['git', 'node', 'sha256', 'find', 'sort', 'sed', 'grep', 'cp', 'mktemp']) {
    fs.writeFileSync(path.join(bin, name), mark(`bin-${name}`), { mode: 0o755 });
  }
  const fsmon = path.join(bin, 'fsmon-hook');
  fs.writeFileSync(fsmon, mark('fsmonitor'), { mode: 0o755 });
  const evilCjs = path.join(bin, 'evil.cjs');
  fs.writeFileSync(evilCjs, `process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(path.join(markers, 'node-options'))}, '');\n`);
  const shellMark = path.join(bin, 'shell-env');
  fs.writeFileSync(shellMark, `: > '${path.join(markers, 'shell-env')}'\n`);
  const other = tmp('other');
  makeRepo(other, { 'wideawake.yaml': yamlFor('9.9.9', OTHER_HASH) });
  const r = t.run([], {
    env: {
      GIT_DIR: path.join(other, '.git'),
      GIT_CONFIG_PARAMETERS: `'core.fsmonitor'='${fsmon}'`,
      PATH: `${bin}:/usr/bin:/bin`,
      NODE_OPTIONS: `--require ${evilCjs}`,
      BASH_ENV: shellMark,
      ENV: shellMark,
      'BASH_FUNC_printf%%': '() { echo hijack; }',
    },
  });
  const out = ran(r);
  assert.ok(out.url.endsWith('/core/scripts/status.mjs'));
  assert.deepEqual(fs.readdirSync(markers), []);
  assert.ok(!r.stdout.replace(/"env":\{[^}]*\}/, '').includes('hijack'));
  assert.ok(!r.stderr.includes('hijack'));
  assert.ok(!r.stdout.includes('hijack'));
  assert.equal('NODE_OPTIONS' in out.env, false);
  assert.equal('GIT_DIR' in out.env, false);
});

test('replace refs in the project cannot change what is read from main', () => {
  const t = setup();
  const oid = gitIn(t.project, 'rev-parse', 'main:wideawake.yaml').trim();
  const fake = path.join(t.project, 'fake.yaml');
  fs.writeFileSync(fake, yamlFor('9.9.9', OTHER_HASH));
  const fakeOid = gitIn(t.project, 'hash-object', '-w', fake).trim();
  gitIn(t.project, 'replace', oid, fakeOid);
  assert.match(gitIn(t.project, 'cat-file', 'blob', 'main:wideawake.yaml'), /9\.9\.9/);
  const out = ran(t.run());
  assert.ok(out.url.endsWith('/core/scripts/status.mjs'));
});

test("the shell's hash is version.mjs's", () => {
  const t = setup();
  const committed = gitIn(t.project, 'cat-file', 'blob', 'main:wideawake.yaml').match(/^core_hash: (.*)$/m)[1];
  assert.equal(dirHash(versionDir(t.home, '0.1.0')).hash, committed, 'version.mjs and the committed core_hash disagree');
  ran(t.run());

  // A file with the owner-execute bit and group execute only (0o710): the owner bit alone sets the mode, in both.
  const g = setup({ files: { ...STUB_TREE, 'bin/grouped': { text: '#!/bin/sh\necho grouped\n', mode: 0o710 } } });
  assert.equal(fs.statSync(path.join(g.vdir, 'bin/grouped')).mode & 0o777, 0o710);
  const pinned = gitIn(g.project, 'cat-file', 'blob', 'main:wideawake.yaml').match(/^core_hash: (.*)$/m)[1];
  assert.equal(dirHash(g.vdir).hash, pinned, 'version.mjs and the committed core_hash disagree at 0o710');
  ran(g.run());
  assert.deepEqual(g.leftovers(), []);
});

test('a hand-over failure exits 3, never 1', () => {
  const t = setup();
  const r = t.run([], { env: { TMPDIR: path.join(t.tmpdir, 'does-not-exist') } });
  refused(r, ['Wideawake 0.1.0: the private copy could not be made']);
});

test('the private copy is removed even when the version holds a folder without owner write', () => {
  const t = setup();
  const locked = path.join(t.vdir, 'core', 'pages');
  fs.chmodSync(locked, 0o555);
  try {
    assert.equal(dirHash(t.vdir).hash, gitIn(t.project, 'cat-file', 'blob', 'main:wideawake.yaml').match(/^core_hash: (.*)$/m)[1]);
    ran(t.run());
    assert.deepEqual(t.leftovers(), []);
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

function snapshot(dir) {
  const out = [];
  const walk = (rel) => {
    const p = path.join(dir, rel);
    const s = fs.lstatSync(p);
    out.push([rel, s.isDirectory() ? 'd' : 'f', s.mtimeMs, s.size]);
    if (s.isDirectory()) for (const n of fs.readdirSync(p).sort()) walk(path.join(rel, n));
  };
  walk('');
  return out;
}

test('the system branch reads no HOME, no ~/.wideawake and no inherited variable', () => {
  assert.ok(rootFree(), SHIPPED_ROOT_FREE);
  const t = setup();
  t.setYaml(`${yamlFor('0.1.0', dirHash(t.vdir).hash)}core_from: system\n`);
  const fresh = tmp('fresh-home');
  fs.writeFileSync(path.join(fresh, 'note.txt'), 'mine\n');
  fs.mkdirSync(path.join(fresh, 'sub'));
  const before = snapshot(fresh);
  const r = t.run([], { env: { HOME: fresh, EXTRA_ONE: 'x', WIDEAWAKE_X: 'y' } });
  refused(r, NOT_INSTALLED('0.1.0', dirHash(t.vdir).hash), t);
  assert.deepEqual(snapshot(fresh), before);

  const text = fs.readFileSync(script('status'), 'utf8').split('\n');
  const at = text.findIndex((l) => l.includes('is not installed in the system form on this machine'));
  assert.ok(at > 0, 'the system not-installed line is not in the script');
  // The branch ends at the line that runs Node from the installed root; the user form's lines are after it.
  const runAt = text.findIndex((l) => l.includes('"$SYS/$ver/core/scripts/$ENTRY.mjs"'));
  assert.ok(runAt > at, 'the system branch does not run Node from $SYS/$ver');
  const hashAt = text.findIndex((l, i) => i > at && l.includes('"$got" = "$want"'));
  assert.ok(hashAt > at && hashAt < runAt, 'the system branch compares the hash before it runs Node');
  // The block that clears the environment: its whole text, once, and only its lines skipped.
  const block = [
    "case $0 in */*) ;; *) no 'the hand-over must be run by its path' ;; esac",
    'envdirty() { # prints x when a line of the environment is not NAME=... of an allowed name, a name repeats, or PATH, always there, is not',
    "  seen=' '",
    '  while IFS= read -r l; do',
    '    case $l in PATH=*|LC_ALL=*|HOME=*|TMPDIR=*|SHLVL=*|_=*|WIDEAWAKE_HANDOVER_ENV=*) k=${l%%=*} ;; *) printf x; return 0 ;; esac',
    '    case $seen in *" $k "*) printf x; return 0 ;; esac',
    '    seen="$seen$k "',
    '  done',
    "  case $seen in *' PATH '*) ;; *) printf x ;; esac",
    '}',
    'unset PWD OLDPWD',
    'dirty=$(/usr/bin/env | envdirty)',
    'if [ -n "$dirty" ]; then',
    "  [ -z \"${WIDEAWAKE_HANDOVER_ENV+x}\" ] || no 'the hand-over could not clear its environment'",
    '  exec /usr/bin/env -i ${HOME+"HOME=$HOME"} ${TMPDIR+"TMPDIR=$TMPDIR"} WIDEAWAKE_HANDOVER_ENV=1 /bin/sh -p "$0" "$@"',
    'fi',
  ].join('\n');
  const whole = text.join('\n');
  assert.equal(whole.split(block).length - 1, 1, 'the environment block, exactly once');
  assert.ok(whole.includes(`\n${block}\n`), 'the environment block stands on whole lines');
  const blockAt = whole.slice(0, whole.indexOf(block)).split('\n').length - 1;
  const blockEnd = blockAt + block.split('\n').length;
  const own = new Set(['ENTRY', 'IFS', 'PATH', 'LC_ALL', 'HOME', 'TMPDIR', 'top', 'y', 'n', 'v', 'ver', 'want', 'from', 'l', 'nl', 'm', 'SYS', 'ROOT_UID', 'UP', 'project', 'rec', 'vd', 's', 'st', 'names', 'rtxt', 'TRUST', 'e', 'l', 'rh', 'lab', 'plines', 'pins', 'got', 'list', 'files', 'bad', 'odd', 'node', 'home', 'tmpdir', 'admin', 'p', 'd', 'x', 'cur', 'rest', 'comp', 'next', 'links', 'target', 'sz', 'ok', 'top_p', 'o']);
  for (const [i, line] of text.slice(0, runAt + 1).entries()) {
    if (i >= blockAt && i < blockEnd) continue;
    // HOME and TMPDIR are read only after the hash check, and only to pass to Node.
    const late = i > hashAt;
    for (const bad of late ? [/\.wideawake/, /\$w\b/] : [/\bHOME\b/, /\.wideawake/, /\bTMPDIR\b/, /\$w\b/, /\$home\b/, /\$tmpdir\b/]) {
      assert.ok(!bad.test(line), `line ${i + 1} names ${bad}: ${line}`);
    }
    for (const m of line.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) {
      assert.ok(own.has(m[1]), `line ${i + 1} reads $${m[1]} that the script did not set: ${line}`);
    }
  }
});

// Project files and folder names the hand-over refuses, and its agreement with the core's reader.

test('a project file committed on main as a link is refused', () => {
  const t = setup();
  const other = versionDir(t.home, '0.2.0');
  writeTree(other, { ...STUB_TREE, 'core/scripts/status.mjs': stub('other') });
  const text = yamlFor('0.2.0', dirHash(other).hash);
  const target = path.join(tmp('link-target'), 'target');
  fs.writeFileSync(target, text);
  const oid = gitIn(t.project, 'hash-object', '-w', target).trim();
  gitIn(t.project, 'rm', '--cached', '-q', 'wideawake.yaml');
  gitIn(t.project, 'update-index', '--add', '--cacheinfo', `120000,${oid},wideawake.yaml`);
  gitIn(t.project, 'commit', '-m', 'a link');
  assert.equal(gitIn(t.project, 'ls-tree', 'main', '--', 'wideawake.yaml').split(' ')[0], '120000');
  assert.equal(gitIn(t.project, 'cat-file', 'blob', 'main:wideawake.yaml'), text);
  refused(t.run(), ['wideawake.yaml on main is not a plain file'], t);
});

test('a project folder whose name ends in a newline is refused', () => {
  const t = setup();
  const other = versionDir(t.home, '0.2.0');
  writeTree(other, { ...STUB_TREE, 'core/scripts/status.mjs': stub('sibling') });
  const parent = tmp('newline');
  const first = path.join(parent, 'proj\n');
  const sibling = path.join(parent, 'proj');
  makeRepo(first, {
    'wideawake.yaml': yamlFor('0.1.0', dirHash(t.vdir).hash),
    'scripts/status': { text: fs.readFileSync(script('status'), 'utf8'), mode: 0o755 },
  });
  makeRepo(sibling, { 'wideawake.yaml': yamlFor('0.2.0', dirHash(other).hash) });
  const r = spawnSync(path.join(first, 'scripts', 'status'), [], {
    cwd: first,
    env: { HOME: t.home, TMPDIR: t.tmpdir, PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  refused(r, ["the project folder's name holds a newline"], t);
  assert.ok(!r.stdout.includes('sibling'));
});

test('a TMPDIR holding a backslash is refused', () => {
  const t = setup();
  const odd = path.join(t.tmpdir, 'a\\b');
  fs.mkdirSync(odd);
  refused(t.run([], { env: { TMPDIR: odd } }), ['TMPDIR holds a backslash'], t);
  assert.deepEqual(fs.readdirSync(odd), []);
});

test("the hand-over and the core's reader agree on main's project file", () => {
  const t = setup();
  const h = dirHash(t.vdir).hash;
  const base = yamlFor('0.1.0', h);
  const texts = [
    ['the valid file', base],
    ['core_from: system', `${base}core_from: system\n`],
    ['core_hash missing', base.replace(/^core_hash: .*\n/m, '')],
    ['wideawake twice', `${base}wideawake: 0.1.0\n`],
    ['wideawake quoted', yamlFor("'0.1.0'", h)],
    ['wideawake a path', yamlFor('../../x', h)],
    ['core_from other', `${base}core_from: other\n`],
    ...SYSTEM_SPELLINGS.map((s) => [JSON.stringify(s), `${base}${s}\n`]),
    ...UNREAD_YAMLS.map(([name, make]) => [name, make(h)]),
  ];
  let committed = base;
  for (const [name, text] of texts) {
    if (text !== committed) t.setYaml(text);
    committed = text;
    const r = t.run();
    if (r.status === 3) {
      assert.equal(r.stdout, '', name);
      assert.notEqual(name, 'the valid file', `the valid file was refused: ${r.stderr}`);
      continue;
    }
    assert.equal(r.status, 0, `${name}: exit ${r.status}, stderr ${r.stderr}`);
    const read = readProject(text);
    assert.deepEqual(read.problems, [], `${name}: the hand-over ran on a file the core's reader refuses`);
    assert.equal(read.value.wideawake, '0.1.0', `${name}: wideawake`);
    assert.equal(read.value.core_hash, h, `${name}: core_hash`);
    assert.equal(read.value.core_from, 'user', `${name}: core_from`);
  }
  assert.deepEqual(t.leftovers(), []);
});
