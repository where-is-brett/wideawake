// The landing's git plumbing: plain git calls with the environment cleaned, trees built through a
// temporary index, and a text three-way merge.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { cleanEnvCarryingNothing, envOf, git, gitTry } from './tree.mjs';

// Runs git in `root`. Throws Error('git <what> failed: <stderr>').
export function gitIn(root, args, { env, input, buffer, what } = {}) {
  const useEnv = env ?? envOf(root); // the landing's environment when one is set; a Refusal (the user's config cannot be read) passes through
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: buffer ? 'buffer' : 'utf8',
      env: useEnv,
      input,
      maxBuffer: 1 << 30,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (e) {
    const why = String(e.stderr || '').trim() || `exit status ${e.status}`;
    throw new Error(`git ${what ?? args.find((a) => !a.startsWith('-')) ?? ''} failed: ${why}`);
  }
}

export const rev = (root, ref) => git(root, 'rev-parse', '--verify', '--end-of-options', ref).trim();
export const treeId = (root, ref) => rev(root, `${ref}^{tree}`);
export const headSha = (root) => rev(root, 'HEAD');

// Names that differ between two trees: both sides of a rename, mode-only changes and deletions
// included, never quoted.
export function diffNames(root, a, b) {
  return git(root, '-c', 'core.quotePath=false', 'diff', '--ignore-submodules=none', '--name-only', '-z', '--no-renames', a, b).split('\0').filter(Boolean);
}

// Paths whose mode differs between two tree-ishes; an addition or a deletion counts (the mode
// goes from or to 000000). Sorted by code unit.
export function modeChanges(root, a, b) {
  const parts = git(root, '-c', 'core.quotePath=false', 'diff', '--ignore-submodules=none', '--raw', '-z', '--no-renames', '--no-abbrev', a, b).split('\0');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:(\d{6}) (\d{6}) /.exec(parts[i]);
    if (m && m[1] !== m[2]) out.push(parts[i + 1]);
  }
  return out.sort((p, q) => (p < q ? -1 : p > q ? 1 : 0));
}

export function modeIn(root, tree, p) {
  const out = gitTry(root, 'ls-tree', tree, '--', p);
  const m = out && /^(\d{6}) (\w+) /.exec(out);
  return m ? { mode: m[1], type: m[2] } : null;
}

function withIndex(root, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'land-index-'));
  try {
    return fn({ ...envOf(root), GIT_INDEX_FILE: path.join(dir, 'index') });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// A blob holding exactly these bytes (a Buffer): no filter and no line-ending conversion.
export const writeBlob = (root, bytes) => gitIn(root, ['hash-object', '-w', '--no-filters', '--stdin'], { input: bytes }).trim();

// A real tree object: base with edits laid over it. An edit is a string (a text file), { oid, mode }
// (a blob already in the repository; `replace` on it says how it is written to the checkout) or null
// (delete). Nothing but the object store is touched.
export function treeWith(root, baseTree, edits) {
  return withIndex(root, (env) => {
    gitIn(root, ['read-tree', baseTree], { env });
    for (const [p, e] of edits) {
      if (e === null) {
        gitIn(root, ['update-index', '--force-remove', '--', p], { env });
        continue;
      }
      let oid;
      let mode;
      if (typeof e === 'string') {
        oid = gitIn(root, ['hash-object', '-w', '--stdin'], { env, input: e }).trim();
        const was = modeIn(root, baseTree, p);
        mode = was && was.type === 'blob' ? was.mode : '100644';
      } else {
        ({ oid, mode } = e);
      }
      gitIn(root, ['update-index', '--add', '--cacheinfo', mode, oid, p], { env });
    }
    return gitIn(root, ['write-tree'], { env }).trim();
  });
}

// A real tree object: base with the checkout's state of `paths` laid over it (tracked, untracked
// and deleted alike), through a temporary index.
export function treeWithWorktree(root, baseTree, paths) {
  return withIndex(root, (env) => {
    gitIn(root, ['read-tree', baseTree], { env });
    gitIn(root, ['--literal-pathspecs', 'add', '-A', '--', ...paths], { env });
    return gitIn(root, ['write-tree'], { env }).trim();
  });
}

// `git merge-file -p`: the merged text, or null when it conflicts.
export function mergeFile(ours, base, theirs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'land-merge-'));
  try {
    fs.writeFileSync(path.join(dir, 'ours'), ours);
    fs.writeFileSync(path.join(dir, 'base'), base);
    fs.writeFileSync(path.join(dir, 'theirs'), theirs);
    try {
      return execFileSync('git', ['merge-file', '-p', 'ours', 'base', 'theirs'], { cwd: dir, encoding: 'utf8', env: cleanEnvCarryingNothing(), maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      if (typeof e.status === 'number' && e.status > 0 && e.status < 127) return null;
      throw new Error(`git merge-file failed: ${String(e.stderr || e.message).trim()}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// `git status --porcelain -z` entries, as paths with their two status letters.
export function porcelain(root) {
  const parts = git(root, '-c', 'status.renames=false', 'status', '--ignore-submodules=dirty', '--porcelain', '-uall', '-z').split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    const xy = e.slice(0, 2);
    const paths = [e.slice(3)];
    if (xy.includes('R') || xy.includes('C')) paths.push(parts[++i]);
    out.push({ xy, paths });
  }
  return out;
}

// Files in the checkout that git does not track and does not ignore.
export const untracked = (root) => new Set(git(root, 'ls-files', '-o', '--exclude-standard', '-z').split('\0').filter(Boolean));
