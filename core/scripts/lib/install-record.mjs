// The root-written install record of a system-form version, and the walks that decide whether the
// installed copy and the Node it names can be trusted. The walks are judged by lstat, by the
// running user's own write test (accessSync W_OK) and by the ACL listing of /bin/ls -lde, since
// accessSync does not see every ACL entry; a link is a problem on the version chain and is
// followed only on the Node chain, which is walked as the kernel resolves it.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { VERSION_RE, HASH_RE, dirHash } from './version.mjs';

export const SYSTEM = Object.freeze({
  root: '/usr/local/lib/wideawake',
  rootUid: 0,
  up: Object.freeze(['/', '/usr', '/usr/local', '/usr/local/lib']),
});

const MAX_LINKS = 16;
const MAX_UID = 2147483647;
const SET_RE = /^[A-Za-z0-9._/:@+ -]*$/;
// An absolute path with no empty, `.` or `..` component: the same file for a string reader and the kernel.
const plainAbsolute = (v) => v.startsWith('/') && !v.split('/').slice(1).some((s) => s === '' || s === '.' || s === '..');
const ID_RE = /^[a-z0-9-]{1,20}$/;
const LABEL = '[a-z0-9]([a-z0-9-]*[a-z0-9])?';
const HOST_RE = new RegExp(`^${LABEL}(\\.${LABEL})*$`);
const KEYS = ['version', 'hash', 'node', 'admin'];

export function readInstallRecord(text) {
  if (typeof text !== 'string') return { value: null, problems: ['line 1: the record is not text'] };
  if (text === '') return { value: null, problems: ['line 1: the record is empty'] };
  const problems = [];
  const bad = (n, msg) => problems.push(`line ${n}: ${msg}`);
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  else bad(lines.length, 'no newline at the end');
  const out = { version: null, hash: null, node: null, admin: null, projects: new Map() };
  let prevId = null;
  lines.forEach((line, i) => {
    const n = i + 1;
    if (!SET_RE.test(line)) return bad(n, 'a character outside A-Za-z0-9._/:@+_- and single spaces');
    if (line === '') return bad(n, 'an empty line');
    const f = line.split(' ');
    if (f.includes('')) return bad(n, 'a space at an end or two spaces in a row');
    if (n === 1) {
      if (line !== 'wideawake-install 1') bad(n, 'the first line must be "wideawake-install 1"');
      return;
    }
    if (f[0] !== 'project' && n <= 5) {
      const key = KEYS[n - 2];
      if (f.length !== 2 || f[0] !== key) return bad(n, `expected "${key} <value>"`);
      const v = f[1];
      if (key === 'version') {
        if (!VERSION_RE.test(v)) return bad(n, 'version is not x.y.z');
        out.version = v;
      } else if (key === 'hash') {
        if (!HASH_RE.test(v)) return bad(n, 'hash is not sha256: and 64 lowercase hex');
        out.hash = v;
      } else if (key === 'node') {
        if (!plainAbsolute(v)) return bad(n, 'node is not an absolute path without empty, . or .. components');
        out.node = v;
      } else {
        if (!/^[1-9][0-9]*$/.test(v) || Number(v) > MAX_UID) return bad(n, 'admin is not a decimal uid above 0 without a leading zero');
        out.admin = Number(v);
      }
      return;
    }
    if (f[0] !== 'project') return bad(n, `expected a project line, found "${f[0]}"`);
    if (n <= 5) bad(n, `expected "${KEYS[n - 2]} <value>", found a project line`);
    if (f.length !== 6 || f[2] !== 'guard_pins' || f[4] !== 'hostname') {
      return bad(n, 'a project line is "project <id> guard_pins <path|none> hostname <name|none>", six fields');
    }
    const [, id, , pins, , host] = f;
    let ok = true;
    if (!ID_RE.test(id)) ok = false, bad(n, 'project id is not 1 to 20 of a-z, 0-9 and hyphen');
    else if (out.projects.has(id)) ok = false, bad(n, `project id ${id} is repeated`);
    else if (prevId !== null && id < prevId) ok = false, bad(n, `project id ${id} is not in sorted order`);
    if (pins !== 'none' && !plainAbsolute(pins)) ok = false, bad(n, 'guard_pins is not an absolute path without empty, . or .. components, or none');
    if (host !== 'none' && !HOST_RE.test(host)) ok = false, bad(n, 'hostname is not a plain lowercase name or none');
    if (ok || ID_RE.test(id)) prevId = id;
    if (ok) out.projects.set(id, { guardPins: pins === 'none' ? null : pins, hostname: host === 'none' ? null : host });
  });
  const total = lines.length;
  for (let s = 2; s <= 5; s++) if (total < s) bad(total + 1, `missing "${KEYS[s - 2]}"`);
  if (out.projects.size === 0 && !problems.some((p) => /project/.test(p))) bad(total + 1, 'no project line');
  if (problems.length > 0) return { value: null, problems };
  return { value: out, problems };
}

// An ACL entry that allows anything is a problem: accessSync does not see every one (an
// add_file entry on a read-only folder lets its owner create files, yet W_OK fails). A deny entry
// is not a problem. `ls -lde` lists the ACL entries after its first line, each after spaces only, as
// the shells read them.
// The parse is pure so that fixed `ls -lde` text can be fed to it: no output is a problem too.
export function aclTextProblems(p, text) {
  if (text.trim() === '') return [`${p}: cannot be read by ls (no output)`];
  const out = [];
  for (const line of text.split('\n').slice(1)) {
    if (line.trim() === '') continue;
    const m = /^ *[0-9]+: (.*)$/.exec(line);
    if (m && /\ballow\b/.test(m[1])) out.push(`${p}: has an ACL entry that allows ${m[1]}`);
    else if (!m || !/\bdeny\b/.test(m[1])) out.push(`${p}: unread ACL line: ${line.trim()}`);
  }
  return out;
}
function aclProblems(p) {
  const r = spawnSync('/bin/ls', ['-lde', p], { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, encoding: 'utf8' });
  if (r.error || r.status !== 0) return [`${p}: cannot be read by ls (${r.error ? r.error.code : r.stderr.trim()})`];
  return aclTextProblems(p, r.stdout);
}

// One component, by lstat. Each problem line starts with the path.
export function pathProblems(p, { owners, groupBits = true }) {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch (e) {
    return [`${p}: cannot be read (${e.code || e.message})`];
  }
  if (st.isSymbolicLink()) return [`${p}: is a link`];
  const problems = [];
  if (!owners.includes(st.uid)) problems.push(`${p}: owned by uid ${st.uid}, not one of ${owners.join(', ')}`);
  if (groupBits && st.mode & 0o022) problems.push(`${p}: group or other can write (mode ${(st.mode & 0o7777).toString(8)})`);
  try {
    fs.accessSync(p, fs.constants.W_OK);
    problems.push(`${p}: writable by the running user`);
  } catch {
    /* not writable: as wanted */
  }
  problems.push(...aclProblems(p));
  return problems;
}

export function nodeChainProblems(node, { owners }) {
  if (typeof node !== 'string' || !path.isAbsolute(node)) return [`${node}: not an absolute path`];
  const problems = new Set();
  // Resolved as the kernel does: `cur` is always a real path; a `..` goes to its parent; a link's
  // target components are put in front of the rest, from the link's folder (or from / when absolute).
  const check = (p, st) => {
    if (!owners.includes(st.uid)) problems.add(`${p}: owned by uid ${st.uid}, not one of ${owners.join(', ')}`);
    for (const x of aclProblems(p)) problems.add(x);
    if (!st.isSymbolicLink()) {
      try {
        fs.accessSync(p, fs.constants.W_OK);
        problems.add(`${p}: writable by the running user`);
      } catch {
        /* not writable: as wanted */
      }
    }
  };
  const split = (s) => s.split('/').filter((c) => c !== '' && c !== '.');
  let cur = '/';
  try {
    check('/', fs.lstatSync('/'));
  } catch (e) {
    return [`/: cannot be read (${e.code || e.message})`];
  }
  const rest = split(node);
  let links = 0;
  while (rest.length > 0) {
    const comp = rest.shift();
    if (comp === '..') {
      cur = path.dirname(cur);
      continue;
    }
    const next = path.join(cur, comp);
    let st;
    try {
      st = fs.lstatSync(next);
    } catch (e) {
      problems.add(`${next}: cannot be read (${e.code || e.message})`);
      return [...problems];
    }
    check(next, st);
    if (!st.isSymbolicLink()) {
      cur = next;
      continue;
    }
    if (++links > MAX_LINKS) {
      problems.add(`${node}: more than ${MAX_LINKS} links`);
      return [...problems];
    }
    let target;
    try {
      target = fs.readlinkSync(next);
    } catch (e) {
      problems.add(`${next}: link cannot be followed (${e.code || e.message})`);
      return [...problems];
    }
    if (target.startsWith('/')) cur = '/';
    rest.unshift(...split(target));
  }
  try {
    const st = fs.lstatSync(cur);
    if (!st.isFile()) problems.add(`${node}: not a plain file`);
    else if (!(st.mode & 0o111)) problems.add(`${node}: has no execute bit`);
  } catch (e) {
    problems.add(`${node}: cannot be read (${e.code || e.message})`);
  }
  return [...problems];
}

export function systemVersion(version, { system = SYSTEM } = {}) {
  if (typeof version !== 'string' || !VERSION_RE.test(version)) {
    return { dir: null, record: null, hash: null, problems: [`${version}: not a version`] };
  }
  const owners = [system.rootUid];
  const dir = path.join(system.root, version);
  const records = path.join(system.root, 'records');
  const recordPath = path.join(records, version);
  const problems = new Set();
  const add = (list) => list.forEach((x) => problems.add(x));
  for (const p of [...system.up, system.root]) add(pathProblems(p, { owners }));
  const tree = (p) => {
    const own = pathProblems(p, { owners });
    add(own);
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      let names;
      try {
        names = fs.readdirSync(p).sort();
      } catch (e) {
        problems.add(`${p}: cannot be read (${e.code || e.message})`);
        return;
      }
      for (const n of names) tree(path.join(p, n));
    } else if (!st.isFile()) problems.add(`${p}: not a folder or a plain file`);
  };
  tree(dir);
  add(pathProblems(records, { owners }));
  const recordOwn = pathProblems(recordPath, { owners });
  add(recordOwn);

  let parsed = null;
  let recordIsFile = false;
  try {
    recordIsFile = fs.lstatSync(recordPath).isFile();
  } catch {
    /* reported above */
  }
  if (recordIsFile && recordOwn.length === 0) {
    let recordText = null;
    try {
      recordText = fs.readFileSync(recordPath, 'utf8');
    } catch (e) {
      problems.add(`${recordPath}: cannot be read (${e.code || e.message})`);
    }
    if (recordText !== null) {
      const r = readInstallRecord(recordText);
      for (const x of r.problems) problems.add(`${recordPath}: ${x}`);
      parsed = r.value;
    }
  } else if (!recordIsFile && recordOwn.length === 0) problems.add(`${recordPath}: not a plain file`);

  const walked = dirHash(dir, { scope: true });
  for (const x of walked.problems) problems.add(path.isAbsolute(x) ? x : `${dir}/${x}`);
  const hash = walked.hash;
  if (hash === null && walked.problems.length === 0) problems.add(`${dir}: no hash`);
  if (parsed) {
    if (parsed.version !== version) problems.add(`${recordPath}: records version ${parsed.version}, not ${version}`);
    if (hash !== null && hash !== parsed.hash) {
      problems.add(`${recordPath}: hash ${parsed.hash} is not the installed folder's ${hash}`);
    }
    if (parsed.admin === process.getuid()) problems.add(`${recordPath}: admin ${parsed.admin} is the running user`);
    add(nodeChainProblems(parsed.node, { owners: [...new Set([0, system.rootUid, parsed.admin])] }));
  }
  const list = [...problems];
  return { dir, record: list.length === 0 ? parsed : null, hash, problems: list };
}
