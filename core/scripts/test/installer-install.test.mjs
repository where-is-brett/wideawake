// What the root-owned installer does with a judged copy: what it finds there of the version already,
// the record, the place, and what is left when a run is stopped. Every row runs a copy of the program on
// a stand-in Mac under $TMPDIR; nothing here is run as root.
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  PROGRAM, MSG, SESSION, ADMIN, BASE_FILES, PROJECTS, makeMac, makeSource, repoSource, recordText, fakeIdFolder, run, adopt, install, start, refused, tree,
} from './root-installer-kit.mjs';
import { mkTmp } from './land-kit.mjs';
import { recordTable } from './record-table.mjs';
import { readInstallRecord, systemVersion, nodeChainProblems } from '../lib/install-record.mjs';
import { dirHash, hardGit } from '../lib/version.mjs';
import { readChangelog } from '../lib/changelog.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const V = '0.2.0';
const me = process.getuid();
const source = () => fs.readFileSync(PROGRAM, 'utf8');
const PAGE = /^PAGE=(.*)$/m.exec(source())?.[1];
const ASKED = 'The account your sessions run in: \n';
const ASKED_ID = `${ASKED}The project's id (project: in its wideawake.yaml): \n`;
const askedHash = (v) => `${ASKED_ID}Open this page yourself and copy the hash of ${v} from it, never from a session or a script:\n${PAGE}/blob/refs/tags/v${v}/CHANGELOG.md\nThe hash: \n`;
const installed = (project, v = V) => `Installed Wideawake ${v} for ${project}. Your sessions' account can run it and cannot change it.\n`;

const remove = (mac) => `sudo ${mac.sys}/installer remove ${V}`;
const UNREADABLE = (mac) => `the record of ${V} cannot be read. Take the version away and install it again: ${remove(mac)}`;
const DAMAGED = (mac) => `the installed ${V} is not what its record says. Take it away, then install it again for each of its projects: ${remove(mac)}`;
const UNFINISHED = (mac) => `an earlier install of ${V} did not finish. Take it away first: ${remove(mac)}`;
const CHANGED = `the published hash of ${V} has changed since you installed it. Stop, keep what you have, and ask the publisher why`;
const UNPUT = `${V} could not be put in place. Try again`;
const RUNNING = (mac) => `another run is going, or one was cut off. If none is going: sudo rm -rf ${mac.sys}/.work`;

// Made-up Nodes: the running one's folders may be writable where the tests run.
function madeNode() {
  const file = path.join(fs.realpathSync(mkTmp('node-')), 'node');
  fs.writeFileSync(file, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(file, 0o755);
  return file;
}
const NODE = madeNode();
const OTHER_NODE = madeNode();

// An adopted stand-in Mac whose sessions' home is the one that holds `s`. `as` and `canWrite` are files
// the copy reads before each of the two answers; a row writes into one when it wants something there.
function ready(s) {
  const dir = mkTmp('hooks-');
  const hooks = { as: path.join(dir, 'as'), canWrite: path.join(dir, 'can-write') };
  for (const file of Object.values(hooks)) fs.writeFileSync(file, ':\n');
  const mac = makeMac({ home: s.home, listOnly: true, hooks });
  adopt(mac);
  return mac;
}
const vd = (mac, v = V) => `${mac.sys}/${v}`;
const rec = (mac, v = V) => `${mac.sys}/records/${v}`;
const read = (mac, v = V) => fs.readFileSync(rec(mac, v), 'utf8');
const put = (mac, s, over) => install(mac, s, { node: NODE, ...over });

function ok(r, project = 'alpha-one', v = V) {
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, installed(project, v));
  assert.equal(r.stderr, askedHash(v));
}
// A refusal after all three questions, with nothing changed.
function left(r, line, mac, before) {
  refused(r, line, mac, before);
  assert.equal(r.stderr, `${askedHash(V)}${MSG(line)}\n`);
}
// The same, where the run may have left a folder behind.
function said(r, line) {
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, `${askedHash(V)}${MSG(line)}\n`);
}
// A Mac with the version installed for alpha-one.
function holding() {
  const s = makeSource(V);
  const mac = ready(s);
  ok(put(mac, s));
  return { mac, s };
}

function listed(dir) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk('');
  return out.sort();
}

// A function of the program, from the line that starts it to the brace that closes it.
function cut(name) {
  const lines = source().split('\n');
  const a = lines.findIndex((l) => l.startsWith(`${name}() {`));
  const b = lines.findIndex((l, i) => i > a && l === '}');
  assert.ok(a >= 0 && b > a, `${name} not found`);
  return lines.slice(a, b + 1).join('\n');
}

describe('a version is installed', () => {
  it('I1: a first install writes the version, its record and nothing else', () => {
    const s = makeSource(V);
    const mac = ready(s);
    ok(put(mac, s));
    const text = recordText({ version: V, hash: s.hash, node: NODE, projects: { 'alpha-one': ['none', 'none'] } });
    assert.equal(read(mac), text);
    const { value, problems } = readInstallRecord(text);
    assert.deepEqual(problems, []);
    assert.equal(value.admin, ADMIN);
    assert.deepEqual(tree(mac.sys), [
      `d755 ${V}`,
      ...tree(s.dir).map((l) => l.replace(' ', ` ${V}/`)),
      'd755 records',
      'f755 installer',
      `f644 records/${V}`,
    ].sort());
    assert.equal(dirHash(vd(mac), { scope: true }).hash, s.hash);
  });

  it("I2: this repository's own core/ installs, and the core's reader finds no problem with it", () => {
    const s = repoSource(V);
    const mac = ready(s);
    ok(put(mac, s));
    execFileSync('/bin/chmod', ['-R', 'a-w', mac.base]);
    try {
      const got = systemVersion(V, { system: { root: mac.sys, rootUid: me, up: mac.up } });
      // The made-up Node lies under $TMPDIR, which this account can write: its own chain is left out.
      const node = nodeChainProblems(NODE, { owners: [0, me, ADMIN] });
      assert.deepEqual(got.problems.filter((p) => !node.includes(p)), []);
      assert.equal(got.hash, s.hash);
    } finally {
      execFileSync('/bin/chmod', ['-R', 'u+w', mac.base]);
    }
  });

  it("I3: 0.1.0's own files install to the hash its change log entry names", () => {
    const old = '0.1.0';
    const hash = readChangelog(fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'), { approval: false }).value.get(old).hash;
    const edit = Object.fromEntries(Object.keys(BASE_FILES).map((k) => [k, false]));
    // The release is the first commit whose change log holds the hash. One listing and one read of its
    // files, not one git process for each.
    const commit = hardGit(ROOT, ['log', `-S${hash}`, '--format=%H', '--', 'CHANGELOG.md']).trim().split('\n').at(-1);
    const files = hardGit(ROOT, ['ls-tree', '-r', '-z', '--full-tree', commit, '--', 'VERSION', 'core']).split('\0').filter(Boolean)
      .map((line) => /^(\d+) blob (\S+)\t(.*)$/s.exec(line));
    const blobs = execFileSync('/usr/bin/git', ['--no-replace-objects', 'cat-file', '--batch'], { cwd: ROOT, input: files.map((f) => `${f[2]}\n`).join(''), maxBuffer: 1 << 30 });
    let at = 0;
    for (const [, mode, , name] of files) {
      // Each file comes as "<id> blob <size>", its bytes and a new line.
      const start = blobs.indexOf('\n', at) + 1;
      const end = start + Number(blobs.toString('utf8', at, start).split(' ')[2]);
      edit[name] = { text: blobs.subarray(start, end), mode: mode === '100755' ? 0o755 : 0o644 };
      at = end + 1;
    }
    const s = makeSource(old, { edit });
    assert.equal(s.hash, hash);
    const mac = ready(s);
    ok(put(mac, s, { typed: hash }), 'alpha-one', old);
    assert.equal(dirHash(vd(mac, old), { scope: true }).hash, hash);
  });

  it('I4: a second project on one version, then the first again with another Node', () => {
    const { mac, s } = holding();
    const inode = fs.statSync(vd(mac)).ino;
    ok(put(mac, s, { project: 'beta' }), 'beta');
    const both = { 'alpha-one': ['none', 'none'], beta: ['none', 'none'] };
    assert.equal(read(mac), recordText({ version: V, hash: s.hash, node: NODE, projects: both }));
    // A line that was there stays as it is, its hostname included.
    fs.writeFileSync(rec(mac), recordText({ version: V, hash: s.hash, node: NODE, projects: PROJECTS }));
    ok(put(mac, s, { node: OTHER_NODE, admin: 4242 }));
    assert.equal(read(mac), recordText({ version: V, hash: s.hash, node: OTHER_NODE, admin: 4242, projects: PROJECTS }));
    // An id that sorts before the ones there is put before them.
    ok(put(mac, s, { project: '0' }), '0');
    assert.equal(read(mac), recordText({ version: V, hash: s.hash, node: NODE, projects: { 0: ['none', 'none'], ...PROJECTS } }));
    assert.equal(fs.statSync(vd(mac)).ino, inode);
  });

  it('I5: two versions sit side by side', () => {
    const { mac, s } = holding();
    const before = tree(vd(mac));
    ok(put(mac, makeSource('0.3.0', { home: s.home })), 'alpha-one', '0.3.0');
    assert.deepEqual(tree(vd(mac)), before);
    assert.deepEqual(fs.readdirSync(`${mac.sys}/records`).sort(), [V, '0.3.0']);
  });

  it('I6: the hash with blanks and a tab around it', () => {
    const s = makeSource(V);
    const mac = ready(s);
    ok(put(mac, s, { typed: `  \t${s.hash} \t ` }));
    assert.equal(readInstallRecord(read(mac)).value.hash, s.hash);
  });

  it('I7: an id of 20 characters is written and read back', () => {
    const s = makeSource(V);
    const mac = ready(s);
    const id = 'z'.repeat(20);
    ok(put(mac, s, { project: id }), id);
    assert.deepEqual([...readInstallRecord(read(mac)).value.projects.keys()], [id]);
    ok(put(mac, s, { project: id }), id);
  });

  it('I8: the record to be written is read back before anything is renamed', () => {
    assert.match(source(), /\n {2}install\) .*; place ;;\n/);
    const code = cut('place').split('\n').filter((l) => !/^\s*#/.test(l));
    const check = code.indexOf('  read_record "$work/record" >/dev/null || no "$unput"');
    const rename = code.findIndex((l) => l.includes('/bin/mv '));
    assert.ok(check >= 0 && rename > check, `${check}, ${rename}`);
  });

  // What a caller may leave in the environment.
  const LEFT = { GREP_OPTIONS: '-v', CLICOLOR_FORCE: '1', CLICOLOR: '1', LSCOLORS: 'Gxfxcxdxbxegedabagacad', BLOCKSIZE: '1k', POSIXLY_CORRECT: '1', LANG: 'xx_XX.UTF-8', BASH_ENV: '/made/up/env', ENV: '/made/up/env' };
  // An install over a level with a deny entry: with a second line in its listing, acl_allows runs its
  // grep, which GREP_OPTIONS would turn round.
  function over(env, first = []) {
    const s = makeSource(V);
    const mac = ready(s);
    execFileSync('/bin/chmod', ['+a', 'everyone deny delete', mac.up[2]]);
    try {
      const r = run(mac, [...first, 'install', V, '--node', NODE], { input: `${SESSION}\nalpha-one\n${s.hash}\n`, env });
      const plain = (t) => t.replaceAll(mac.base, '<base>').replaceAll(s.hash, '<hash>');
      const record = fs.existsSync(rec(mac)) ? plain(read(mac)) : null;
      return { status: r.status, stdout: r.stdout, stderr: plain(r.stderr), record, tree: tree(mac.sys) };
    } finally {
      execFileSync('/bin/chmod', ['-N', mac.up[2]]);
    }
  }

  it('I9: a fake id first on PATH and the variables a caller may leave change nothing', () => {
    const without = over();
    assert.equal(without.status, 0, without.stderr);
    assert.deepEqual(over({ PATH: `${fakeIdFolder()}:/usr/bin:/bin` }), without);
    assert.deepEqual(over(LEFT), without);
    // They do bite a run that keeps them, as one with the internal marker typed first does.
    const bitten = over(LEFT, ['--wideawake-clean-env']);
    assert.equal(bitten.status, 3, bitten.stderr);
    assert.equal(bitten.stderr, `${MSG('<base>/usr/local/lib has an access-list entry that allows')}\n`);
    assert.equal(bitten.record, null);
  });
});

describe('what is there already', () => {
  it("P1: a record that does not read", () => {
    const { mac, s } = holding();
    const good = recordText({ version: V, hash: s.hash, node: NODE });
    const spoiled = [
      'not a record\n',
      good.replace(`version ${V}`, 'version 0.2.1'),
      good.slice(0, -1),
      good.replace('project beta', 'project Beta'),
      `${good}project aaa guard_pins none hostname none\n`,
      good.replace('hostname none', 'hostname -bad'),
      good.replace('guard_pins none', 'guard_pins /made/./up'),
      good.replace(/admin \d+/, 'admin 0'),
    ];
    for (const text of spoiled) {
      assert.notEqual(text, good);
      fs.writeFileSync(rec(mac), text);
      left(put(mac, s), UNREADABLE(mac), mac, tree(mac.sys));
      assert.equal(read(mac), text);
    }
    // Nor is a record that is no plain file read, or written into, though the text it leads to is good.
    fs.writeFileSync(`${mac.base}/made-up`, good);
    for (const make of [() => fs.mkdirSync(rec(mac)), () => fs.symlinkSync(`${mac.base}/made-up`, rec(mac))]) {
      fs.rmSync(rec(mac), { recursive: true, force: true });
      make();
      left(put(mac, s), UNREADABLE(mac), mac, tree(mac.sys));
    }
  });

  it('P2: read_record takes exactly the valid texts of the table', () => {
    const lines = source().split('\n');
    const prog = ['set -eu', ...['nl=$(printf', 'uid_ok()'].map((s) => lines.find((l) => l.startsWith(s))), cut('read_record'), `version=${V}`, 'if read_record "$1"; then :; else printf refused; fi'].join('\n');
    const dir = mkTmp('records-');
    const rows = recordTable({ version: V, hash: `sha256:${'a'.repeat(64)}`, node: '/opt/made/up/node', admin: 501 });
    // Beside the table: each line is taken only in its own place. A hash, node or admin line a second
    // time at the end, and a project line in place of the hash or the node. The id sorts first.
    const good = rows[0].text.split('\n');
    const extra = 'project a guard_pins none hostname none';
    for (const i of [2, 3, 4]) rows.push({ name: `line ${i + 1} a second time at the end`, text: `${rows[0].text}${good[i]}\n`, valid: false });
    for (const i of [2, 3]) rows.push({ name: `a project line in place of line ${i + 1}`, text: good.map((l, j) => (j === i ? extra : l)).join('\n'), valid: false });
    const wrong = rows.flatMap(({ name, text, valid }, i) => {
      fs.writeFileSync(path.join(dir, `r${i}`), text);
      const r = spawnSync('/bin/sh', ['-c', prog, 'sh', `r${i}`], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
      // A text that is taken gives its lines from the third on.
      const want = valid ? text.split('\n').slice(2).join('\n') : 'refused';
      return r.status === 0 && r.stdout === want && r.stderr === '' ? [] : [name];
    });
    assert.deepEqual(wrong, []);
  });

  it('P2: a grep that fails is not a record without a bad line', () => {
    const lines = source().split('\n');
    const text = recordText({ version: V, hash: `sha256:${'a'.repeat(64)}`, node: '/opt/made/up/node', admin: 501 });
    const dir = mkTmp('records-');
    fs.writeFileSync(path.join(dir, 'r'), text);
    // The grep that looks for a bad line, then the one that looks for a bad path.
    for (const grep of [/\/usr\/bin\/grep -Ev/, /\/usr\/bin\/grep -E(?=[cq] )/]) {
      const code = cut('read_record');
      assert.match(code, grep);
      const prog = ['set -eu', 'broke() { return 2; }', ...['nl=$(printf', 'uid_ok()'].map((s) => lines.find((l) => l.startsWith(s))), code.replace(grep, 'broke -E'), `version=${V}`, 'if read_record "$1" >/dev/null; then :; else printf refused; fi'].join('\n');
      const r = spawnSync('/bin/sh', ['-c', prog, 'sh', 'r'], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
      assert.equal(r.stdout, 'refused', `${grep} ${r.stderr}`);
    }
  });

  const FAULTS = {
    'a changed byte': (d) => fs.appendFileSync(`${d}/core/pages/block.md`, 'x'),
    'a link': (d) => fs.symlinkSync('VERSION', `${d}/core/link`),
    'a pipe': (d) => execFileSync('/usr/bin/mkfifo', [`${d}/core/pipe`]),
    'a folder of mode 775': (d) => fs.chmodSync(`${d}/core/pages`, 0o775),
    'a file others may write': (d) => fs.chmodSync(`${d}/VERSION`, 0o646),
    'an allowing entry': (d) => execFileSync('/bin/chmod', ['+a', 'everyone allow write', `${d}/core/pages/block.md`]),
    'a file on no list': (d) => fs.writeFileSync(`${d}/core/extra`, 'x\n'),
    'a file where the version is': (d) => {
      fs.rmSync(d, { recursive: true });
      fs.writeFileSync(d, 'x\n');
    },
    'a link where the version is': (d) => {
      fs.renameSync(d, `${d}.real`);
      fs.symlinkSync(`${d}.real`, d);
    },
    'no folder': (d) => fs.rmSync(d, { recursive: true }),
  };
  for (const [name, spoil] of Object.entries(FAULTS)) {
    it(`P3: an installed version with ${name} is not what its record says`, () => {
      const { mac, s } = holding();
      spoil(vd(mac));
      left(put(mac, s), DAMAGED(mac), mac, tree(mac.sys));
    });
  }

  // The hash passes an empty folder by. Its name is judged, or a new line in it could split the list of
  // entries that allow and hide one.
  const NAMES = { 'a new line and usr, with an entry that allows': 'VERSION\nusr', 'a blank': 'a b', 'a new line': 'a\nb' };
  for (const [name, folder] of Object.entries(NAMES)) {
    it(`P3: an installed version with an empty folder whose name holds ${name} is not what its record says`, () => {
      const { mac, s } = holding();
      fs.mkdirSync(path.join(vd(mac), folder));
      if (folder.startsWith('VERSION')) execFileSync('/bin/chmod', ['+a', 'everyone allow write', path.join(vd(mac), folder)]);
      left(put(mac, s), DAMAGED(mac), mac, tree(mac.sys));
    });
  }

  it('P3: the lock gone before the version is looked at does not make it damaged', () => {
    const { mac, s } = holding();
    // read_record runs just before the look: here it first takes the lock and what is in it away.
    fs.writeFileSync(mac.hooks.canWrite, `${cut('read_record').replace('{\n', `{\n  /bin/rm -rf '${mac.sys}/.work'\n`)}\n`);
    said(put(mac, s), UNPUT);
  });

  it('P4: installed and whole, and the published hash is another', () => {
    const { mac, s } = holding();
    fs.appendFileSync(path.join(s.dir, 'core/pages/block.md'), 'More.\n');
    const { hash } = dirHash(s.dir, { scope: true });
    left(put(mac, s, { typed: hash }), CHANGED, mac, tree(mac.sys));
  });

  // The folder is judged against its record before the pasted hash is: a changed folder is damaged,
  // whatever the publisher now says.
  it('P4: installed and changed, and the published hash is another', () => {
    const { mac, s } = holding();
    fs.appendFileSync(`${vd(mac)}/core/pages/block.md`, 'x');
    fs.appendFileSync(path.join(s.dir, 'core/pages/block.md'), 'More.\n');
    const { hash } = dirHash(s.dir, { scope: true });
    left(put(mac, s, { typed: hash }), DAMAGED(mac), mac, tree(mac.sys));
  });

  it("P3: a version that is not root's is refused", () => {
    const dir = mkTmp('own-');
    fs.writeFileSync(path.join(dir, 'VERSION'), 'x\n');
    const ask = (uid) => spawnSync('/bin/sh', ['-c', ['set -eu', `ROOT_UID=${uid}`, cut('sound'), 'sound "$1"'].join('\n'), 'sh', dir], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
    assert.deepEqual([ask(me).status, ask(me).stderr], [0, '']);
    assert.deepEqual([ask(0).status, ask(0).stderr], [1, '']);
  });

  it('P5: a folder without a record and with the same files is used', () => {
    const { mac, s } = holding();
    const inode = fs.statSync(vd(mac)).ino;
    fs.rmSync(rec(mac));
    ok(put(mac, s));
    assert.equal(fs.statSync(vd(mac)).ino, inode);
    assert.equal(readInstallRecord(read(mac)).value.hash, s.hash);
  });

  it('P5: a folder without a record that is not this copy is an install that did not finish', () => {
    const nowhere = (d) => {
      fs.rmSync(d, { recursive: true });
      fs.symlinkSync(`${d}.gone`, d);
    };
    for (const spoil of [(d) => fs.appendFileSync(`${d}/core/pages/block.md`, 'x'), FAULTS['a link'], FAULTS['a folder of mode 775'], FAULTS['a file where the version is'], nowhere]) {
      const { mac, s } = holding();
      fs.rmSync(rec(mac));
      spoil(vd(mac));
      left(put(mac, s), UNFINISHED(mac), mac, tree(mac.sys));
    }
  });

  it('P6: the record cannot be renamed into place, and the next run finishes', () => {
    const s = makeSource(V);
    const mac = ready(s);
    fs.chmodSync(`${mac.sys}/records`, 0o555);
    try {
      said(put(mac, s), UNPUT);
    } finally {
      fs.chmodSync(`${mac.sys}/records`, 0o755);
    }
    assert.deepEqual(fs.readdirSync(mac.sys).sort(), [V, 'installer', 'records']);
    assert.deepEqual(fs.readdirSync(`${mac.sys}/records`), []);
    ok(put(mac, s));
  });

  it("P6: the folder cannot be renamed into place, and the clean-up's own failure is silent", () => {
    const s = makeSource(V);
    const mac = ready(s);
    // By now the lock is taken.
    fs.writeFileSync(mac.hooks.as, `/bin/chmod 555 '${mac.sys}'\n`);
    try {
      said(put(mac, s), UNPUT);
    } finally {
      fs.chmodSync(mac.sys, 0o755);
    }
    fs.writeFileSync(mac.hooks.as, ':\n');
    assert.deepEqual(fs.readdirSync(mac.sys).sort(), ['.work', 'installer', 'records']);
    assert.deepEqual(fs.readdirSync(`${mac.sys}/.work`), []);
    const again = put(mac, s);
    assert.equal(again.stderr, `${MSG(RUNNING(mac))}\n`);
    fs.rmSync(`${mac.sys}/.work`, { recursive: true });
    ok(put(mac, s));
  });

  // The folder changes between its rename and its last hashing: when `level` asks about it.
  const changes = (mac) => fs.writeFileSync(mac.hooks.canWrite, `case $1 in '${vd(mac)}') printf x >>"$1/core/pages/block.md" ;; esac\n`);

  it('P7: a folder this run put there, and that then differs, is taken away again', () => {
    const s = makeSource(V);
    const mac = ready(s);
    changes(mac);
    said(put(mac, s), UNPUT);
    assert.deepEqual(tree(mac.sys), ['d755 records', 'f755 installer']);
  });

  it('P7: a folder that was there before is left, and called damaged', () => {
    for (const record of [true, false]) {
      const { mac, s } = holding();
      const inode = fs.statSync(vd(mac)).ino;
      if (!record) fs.rmSync(rec(mac));
      changes(mac);
      const before = tree(mac.sys);
      said(put(mac, s, { project: 'beta' }), DAMAGED(mac));
      assert.deepEqual(tree(mac.sys), before);
      assert.equal(fs.statSync(vd(mac)).ino, inode);
      if (record) assert.doesNotMatch(read(mac), /beta/);
    }
  });
});

// What a hand-over script would find: no record without its whole folder.
function handoverView(mac) {
  if (!fs.existsSync(rec(mac))) return;
  const { value, problems } = readInstallRecord(read(mac));
  assert.deepEqual(problems, []);
  assert.equal(dirHash(vd(mac), { scope: true }).hash, value.hash);
}

// Waits, a minute at most, until `seen` says so.
async function until(seen, what) {
  const t0 = Date.now();
  while (!seen()) {
    assert.ok(Date.now() - t0 < 60_000, `never ${what}`);
    await sleep(1);
  }
}
const ARGS = ['install', V, '--node', NODE];
const answers = (s) => `${SESSION}\nalpha-one\n${s.hash}\n`;
const there = (p) => fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined;
// The folder of each run that holds the lock.
const works = (mac) => (there(`${mac.sys}/.work`) ? fs.readdirSync(`${mac.sys}/.work`) : []);

// The files that make a copy last long enough to be stopped in, and how many of them are in it now.
const BULK = 60;
function copied(mac) {
  try {
    return works(mac).reduce((n, w) => n + fs.readdirSync(`${mac.sys}/.work/${w}/new/core/data`).length, 0);
  } catch (e) {
    // The copy has been moved into place, so all of them were made.
    if (e.code !== 'ENOENT') throw e;
    return BULK;
  }
}

// A run that a failed row leaves waiting at a question would hold the whole file up: it is stopped.
const started = [];
function begun(mac, options) {
  const r = start(mac, ARGS, options);
  started.push(r.child);
  return r;
}

// The moments a run is stopped at. Each starts a run and comes back once it is there.
const MOMENTS = {
  'the second question': async (mac) => {
    const r = begun(mac);
    r.child.stdin.write(`${SESSION}\n`);
    await until(() => r.seen().includes("The project's id"), 'asked');
    return r;
  },
  'the copy': async (mac, s) => {
    const r = begun(mac, { input: answers(s) });
    await until(() => works(mac).some((w) => there(`${mac.sys}/.work/${w}/new/core/data`)), 'copying');
    return r;
  },
  'the version folder is there': async (mac, s) => {
    const r = begun(mac, { input: answers(s) });
    await until(() => there(vd(mac)), 'in place');
    return r;
  },
  'the record is there': async (mac, s) => {
    const r = begun(mac, { input: answers(s) });
    await until(() => there(rec(mac)), 'recorded');
    return r;
  },
};

describe('a run is stopped', () => {
  afterEach(() => {
    for (const child of started.splice(0)) child.kill('SIGKILL');
  });
  const STATUS = { TERM: 143, INT: 130, HUP: 129, QUIT: 131 };
  for (const [row, moment] of [['S1', 'the second question'], ['S2', 'the copy']]) {
    for (const [signal, status] of Object.entries(STATUS)) {
      it(`${row}: ${signal} at ${moment} leaves everything as it was`, async () => {
        const s = makeSource(V, { bulk: row === 'S2' ? BULK : 0 });
        const mac = ready(s);
        const before = tree(mac.sys);
        const r = await MOMENTS[moment](mac, s);
        // The signal falls into the copy: not all of it has been made.
        if (row === 'S2') assert.ok(copied(mac) < BULK, `all ${BULK} were copied`);
        const stop = () => r.child.kill(`SIG${signal}`);
        stop();
        // The shell holds a signal that lands between a question and its `read` until the answer comes, and
        // a second one ends it. So at the question the signal is sent again until the run has ended.
        const again = row === 'S1' ? setInterval(stop, 200) : undefined;
        const got = await Promise.race([r.done, sleep(30_000, { status: 'still waiting' }, { ref: false })]);
        clearInterval(again);
        assert.deepEqual([got.status, got.signal, got.stdout], [status, null, ''], got.stderr);
        assert.deepEqual(tree(mac.sys), before);
        handoverView(mac);
      });
    }
  }

  it('S7: a second TERM while the run cleans up does not leave its lock', async () => {
    const s = makeSource(V);
    const mac = ready(s);
    const before = tree(mac.sys);
    const r = await MOMENTS['the second question'](mac, s);
    // Files enough in the run's own folder that its clean-up is still at work when the second one comes.
    const FILES = 5000;
    const many = `${mac.sys}/.work/${works(mac)[0]}/many`;
    fs.mkdirSync(many);
    for (let i = 0; i < FILES; i++) fs.writeFileSync(`${many}/f${i}`, '');
    const left = () => {
      try {
        return fs.readdirSync(many).length;
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        return 0;
      }
    };
    let ended = false;
    r.done.then(() => (ended = true));
    // The first is sent until the clean-up has begun: one that falls before the question is read is held.
    while (left() === FILES) {
      assert.ok(!ended, 'the run ended without a clean-up');
      r.child.kill('SIGTERM');
      for (let i = 0; i < 100 && left() === FILES; i++) await sleep(2);
    }
    assert.ok(left() > 0, 'the clean-up had ended');
    r.child.kill('SIGTERM');
    const got = await r.done;
    assert.deepEqual([got.status, got.signal, got.stdout], [143, null, ''], got.stderr);
    assert.deepEqual(tree(mac.sys), before);
  });

  for (const [moment, begin] of Object.entries(MOMENTS)) {
    it(`S3: SIGKILL when ${moment}: the next run says what to run first, or ends the work`, async () => {
      const s = makeSource(V, { bulk: BULK });
      const mac = ready(s);
      const r = await begin(mac, s);
      r.child.kill('SIGKILL');
      await r.done;
      handoverView(mac);
      let next = put(mac, s);
      const cutOff = next.status !== 0;
      if (cutOff) {
        assert.equal(next.stderr, `${MSG(RUNNING(mac))}\n`);
        fs.rmSync(`${mac.sys}/.work`, { recursive: true, maxRetries: 5 });
        next = put(mac, s);
      }
      ok(next);
      if (moment === 'the second question' || moment === 'the copy') assert.ok(cutOff, 'the run had ended');
      handoverView(mac);
      assert.deepEqual(listed(vd(mac)), listed(s.dir));
    });
  }

  it('S5: of two runs at once one installs, and the other says so', async () => {
    const s = makeSource(V);
    const mac = ready(s);
    const first = await MOMENTS['the second question'](mac, s);
    const second = put(mac, s);
    assert.equal(second.status, 3);
    assert.equal(second.stderr, `${MSG(RUNNING(mac))}\n`);
    first.child.stdin.end(`alpha-one\n${s.hash}\n`);
    const got = await first.done;
    assert.equal(got.status, 0, got.stderr);
    assert.equal(got.stdout, installed('alpha-one'));
    handoverView(mac);
  });

  it("S5: a run whose lock was deleted by hand never takes the next run's folder", async () => {
    const s = makeSource(V);
    const mac = ready(s);
    const first = await MOMENTS['the second question'](mac, s);
    fs.rmSync(`${mac.sys}/.work`, { recursive: true });
    const second = await MOMENTS['the second question'](mac, s);
    const [folder] = works(mac);
    first.child.stdin.end('');
    assert.equal((await first.done).status, 3);
    assert.deepEqual(works(mac), [folder]);
    second.child.stdin.end(`alpha-one\n${s.hash}\n`);
    const got = await second.done;
    assert.equal(got.status, 0, got.stderr);
    assert.equal(got.stdout, installed('alpha-one'));
    assert.ok(!there(`${mac.sys}/.work`));
    handoverView(mac);
  });

  it('S6: the lock and the folder in it are for root alone', async () => {
    const s = makeSource(V);
    const mac = ready(s);
    const r = await MOMENTS['the second question'](mac, s);
    const [folder, ...more] = works(mac);
    assert.deepEqual(more, []);
    for (const p of [`${mac.sys}/.work`, `${mac.sys}/.work/${folder}`]) assert.equal(fs.statSync(p).mode & 0o7777, 0o700, p);
    r.child.stdin.end('');
    await r.done;
  });
});
