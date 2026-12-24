// The version hash: one SHA-256 over a sorted list of "mode sha256 path" lines, from a folder or a commit.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+$/;
export const HASH_RE = /^sha256:[0-9a-f]{64}$/;

// -1, 0 or 1 as version `a` is before, is or is after `b`, part by part as numbers.
export function compareVersions(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}
export const PATH_RE = /^[A-Za-z0-9._@+-]+(\/[A-Za-z0-9._@+-]+)*$/;
export const NOT_HASHED = ['CHANGELOG.md'];
export const NODE_RECORD = path.join('.wideawake', 'node');

const MODES = new Set(['100644', '100755']);
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const noLink = (p, m) => `${p}: mode ${m} is not hashed (links and submodules are refused)`;

export function versionDir(home, version) {
  return path.join(home, '.wideawake', 'versions', version);
}

function hashed(entries) {
  return entries.filter((e) => !NOT_HASHED.includes(e.path));
}

// No checking: the lines for the hashed files, sorted by path in code-unit order.
export function listText(entries) {
  return hashed(entries)
    .slice()
    .sort((a, b) => byCode(a.path, b.path))
    .map((e) => `${e.mode} ${e.sha256} ${e.path}\n`)
    .join('');
}

function pathOk(p) {
  return typeof p === 'string' && PATH_RE.test(p) && !p.split('/').some((s) => s === '.' || s === '..');
}

export function hashEntries(entries) {
  const problems = [];
  const list = hashed(entries);
  if (list.length === 0) problems.push('no files to hash');
  const seen = new Set();
  for (const e of list) {
    if (!pathOk(e.path)) problems.push(`${e.path}: a file name the hash does not take`);
    if (!MODES.has(e.mode)) problems.push(noLink(e.path, e.mode));
    if (seen.has(e.path)) problems.push(`${e.path}: listed twice`);
    seen.add(e.path);
  }
  if (problems.length > 0) return { hash: null, problems };
  return { hash: 'sha256:' + sha256(listText(list)), problems };
}

export function dirEntries(dir, { keep = false } = {}) {
  const entries = [];
  const problems = [];
  const walk = (rel) => {
    const names = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
    for (const d of names) {
      const p = rel ? `${rel}/${d.name}` : d.name;
      if (d.isSymbolicLink()) problems.push(`${p}: is a link`);
      else if (d.isDirectory()) walk(p);
      else if (d.isFile()) {
        const file = path.join(dir, p);
        const mode = fs.statSync(file).mode & 0o100 ? '100755' : '100644';
        const bytes = fs.readFileSync(file);
        entries.push(keep ? { path: p, mode, sha256: sha256(bytes), bytes } : { path: p, mode, sha256: sha256(bytes) });
      } else problems.push(`${p}: is not a regular file`);
    }
  };
  try {
    walk('');
  } catch (e) {
    problems.push(`${dir}: cannot be read (${e.code || e.message})`);
  }
  problems.sort(byCode);
  return { entries, problems };
}

// With scope, an installed folder holds nothing outside the version: each stray file is a problem
// (the change log at the root included), and there is then no hash.
// The one walk-and-hash: dirHash throws the bytes away, readVersion keeps them.
function walkAndHash(dir, { scope, keep }) {
  const { entries, problems } = dirEntries(dir, { keep });
  if (!scope) {
    const result = hashEntries(entries);
    const all = [...problems, ...result.problems];
    return { hash: all.length > 0 ? null : result.hash, problems: all, inside: entries };
  }
  const inside = entries.filter((e) => inVersion(e.path));
  const stray = entries.filter((e) => !inVersion(e.path)).map((e) => `${e.path}: not in the version`);
  const missing = [];
  const unread = problems.some((p) => p.includes(': cannot be read ('));
  if (!unread && !inside.some((e) => e.path === 'VERSION')) missing.push('VERSION: missing from the version');
  if (!unread && !inside.some((e) => e.path.startsWith('core/'))) missing.push('core/: missing from the version');
  const result = hashEntries(inside);
  const all = [...[...problems, ...stray].sort(byCode), ...missing, ...result.problems];
  return { hash: all.length > 0 ? null : result.hash, problems: all, inside };
}

export function dirHash(dir, { scope = false } = {}) {
  const { hash, problems } = walkAndHash(dir, { scope, keep: false });
  return { hash, problems };
}

// The scoped read: the hash and problems of dirHash(dir, { scope: true }), and the bytes hashed.
export function readVersion(dir) {
  const { hash, problems, inside } = walkAndHash(dir, { scope: true, keep: true });
  const files = new Map();
  if (hash !== null) for (const e of inside) files.set(e.path, { mode: e.mode, bytes: e.bytes });
  return { hash, files, problems };
}

const GIT_FLAGS = ['--no-replace-objects', '--no-lazy-fetch', '--no-pager', '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', '-c', 'core.commitGraph=false'];
const GIT_ENV = {
  PATH: '/usr/bin:/bin',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_NO_LAZY_FETCH: '1',
  GIT_OPTIONAL_LOCKS: '0',
  // no grafts file: see cleanEnv in tree.mjs
  GIT_GRAFT_FILE: '/dev/null/none',
};

// Throws Error('git <args> failed: <stderr>'); callers wrap it.
export function hardGit(cwd, args, { buffer = false } = {}) {
  try {
    return execFileSync('/usr/bin/git', [...GIT_FLAGS, ...args], {
      cwd,
      encoding: buffer ? 'buffer' : 'utf8',
      env: { ...GIT_ENV },
      maxBuffer: 1 << 30,
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    throw new Error(`git ${args.join(' ')} failed: ${String(e.stderr || e.message).trim()}`);
  }
}

// A version is the file VERSION and everything under core/ (case-sensitive).
export function inVersion(p) {
  return p === 'VERSION' || p.startsWith('core/');
}

export function treeEntries(repo, rev, { scope = false } = {}) {
  const entries = [];
  const problems = [];
  let commit = null;
  try {
    if (rev.startsWith('-')) throw new Error('not a rev');
    commit = hardGit(repo, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).trim();
  } catch {
    return { entries, commit: null, problems: [`no commit at ${rev}`] };
  }
  try {
    const listing = hardGit(repo, ['ls-tree', '-r', '-z', '--full-tree', commit]);
    for (const line of listing.split('\0')) {
      if (!line) continue;
      const tab = line.indexOf('\t');
      const [mode, , oid] = line.slice(0, tab).split(' ');
      const p = line.slice(tab + 1);
      if (scope && !inVersion(p)) continue;
      if (!MODES.has(mode)) {
        problems.push(noLink(p, mode));
        continue;
      }
      const blob = hardGit(repo, ['cat-file', 'blob', oid], { buffer: true });
      entries.push({ path: p, mode, sha256: sha256(blob), oid });
    }
  } catch (e) {
    problems.push(e.message);
  }
  if (scope && !entries.some((e) => e.path === 'VERSION')) problems.push('VERSION: missing from the version');
  if (scope && !entries.some((e) => e.path.startsWith('core/'))) problems.push('core/: missing from the version');
  return { entries, commit, problems };
}

export function treeHash(repo, rev, { scope = false } = {}) {
  const { entries, commit, problems } = treeEntries(repo, rev, { scope });
  if (commit === null) return { hash: null, commit: null, problems };
  const result = hashEntries(entries);
  const all = [...problems, ...result.problems];
  return { hash: all.length > 0 ? null : result.hash, commit, problems: all };
}
