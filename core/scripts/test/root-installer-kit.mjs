// What the tests of the root-owned installer share: a stand-in Mac under $TMPDIR (the folders above the
// install folder, the sessions' home, the person's folder), the copy of the program that runs on it, the
// sessions' fetched versions, a listing that shows modes, and the runners. The program has no test
// mode: the copy differs from it in the six settings lines and nowhere else. Nothing here is run as
// root, and nothing is written outside a folder the kit made.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { takesRunningNode } from './clean-node.mjs';
import { nodeChainProblems } from '../lib/install-record.mjs';
import { dirHash, versionDir } from '../lib/version.mjs';
import { mkTmp } from './land-kit.mjs';
import { versionCopy } from './install-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PROGRAM = path.join(here, '..', '..', 'install', 'wideawake-installer');
export const MSG = (text) => `installer: ${text}`;
export const SESSION = 'nobody';
export const uidOf = (name) => Number(execFileSync('/usr/bin/id', ['-u', name], { encoding: 'utf8' }).trim());

// Every component from / to a path, a link's target chain following the link (at most 16 links):
// [{ path, uid }] in the order walked.
export function chain(p) {
  const out = [];
  let links = 0;
  const go = (abs) => {
    out.push({ path: '/', uid: fs.lstatSync('/').uid });
    const parts = abs.split('/').filter(Boolean);
    let cur = '/';
    for (let i = 0; i < parts.length; i++) {
      const next = path.join(cur, parts[i]);
      const st = fs.lstatSync(next);
      out.push({ path: next, uid: st.uid });
      if (st.isSymbolicLink()) {
        if (++links > 16) throw new Error(`${p}: too many links`);
        return go(path.resolve(cur, fs.readlinkSync(next), ...parts.slice(i + 1)));
      }
      cur = next;
    }
    return undefined;
  };
  go(p);
  return out;
}

const me = process.getuid();
// The first owner on the Node's chain that is neither 0 nor the running uid; 4242 when there is none.
export const ADMIN = chain(process.execPath).find((c) => c.uid !== 0 && c.uid !== me)?.uid ?? 4242;
// The first component of the Node's chain owned by neither 0 nor the running uid, as an admin of 4242 sees it.
export const FOREIGN = chain(process.execPath).find((c) => c.uid !== 0 && c.uid !== me)?.path ?? null;

export const BASE_FILES = {
  VERSION: null,
  'core/scripts/main.mjs': "import fs from 'node:fs';\nimport { a } from './lib/a.mjs';\nexport const m = [fs, a];\n",
  'core/scripts/lib/a.mjs': 'export const a = 1;\n',
  'core/scripts/test/a.test.mjs': 'export const t = 1;\n',
  'core/pages/block.md': 'A block.\n',
  'core/harness/claude.mjs': 'export const h = 1;\n',
  'core/install/tool': { text: '#!/bin/sh\nexit 0\n', mode: 0o755 },
};

// Every folder under dir, dir included, made mode 755.
function dirs755(d) {
  fs.chmodSync(d, 0o755);
  for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) dirs755(path.join(d, e.name));
}

const physical = (prefix) => fs.realpathSync(mkTmp(prefix));

// A version as a session fetched it, in a home of the sessions' account: BASE_FILES with `edit` applied
// (a path maps to text, { text, mode } or false to drop) and `bulk` more small files. Folders are 755.
export function makeSource(version, { edit = {}, bulk = 0, home = physical('home-') } = {}) {
  const dir = versionDir(home, version);
  fs.mkdirSync(dir, { recursive: true });
  const files = { ...BASE_FILES, ...edit };
  for (let i = 0; i < bulk; i++) files[`core/data/f${String(i).padStart(4, '0')}`] = `bulk file ${i}\n`;
  for (const [rel, spec] of Object.entries(files)) {
    if (spec === false) continue;
    const given = typeof spec === 'string' ? { text: spec, mode: 0o644 } : spec;
    const { text, mode } = spec === null ? { text: `${version}\n`, mode: 0o644 } : given;
    const to = path.join(dir, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, text);
    fs.chmodSync(to, mode ?? 0o644);
  }
  dirs755(dir);
  const { hash } = dirHash(dir, { scope: true });
  return { home, dir, version, hash };
}

// The same, holding this repository's own core/ (or another checkout's, given as `from`).
export function repoSource(version, { edit, from } = {}) {
  const home = physical('home-');
  const { dir } = versionCopy(home, version, { edit, from });
  dirs755(dir);
  const { hash } = dirHash(dir, { scope: true });
  return { home, dir, version, hash };
}

// Lines "<kind><octal mode> <path>" for everything under dir (not dir itself), sorted.
export function tree(dir) {
  const out = [];
  const walk = (rel) => {
    for (const n of fs.readdirSync(path.join(dir, rel))) {
      const p = rel ? `${rel}/${n}` : n;
      const st = fs.lstatSync(path.join(dir, p));
      const kind = st.isSymbolicLink() ? 'l' : st.isDirectory() ? 'd' : 'f';
      out.push(`${kind}${(st.mode & 0o7777).toString(8)} ${p}`);
      if (kind === 'd') walk(p);
    }
  };
  walk('');
  return out.sort();
}

export const PROJECTS = { 'alpha-one': ['none', 'dash.example.test'], beta: ['none', 'none'] };

export function recordText({ version, hash, node = process.execPath, admin = ADMIN, projects = PROJECTS }) {
  const lines = ['wideawake-install 1', `version ${version}`, `hash ${hash}`, `node ${node}`, `admin ${admin}`];
  for (const id of Object.keys(projects).sort()) lines.push(`project ${id} guard_pins ${projects[id][0]} hostname ${projects[id][1]}`);
  return `${lines.join('\n')}\n`;
}

// A folder with an `id` that answers 0, for the row that shows PATH is never what answers.
export function fakeIdFolder() {
  const dir = mkTmp('fakeid-');
  fs.writeFileSync(path.join(dir, 'id'), '#!/bin/sh\necho 0\n');
  fs.chmodSync(path.join(dir, 'id'), 0o755);
  return dir;
}

// A stand-in Mac. `up` are the folders above the install folder, `home` the sessions' account's home.
// With `sys` given, the stand-in is made around it, and the folder above it is the one level of `up`.
export function makeMac({ sys, up, home, canWrite = [], listOnly = false, canRoot = [], hooks = {} } = {}) {
  const base = sys ? path.dirname(sys) : physical('mac-');
  // Each level is made from the one before, so that core/ spells no folder of a machine.
  const usr = path.join(base, 'usr');
  const local = path.join(usr, 'local');
  const lib = path.join(local, 'lib');
  const levels = up ?? (sys ? [base] : [usr, local, lib]);
  const root = sys ?? `${lib}/wideawake`;
  for (const d of levels) fs.mkdirSync(d, { recursive: true });
  const sessions = home ?? physical('home-');
  return { base, sys: root, up: levels, home: sessions, installed: `${root}/installer`, canWrite, listOnly, canRoot, hooks };
}

// A word of the copy's own text, in single quotes. The paths and names the kit makes hold no quote.
function quoted(word) {
  assert.ok(!word.includes("'"), `a quote in ${word}`);
  return `'${word}'`;
}

// The six settings lines of the copy, by how each starts in the program.
function settings(mac) {
  const { base, sys, up, home, canWrite, listOnly, canRoot, hooks } = mac;
  for (const d of up) assert.ok(!/\s/.test(d), `a blank in ${d}`);
  const hook = (file) => (file ? `. ${quoted(file)}; ` : '');
  const listed = (names) => (names.length ? names.map(quoted).join('|') : "''");
  const inList = `case $1 in ${listed(canWrite)}) return 0 ;; esac; return 1`;
  // Inside the made-up base the list answers; outside it, a true test, so the running Node is judged.
  const write = listOnly ? inList : `case $1 in ${quoted(base)}|${quoted(base)}/*) ${inList} ;; esac; [ -w "$1" ]`;
  return {
    'SYS=': `SYS=${quoted(sys)}`,
    'ROOT_UID=': `ROOT_UID=${me}`,
    'UP=': `UP=${quoted(up.join(' '))}`,
    'as() ': `as() { ${hook(hooks.as)}if [ "$#" = 2 ] && [ "$1 $2" = '/usr/bin/id -u' ]; then /usr/bin/id -u "$acct"; else HOME=${quoted(home)} "$@" </dev/null 2>/dev/null; fi; }`,
    'can_write() ': `can_write() { ${hook(hooks.canWrite)}${write}; }`,
    'can_root() ': `can_root() { case $1 in ${listed(canRoot)}) return 0 ;; esac; return 1; }`,
  };
}

// The program's text with the six settings lines replaced, each found exactly once.
export function testCopy(mac) {
  const lines = fs.readFileSync(PROGRAM, 'utf8').split('\n');
  for (const [start, line] of Object.entries(settings(mac))) {
    const at = lines.flatMap((l, i) => (l.startsWith(start) ? [i] : []));
    assert.equal(at.length, 1, `${start}: found ${at.length} times`);
    lines[at[0]] = line;
  }
  return lines.join('\n');
}

// `admin` is what sudo leaves in SUDO_UID; null leaves it unset.
const environment = (env, admin) => ({ PATH: '/usr/bin:/bin', TMPDIR: process.env.TMPDIR ?? '/tmp', ...(admin === null ? {} : { SUDO_UID: String(admin) }), ...env });

function spawned(mac, program, args, { input = '', env, admin = ADMIN, cwd = mac.base } = {}) {
  const r = spawnSync('/bin/sh', ['-p', program, ...args], { input, cwd, encoding: 'utf8', env: environment(env, admin), timeout: 300_000 });
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

// The program is run as `/bin/sh -p <file>`, which is what its first line makes of it.
export function run(mac, args, { input = '', env, admin = ADMIN, program = mac.installed } = {}) {
  return spawned(mac, program, args, { input, env, admin });
}

// As block 1 does it: the copy lies in the person's own folder and is run from there.
export function adopt(mac) {
  const person = path.join(mac.base, 'person');
  fs.mkdirSync(person, { recursive: true });
  fs.writeFileSync(path.join(person, 'installer'), testCopy(mac));
  const r = spawned(mac, './installer', ['adopt'], { cwd: person });
  assert.equal(r.status, 0, r.stderr);
  return r;
}

// One version for one project: the three answers, in the order they are asked.
export function install(mac, s, { project = 'alpha-one', typed = s.hash, node = process.execPath, admin, session = SESSION } = {}) {
  return run(mac, ['install', s.version, '--node', node], { input: `${session}\n${project}\n${typed}\n`, admin });
}

// A version installed for each project on a stand-in made around `sys`: what the last install gave, or
// the first that did not end with 0. A refusal of the running Node's own chain leaves the row
// (clean-node.mjs). A row that names another administrator than the chain's own asks for a refusal, so
// it is never left.
export function installVersion(sys, s, { projects = ['alpha-one', 'beta'], node = process.execPath, admin = ADMIN } = {}) {
  const mac = makeMac({ sys, home: s.home });
  adopt(mac);
  let r;
  for (const project of projects) {
    r = install(mac, s, { project, node, admin });
    if (admin === ADMIN) takesRunningNode(['install', s.version, '--node', node], r, { problems: () => nodeChainProblems(process.execPath, { owners: [0, me, ADMIN] }) });
    if (r.status !== 0) break;
  }
  return r;
}

export function start(mac, args, { input, env, admin = ADMIN } = {}) {
  const child = spawn('/bin/sh', ['-p', mac.installed, ...args], { cwd: mac.base, env: environment(env, admin), stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
  child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
  const done = new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr })));
  if (input !== undefined) child.stdin.end(input);
  return { child, done, seen: () => stderr };
}

// A refusal: exit 3, this line once and last on standard error, nothing on standard output, and the
// install folder listed the same as before.
export function refused(r, line, mac, before) {
  assert.equal(r.status, 3, `status ${r.status}: ${r.stderr}`);
  const lines = r.stderr.split('\n');
  assert.equal(lines.pop(), '', r.stderr);
  assert.equal(lines.at(-1), MSG(line), r.stderr);
  assert.equal(lines.filter((l) => l.startsWith(MSG(''))).length, 1, r.stderr);
  assert.equal(r.stdout, '');
  const now = fs.statSync(mac.sys, { throwIfNoEntry: false })?.isDirectory() ? tree(mac.sys) : [];
  assert.deepEqual(now, before);
}
