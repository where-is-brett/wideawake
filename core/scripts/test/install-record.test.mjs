// The install record and the ownership walk. The record is parsed from text; the walks are
// judged by lstat and by the running user's own write test, so every tree here is made under a
// fresh folder in the real temporary folder, with the installed tree made read-only to this
// process (as the real one is to a session's user) and given back its write bit only to be removed.
// $TMPDIR lies under /private/tmp (mode 1777), so no test tree has a clean chain from /: the
// tests pass their own `up` (folders they made) and the running uid as the root's uid.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SYSTEM, readInstallRecord, pathProblems, nodeChainProblems, systemVersion, aclTextProblems } from '../lib/install-record.mjs';
import { dirHash } from '../lib/version.mjs';
import { recordTable } from './record-table.mjs';

const UID = process.getuid();
const TMP = fs.realpathSync(os.tmpdir());
const made = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(TMP, 'wideawake-ir-'));
  made.push(d);
  return d;
};
const give = (p) => {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    fs.chmodSync(p, 0o700);
    for (const n of fs.readdirSync(p)) give(path.join(p, n));
  } else fs.chmodSync(p, 0o600);
};
after(() => {
  for (const d of made) {
    give(d);
    fs.rmSync(d, { recursive: true, force: true });
  }
});
const lock = (p) => {
  const st = fs.lstatSync(p);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    for (const n of fs.readdirSync(p)) lock(path.join(p, n));
    fs.chmodSync(p, 0o555);
  } else fs.chmodSync(p, 0o444);
};
const named = (problems, p) => problems.some((x) => x.startsWith(`${p}:`));
const aclAdd = (p) => {
  const r = spawnSync('/bin/chmod', ['+a', 'everyone allow add_file', p]);
  assert.equal(r.status, 0, `chmod +a failed: ${r.stderr}`);
};

// ---- SYSTEM -------------------------------------------------------------------------------

test('SYSTEM: the installed root, root uid and the folders above it, frozen', () => {
  assert.deepEqual(SYSTEM, { root: '/usr/local/lib/wideawake', rootUid: 0, up: ['/', '/usr', '/usr/local', '/usr/local/lib'] });
  assert.ok(Object.isFrozen(SYSTEM));
  assert.ok(Object.isFrozen(SYSTEM.up));
});

// ---- readInstallRecord ---------------------------------------------------------------------

const HASH = `sha256:${'a'.repeat(64)}`;
const BASE_LINES = [
  'wideawake-install 1',
  'version 0.2.0',
  `hash ${HASH}`,
  'node /opt/made/up/node',
  'admin 501',
  'project alpha-one guard_pins /made/up/pins hostname dash.example.test',
  'project beta guard_pins none hostname none',
];
const text = (lines) => lines.join('\n') + '\n';
const withLine = (n, line) => BASE_LINES.map((l, i) => (i === n - 1 ? line : l));
const CR = String.fromCharCode(13);
const E_ACUTE = String.fromCharCode(0xe9);
const DEL = String.fromCharCode(0x7f);

test('readInstallRecord: the sample parses; none becomes null', () => {
  const { value, problems } = readInstallRecord(text(BASE_LINES));
  assert.deepEqual(problems, []);
  assert.equal(value.version, '0.2.0');
  assert.equal(value.hash, HASH);
  assert.equal(value.node, '/opt/made/up/node');
  assert.equal(value.admin, 501);
  assert.ok(value.projects instanceof Map);
  assert.deepEqual([...value.projects.keys()], ['alpha-one', 'beta']);
  assert.deepEqual(value.projects.get('alpha-one'), { guardPins: '/made/up/pins', hostname: 'dash.example.test' });
  assert.deepEqual(value.projects.get('beta'), { guardPins: null, hostname: null });
});

test('readInstallRecord: an underscore in the node value parses', () => {
  const { value, problems } = readInstallRecord(text(withLine(4, 'node /made/up/Cellar/node/26.13.1_2/bin/node')));
  assert.deepEqual(problems, []);
  assert.equal(value.node, '/made/up/Cellar/node/26.13.1_2/bin/node');
});

const FAULTS = [
  ['first line differs', text(withLine(1, 'wideawake-install 2')), 1],
  ['first line has a trailing word', text(withLine(1, 'wideawake-install 1 x')), 1],
  ['a key missing (admin)', text(BASE_LINES.filter((l) => !l.startsWith('admin'))), 5],
  ['a key repeated (version)', text([...BASE_LINES.slice(0, 2), 'version 0.2.0', ...BASE_LINES.slice(2)]), 3],
  ['keys out of order (hash before version)', text([BASE_LINES[0], BASE_LINES[2], BASE_LINES[1], ...BASE_LINES.slice(3)]), 2],
  ['a value outside the set', text(withLine(4, 'node /opt/ma*de/node')), 4],
  ['a value with a quote', text(withLine(4, 'node "/opt/made/node"')), 4],
  ['version not a version', text(withLine(2, 'version 0.2')), 2],
  ['hash too short', text(withLine(3, `hash sha256:${'a'.repeat(63)}`)), 3],
  ['hash without the prefix', text(withLine(3, `hash ${'a'.repeat(64)}`)), 3],
  ['hash in capitals', text(withLine(3, `hash sha256:${'A'.repeat(64)}`)), 3],
  ['node not absolute', text(withLine(4, 'node opt/made/node')), 4],
  ['admin 0', text(withLine(5, 'admin 0')), 5],
  ['admin with a leading zero', text(withLine(5, 'admin 0501')), 5],
  ['admin negative', text(withLine(5, 'admin -501')), 5],
  ['admin not a number', text(withLine(5, 'admin root')), 5],
  ['a project id twice', text([...BASE_LINES, 'project beta guard_pins none hostname none']), 8],
  ['ids unsorted', text([...BASE_LINES.slice(0, 5), BASE_LINES[6], BASE_LINES[5]]), 7],
  ['a project line with a field missing', text(withLine(6, 'project alpha-one guard_pins /made/up/pins hostname')), 6],
  ['a project line with a seventh field', text(withLine(6, 'project alpha-one guard_pins /made/up/pins hostname dash.example.test extra')), 6],
  ['the old upgrades shape', text(withLine(6, 'project alpha-one upgrades lead base 0.1.0 guard_pins /made/up/pins hostname dash.example.test')), 6],
  ['a project line with the keys swapped', text(withLine(6, 'project alpha-one hostname dash.example.test guard_pins /made/up/pins')), 6],
  ['guard_pins relative', text(withLine(6, 'project alpha-one guard_pins made/up/pins hostname dash.example.test')), 6],
  ['hostname with two dots in a row', text(withLine(6, 'project alpha-one guard_pins none hostname dash..example.test')), 6],
  ['hostname starting with a hyphen', text(withLine(6, 'project alpha-one guard_pins none hostname -dash.example.test')), 6],
  ['hostname with a slash', text(withLine(6, 'project alpha-one guard_pins none hostname dash/example')), 6],
  ['id in capitals', text(withLine(6, 'project Alpha guard_pins none hostname none')), 6],
  ['id of 21 characters', text(withLine(6, `project ${'a'.repeat(21)} guard_pins none hostname none`)), 6],
  ['a tab', text(withLine(6, 'project alpha-one\tguard_pins none hostname none')), 6],
  ['a CR at the end of a line', text(withLine(6, 'project alpha-one guard_pins none hostname none' + CR)), 6],
  ['a trailing space', text(withLine(6, 'project alpha-one guard_pins none hostname none ')), 6],
  ['a double space', text(withLine(6, 'project alpha-one  guard_pins none hostname none')), 6],
  ['a byte over 0x7E', text(withLine(6, `project alpha-one guard_pins /made/${E_ACUTE} hostname none`)), 6],
  ['the DEL byte', text(withLine(6, `project alpha-one guard_pins /made/${DEL} hostname none`)), 6],
  ['node with a .. component', text(withLine(4, 'node /made/up/../node')), 4],
  ['node with a . component', text(withLine(4, 'node /made/up/./node')), 4],
  ['node with an empty component', text(withLine(4, 'node /made/up//node')), 4],
  ['node with a trailing slash', text(withLine(4, 'node /made/up/node/')), 4],
  ['node of / alone', text(withLine(4, 'node /')), 4],
  ['guard_pins of / alone', text(withLine(6, 'project alpha-one guard_pins / hostname none')), 6],
  ['guard_pins with an empty component', text(withLine(6, 'project alpha-one guard_pins //x hostname none')), 6],
  ['guard_pins with a .. component', text(withLine(6, 'project alpha-one guard_pins /a/../b hostname none')), 6],
  ['guard_pins with a . component', text(withLine(6, 'project alpha-one guard_pins /a/./b hostname none')), 6],
  ['no newline at the end', BASE_LINES.join('\n'), 7],
  ['a blank line at the end', text(BASE_LINES) + '\n', 8],
];
for (const [name, input, line] of FAULTS) {
  test(`readInstallRecord: ${name} is refused, naming line ${line}`, () => {
    const { value, problems } = readInstallRecord(input);
    assert.equal(value, null);
    assert.ok(problems.length > 0);
    assert.ok(problems.some((p) => p.startsWith(`line ${line}:`)), problems.join('\n'));
    for (const p of problems) assert.match(p, /^line [0-9]+: /);
  });
}

test('readInstallRecord: an empty record is refused', () => {
  const { value, problems } = readInstallRecord('');
  assert.equal(value, null);
  assert.ok(problems.length > 0);
  for (const p of problems) assert.match(p, /^line [0-9]+: /);
});

test('readInstallRecord: no project line is refused', () => {
  const { value, problems } = readInstallRecord(text(BASE_LINES.slice(0, 5)));
  assert.equal(value, null);
  assert.ok(problems.some((p) => /project/.test(p)), problems.join('\n'));
  for (const p of problems) assert.match(p, /^line [0-9]+: /);
});

test('readInstallRecord: a record cut short names a line', () => {
  const { value, problems } = readInstallRecord(text(BASE_LINES.slice(0, 3)));
  assert.equal(value, null);
  assert.ok(problems.length > 0);
  for (const p of problems) assert.match(p, /^line [0-9]+: /);
});

test('readInstallRecord: text that is not a string is refused, not thrown', () => {
  const { value, problems } = readInstallRecord(undefined);
  assert.equal(value, null);
  assert.ok(problems.length > 0);
});

// ---- pathProblems --------------------------------------------------------------------------

test('pathProblems: a read-only folder of the listed owner is clean', () => {
  const d = path.join(tmp(), 'f');
  fs.mkdirSync(d);
  fs.chmodSync(d, 0o555);
  assert.deepEqual(pathProblems(d, { owners: [UID] }), []);
});

test('pathProblems: a path that cannot be read is a problem naming it', () => {
  const d = path.join(tmp(), 'missing');
  const p = pathProblems(d, { owners: [UID] });
  assert.ok(named(p, d), p.join('\n'));
});

test('pathProblems: a folder at mode 0777 is a problem naming it', () => {
  const d = path.join(tmp(), 'f');
  fs.mkdirSync(d);
  fs.chmodSync(d, 0o777);
  const p = pathProblems(d, { owners: [UID] });
  assert.ok(named(p, d), p.join('\n'));
});

test('pathProblems: a group or other write bit is a problem with groupBits, none without it when only that bit is set', () => {
  const d = path.join(tmp(), 'f');
  fs.mkdirSync(d);
  fs.chmodSync(d, 0o575);
  assert.ok(named(pathProblems(d, { owners: [UID] }), d));
  assert.ok(named(pathProblems(d, { owners: [UID], groupBits: true }), d));
  assert.deepEqual(pathProblems(d, { owners: [UID], groupBits: false }), []);
});

test('pathProblems: a read-only folder given an ACL that lets everyone add files is a problem naming it', () => {
  const d = path.join(tmp(), 'f');
  fs.mkdirSync(d);
  fs.chmodSync(d, 0o555);
  assert.deepEqual(pathProblems(d, { owners: [UID] }), []);
  aclAdd(d);
  const p = pathProblems(d, { owners: [UID], groupBits: false });
  assert.ok(named(p, d), p.join('\n'));
});

test('pathProblems: a read-only folder with an ACL entry that denies is clean', () => {
  const d = path.join(tmp(), 'f');
  fs.mkdirSync(d);
  fs.chmodSync(d, 0o555);
  const r = spawnSync('/bin/chmod', ['+a', 'everyone deny delete', d]);
  assert.equal(r.status, 0, `chmod +a failed: ${r.stderr}`);
  try {
    assert.deepEqual(pathProblems(d, { owners: [UID] }), []);
  } finally {
    spawnSync('/bin/chmod', ['-N', d]); // a deny-delete entry would stop the removal at the end
  }
});

test('pathProblems: a folder owned by a uid outside owners is a problem naming it', () => {
  const d = path.join(tmp(), 'f');
  fs.mkdirSync(d);
  fs.chmodSync(d, 0o555);
  const p = pathProblems(d, { owners: [UID + 1] });
  assert.ok(named(p, d), p.join('\n'));
});

test('pathProblems: a link is a problem naming it, to a folder or a file', () => {
  const base = tmp();
  fs.mkdirSync(path.join(base, 'real'));
  fs.writeFileSync(path.join(base, 'file'), 'x\n');
  fs.symlinkSync(path.join(base, 'real'), path.join(base, 'l1'));
  fs.symlinkSync(path.join(base, 'file'), path.join(base, 'l2'));
  for (const l of ['l1', 'l2']) {
    const p = pathProblems(path.join(base, l), { owners: [UID], groupBits: false });
    assert.ok(named(p, path.join(base, l)), p.join('\n'));
  }
});

test('pathProblems: a file the running user can write is a problem, a read-only one is not', () => {
  const f = path.join(tmp(), 'f');
  fs.writeFileSync(f, 'x\n');
  fs.chmodSync(f, 0o444);
  assert.deepEqual(pathProblems(f, { owners: [UID] }), []);
  fs.chmodSync(f, 0o644);
  assert.ok(named(pathProblems(f, { owners: [UID], groupBits: false }), f));
});

// ---- nodeChainProblems ---------------------------------------------------------------------

// The facts about the running Node's own chain, found by lstat and the write test, links followed.
function chainFacts(p, seen = new Set(), facts = { owners: new Set(), writable: false, ok: true }) {
  const parts = p.split('/').filter(Boolean);
  let cur = '/';
  const visit = (c) => {
    let st;
    try {
      st = fs.lstatSync(c);
    } catch {
      facts.ok = false;
      return null;
    }
    facts.owners.add(st.uid);
    if (!st.isSymbolicLink()) {
      try {
        fs.accessSync(c, fs.constants.W_OK);
        facts.writable = true;
      } catch {
        /* not writable */
      }
    }
    return st;
  };
  visit('/');
  for (const part of parts) {
    cur = path.join(cur, part);
    const st = visit(cur);
    if (st && st.isSymbolicLink() && !seen.has(cur)) {
      seen.add(cur);
      chainFacts(path.resolve(fs.realpathSync(path.dirname(cur)), fs.readlinkSync(cur)), seen, facts);
    }
  }
  return facts;
}

test('nodeChainProblems: a node path that is not absolute is a problem naming it', () => {
  const p = nodeChainProblems('bin/node', { owners: [0] });
  assert.ok(named(p, 'bin/node'), p.join('\n'));
});

test('nodeChainProblems: a node that is missing is a problem naming it', () => {
  const f = path.join(tmp(), 'nope');
  const p = nodeChainProblems(f, { owners: [UID] });
  assert.ok(named(p, f), p.join('\n'));
});

test('nodeChainProblems: a folder is not a plain file; a file without an execute bit is refused', () => {
  const base = tmp();
  const dir = path.join(base, 'd');
  const plain = path.join(base, 'plain');
  fs.mkdirSync(dir);
  fs.writeFileSync(plain, 'x\n');
  fs.chmodSync(plain, 0o444);
  fs.chmodSync(dir, 0o555);
  assert.ok(nodeChainProblems(dir, { owners: [UID] }).some((x) => x.startsWith(`${dir}:`) && /not a plain file/.test(x)));
  assert.ok(nodeChainProblems(plain, { owners: [UID] }).some((x) => x.startsWith(`${plain}:`) && /execute/.test(x)));
});

test('nodeChainProblems: a chain component writable by the running user is a problem naming it', () => {
  const base = tmp();
  const exe = path.join(base, 'node');
  fs.writeFileSync(exe, 'x\n');
  fs.chmodSync(exe, 0o555);
  const p = nodeChainProblems(exe, { owners: [UID] });
  assert.ok(named(p, base), p.join('\n'));
});

test('nodeChainProblems: a component owned by a uid outside owners is a problem naming it', () => {
  const base = tmp();
  const exe = path.join(base, 'node');
  fs.writeFileSync(exe, 'x\n');
  fs.chmodSync(exe, 0o555);
  fs.chmodSync(base, 0o555);
  const p = nodeChainProblems(exe, { owners: [UID + 1] });
  assert.ok(named(p, base), p.join('\n'));
  assert.ok(named(p, exe), p.join('\n'));
});

test('nodeChainProblems: no group-bit rule: a folder at 0575 that the user cannot write is not a problem', () => {
  const base = tmp();
  const g = path.join(base, 'g');
  fs.mkdirSync(g);
  const exe = path.join(g, 'node');
  fs.writeFileSync(exe, 'x\n');
  fs.chmodSync(exe, 0o555);
  fs.chmodSync(g, 0o575);
  const p = nodeChainProblems(exe, { owners: [UID] });
  assert.ok(!named(p, g), p.join('\n'));
  assert.ok(!named(p, exe), p.join('\n'));
});

test('nodeChainProblems: a link is followed and its target chain walked, a relative target against the link\'s folder', () => {
  const base = tmp();
  const other = path.join(base, 'other');
  const bin = path.join(base, 'bin');
  fs.mkdirSync(other);
  fs.mkdirSync(bin);
  const exe = path.join(other, 'node');
  fs.writeFileSync(exe, 'x\n');
  fs.chmodSync(exe, 0o555);
  fs.chmodSync(other, 0o777);
  fs.symlinkSync('../other/node', path.join(bin, 'node'));
  const p = nodeChainProblems(path.join(bin, 'node'), { owners: [UID] });
  assert.ok(named(p, other), p.join('\n'));
  assert.ok(!p.some((x) => x.includes('cannot be read')), p.join('\n'));
});

test('nodeChainProblems: a link to a missing target is a problem', () => {
  const base = tmp();
  const l = path.join(base, 'node');
  fs.symlinkSync('gone', l);
  const p = nodeChainProblems(l, { owners: [UID] });
  assert.ok(p.length > 0);
  assert.ok(p.some((x) => x.includes('gone')) || named(p, l), p.join('\n'));
});

function linkChain(n) {
  const base = tmp();
  const exe = path.join(base, 'node');
  fs.writeFileSync(exe, 'x\n');
  fs.chmodSync(exe, 0o555);
  let target = exe;
  let first = exe;
  for (let i = n - 1; i >= 0; i--) {
    const l = path.join(base, `l${i}`);
    fs.symlinkSync(target, l);
    target = l;
    first = l;
  }
  return first;
}

test('nodeChainProblems: sixteen links are allowed, seventeen are a problem', () => {
  const sixteen = nodeChainProblems(linkChain(16), { owners: [UID] });
  assert.ok(!sixteen.some((x) => /links/.test(x)), sixteen.join('\n'));
  const first = linkChain(17);
  const seventeen = nodeChainProblems(first, { owners: [UID] });
  assert.ok(seventeen.some((x) => x.startsWith(`${first}:`) && /links/.test(x)), seventeen.join('\n'));
});

test('nodeChainProblems: a link that points at itself is a problem, not a hang', () => {
  const base = tmp();
  const l = path.join(base, 'loop');
  fs.symlinkSync(l, l);
  const p = nodeChainProblems(l, { owners: [UID] });
  assert.ok(p.some((x) => x.startsWith(`${l}:`) && /links/.test(x)), p.join('\n'));
});

test('nodeChainProblems: a .. after a link goes to the parent of the link\'s target, as the kernel does', () => {
  const T = tmp();
  fs.mkdirSync(path.join(T, 'a'));
  fs.mkdirSync(path.join(T, 'e', 'deep', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(T, 'a', 'node'), 'x\n');
  fs.chmodSync(path.join(T, 'a', 'node'), 0o555);
  fs.writeFileSync(path.join(T, 'e', 'deep', 'node'), 'x\n');
  fs.chmodSync(path.join(T, 'e', 'deep', 'node'), 0o755);
  fs.symlinkSync(path.join(T, 'e', 'deep', 'sub'), path.join(T, 'a', 'link'));
  for (const d of [path.join(T, 'a'), path.join(T, 'e', 'deep', 'sub'), path.join(T, 'e', 'deep'), path.join(T, 'e')]) fs.chmodSync(d, 0o555);
  const real = path.join(T, 'e', 'deep', 'node');
  // the kernel opens the file under e/deep, not a/node (fs.realpathSync would collapse the .. by string)
  assert.equal(fs.statSync(`${T}/a/link/../node`).ino, fs.statSync(real).ino);
  const p = nodeChainProblems(`${T}/a/link/../node`, { owners: [UID] });
  assert.ok(named(p, real), p.join('\n'));
});

test('nodeChainProblems: a link target with .. after a link folder is walked physically', () => {
  const T = tmp();
  fs.mkdirSync(path.join(T, 'bin'));
  fs.mkdirSync(path.join(T, 'e', 'deep', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(T, 'e', 'deep', 'node'), 'x\n');
  fs.chmodSync(path.join(T, 'e', 'deep', 'node'), 0o755);
  fs.writeFileSync(path.join(T, 'bin', 'node'), 'x\n');
  fs.chmodSync(path.join(T, 'bin', 'node'), 0o555);
  fs.symlinkSync(path.join(T, 'e', 'deep', 'sub'), path.join(T, 'bin', 'sub'));
  fs.symlinkSync('sub/../node', path.join(T, 'bin', 'L'));
  const real = path.join(T, 'e', 'deep', 'node');
  const p = nodeChainProblems(path.join(T, 'bin', 'L'), { owners: [UID] });
  assert.ok(named(p, real), p.join('\n'));
});

test('nodeChainProblems: a root-owned link shipped by macOS, with a clean chain, gives no problem', (t) => {
  const l = '/usr/bin/bzcmp';
  let st;
  try {
    st = fs.lstatSync(l);
  } catch {
    return t.skip(`${l} is absent`);
  }
  if (!st.isSymbolicLink()) return t.skip(`${l} is not a link here`);
  const facts = chainFacts(l);
  if (!facts.ok || facts.writable || [...facts.owners].some((u) => u !== 0)) return t.skip(`the chain of ${l} is not clean root-owned and unwritable for this user`);
  const aclProbe = spawnSync('/bin/ls', ['-lde', '/', '/usr', '/usr/bin', l, '/usr/bin/bzdiff'], { encoding: 'utf8' });
  if (/\ballow\b/.test(aclProbe.stdout)) return t.skip(`a component of the chain of ${l} carries an allow ACL entry`);
  assert.deepEqual(nodeChainProblems(l, { owners: [0] }), []);
});

test('nodeChainProblems: an ACL entry that allows, on a folder of the chain, is a problem naming it', () => {
  const base = tmp();
  const g = path.join(base, 'g');
  fs.mkdirSync(g);
  const exe = path.join(g, 'node');
  fs.writeFileSync(exe, 'x\n');
  fs.chmodSync(exe, 0o555);
  fs.chmodSync(g, 0o555);
  assert.ok(!named(nodeChainProblems(exe, { owners: [UID] }), g));
  aclAdd(g);
  const p = nodeChainProblems(exe, { owners: [UID] });
  assert.ok(p.some((x) => x.startsWith(`${g}:`) && /ACL/.test(x)), p.join('\n'));
});

test('nodeChainProblems: an ACL entry that allows, on a link of the chain, is a problem naming the link', () => {
  const base = tmp();
  const exe = path.join(base, 'real');
  fs.writeFileSync(exe, 'x\n');
  fs.chmodSync(exe, 0o555);
  const l = path.join(base, 'node');
  fs.symlinkSync(exe, l);
  const r = spawnSync('/bin/chmod', ['-h', '+a', 'everyone allow read', l]);
  assert.equal(r.status, 0, `chmod -h +a failed: ${r.stderr}`);
  const p = nodeChainProblems(l, { owners: [UID] });
  assert.ok(p.some((x) => x.startsWith(`${l}:`) && /ACL/.test(x)), p.join('\n'));
});

test('nodeChainProblems: the running Node, with owners of its own chain, has no problem when that chain is clean', (t) => {
  const facts = chainFacts(process.execPath);
  if (!facts.ok) return t.skip('the running Node\'s chain could not be read');
  if (facts.writable) return t.skip('a component of the running Node\'s chain is writable by this user, so no clean chain here');
  if (facts.owners.has(UID)) return t.skip('a component of the running Node\'s chain is owned by this user, so no clean chain here');
  const owners = [0, ...[...facts.owners].filter((u) => u !== UID)];
  assert.deepEqual(nodeChainProblems(process.execPath, { owners }), []);
});

// ---- systemVersion -------------------------------------------------------------------------

const V = '0.2.0';

function recordText({ version = V, hash, node, admin, extra = [] }) {
  return text([
    'wideawake-install 1',
    `version ${version}`,
    `hash ${hash}`,
    `node ${node}`,
    `admin ${admin}`,
    'project alpha-one guard_pins /made/up/pins hostname dash.example.test',
    ...extra,
  ]);
}

// The node the records name, and the admin uid that would let its chain pass.
function nodeSetup() {
  const facts = chainFacts(process.execPath);
  const clean = facts.ok && !facts.writable && !facts.owners.has(UID);
  const others = [...facts.owners].filter((u) => u !== 0 && u !== UID);
  const admin = clean && others.length === 1 ? others[0] : 4242;
  return { clean: clean && others.length <= 1, admin };
}
const NODE = nodeSetup();

// Builds a made-up installed tree, runs `early` on its paths while it is still writable, then
// makes the whole tree read-only to this process.
function build({ early, hash, version = V, recordVersion = V, noRecord = false, admin } = {}) {
  const base = tmp();
  const up = [path.join(base, 'u1'), path.join(base, 'u1', 'u2')];
  const root = path.join(up[1], 'sysroot');
  const dir = path.join(root, version);
  const records = path.join(root, 'records');
  const recordPath = path.join(records, version);
  const files = [path.join(dir, 'VERSION'), path.join(dir, 'core', 'a.txt'), path.join(dir, 'core', 'sub', 'b.txt')];
  fs.mkdirSync(path.join(dir, 'core', 'sub'), { recursive: true });
  fs.mkdirSync(records);
  fs.writeFileSync(files[0], `${version}\n`);
  fs.writeFileSync(files[1], 'one\n');
  fs.writeFileSync(files[2], 'two\n');
  const computed = dirHash(dir, { scope: true }).hash;
  assert.match(computed, /^sha256:[0-9a-f]{64}$/);
  if (!noRecord) fs.writeFileSync(recordPath, recordText({ version: recordVersion, hash: hash ?? computed, node: process.execPath, admin: admin ?? NODE.admin }));
  const paths = { base, up, root, dir, records, recordPath, files, elsewhere: path.join(base, 'elsewhere') };
  fs.mkdirSync(paths.elsewhere);
  if (early) early(paths);
  lock(up[0]);
  return { ...paths, computed, system: { root, rootUid: UID, up } };
}
const moveToLink = (p, elsewhere, name) => {
  const away = path.join(elsewhere, name);
  fs.renameSync(p, away);
  fs.symlinkSync(away, p);
};
const levels = (t) => [
  ['the first folder above', t.up[0]],
  ['the second folder above', t.up[1]],
  ['the root', t.root],
  ['the version folder', t.dir],
  ['the core folder', path.join(t.dir, 'core')],
  ['a nested folder', path.join(t.dir, 'core', 'sub')],
  ['the VERSION file', t.files[0]],
  ['a file under core', t.files[1]],
  ['a nested file', t.files[2]],
  ['the records folder', t.records],
  ['the record', t.recordPath],
];

test('systemVersion: a clean tree gives the record, the folder hash and no problem (when the running Node has a clean chain)', (t) => {
  if (!NODE.clean) return t.skip('the running Node\'s chain is writable by, or owned by, this user, or has several owners, so no clean node chain here');
  const tree = build();
  const r = systemVersion(V, { system: tree.system });
  assert.deepEqual(r.problems, []);
  assert.equal(r.dir, tree.dir);
  assert.equal(r.hash, tree.computed);
  assert.equal(r.record.version, V);
  assert.equal(r.record.hash, tree.computed);
  assert.equal(r.record.node, process.execPath);
  assert.equal(r.record.admin, NODE.admin);
  assert.deepEqual(r.record.projects.get('alpha-one'), { guardPins: '/made/up/pins', hostname: 'dash.example.test' });
});

test('systemVersion: every problem of a clean tree concerns the node chain alone', () => {
  const tree = build();
  const r = systemVersion(V, { system: tree.system });
  assert.equal(r.dir, tree.dir);
  assert.equal(r.hash, tree.computed);
  const inTree = r.problems.filter((p) => p.startsWith(tree.base) || p.startsWith(`line `));
  assert.deepEqual(inTree, []);
  assert.equal(r.record === null, r.problems.length > 0);
});

for (const [name, pick] of [
  ['first folder above', (t) => t.up[0]],
  ['second folder above', (t) => t.up[1]],
  ['root', (t) => t.root],
  ['version folder', (t) => t.dir],
  ['core folder', (t) => path.join(t.dir, 'core')],
  ['nested folder', (t) => path.join(t.dir, 'core', 'sub')],
  ['records folder', (t) => t.records],
]) {
  test(`systemVersion: the ${name} made writable is a problem naming it, and there is no record`, () => {
    const tree = build();
    const p = pick(tree);
    fs.chmodSync(p, 0o777);
    const r = systemVersion(V, { system: tree.system });
    assert.ok(named(r.problems, p), r.problems.join('\n'));
    assert.equal(r.record, null);
  });
}

for (const [name, pick] of [
  ['VERSION file', (t) => t.files[0]],
  ['file under core', (t) => t.files[1]],
  ['nested file', (t) => t.files[2]],
  ['record', (t) => t.recordPath],
]) {
  test(`systemVersion: the ${name} made writable is a problem naming it, and there is no record`, () => {
    const tree = build();
    const p = pick(tree);
    fs.chmodSync(p, 0o666);
    const r = systemVersion(V, { system: tree.system });
    assert.ok(named(r.problems, p), r.problems.join('\n'));
    assert.equal(r.record, null);
  });
}

test('systemVersion: a group write bit alone (0575 folder, 0464 file) is a problem naming the level', () => {
  for (const [pick, mode] of [
    [(t) => t.dir, 0o575],
    [(t) => path.join(t.dir, 'core'), 0o575],
    [(t) => t.files[1], 0o464],
    [(t) => t.recordPath, 0o464],
  ]) {
    const tree = build();
    const p = pick(tree);
    fs.chmodSync(p, mode);
    const r = systemVersion(V, { system: tree.system });
    assert.ok(r.problems.some((x) => x.startsWith(`${p}:`) && /group or other/.test(x)), r.problems.join('\n'));
    assert.equal(r.record, null);
  }
});

test('systemVersion: a record the owner cannot read is a problem naming it, not a throw', () => {
  const tree = build();
  fs.chmodSync(tree.recordPath, 0o000);
  const r = systemVersion(V, { system: tree.system });
  assert.ok(r.problems.some((x) => x.startsWith(`${tree.recordPath}:`) && /cannot be read/.test(x)), r.problems.join('\n'));
  assert.equal(r.record, null);
});

test('systemVersion: a record whose admin is the running user is a problem naming the record', () => {
  const tree = build({ admin: UID === 0 ? 1 : UID });
  const r = systemVersion(V, { system: tree.system });
  assert.ok(r.problems.some((x) => x.startsWith(`${tree.recordPath}:`) && /admin/.test(x)), r.problems.join('\n'));
  assert.equal(r.record, null);
});

test('systemVersion: a link in place of each level is a problem naming that level', () => {
  const names = levels(build()).map(([n]) => n);
  names.forEach((name, i) => {
    const tree = build({
      early: (t) => {
        const p = levels(t)[i][1];
        moveToLink(p, t.elsewhere, `moved-${i}`);
      },
    });
    const p = levels(tree)[i][1];
    const r = systemVersion(V, { system: tree.system });
    assert.ok(named(r.problems, p), `${name}: ${r.problems.join('\n')}`);
    assert.equal(r.record, null, name);
  });
});

test('systemVersion: a link among the entries of the version is a problem naming it', () => {
  const tree = build({
    early: (t) => fs.symlinkSync(t.files[1], path.join(t.dir, 'core', 'sym')),
  });
  const p = path.join(tree.dir, 'core', 'sym');
  const r = systemVersion(V, { system: tree.system });
  assert.ok(named(r.problems, p), r.problems.join('\n'));
  assert.equal(r.record, null);
});

test('systemVersion: something that is neither a folder nor a plain file under the version is a problem naming it', (t) => {
  const tree = build({
    early: (x) => {
      const r = spawnSync('/usr/bin/mkfifo', [path.join(x.dir, 'core', 'pipe')]);
      if (r.status !== 0) throw new Error(`mkfifo failed: ${r.stderr}`);
    },
  });
  const p = path.join(tree.dir, 'core', 'pipe');
  const r = systemVersion(V, { system: tree.system });
  assert.ok(named(r.problems, p), r.problems.join('\n'));
  assert.equal(r.record, null);
});

test('systemVersion: a stray file at the version\'s root is a problem and the record is null', () => {
  const tree = build({ early: (t) => fs.writeFileSync(path.join(t.dir, 'stray.txt'), 'x\n') });
  const r = systemVersion(V, { system: tree.system });
  assert.ok(r.problems.some((x) => x.includes('stray.txt')), r.problems.join('\n'));
  assert.equal(r.record, null);
  assert.equal(r.hash, null);
});

test('systemVersion: an ACL that lets everyone add files to the version folder is a problem naming it', () => {
  const tree = build();
  aclAdd(tree.dir);
  const r = systemVersion(V, { system: tree.system });
  assert.ok(named(r.problems, tree.dir), r.problems.join('\n'));
  assert.equal(r.record, null);
});

test('systemVersion: a folder owned by a uid that is not the root uid is a problem naming it', () => {
  const tree = build();
  const r = systemVersion(V, { system: { ...tree.system, rootUid: UID + 1 } });
  assert.ok(named(r.problems, tree.root), r.problems.join('\n'));
  assert.ok(named(r.problems, tree.dir), r.problems.join('\n'));
  assert.equal(r.record, null);
});

test('systemVersion: a record of another version is a problem naming the record', () => {
  const tree = build({ recordVersion: '0.3.0' });
  const r = systemVersion(V, { system: tree.system });
  assert.ok(named(r.problems, tree.recordPath), r.problems.join('\n'));
  assert.equal(r.record, null);
});

test('systemVersion: a record missing is a problem naming it', () => {
  const tree = build({ noRecord: true });
  const r = systemVersion(V, { system: tree.system });
  assert.ok(named(r.problems, tree.recordPath), r.problems.join('\n'));
  assert.equal(r.record, null);
});

test('systemVersion: a record whose hash is not the folder\'s is a problem naming the record; the folder hash is still given', () => {
  const tree = build({ hash: `sha256:${'0'.repeat(64)}` });
  const r = systemVersion(V, { system: tree.system });
  assert.ok(named(r.problems, tree.recordPath), r.problems.join('\n'));
  assert.equal(r.hash, tree.computed);
  assert.equal(r.record, null);
});

test('systemVersion: a record that does not parse names its line and gives no record', () => {
  const tree = build({
    early: (t) => fs.writeFileSync(t.recordPath, 'wideawake-install 2\n'),
  });
  const r = systemVersion(V, { system: tree.system });
  assert.ok(r.problems.some((x) => x.includes('line 1:')), r.problems.join('\n'));
  assert.equal(r.record, null);
});

test('systemVersion: a version that is not a version is a problem, not a path walk', () => {
  const tree = build();
  const r = systemVersion('../x', { system: tree.system });
  assert.ok(r.problems.length > 0);
  assert.equal(r.record, null);
});

test('systemVersion: a node chain with a component writable by this user is a problem naming it, and no record', () => {
  const tree = build({
    early: (t) => {
      const node = path.join(t.base, 'bin', 'node');
      fs.mkdirSync(path.dirname(node));
      fs.writeFileSync(node, 'x\n');
      fs.chmodSync(node, 0o555);
      fs.writeFileSync(t.recordPath, recordText({ hash: dirHash(t.dir, { scope: true }).hash, node, admin: 4242 }));
    },
  });
  const node = path.join(tree.base, 'bin', 'node');
  const r = systemVersion(V, { system: tree.system });
  assert.ok(named(r.problems, tree.base) || named(r.problems, path.dirname(node)), r.problems.join('\n'));
  assert.equal(r.record, null);
});

// The ACL parse on fixed `ls -lde` text. Real ACLs make the allow and deny cases in $TMPDIR (rows
// above); no real ACL can make an unparseable line, so that case is pinned here on fixed text.
const LS1 = 'drwxr-xr-x+ 2 someone  staff  64 Dec 21 10:00 /made/up/dir';
const ACLP = '/made/up/dir';
test('aclTextProblems: the listing line alone, or a deny entry, is no problem', () => {
  assert.deepEqual(aclTextProblems(ACLP, `${LS1}\n`), []);
  assert.deepEqual(aclTextProblems(ACLP, LS1), []);
  assert.deepEqual(aclTextProblems(ACLP, `${LS1}\n 0: group:everyone deny delete\n`), []);
});
test('aclTextProblems: a blank line among deny entries is no problem', () => {
  assert.deepEqual(aclTextProblems(ACLP, `${LS1}\n 0: group:everyone deny delete\n\n 1: user:a deny add_file\n`), []);
});
test('aclTextProblems: an allow entry is one problem naming that it allows', () => {
  const r = aclTextProblems(ACLP, `${LS1}\n 0: group:everyone allow add_file\n`);
  assert.equal(r.length, 1, r.join('\n'));
  assert.match(r[0], /^\/made\/up\/dir: has an ACL entry that allows /);
});
test('aclTextProblems: a deny entry then an allow entry is the allow problem', () => {
  const r = aclTextProblems(ACLP, `${LS1}\n 0: group:everyone deny delete\n 1: user:a allow add_file\n`);
  assert.equal(r.length, 1, r.join('\n'));
  assert.match(r[0], /has an ACL entry that allows .*add_file/);
});
test('aclTextProblems: a line that is not an entry is an unread ACL line, never a pass', () => {
  for (const bad of ['garbage', ' x: group:everyone deny delete', ' 0: group:everyone read', ' 0 group:everyone deny delete']) {
    const r = aclTextProblems(ACLP, `${LS1}\n${bad}\n`);
    assert.equal(r.length, 1, `${bad}: ${r.join('\n')}`);
    assert.match(r[0], /^\/made\/up\/dir: unread ACL line: /, bad);
  }
  const r = aclTextProblems(ACLP, `${LS1}\n 0: group:everyone deny delete\ngarbage\n`);
  assert.match(r.join('\n'), /unread ACL line: garbage/);
});
test('aclTextProblems: no output at all is a problem (ls gave nothing), never a pass', () => {
  assert.equal(aclTextProblems(ACLP, '').length, 1);
});
test('aclTextProblems: a tab before an entry is an unread line, as the shells read it: only spaces come before an entry', () => {
  const r = aclTextProblems(ACLP, `${LS1}\n${String.fromCharCode(9)}0: group:everyone deny delete\n`);
  assert.equal(r.length, 1, r.join('\n'));
  assert.match(r[0], /^\/made\/up\/dir: unread ACL line: /);
});

// ---- the record table every reader shares ----------------------------------------------------

test('readInstallRecord reads the shared record table: it accepts exactly the valid texts and refuses exactly the invalid ones', () => {
  const rows = recordTable({ version: '0.2.0', hash: HASH, node: '/opt/made/up/node', admin: 501 });
  assert.ok(rows.some((r) => r.valid) && rows.some((r) => !r.valid));
  assert.equal(new Set(rows.map((r) => r.name)).size, rows.length, 'every row has its own name');
  const wrong = rows.filter((r) => (readInstallRecord(r.text).value !== null) !== r.valid).map((r) => `${r.name}: ${r.valid ? 'refused' : 'accepted'}`);
  assert.deepEqual(wrong, []);
});
