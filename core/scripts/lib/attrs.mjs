// The attribute rules: the repository's eol settings, attributes that come from outside the tree
// (refused), the paths a filter is set on, and the "view": a borrowed, empty git directory that reads
// attributes at one tree, with the repository's eol settings given as -c values. The view has no
// filter driver configured, so git never runs one there. This module does not import the landing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanEnv, cleanEnvCarryingNothing, fsTree, gitTry } from './tree.mjs';
import { Refusal, refuse } from './refusal.mjs';
import { borrowingGitDir, objectFormat } from './object-format.mjs';

const refusal = (line) => new Refusal(`refused: ${line}`);
const WORKING_FOLDER = 'git could not make a working folder';

// The settings that make git trust nothing it cached: command-line settings win over any config file.
const DISTRUST = ['-c', 'core.checkStat=default', '-c', 'core.trustctime=true', '-c', 'core.fileMode=true', '-c', 'core.fsmonitor=false', '-c', 'core.ignoreStat=false', '-c', 'core.attributesFile=/dev/null'];

const AUTOCRLF = ['true', 'false', 'input'];
const EOL = ['lf', 'crlf', 'native'];
const UNREADABLE = "git cannot read the repository's configuration";

// `git config --get <key>` as the merge would read it (system, global and repository config):
// null when unset, the value when set, a refusal when git cannot answer.
function configValue(root, key) {
  const r = spawnSync('git', ['config', '--get', key], { cwd: root, encoding: 'utf8', env: cleanEnv(root), stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.status === 1) return null;
  if (r.status !== 0) throw refusal(UNREADABLE);
  const out = String(r.stdout);
  return out.endsWith('\n') ? out.slice(0, -1) : out;
}

export function eolSettings(root) {
  const autocrlf = configValue(root, 'core.autocrlf');
  if (autocrlf !== null && !AUTOCRLF.includes(autocrlf)) throw refusal('core.autocrlf is set to a value Wideawake does not read');
  const eol = configValue(root, 'core.eol');
  if (eol !== null && !EOL.includes(eol)) throw refusal('core.eol is set to a value Wideawake does not read');
  return { autocrlf, eol };
}

const FROM_TREE = 'since Wideawake reads attributes from the tree only';

// A file the merge would read for attributes: refuse when it holds any line that is not blank and not
// a comment. A missing file passes; any other read error refuses with `unreadable` (no error text).
function refuseRuleLines(file, holds, unreadable) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return;
    throw refusal(unreadable);
  }
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^[ \t]+|[ \t]+$/g, '');
    if (line !== '' && !line.startsWith('#')) throw refusal(holds);
  }
}

const gitOut = (root, args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', env: cleanEnv(root), stdio: ['ignore', 'pipe', 'ignore'] });

// Attributes come from the tree only. Refused: attr.tree, and any rule line in the repository's
// info/attributes. The core's git calls run under cleanEnv(), which reads no user or system config and
// sets core.attributesFile to /dev/null with the system attributes file off, so those files, the global
// attributes file and core.attributesFile have no effect and need no refusal.
export function refuseOutsideAttributes(root) {
  if (configValue(root, 'attr.tree') !== null) throw refusal('attr.tree is set; Wideawake reads attributes from the tree only');

  const info = gitOut(root, ['rev-parse', '--path-format=absolute', '--git-path', 'info/attributes']);
  if (info.status !== 0) throw refusal(UNREADABLE);
  refuseRuleLines(String(info.stdout).trim(), `info/attributes holds attribute rules; empty or move it, ${FROM_TREE}`, 'info/attributes cannot be read');
}

// Run fn with `run(...args)`: git in a borrowed folder (only the object store of c.root is shared),
// reading attributes at `tree`, the repository's work tree and a fresh index, and the eol settings
// of c.eol. `run.input(buffer, ...args)` is the same with standard input. Both return the spawnSync
// result (buffers). The folder is removed afterwards.
export function withView(c, tree, fn) {
  if (c.eol === undefined) throw new Error('withView needs c.eol');
  let tmp;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'land-view-'));
  } catch {
    // the system's message names the folder; a fixed line instead
    throw new Error(WORKING_FOLDER);
  }
  try {
    const base = { ...cleanEnvCarryingNothing(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1' };
    const found = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], { cwd: c.root, encoding: 'utf8', env: cleanEnv(c.root), stdio: ['ignore', 'pipe', 'ignore'] });
    if (found.status !== 0) throw new Error('git could not find the object store');
    const gitDir = borrowingGitDir(tmp, c.format, String(found.stdout).trim());
    const env = { ...base, GIT_DIR: gitDir, GIT_WORK_TREE: c.root, GIT_INDEX_FILE: path.join(tmp, 'index') };
    const eol = c.eol;
    const lead = [...DISTRUST, '--attr-source', tree];
    if (eol.autocrlf !== null) lead.push('-c', `core.autocrlf=${eol.autocrlf}`);
    if (eol.eol !== null) lead.push('-c', `core.eol=${eol.eol}`);
    const run = (...args) => spawnSync('git', [...lead, ...args], { cwd: c.root, env, maxBuffer: 1 << 28 });
    run.input = (input, ...args) => spawnSync('git', [...lead, ...args], { cwd: c.root, env, input, maxBuffer: 1 << 28 });
    return fn(run);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const UNREAD = 'git could not read the working tree';
// A file over this size on disk is not cleaned; it reads null (records are never that large).
const CLEAN_LIMIT = 64 << 20;
// The most file bytes one cat-file call is asked for (its output stays far below withView's buffer),
// and the most name bytes one ls-files call is given.
const CAT_BYTES = 64 << 20;
export const NAME_BYTES = 64 << 10;

// HEAD's tree id. Only an unborn HEAD (HEAD names a branch that does not exist) reads against the
// empty tree; any other failure to read HEAD's tree throws.
export function headTreeId(root) {
  const tip = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD^{tree}'], { cwd: root, encoding: 'utf8', env: cleanEnv(root) });
  if (tip.status === 0) return tip.stdout.trim();
  const sym = spawnSync('git', ['symbolic-ref', '--quiet', 'HEAD'], { cwd: root, encoding: 'utf8', env: cleanEnv(root) });
  if (sym.status === 0) {
    const exists = spawnSync('git', ['refs', 'exists', sym.stdout.trim()], { cwd: root, encoding: 'utf8', env: cleanEnv(root) });
    if (exists.status === 2) {
      const empty = spawnSync('git', ['hash-object', '-t', 'tree', '--stdin'], { cwd: root, input: '', encoding: 'utf8', env: cleanEnv(root) });
      if (empty.status === 0) return empty.stdout.trim();
    }
  }
  throw new Error('git could not read HEAD');
}

// Groups of items whose weights add up to at most `limit` (a lone heavier item gets a group).
export function groups(items, weight, limit) {
  const out = [];
  let cur = [];
  let sum = 0;
  for (const it of items) {
    const w = weight(it);
    if (cur.length > 0 && sum + w > limit) {
      out.push(cur);
      cur = [];
      sum = 0;
    }
    cur.push(it);
    sum += w;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

// One batch of paths cleaned in a view at `headTree`, as the landing's comparison does it: read-tree,
// then update-index --add --remove -z --stdin puts each path through its attributes (git's rule that an
// index entry already holding CRLF keeps it applies), writing objects into the view only; ls-files -s
// gives the ids and cat-file --batch the text. Four git calls (more only for very many or very large
// files). If update-index fails on the batch it is retried one path at a time, and a path that still
// fails reads null. A path missing on disk reads null. `sizes` maps each path to its size on disk.
// Returns Map path -> text | null.
function cleanBatch(c, headTree, allNames, sizes) {
  const result = new Map();
  const hit = new Set();
  withView(c, headTree, (run) => {
    // a path whose filter attribute is set at HEAD's tree is not cleaned (no driver is configured here,
    // so it would read as plain text, not as git would commit it)
    for (const n of filterSetAmong(run, allNames, headTree)) hit.add(n);
    const names = allNames.filter((n) => !hit.has(n));
    if (names.length === 0) return;
    if (run('read-tree', headTree).status !== 0) throw new Error(UNREAD);
    const add = (list) => run.input(Buffer.from(list.map((n) => `${n}\0`).join('')), 'update-index', '--add', '--remove', '-z', '--stdin');
    let good = names;
    if (add(names).status !== 0) {
      good = [];
      for (const n of names) {
        if (add([n]).status === 0) good.push(n);
        else result.set(n, null);
      }
    }
    const ids = new Map();
    for (const part of groups(good, (n) => Buffer.byteLength(n) + 1, NAME_BYTES)) {
      const ls = run('--literal-pathspecs', 'ls-files', '-s', '-z', '--', ...part);
      if (ls.status !== 0) throw new Error(UNREAD);
      for (const rec of ls.stdout.toString('utf8').split('\0')) {
        if (rec === '') continue;
        const tab = rec.indexOf('\t');
        const m = /^[0-7]+ ([0-9a-f]+) 0$/.exec(rec.slice(0, tab));
        if (tab < 0 || m === null) throw new Error(UNREAD);
        ids.set(rec.slice(tab + 1), m[1]);
      }
    }
    // a path the index no longer holds (gone from disk, removed by --remove) reads null
    const held = good.filter((n) => ids.has(n));
    for (const n of good) if (!ids.has(n)) result.set(n, null);
    for (const part of groups(held, (n) => sizes.get(n), CAT_BYTES)) {
      const cat = run.input(Buffer.from(`${part.map((n) => ids.get(n)).join('\n')}\n`), 'cat-file', '--batch');
      if (cat.status !== 0) throw new Error(UNREAD);
      const out = cat.stdout;
      let at = 0;
      for (const n of part) {
        const nl = out.indexOf(0x0a, at);
        if (nl < 0) throw new Error(UNREAD);
        const m = /^([0-9a-f]+) blob (\d+)$/.exec(out.subarray(at, nl).toString('utf8'));
        if (m === null || m[1] !== ids.get(n)) throw new Error(UNREAD);
        const size = Number(m[2]);
        if (nl + 1 + size + 1 > out.length || out[nl + 1 + size] !== 0x0a) throw new Error(UNREAD);
        result.set(n, out.subarray(nl + 1, nl + 1 + size).toString('utf8'));
        at = nl + 1 + size + 1;
      }
      if (at !== out.length) throw new Error(UNREAD);
    }
  });
  return { result, hit };
}

// The working tree as fsTree lists it, but each file reads as the text git would commit for it (eol,
// autocrlf, ident and encoding rules applied, read at HEAD's attributes; no filter driver is configured
// in the view, so none runs). `list` is fsTree's. `read` is lazy and cached: the first read of a path
// cleans, in one batch (one view, see cleanBatch), every listed regular file directly in that path's
// folder that is not cached yet; files at the repository root are one batch. A file over 64 MiB, one
// that cannot be read, and one missing on disk read null; a listed path that is not a regular file
// (a link) reads as fsTree reads it. HEAD's tree is looked up at the first clean (an unborn HEAD uses
// the empty tree; any other failure throws). Without git, or when root is not a work tree's top, it is
// the raw reading fsTree gives.
//
// A path whose filter attribute is set at HEAD's tree is not cleaned. With `filtered: 'refuse'` (the
// default) reading it throws a Refusal; with `'collect'` it reads null and joins `tree.filtered`, a Set.
export function cleanTree(root, { filtered = 'refuse' } = {}) {
  const raw = { ...fsTree(root), filtered: new Set() };
  const top = gitTry(root, 'rev-parse', '--show-toplevel');
  if (top === null || fs.realpathSync(top.replace(/\n$/, '')) !== fs.realpathSync(root)) return raw;
  const names = raw.list('');
  if (names.length === 0) return raw;
  const folderOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const inFolder = new Map();
  for (const p of names) {
    const f = folderOf(p);
    if (!inFolder.has(f)) inFolder.set(f, []);
    inFolder.get(f).push(p);
  }
  const c = { root, format: objectFormat(root), eol: eolSettings(root) };
  const listed = new Set(names);
  const text = new Map();
  const hit = new Set();
  let headTree = null;
  const clean = (p) => {
    const todo = [];
    const sizes = new Map();
    for (const n of inFolder.get(folderOf(p))) {
      if (text.has(n)) continue;
      let st;
      try {
        st = fs.lstatSync(path.join(root, n));
      } catch {
        text.set(n, null);
        continue;
      }
      if (!st.isFile()) text.set(n, raw.read(n));
      else if (st.size > CLEAN_LIMIT) text.set(n, null);
      else {
        todo.push(n);
        sizes.set(n, st.size);
      }
    }
    if (todo.length === 0) return;
    headTree ??= headTreeId(root);
    const done = cleanBatch(c, headTree, todo, sizes);
    for (const [n, t] of done.result) text.set(n, t);
    for (const n of done.hit) hit.add(n);
  };
  const collected = new Set();
  return {
    list: raw.list,
    filtered: collected,
    read: (p) => {
      if (!listed.has(p)) return raw.read(p);
      if (!text.has(p) && !hit.has(p)) clean(p);
      if (hit.has(p)) {
        if (filtered === 'collect') {
          collected.add(p);
          return null;
        }
        throw refusal(`${p} has a filter attribute, and Wideawake does not read filtered records`);
      }
      return text.get(p);
    },
  };
}

// Every path in `tree` whose filter attribute is set (a driver name, or `set`), read at that tree.
export function filteredPaths(root, format, tree) {
  return withView({ root, format, eol: { autocrlf: null, eol: null } }, tree, (run) => {
    const ls = run('ls-tree', '-r', '-z', '--name-only', tree);
    if (ls.status !== 0) throw new Error('git could not list the tree');
    if (ls.stdout.length === 0) return new Set();
    return filterSetAmong(run, ls.stdout.toString('utf8').split('\0').filter(Boolean), tree);
  });
}

// Of the given names, those whose filter attribute is set at `tree` (names need not be in the tree).
function filterSetAmong(run, names, tree) {
  const out = new Set();
  if (names.length === 0) return out;
  const attr = run.input(Buffer.from(`${names.join('\0')}\0`), 'check-attr', '--stdin', '-z', '--source', tree, 'filter');
  if (attr.status !== 0) throw new Error('git could not read the attributes');
  const parts = attr.stdout.toString('utf8').split('\0');
  for (let i = 0; i + 2 < parts.length; i += 3) {
    if (parts[i + 2] !== 'unspecified' && parts[i + 2] !== 'unset') out.add(parts[i]);
  }
  return out;
}

// The files on disk that `tree` does not hold (git's untracked ones; ignored files are left out, the
// landing never commits one) and whose filter attribute is set at `tree`. The view reads `tree` into its own index first, so only what the
// tree lacks is listed.
// What the view cannot find itself, as arguments for its ls-files. The view has no global config, so
// core.excludesFile is unset there and git would read the default global ignore file even when the
// repository names another. So: the raw value of core.excludesFile (git resolves `~` and a relative
// path itself, from root with the landing's HOME) goes in as `-c core.excludesFile=<value>`, and the
// repository's own info/exclude, which the borrowed git folder lacks, as `--exclude-from` (only when
// it is there). The value is read as the landing's git reads it; exit 1 is unset.
function ownExcludes(root) {
  const config = [];
  const files = [];
  const info = gitOut(root, ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude']);
  if (info.status !== 0) throw refusal(UNREADABLE);
  const infoFile = String(info.stdout).trim();
  if (fs.existsSync(infoFile)) files.push(`--exclude-from=${infoFile}`);
  const cfg = gitOut(root, ['config', '--get', 'core.excludesFile']);
  if (cfg.status === 0) config.push('-c', `core.excludesFile=${String(cfg.stdout).replace(/\n$/, '')}`);
  else if (cfg.status !== 1) throw refusal(UNREADABLE);
  return { config, files };
}

export function untrackedFilteredPaths(c, tree) {
  const own = ownExcludes(c.root);
  return withView(c, tree, (run) => {
    if (run('read-tree', tree).status !== 0) throw new Error('git could not read the tree');
    // `-c` after the view's own options and before the subcommand: run puts its arguments after them
    const ls = run(...own.config, 'ls-files', '-o', '--exclude-standard', ...own.files, '-z');
    if (ls.status !== 0) throw new Error('git could not list the untracked files');
    const names = ls.stdout.toString('utf8').split('\0').filter(Boolean);
    return filterSetAmong(run, names, tree);
  });
}

// Refuses before anything is written or read through git's index: a path the landing would write or
// take from the checkout whose filter attribute is set at `tree`.
export function refuseFilteredWrites(c, tree, paths) {
  const names = [...new Set(paths)];
  const hit = withView(c, tree, (run) => filterSetAmong(run, names, tree));
  for (const p of names) {
    if (hit.has(p)) refuse(`${p} has a filter attribute, and the landing does not write or read filtered files`);
  }
}
