// Trees: a set of files read from disk, from a commit, or from another tree with changes laid over it.
// A Tree is { list(prefix) -> sorted repo-relative file paths, read(path) -> text | null }.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { Refusal } from './refusal.mjs';

// The environment of the core's own git calls: no GIT_* variable, no user or system config, no
// attributes file, and the few values that run nothing, carried at the value git would use in the
// repository at `root` (see `carried`). The root is required. A call that has no repository (tar, a
// scratch repository, the view) uses cleanEnvCarryingNothing: the same environment with nothing carried and,
// having no root, PATH not narrowed (only an empty PATH is replaced, see runEnv).
export function cleanEnvCarryingNothing() {
  return cleanEnvFor(undefined);
}
export function cleanEnv(root) {
  if (typeof root !== 'string' || root === '') throw new TypeError('cleanEnv needs the root of a repository; cleanEnvCarryingNothing is for calls with none');
  return cleanEnvFor(root);
}
function cleanEnvFor(root) {
  const env = runEnv(root);
  env.GIT_CONFIG_GLOBAL = '/dev/null';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_ATTR_NOSYSTEM = '1';
  // history as the commits say it: no commit-graph, and a grafts file that cannot exist (git prints no
  // hint for it, as it would for /dev/null)
  env.GIT_GRAFT_FILE = '/dev/null/none';
  const pairs = [['core.attributesFile', '/dev/null'], ['core.commitGraph', 'false'], ...(root === undefined ? [] : carried(root))];
  // entry 0 is runEnv's; a later caller appends after the count
  env.GIT_CONFIG_COUNT = String(1 + pairs.length);
  pairs.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i + 1}`] = k;
    env[`GIT_CONFIG_VALUE_${i + 1}`] = v;
  });
  return env;
}

const CARRIED_KEYS = ['user.name', 'user.email', 'author.name', 'author.email', 'committer.name', 'committer.email'];
const CARRIED_EOL = ['core.autocrlf', 'core.eol'];
const carriedCache = new Map();
const realOrResolved = (root) => {
  try {
    return fs.realpathSync(root);
  } catch {
    return path.resolve(root);
  }
};

// The values carried into the narrowed config, as [key, value] pairs, read inside `root` under today's
// environment (runEnv: every config level, no GIT_* variable), so a local value beats a global one and an
// includeIf is honoured. Keys that are not set are left out. A read that fails any other way than
// "not set" refuses with one fixed line (no value, no path). safe.directory keeps only its system and
// global values, in order, an empty one included. Reading config runs no program. Cached for each
// real root, HOME and XDG_CONFIG_HOME.
export const UNREADABLE_USER_CONFIG = "refused: git cannot read the user's configuration";
function userLevelsReadable(root) {
  // from a fresh empty folder in the temp folder, so no repository (and none of its config) is found
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'user-levels-'));
  try {
    const env = { ...runEnv(root), GIT_CEILING_DIRECTORIES: path.dirname(empty), LC_ALL: 'C', LANGUAGE: 'C' };
    for (const level of ['--global', '--system']) {
      const r = spawnSync('git', ['config', level, '--list', '-z', '--includes'], { cwd: empty, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
      if (typeof r.status !== 'number' || r.status === 0 || r.status === 1) continue;
      // a level with no file is not broken; one git cannot read is
      if (!/No such file or directory/.test(String(r.stderr))) return false;
    }
    return true;
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
}
export function carried(root) {
  const cacheKey = JSON.stringify([realOrResolved(root), process.env.HOME ?? null, process.env.XDG_CONFIG_HOME ?? null]);
  const hit = carriedCache.get(cacheKey);
  if (hit !== undefined) return hit.map(([k, v]) => [k, v]);
  const run = (args) => {
    const r = spawnSync('git', ['config', ...args], { cwd: root, encoding: 'utf8', env: runEnv(root), stdio: ['ignore', 'pipe', 'ignore'] });
    if (typeof r.status === 'number' && r.status !== 0 && r.status !== 1) {
      // whose configuration is broken: the user's own levels are read alone, outside the repository
      if (!userLevelsReadable(root)) throw new Refusal(UNREADABLE_USER_CONFIG);
      throw new Error("git cannot read the repository's configuration");
    }
    return r;
  };
  const value = (r) => (String(r.stdout).endsWith('\n') ? String(r.stdout).slice(0, -1) : String(r.stdout));
  const out = [];
  for (const key of CARRIED_KEYS) {
    const r = run(['--get', key]);
    if (r.status === 0) out.push([key, value(r)]);
  }
  const ex = run(['--type=path', '--get', 'core.excludesFile']);
  if (ex.status === 0) out.push(['core.excludesFile', value(ex)]);
  const safe = run(['--show-scope', '-z', '--get-all', 'safe.directory']);
  if (safe.status === 0) {
    const parts = String(safe.stdout).split('\0');
    for (let i = 0; i + 1 < parts.length; i += 2) {
      if (parts[i] === 'system' || parts[i] === 'global') out.push(['safe.directory', parts[i + 1]]);
    }
  }
  for (const key of CARRIED_EOL) {
    const r = run(['--get', key]);
    if (r.status === 0) out.push([key, value(r)]);
  }
  carriedCache.set(cacheKey, out);
  return out.map(([k, v]) => [k, v]);
}

// An environment given to every git() and gitTry() call on a root until it is cleared.
const envFor = new Map();
export function useEnvFor(root, env) {
  envFor.set(realOrResolved(root), env);
}
export function clearEnvFor(root) {
  envFor.delete(realOrResolved(root));
}
export const envOf = (root) => envFor.get(realOrResolved(root)) ?? cleanEnv(root);

// A PATH value with these entries removed: an empty one, a relative one, and any whose path, followed link by
// link (at most 40 hops), ends in or passes through the work tree at `root` (see passesThrough), and any whose
// place cannot be decided. The order of the kept entries does not change, and each is kept as written.
// walkEntry follows one path link by link and returns where it ends. A missing part is kept as it is,
// lexically, unless a .. is still queued behind it (one a link's target brought in): what that reaches
// depends on a part a branch may add, so the walk gives null. It gives null too for a loop (more than 40
// hops) and for a part that cannot be read. `visit` is called with each part found on the way (a folder or a
// link) and its lstat.
const MAX_HOPS = 40;
function walkEntry(p, visit = () => {}) {
  let parts = p.split('/').filter((c) => c !== '');
  let cur = '/';
  let hops = 0;
  while (parts.length > 0) {
    const c = parts.shift();
    if (c === '.') continue;
    if (c === '..') {
      cur = path.dirname(cur);
      continue;
    }
    const next = path.join(cur, c);
    let st;
    try {
      st = fs.lstatSync(next);
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return parts.includes('..') ? null : path.resolve(next, ...parts);
      return null;
    }
    visit(next, st);
    if (st.isSymbolicLink()) {
      if (++hops > MAX_HOPS) return null;
      let target;
      try {
        target = fs.readlinkSync(next);
      } catch {
        return null;
      }
      parts = [...target.split('/').filter((x) => x !== ''), ...parts];
      if (target.startsWith('/')) cur = '/';
    } else cur = next;
  }
  return cur;
}
// Where `p` stands against the folder with identity `rootId` (device and inode): 'inside' when its deepest
// existing part, or any ancestor of it, is that folder; 'unknown' when a part cannot be read to decide (any
// error but a missing tail); else 'outside'.
function identityPlace(p, rootId) {
  let cur = p;
  let existing = false;
  for (;;) {
    let st = null;
    try {
      st = fs.statSync(cur);
    } catch (e) {
      if (!(e.code === 'ENOENT' || e.code === 'ENOTDIR') || existing) return 'unknown';
    }
    if (st !== null) {
      existing = true;
      if (st.dev === rootId.dev && st.ino === rootId.ino) return 'inside';
    }
    const up = path.dirname(cur);
    if (up === cur) return 'outside';
    cur = up;
  }
}
const withinBase = (p, base) => p === base || p.startsWith(base.endsWith('/') ? base : `${base}/`);
// The path of `ended` relative to the folder with the root's device and inode ('' for the root itself),
// whatever spelling reached it; `ended` as text when no such folder is found.
function relFromIdentity(root, ended) {
  let id;
  try {
    const st = fs.statSync(root);
    id = { dev: st.dev, ino: st.ino };
  } catch {
    return ended;
  }
  for (let cur = ended; ; ) {
    try {
      const st = fs.statSync(cur);
      if (st.dev === id.dev && st.ino === id.ino) return path.relative(cur, ended).split(path.sep).join('/');
    } catch {}
    const up = path.dirname(cur);
    if (up === cur) return ended;
    cur = up;
  }
}
// Where the absolute path `p`, followed link by link, stands against the work tree at `root`: by its lexical
// or real path, or because its deepest existing part or any ancestor of that is the root's own folder (device
// and inode: this covers other-case and NFD spellings and /System/Volumes/Data). 'unknown' is a path that
// loops, cannot be read, or cannot be decided (a missing part with a .. still to come).
// A path whose own text lies under the root is inside even when it cannot be walked.
// One walk: returns the place and the path as followed (null when it could not be followed).
function judgeByIdentity(root, p) {
  const roots = [path.resolve(root), realOrResolved(root)];
  let rootId = null;
  try {
    const st = fs.statSync(root);
    rootId = { dev: st.dev, ino: st.ino };
  } catch {}
  const ended = walkEntry(p);
  const lexical = path.resolve(p);
  if (roots.some((r) => withinBase(lexical, r) || (ended !== null && withinBase(ended, r)))) return { place: { where: 'inside', rel: relFromIdentity(root, ended ?? lexical) }, ended };
  if (ended === null) return { place: { where: 'unknown' }, ended };
  if (rootId === null) return { place: { where: 'outside' }, ended };
  const place = identityPlace(ended, rootId);
  if (place === 'inside') return { place: { where: 'inside', rel: relFromIdentity(root, ended) }, ended };
  return { place: { where: place }, ended };
}
export function placeByIdentity(root, p) {
  return judgeByIdentity(root, p).place;
}
// True for inside and for unknown (a path that cannot be decided counts as inside: fail closed).
export function insideByIdentity(root, p) {
  return placeByIdentity(root, p).where !== 'outside';
}
// The path of `p` relative to the work tree at `root` ('' for the root itself), found by identity. Null when
// `p` is outside. When the place cannot be decided, the path as followed (text, no place found).
export function relByIdentity(root, p) {
  const { place, ended } = judgeByIdentity(root, p);
  if (place.where === 'outside') return null;
  if (place.where === 'inside') return place.rel;
  return ended ?? p;
}
// The checkouts of the repository whose checkout `root` is: `root` first, then the main one, then each linked
// worktree, read from the git folder without starting git. Only <root>/.git is looked at, never a folder above:
// with none, the root alone. The main checkout is the parent of the common git folder when that is named .git;
// otherwise (bare, a separate git folder) it is not known and not listed. A removed worktree whose record is
// still there is listed. Records that cannot be read or parsed are refused, with one line that names no path.
export const UNREADABLE_WORKTREES = "refused: the project's worktree records cannot be read, so PATH cannot be judged; run git worktree repair or git worktree prune";
export function checkoutsOf(root) {
  const refused = () => new Refusal(UNREADABLE_WORKTREES);
  // `fn`'s answer; `missing` when what it reads does not exist; any other failure is refused
  const read = (fn, missing) => {
    try {
      return fn();
    } catch (e) {
      if (e.code === 'ENOENT') return missing;
      throw refused();
    }
  };
  const top = path.resolve(root);
  const dotGit = path.join(top, '.git');
  const st = read(() => fs.statSync(dotGit), null);
  if (st === null) return [top];
  let common = dotGit;
  if (!st.isDirectory()) {
    const m = /^gitdir: ([^\n\r]+)[\n\r]*$/.exec(read(() => fs.readFileSync(dotGit, 'utf8'), ''));
    if (m === null) throw refused();
    common = path.resolve(top, m[1]);
    const shared = read(() => fs.readFileSync(path.join(common, 'commondir'), 'utf8'), null);
    if (shared !== null) {
      if (shared.trim() === '') throw refused();
      common = path.resolve(common, shared.trim());
    }
  }
  const found = [common, realOrResolved(common)].filter((c) => path.basename(c) === '.git').map((c) => path.dirname(c));
  const records = path.join(common, 'worktrees');
  for (const name of read(() => fs.readdirSync(records), [])) {
    const record = path.join(records, name);
    const isRecord = () => read(() => fs.statSync(record).isDirectory(), false);
    if (!isRecord()) continue;
    const text = read(() => fs.readFileSync(path.join(record, 'gitdir'), 'utf8'), '').trim();
    if (text === '' && !isRecord()) continue; // removed while it was read
    const file = path.resolve(record, text);
    if (text === '' || path.basename(file) !== '.git') throw refused();
    found.push(path.dirname(file));
  }
  const own = realOrResolved(top);
  return [top, ...new Set(found.filter((c) => realOrResolved(c) !== own))];
}
// What entries are judged against: the folder `root` and the other checkouts, each with the texts that name it
// (as written, real, and followed link by link, which works for a missing folder too) and its device and inode.
function judgeOf(root, others) {
  const place = (p) => {
    let id = null;
    try {
      id = fs.statSync(p);
    } catch {}
    return { texts: [...new Set([path.resolve(p), realOrResolved(p), walkEntry(p) ?? path.resolve(p)])], id };
  };
  return { root, own: place(root), others: others.map(place) };
}
// The judge last read for a root: runEnv, called for every git call, uses it; each narrowing step reads anew.
const judges = new Map();
function readJudge(root) {
  const judge = judgeOf(root, checkoutsOf(root).slice(1));
  judges.set(path.resolve(root), judge);
  return judge;
}
// Whether `p`, or its walk, ends in, stands in or reads a link at any place at or under the judge's root (own)
// or another checkout (other), wherever it ends: a branch can change what lies there, and so where the path
// leads. Judged by text, or by device and inode (a walk by another spelling stands in the checkout's own folder
// before it reaches anything under it). An ancestor of a checkout does not count. One walk for all of them.
function passesThrough(judge, p) {
  const hits = { own: false, other: false };
  const at = (place, where, st) => place.texts.some((t) => withinBase(where, t)) || (st !== null && place.id !== null && st.dev === place.id.dev && st.ino === place.id.ino);
  const note = (where, st) => {
    hits.own ||= at(judge.own, where, st);
    hits.other ||= judge.others.some((o) => at(o, where, st));
  };
  const ended = walkEntry(p, note);
  if (ended !== null) note(ended, null);
  note(path.resolve(p), null);
  return hits;
}
// Each entry kept or dropped, with the reason for a dropped one: 'dotdot' (a .. part, before any walk),
// 'inside' (ends in the work tree, or passes through it), 'worktree' (the same for another checkout of the
// repository), 'unread' (cannot be decided). Empty and relative entries are dropped with no reason.
function splitPath(judge, value) {
  const kept = [];
  const dropped = [];
  const reasons = new Map();
  for (const entry of String(value).split(path.delimiter)) {
    if (entry === '' || !path.isAbsolute(entry)) {
      dropped.push(entry);
      continue;
    }
    let reason = null;
    if (entry.split('/').includes('..')) reason = 'dotdot';
    else {
      const hits = passesThrough(judge, entry);
      const where = hits.own ? 'inside' : placeByIdentity(judge.root, entry).where;
      if (where === 'inside') reason = 'inside';
      else if (hits.other) reason = 'worktree';
      else if (where === 'unknown') reason = 'unread';
    }
    if (reason === null) kept.push(entry);
    else {
      dropped.push(entry);
      reasons.set(dropped.length - 1, reason);
    }
  }
  return { kept, dropped, reasons };
}
// An empty PATH is searched as the current folder, which is the project's root: a narrowed value goes into an
// environment through envPath, which gives /usr/bin:/bin instead. narrowPath itself answers '' for a value that
// was already the empty string, and /usr/bin:/bin for any other value that keeps no entry. An unset PATH is
// treated as the empty one: bash searches a default of its own then, which can end in the current folder.
const SAFE_PATH = '/usr/bin:/bin';
const envPath = (narrowed) => (narrowed === '' ? SAFE_PATH : narrowed);
const narrowWith = (judge, value) => (String(value) === '' ? '' : envPath(splitPath(judge, value).kept.join(path.delimiter)));
export function narrowPath(root, value) {
  return narrowWith(readJudge(root), value);
}

// Step 1, at the start of a command, before its first spawn: process.env.PATH is narrowed against the outermost
// folder up from cwd (through its real path) that holds a .git entry, found without running git; cwd itself
// when there is none; and against every checkout of the repository of the nearest folder up that holds one (the
// records of a repository further up are not read). That narrowing serves only the spawn that finds the project's
// top. Returns the PATH the command started with and the entries step 1 dropped, as written.
export function narrowProcessPath(cwd) {
  let start;
  try {
    start = fs.realpathSync(cwd);
  } catch {
    start = path.resolve(cwd);
  }
  let folder = start;
  let nearest = null;
  let cur = start;
  for (;;) {
    if (fs.existsSync(path.join(cur, '.git'))) {
      folder = cur;
      nearest ??= cur;
    }
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  const judge = judgeOf(folder, nearest === null ? [] : checkoutsOf(nearest));
  const started = process.env.PATH;
  if (typeof started !== 'string') {
    process.env.PATH = SAFE_PATH;
    return { started, dropped: [] };
  }
  const { kept, dropped } = splitPath(judge, started);
  process.env.PATH = kept.join(path.delimiter);
  return { started, dropped };
}
// Step 2, once the project's top folder is known: PATH is the PATH the command started with, narrowed against
// that folder and the repository's other checkouts. Returns the entries it dropped, as written.
export function narrowToTop(top, started) {
  const judge = readJudge(top);
  if (typeof started !== 'string') {
    process.env.PATH = SAFE_PATH;
    return [];
  }
  const { kept, dropped } = splitPath(judge, started);
  process.env.PATH = envPath(kept.join(path.delimiter));
  return dropped;
}
// Step 2 as narrowToTop, returning the stderr lines instead: up to four, in this order, each only when it
// names something: entries inside the project, entries in another worktree of it, entries with a .. part,
// entries that cannot be read to decide.
export function narrowToTopLines(who, top, started) {
  const judge = readJudge(top);
  if (typeof started !== 'string') {
    process.env.PATH = SAFE_PATH;
    return [];
  }
  const { kept, dropped, reasons } = splitPath(judge, started);
  process.env.PATH = envPath(kept.join(path.delimiter));
  const tail = 'a tool found only through them must be named by its path';
  const say = (reason, what) => {
    const named = dropped.filter((_, i) => reasons.get(i) === reason);
    return named.length === 0 ? [] : [`${who}: these PATH folders ${what} and are not used: ${named.join(', ')}; ${tail}`];
  };
  return [
    ...say('inside', 'are inside the project'),
    ...say('worktree', 'are in another worktree of the project or reached through one'),
    ...say('dotdot', 'hold a .. part'),
    ...say('unread', 'cannot be read to decide whether they lie in the project'),
  ];
}
// Narrows process.env.PATH again against root, once the merge is made and at the moment a project check starts:
// a folder the merge just added inside the project cannot supply a program.
export function narrowAgain(root) {
  process.env.PATH = envPath(narrowPath(root, process.env.PATH ?? ''));
}

// Today's environment, for the project's own check and the reads that must see what it sees: no
// GIT_* variable, fsmonitor off, user and system config read as git reads them.
// With a root, PATH is narrowed (see narrowPath), against the checkouts last read for that root.
// With or without one, an empty or unset PATH becomes /usr/bin:/bin (see envPath).
export function runEnv(root) {
  const env = { ...process.env };
  const given = env.PATH ?? '';
  env.PATH = envPath(root === undefined ? given : narrowWith(judges.get(path.resolve(root)) ?? readJudge(root), given));
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  env.GIT_NO_REPLACE_OBJECTS = '1';
  // the core's own config entry, the only one: a file-system monitor never answers for the checkout
  env.GIT_CONFIG_COUNT = '1';
  env.GIT_CONFIG_KEY_0 = 'core.fsmonitor';
  env.GIT_CONFIG_VALUE_0 = 'false';
  return env;
}

// The key as a refusal prints it: one line (white space and control characters become one space), and a
// middle part (a subsection, which can hold a secret) as *, except that of a filter, merge or diff key when
// it is plain: 1 to 64 of letters, digits, dot, underscore, hyphen. The printing rule of the config comparison.
export function printableKey(key) {
  const first = key.indexOf('.');
  const last = key.lastIndexOf('.');
  let k = key;
  if (first !== last) {
    const section = key.slice(0, first).toLowerCase();
    const middle = key.slice(first + 1, last);
    const shown = (section === 'filter' || section === 'merge' || section === 'diff') && /^[A-Za-z0-9._-]{1,64}$/.test(middle);
    if (!shown) k = `${key.slice(0, first)}.*.${key.slice(last + 1)}`;
  }
  return k.replace(/[\s\u0085\p{Cc}]+/gu, ' ').trim();
}

const envPairs = (env) => Array.from({ length: Number(env.GIT_CONFIG_COUNT) || 0 }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`] ?? '', env[`GIT_CONFIG_VALUE_${i}`] ?? '']);

// Two landing environments carry the same config pairs, or the first differing key is refused, never a value.
export function requireEnvSame(was, now) {
  const a = envPairs(was);
  const b = envPairs(now);
  const id = ([k, v]) => `${k}\0${v}`;
  const count = (list) => {
    const m = new Map();
    for (const e of list) m.set(id(e), (m.get(id(e)) ?? 0) + 1);
    return m;
  };
  const ca = count(a);
  const cb = count(b);
  const keys = [];
  for (const [e, n] of ca) if (cb.get(e) !== n) keys.push(e.split('\0')[0]);
  for (const [e, n] of cb) if (ca.get(e) !== n) keys.push(e.split('\0')[0]);
  if (keys.length === 0 && a.length === b.length) {
    const i = a.findIndex((e, j) => id(e) !== id(b[j]));
    if (i >= 0) keys.push(a[i][0]);
  }
  if (keys.length > 0) {
    keys.sort((p, q) => (p < q ? -1 : p > q ? 1 : 0));
    throw new Refusal(`refused: git's configuration changed during the landing: ${printableKey(keys[0])}`);
  }
}

// Throws a plain Error when git fails.
export function git(root, ...args) {
  const env = envOf(root); // a Refusal (the user's config cannot be read) is not a git failure
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env,
      maxBuffer: 1 << 30,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    throw new Error(`git ${args.join(' ')} failed: ${String(e.stderr || e.message).trim()}`);
  }
}

// Null when git fails (a probe).
export function gitTry(root, ...args) {
  let env;
  try {
    env = envOf(root);
  } catch (e) {
    if (e instanceof Refusal) throw e; // the user's config cannot be read: not a failed probe
    return null; // the repository's own config cannot be read: git fails here, as a probe
  }
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env,
      maxBuffer: 1 << 30,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function fromMap(paths, read) {
  const sorted = [...paths].sort(byCode);
  return {
    list: (prefix = '') => sorted.filter((p) => p.startsWith(prefix)),
    read,
  };
}

const SKIPPED = new Set(['.git', 'node_modules']);

function walkDisk(root) {
  const files = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (SKIPPED.has(e.name)) continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) files.push(p);
    }
  };
  walk('');
  return files;
}

// Tracked plus untracked, not ignored, as git sees them; null when root is not a git work tree.
function gitFiles(root) {
  const top = gitTry(root, 'rev-parse', '--show-toplevel');
  if (top === null || fs.realpathSync(top.replace(/\n$/, '')) !== fs.realpathSync(root)) return null;
  const out = git(root, 'ls-files', '-co', '--exclude-standard', '-z');
  return out
    .split('\0')
    .filter((p) => p && !p.endsWith('/') && !p.split('/').some((s) => SKIPPED.has(s)))
    .filter((p) => {
      try {
        return fs.statSync(path.join(root, p)).isFile();
      } catch {
        return false;
      }
    });
}

// The working tree on disk. In a git work tree: tracked and untracked files, not ignored ones.
// Otherwise a walk that skips .git and node_modules at any depth.
export function fsTree(root) {
  const files = gitFiles(root) ?? walkDisk(root);
  const set = new Set(files);
  return fromMap(files, (p) => {
    if (!set.has(p)) return null;
    try {
      return fs.readFileSync(path.join(root, p), 'utf8');
    } catch {
      return null;
    }
  });
}

// A commit's tree, resolved once when built: a later commit on the ref changes nothing here.
// Files are read by blob id, once each. A listed path that cannot be read throws.
export function refTree(root, ref) {
  const tree = git(root, 'rev-parse', '--verify', '--end-of-options', `${ref}^{tree}`).trim();
  return treeOf((args) => git(root, ...args), tree);
}

// The same reading over any git function: gitFn(args, { input }) -> stdout as text, throwing on failure.
export function treeOf(gitFn, tree) {
  const oids = new Map();
  for (const entry of gitFn(['ls-tree', '-r', '-z', '--full-tree', tree]).split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    const [, type, oid] = entry.slice(0, tab).split(' ');
    if (type === 'blob') oids.set(entry.slice(tab + 1), oid);
  }
  const cache = new Map();
  const t = fromMap(oids.keys(), (p) => {
    if (!oids.has(p)) return null;
    if (!cache.has(p)) cache.set(p, gitFn(['cat-file', 'blob', oids.get(p)]));
    return cache.get(p);
  });
  t.oid = (p) => oids.get(p) ?? null;
  return t;
}

// A tree with changes laid over a base: a string adds or replaces a file, null deletes it.
export function overlay(base, changes) {
  const paths = new Set(base.list(''));
  for (const [p, text] of changes) {
    if (text === null) paths.delete(p);
    else paths.add(p);
  }
  return fromMap(paths, (p) => (changes.has(p) ? changes.get(p) : base.read(p)));
}

// Paths under prefix that are added, deleted or different between a and b, sorted. Compares blob
// ids when both trees have them, contents otherwise.
// Prefixes are case-sensitive: guarded-path callers list everything ('') and lower-case.
export function changedPaths(a, b, prefix = '') {
  const inA = new Set(a.list(prefix));
  const inB = new Set(b.list(prefix));
  const byOid = typeof a.oid === 'function' && typeof b.oid === 'function';
  const out = [];
  for (const p of new Set([...inA, ...inB])) {
    if (inA.has(p) !== inB.has(p) || (byOid ? a.oid(p) !== b.oid(p) : a.read(p) !== b.read(p))) out.push(p);
  }
  return out.sort(byCode);
}

// Pairs "<a> <b>" of paths that differ, or sit under directories that differ, only in case
// (after Unicode NFKC normalisation).
export function caseClashes(t) {
  // Group every path and every directory prefix by its normalised lower-case name; each spelling
  // keeps its first file (in sorted order) as its representative.
  const groups = new Map();
  for (const p of t.list('')) {
    const parts = p.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const name = parts.slice(0, i).join('/');
      const key = name.normalize('NFKC').toLowerCase();
      if (!groups.has(key)) groups.set(key, new Map());
      const spellings = groups.get(key);
      if (!spellings.has(name)) spellings.set(name, p);
    }
  }
  const pairs = new Set();
  for (const spellings of groups.values()) {
    const reps = [...spellings.values()].sort(byCode);
    for (let i = 1; i < reps.length; i++) pairs.add(`${reps[i - 1]} ${reps[i]}`);
  }
  return [...pairs].sort(byCode);
}
