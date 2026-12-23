// What the installer's tests share: a source folder built under $TMPDIR (VERSION plus core/), a
// test root, the exact answers and lines the installer prints, a listing that shows modes, and two
// runners (one waits on the installer's first prompt, one ends it with a signal once the partial
// copy is there). Nothing here is run as root, and nothing is written outside a folder the kit made.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { takesRunningNode } from './clean-node.mjs';
import { nodeChainProblems } from '../lib/install-record.mjs';
import { dirHash } from '../lib/version.mjs';
import { mkTmp } from './land-kit.mjs';
import { versionCopy } from './install-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const INSTALLER = path.join(here, '..', '..', 'install', 'wideawake-install-version');
export const PREFIX = 'wideawake-install-version: ';
export const MSG = (text) => `${PREFIX}${text}`;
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

// A source folder: BASE_FILES with `edit` applied (a path maps to text, { text, mode } or false to drop),
// `bulk` more small files, under `parent` (a folder of the kit's) when given. Directories are 755.
// Its path is the physical one: the installer refuses a link above the source, and $TMPDIR may
// be reached through one (/tmp on macOS).
export function makeSource(version, { edit = {}, bulk = 0, parent } = {}) {
  const dir = parent ? path.join(fs.realpathSync(parent), 'src') : fs.realpathSync(mkTmp('src-'));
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
  const { hash, problems } = dirHash(dir, { scope: true });
  return { dir, version, hash, problems };
}

// A source folder holding this repository's own core/ and a VERSION, made by install-kit's
// versionCopy (which `edit` is given to), at its physical path, its folders 755.
export function repoSource(version, { edit } = {}) {
  const { dir: given } = versionCopy(mkTmp('home-'), version, { edit });
  const dir = fs.realpathSync(given);
  dirs755(dir);
  const { hash, problems } = dirHash(dir, { scope: true });
  return { dir, version, hash, problems };
}
export const rehash = (s) => dirHash(s.dir, { scope: true }).hash;

export const makeRoot = () => mkTmp('root-');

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

// The guard is not in this version, so the installer takes no pin folder but none.
export const PROJECTS = { 'alpha-one': ['none', 'dash.example.test'], beta: ['none', 'none'] };

// The answers, ids typed in the order given (default: reversed, to show the sort), then each id's
// pin folder and hostname in sorted order.
export function answers(projects = PROJECTS, order) {
  const ids = Object.keys(projects).sort();
  const typed = order ?? [...ids].reverse();
  return `${typed.join(' ')}\n${ids.map((id) => `${projects[id][0]}\n${projects[id][1]}\n`).join('')}`;
}
// What the installer writes to standard error while it asks.
export function prompts(projects = PROJECTS) {
  const ids = Object.keys(projects).sort();
  return `project ids, separated by spaces: ${ids.map((id) => `guard pin folder for ${id} (an absolute path, or none): site hostname for ${id} (or none): `).join('')}`;
}
export function recordText({ version, hash, node = process.execPath, admin = ADMIN, projects = PROJECTS }) {
  const lines = ['wideawake-install 1', `version ${version}`, `hash ${hash}`, `node ${node}`, `admin ${admin}`];
  for (const id of Object.keys(projects).sort()) lines.push(`project ${id} guard_pins ${projects[id][0]} hostname ${projects[id][1]}`);
  return `${lines.join('\n')}\n`;
}

export function installArgs(root, s, { typed = s.hash, node = process.execPath, admin = ADMIN, session = SESSION, from = s.dir, version = s.version } = {}) {
  return [version, typed, '--from', from, '--session-user', session, '--node', node, '--test-root', root, '--test-admin', String(admin)];
}
export function printArgs(root, s, { session = SESSION, from = s.dir, version = s.version } = {}) {
  return ['--print', version, '--from', from, '--session-user', session, '--test-root', root];
}

const baseEnv = (env = {}, pathValue = '/usr/bin:/bin') => ({ PATH: pathValue, TMPDIR: process.env.TMPDIR ?? '/tmp', ...env });

// Every result goes through here: a refusal of the running Node's own chain leaves the row (clean-node.mjs).
// A row that names another administrator than the chain's own asks for a refusal, so it is never left.
function ran(args, r) {
  if (args[args.indexOf('--test-admin') + 1] === String(ADMIN)) takesRunningNode(args, r, { problems: () => nodeChainProblems(process.execPath, { owners: [0, me, ADMIN] }) });
  return r;
}

// The installer is run as `/bin/sh -p <file>`, which is what its first line makes of it.
export function runInstaller(args, { input = '', env, pathValue } = {}) {
  const r = spawnSync('/bin/sh', ['-p', INSTALLER, ...args], { input, encoding: 'utf8', env: baseEnv(env, pathValue), timeout: 120_000 });
  return ran(args, { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '' });
}

function startInstaller(args, env) {
  const child = spawn('/bin/sh', ['-p', INSTALLER, ...args], { env: baseEnv(env), stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
  child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
  const done = new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr })));
  return { child, done, seen: () => stderr };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Waits for the first prompt on standard error, runs `hook` (the source is changed there), then answers.
export async function runWithHook(args, input, hook, env) {
  const { child, done, seen } = startInstaller(args, env);
  const t0 = Date.now();
  while (!seen().includes('project ids, separated by spaces:')) {
    if (Date.now() - t0 > 60_000) throw new Error('the installer never asked');
    await sleep(5);
  }
  hook();
  child.stdin.end(input);
  return ran(args, await done);
}

// Answers at once, polls lstat for `partial` (at most 60 s, or until the installer has ended), sends `signal` (SIGTERM unless given)
// when it is there.
export async function runThenTerm(args, input, partial, { signal = 'SIGTERM', env } = {}) {
  const { child, done } = startInstaller(args, env);
  child.stdin.end(input);
  let ended = false;
  done.then(() => (ended = true));
  const t0 = Date.now();
  let found = false;
  while (Date.now() - t0 < 60_000) {
    const last = ended;
    try {
      fs.lstatSync(partial);
      found = true;
      break;
    } catch {
      if (last) break;
      await sleep(5);
    }
  }
  if (found) child.kill(signal);
  const r = ran(args, await done);
  return { ...r, found };
}

// A folder with an `id` that answers 0, for the row that shows PATH is never what answers.
export function fakeIdFolder() {
  const dir = mkTmp('fakeid-');
  fs.writeFileSync(path.join(dir, 'id'), '#!/bin/sh\necho 0\n');
  fs.chmodSync(path.join(dir, 'id'), 0o755);
  return dir;
}
