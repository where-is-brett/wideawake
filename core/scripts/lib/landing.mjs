// The landing's machinery: the lock, the state checks, the rules together, the check, the commit and
// the undo. The forms (land-forms.mjs) are built from these. Every rule is a pure function in gate.mjs
// over real git trees; this file reads the git state, builds the tree that would land, asks the
// rules, and, if all pass, commits it. On every refusal or error the repository is as it was and
// the lock is gone. Never pushes, never forces.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanEnv, cleanEnvCarryingNothing, clearEnvFor, envOf, useEnvFor, runEnv, UNREADABLE_USER_CONFIG, git, gitTry, refTree, placeByIdentity, narrowAgain } from './tree.mjs';
import { endTrial, killGroup as killGroupOf, linkOnTheWay, linkReason, lstatOrNull, runFile as runFileIn, runnableHead, shebangProblem } from './project-check.mjs';
import { gitIn, treeId, headSha, diffNames, modeChanges, modeIn, treeWith, untracked } from './land-git.mjs';
import { loadRecords, setBriefClosed } from './records.mjs';
import { buildStatus, statusJsonText, renderStatusMd } from './report.mjs';
import { norm, byCode } from './protected.mjs';
import { namedOnMain, messageTrailers, protectedCovered } from './words.mjs';
import { loadProject } from './project.mjs';
import { readYaml } from './yaml.mjs';
import { blockEdits } from './rule-place.mjs';
import { mainRefusal, ruleMove, ruleProtected, ruleTrail, ruleWords, ruleOneWriter, ruleOutside, ruleSound, ruleWorktrees, ruleShown } from './gate.mjs';
import { RULE_BLOCK_OF, ruleBlockSound } from './rule-block.mjs';
import { isObjectId, objectFormat } from './object-format.mjs';
import { Refusal, refuse } from './refusal.mjs';
import { readHookTree } from './hook-tree.mjs';
import { sealOf, sealDiff, sha256Of, entriesUnder } from './seal.mjs';
import { withView, filteredPaths, untrackedFilteredPaths, refuseFilteredWrites } from './attrs.mjs';
import { HANDOVER } from './move.mjs';
import { programKeys, splitKey } from './config-names.mjs';
import { NOT_ONE_MAIN, NO_MAIN, NotPlain, commitOfMain, commitOfBranch, noBranchLine } from './main-ref.mjs';

export { RULE_BLOCK_OF, linkOnTheWay, lstatOrNull, runnableHead };

export const PROJECT_FILE = 'wideawake.yaml';
export const NO_CHECK_LINE = 'No project check is set: nothing of the code was checked.';

export { Refusal, refuse };
// A rule returns null or "refused: ...".
export const ruled = (r) => {
  if (r === null || r === undefined) return;
  throw new Refusal(String(r).startsWith('refused: ') ? String(r) : `refused: ${r}`);
};

// ---- the day ----

// The day a landing stamps: the one the entry was given, else today in main's time zone.
export function landingDay(c) {
  if (c.today) return c.today;
  const zone = c.project?.time_zone ?? 'UTC';
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    refuse(unknownZone(zone));
  }
  return fmt.format(c.now ?? new Date());
}

// The day a landing's dates are judged by, and the first and last dates that count as it. A test's
// day or a named zone gives that one day; with neither, a date that is today somewhere on Earth at
// this moment (UTC-12 to UTC+14) counts.
export function landingDates(c, zone) {
  if (c.today || zone !== undefined) {
    const day = landingDay({ today: c.today, now: c.now, project: { time_zone: zone } });
    return { day, first: day, last: day };
  }
  const now = (c.now ?? new Date()).getTime();
  const at = (hours) => new Date(now + hours * 3600000).toISOString().slice(0, 10);
  return { day: at(0), first: at(-12), last: at(14) };
}

const unknownZone = (zone) => `time_zone "${zone}" in the project file is not a time zone this runtime knows; one it knows is Europe/Paris`;

// The zone a landing stamps by must be one this runtime knows, whichever form runs.
export function requireZone(project) {
  const zone = project?.time_zone;
  if (zone === undefined || zone === null) return;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: zone });
  } catch {
    refuse(unknownZone(zone));
  }
}

// As requireZone, for a zone main already holds: the line says how it is corrected.
export function requireZoneCorrected(project) {
  try {
    requireZone(project);
  } catch (e) {
    throw new Refusal(`${e.message}: land its correction with land pages first`);
  }
}

// The zone a tree's project file names, from the file's own text: readProject fills in UTC, and
// "none set" is not UTC. Undefined when it names none or does not read.
export const namedZone = (tree) => readYaml(tree.read(PROJECT_FILE)).value?.time_zone;

const knownZone = (zone) => {
  try {
    requireZone({ time_zone: zone });
    return true;
  } catch {
    return false;
  }
};

// Judges the landed zone, and gives the zone this landing's dates are read in: main's; the landed
// one when main's is unknown; none when main's stays unknown and only briefs change, so that the
// question which asks for the correction can be put.
function zoneOfLanding(c, before, after, changed) {
  const was = namedZone(before);
  const now = namedZone(after);
  const landedKnown = knownZone(now);
  if (!landedKnown && now !== was) requireZone({ time_zone: now });
  if (knownZone(was)) return was;
  if (landedKnown) return now;
  if (!changed.every((p) => p.startsWith(c.ctx.briefsDir))) requireZoneCorrected({ time_zone: now });
  return undefined;
}

// ---- the lock and the clean-up ----

// Shared by the signal handlers and the error paths. `undo` puts the repository back as it was.
export const live = { root: null, lock: null, undo: null, undoing: false, child: null, pgid: null, trial: null, copies: [], hooks: null, putBack: [] };

// Stops everything still running in the check's process group, whether or not its leader is alive.
const killGroup = () => killGroupOf(live);

// SIGTERM, then SIGKILL at once: the whole group must be gone before the undo touches the checkout.
function killChild() {
  const child = live.child;
  live.child = null;
  if (child) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {}
    }
  }
  killGroup();
}

export function cleanup() {
  killChild();
  // a signal ends the process before any finally, so a trial's folder is removed here, and so are
  // main's copies of the check
  endTrial(live);
  removeCopies(live.copies);
  if (live.undo) {
    const undo = live.undo;
    live.undo = null;
    // the undo writes the user's checkout back: each step runs under the filters as they were at the
    // start, the environment built just before it (a step may move HEAD, and with it what config applies)
    live.undoing = true;
    try {
      undo();
    } catch {}
    live.undoing = false;
    // the hooks are put back under the plain landing environment: it reads core.hooksPath as it is
    try {
      if (live.hooks && live.hooks.filters && live.root) useEnvFor(live.root, landingEnv(live.root));
    } catch {
      if (live.root) clearEnvFor(live.root);
    }
    // a landing that did not finish leaves the hooks as they were, and says what it put back
    try {
      if (live.hooks) live.putBack = restoreHooks(live.hooks);
    } catch {}
  }
  if (live.lock && fs.existsSync(live.lock)) {
    try {
      fs.rmdirSync(live.lock);
    } catch {}
  }
  live.lock = null;
}

export function acquireLock(root) {
  const common = git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  const lock = path.join(common, 'land.lock');
  try {
    fs.mkdirSync(lock);
  } catch (e) {
    if (e.code === 'EEXIST') refuse(`another landing holds the lock (${lock})`);
    throw e;
  }
  return lock;
}

// ---- the project check ----

// Runs an executable file in its own process group (project-check.mjs, shared with the check
// command); the landing's own record of it is `live`.
const runFile = (root, file) => runFileIn(root, file, live);

// ---- what a check may not change ----

// A tag of `git ls-files -v` that hides a path from git: lower case (assume-unchanged) or S.
export function requireNothingHidden(root) {
  for (const e of git(root, 'ls-files', '-v', '-z').split('\0')) {
    if (e && (e[0] === 'S' || (e[0] >= 'a' && e[0] <= 'z'))) {
      refuse(`the checkout hides ${e.slice(2)} from git (skip-worktree or assume-unchanged)`);
    }
  }
}

// After a check ran: the tracked files of the checkout are the tree the rules read. The tree is read
// into a fresh temporary index, so no stat data of the repository's own index is trusted. The reading
// runs in a fresh, empty git directory that borrows only the object store (an alternate): the
// repository's own config, .git/info/attributes and filter drivers are not read at all, and no global
// or system config applies. The view (attrs.mjs) reads the final tree's attributes (`--attr-source`)
// and the repository's eol settings, and has no filter driver. A path whose filter attribute is set cannot be compared that way, so it is left out
// here (`filtered`) and compared by a byte snapshot instead.
function requireCheckoutIsIndex(c, finalId, label, filtered) {
  requireNothingHidden(c.root);
  const changed = withView(c, finalId, (run) => {
    if (run('read-tree', finalId).status !== 0) return null;
    run('update-index', '--really-refresh');
    const d = run('diff-files', '--ignore-submodules=dirty', '--name-only', '-z');
    if (d.status !== 0) return null;
    return d.stdout.toString('utf8').split('\0').filter(Boolean);
  });
  if (changed === null || changed.some((p) => !filtered.has(p))) refuse(`${label} changed the checkout`);
}

// The SHA-256 of a file's bytes, read in chunks so a file of any size is covered. Null when the file
// vanished between the lstat and the open; any other error throws.
function hashStream(full) {
  let fd;
  try {
    fd = fs.openSync(full, 'r');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  try {
    const h = crypto.createHash('sha256');
    const buf = Buffer.alloc(1 << 20);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
    return h.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

// What a filtered path is on disk: whether a link sits on the way to it, its type and mode (as lstat
// gives them, the type in the mode bits), and the SHA-256 of its bytes, of a link's text, or "absent".
// Not times, not inodes. A path that cannot be read has a fresh random state, never equal to another.
function fileState(root, p) {
  const full = path.join(root, p);
  const unreadable = () => `unreadable:${crypto.randomBytes(16).toString('hex')}`;
  const via = linkOnTheWay(root, p) || '';
  let st;
  try {
    st = fs.lstatSync(full);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return `${via} absent`;
    return unreadable();
  }
  const mode = st.mode.toString(8);
  // a link on the way: lstat has resolved the folder link on the way, so only lstat's mode and the
  // link's name (`via`) are kept; the bytes behind the link are not hashed
  if (via !== '') return `${via} ${mode} `;
  let sum = '';
  try {
    if (st.isSymbolicLink()) sum = crypto.createHash('sha256').update(fs.readlinkSync(full)).digest('hex');
    else if (st.isFile()) {
      sum = hashStream(full);
      if (sum === null) return `${via} absent`;
    }
  } catch (e) {
    if (e.code === 'ENOENT') return `${via} absent`;
    return unreadable();
  }
  return `${via} ${mode} ${sum}`;
}
// The filtered paths at finalId (tracked, and untracked on disk), with their state now. `more` adds
// paths seen earlier, so one that vanished is still looked at.
function snapshotFiltered(c, finalId, more = []) {
  const paths = new Set([...filteredPaths(c.root, c.format, finalId), ...untrackedFilteredPaths(c, finalId), ...more]);
  return { paths, states: new Map([...paths].map((p) => [p, fileState(c.root, p)])) };
}
// After a check: the tracked files of the checkout are the tree the rules read, and the filtered
// paths are as they were before it.
function requireCheckUnchanged(c, finalId, label, before) {
  const after = snapshotFiltered(c, finalId, before.paths);
  requireCheckoutIsIndex(c, finalId, label, after.paths);
  for (const p of after.paths) {
    if ((before.states.get(p) ?? ' absent') !== after.states.get(p)) refuse(`${label} changed a filtered file`);
  }
}

// The ref prefixes the snapshot covers: the refs the landing reads, and so the refs a check may not move.
export const WATCHED_REFS = [
  'refs/heads/stream/', // stream ownership, read by `land pages`; streamOwner also reads refs/heads/piece/<p>, but only in `land pages`, which runs no check
  'refs/replace/', // objects git may substitute for the ones the landing reads
  'refs/tags/', // names a project may land or check against
];
const refLines = (root) => git(root, 'for-each-ref', '--format=%(refname) %(objectname)', ...WATCHED_REFS).split('\n').filter(Boolean);
export const refSnapshot = (root) => new Map(refLines(root).map((l) => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)]));
// Every watched ref but the landed branch is as it was at the start. The branch is read once, by
// commit id, so moving it changes nothing that lands; main is held by the pin and the head checks.
export function requireRefs(c) {
  const now = refSnapshot(c.root);
  const names = [...new Set([...c.refs.keys(), ...now.keys()])].sort();
  for (const n of names) {
    if (n === 'refs/heads/main' || n === c.branchRef) continue;
    if (c.refs.get(n) !== now.get(n)) refuse(`a ref other than main changed during the landing: ${n}`);
  }
}

// What a hook link resolves to: the mode and hash of the file behind it, or a fixed marker when it
// dangles, is not a file or cannot be read.
function linkedState(full) {
  let st;
  try {
    st = fs.statSync(full);
  } catch {
    return 'dangling';
  }
  if (!st.isFile()) return 'not-a-file';
  try {
    return `${(st.mode & 0o7777).toString(8)} ${crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')}`;
  } catch {
    return 'unreadable';
  }
}

// The hooks folder the commit would run from, as a map of path -> mode and hash (a link: its target
// text, and the state of what it resolves to), and the core.hooksPath value itself.
export function hookSnapshot(root) {
  const dir = (gitTry(root, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks') || '').trim();
  const files = new Map();
  const walk = (rel) => {
    let names = [];
    try {
      names = fs.readdirSync(path.join(dir, rel));
    } catch {}
    for (const n of names.sort()) {
      const p = rel ? `${rel}/${n}` : n;
      const full = path.join(dir, p);
      const st = lstatOrNull(full);
      if (!st) continue;
      if (st.isSymbolicLink()) {
        const target = fs.readlinkSync(full);
        files.set(p, { sig: `link ${target} ${linkedState(full)}`, link: target });
      } else if (st.isDirectory()) walk(p);
      else {
        let bytes = null;
        try {
          bytes = fs.readFileSync(full);
        } catch {}
        const mode = st.mode & 0o7777;
        const sum = bytes ? crypto.createHash('sha256').update(bytes).digest('hex') : 'unreadable';
        files.set(p, { sig: `${mode.toString(8)} ${sum}`, mode, bytes });
      }
    }
  };
  const existed = lstatOrNull(dir) !== null;
  if (dir) walk('');
  return { dir, existed, path: (gitTry(root, 'config', '--get', 'core.hooksPath') || '').trim(), files };
}
// The canonical path, or the path as given when it does not resolve.
const realOr = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};

// The hook entries (paths inside the hooks folder) that are git_hooks: paths the landing itself
// changes, from main's tree to finalId, mapped to their repository-relative paths. The rules have
// already required covering words for every such change.
function landedHooks(c, dir, names, finalId) {
  const out = new Map();
  const entries = (c.project?.git_hooks ?? []).map((e) => norm(e).replace(/\/+$/, '')).filter((e) => e !== '');
  if (!finalId || !c.mainTree || entries.length === 0 || !dir) return out;
  let rel = path.relative(realOr(c.root), realOr(dir));
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    // another spelling of a folder in the work tree (other case, NFD, /System/Volumes/Data): by identity
    const place = placeByIdentity(c.root, realOr(dir));
    if (place.where !== 'inside') return out;
    rel = place.rel.split('/').join(path.sep);
  }
  const changed = new Set(diffNames(c.root, c.mainTree, finalId).map(norm));
  for (const n of names) {
    const p = [...(rel === '' ? [] : rel.split(path.sep)), n].join('/');
    const q = norm(p);
    if (entries.some((e) => q === e || q.startsWith(`${e}/`)) && changed.has(q)) out.set(n, p);
  }
  return out;
}

// The final tree's blob at p: { mode, bytes }, or null.
function treeBlob(c, finalId, p) {
  const line = gitTry(c.root, '--literal-pathspecs', 'ls-tree', '-z', finalId, '--', p);
  const m = line && /^(\d{6}) blob (\w+)\t/.exec(line);
  return m ? { mode: m[1], bytes: gitIn(c.root, ['cat-file', 'blob', m[2]], { buffer: true }) } : null;
}
// A regular file's mode and bytes against a 100644/100755 blob: the execute bit and the bytes.
const sameFile = (mode, bytes, blob) =>
  blob !== null && (blob.mode === '100755' || blob.mode === '100644') && (blob.mode === '100755') === ((mode & 0o111) !== 0) && bytes.equals(blob.bytes);

// An entry now against the final tree's entry for path p: absent in both, or the same blob bytes and
// mode. A link in the final tree at a hook path never matches: no landing may add or change one there
// (the link rule), so it cannot come from the landing.
function sameAsTree(c, finalId, p, e) {
  const blob = treeBlob(c, finalId, p);
  if (blob === null) return e === undefined;
  if (e === undefined) return false;
  if (e.link !== undefined || !e.bytes) return false;
  return sameFile(e.mode, e.bytes, blob);
}

// The hooks as they are now against the snapshot. With the final tree given, a git_hooks: path the
// landing itself changes is compared with that tree instead.
export function requireHooks(c, finalId = null) {
  const now = hookSnapshot(c.root);
  if (now.path !== c.hooks.path) refuse('core.hooksPath changed during the landing');
  const names = [...new Set([...c.hooks.files.keys(), ...now.files.keys()])].sort();
  const landed = now.dir === c.hooks.dir ? landedHooks(c, now.dir, names, finalId) : new Map();
  for (const n of names) {
    if (landed.has(n)) {
      if (!sameAsTree(c, finalId, landed.get(n), now.files.get(n))) refuse(`a hook changed during the landing: ${n}`);
    } else if (c.hooks.files.get(n)?.sig !== now.files.get(n)?.sig) refuse(`a hook changed during the landing: ${n}`);
  }
}

// Puts the hooks folder and core.hooksPath back as the snapshot held them, touching nothing else and
// never following a link. Returns what it put back.
export function restoreHooks(c) {
  const snap = c.hooks;
  const put = [];
  if (!snap || !snap.dir) return put;
  if ((gitTry(c.root, 'config', '--get', 'core.hooksPath') || '').trim() !== snap.path) {
    if (snap.path === '') gitTry(c.root, 'config', '--local', '--unset-all', 'core.hooksPath');
    else gitTry(c.root, 'config', '--local', 'core.hooksPath', snap.path);
    put.push('core.hooksPath');
  }
  const now = hookSnapshot(c.root);
  const dir = snap.dir;
  // what the snapshot did not hold goes first, a link as a link
  const gone = (rel) => {
    for (const n of fs.readdirSync(path.join(dir, rel))) {
      const p = rel ? `${rel}/${n}` : n;
      const full = path.join(dir, p);
      const st = lstatOrNull(full);
      if (!st) continue;
      if (st.isDirectory() && !st.isSymbolicLink()) {
        gone(p);
        try {
          fs.rmdirSync(full);
        } catch {}
      } else if (!snap.files.has(p)) {
        fs.unlinkSync(full);
        put.push(p);
      }
    }
  };
  try {
    gone('');
  } catch {}
  // what changed or went missing is written back from the snapshot
  for (const [p, e] of snap.files) {
    if (now.files.get(p)?.sig === e.sig && lstatOrNull(path.join(dir, p))) continue;
    try {
      if (linkOnTheWay(dir, p)) continue;
      const full = path.join(dir, p);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      if (lstatOrNull(full)) fs.unlinkSync(full);
      if (e.link !== undefined) fs.symlinkSync(e.link, full);
      else {
        fs.writeFileSync(full, e.bytes ?? Buffer.alloc(0));
        fs.chmodSync(full, e.mode);
      }
      if (!put.includes(p)) put.push(p);
    } catch {}
  }
  if (!snap.existed) {
    try {
      fs.rmdirSync(dir);
    } catch {}
  }
  return put.sort();
}

// The check file on the merged checkout must be a regular file with an execute bit.
function requireRunnable(root, check) {
  // no folder on the way to the check may be a link
  const why = linkReason(root, check);
  if (why) refuse(`the check ${check}: ${why}, and the landing runs no check through a link`);
  const st = lstatOrNull(path.join(root, check));
  if (!st) refuse(`the check ${check} is missing on the merged checkout`);
  if (st.isSymbolicLink()) refuse(`the check ${check} is a link, and the landing runs no check through a link`);
  if (!st.isFile() || (st.mode & 0o111) === 0) refuse(`the check ${check} is not executable`);
  requireShebang(path.join(root, check), `the check ${check}`);
}

// A file with no #! line (and no native header) is not run (shebangProblem, project-check.mjs).
function requireShebang(file, label) {
  const why = shebangProblem(file, label);
  if (why !== null) refuse(why);
}

// Main's own copy of the check's folder, extracted afresh into a new folder outside the repository
// and checked as a plain, runnable file. Returns { tmp, file }.
export function extractMainCheck(c, check, dir, temps, { beforeSeal = null } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'land-main-check-'));
  temps.push(tmp);
  fs.chmodSync(tmp, 0o700);
  // the landing writes main's copy itself from main's tree, read-only from the first moment
  const baseline = writeMainCopy(c.root, c.head, check, dir, tmp);
  const file = path.join(tmp, check);
  const mst = lstatOrNull(file);
  if (!mst) refuse(`main has no ${check} to run its own check`);
  if (mst.isSymbolicLink()) refuse(`main's own check ${check} is a link`);
  if (!mst.isFile() || (mst.mode & 0o111) === 0) refuse(`main's own check ${check} is not executable`);
  requireShebang(file, `main's own check ${check}`);
  // the seal starts at the extract folder itself ('.') and takes every entry under it
  const base = tmp;
  if (beforeSeal !== null) beforeSeal(base);
  const names = entriesUnder(base);
  const seal = sealOf(base, names);
  // the seal must equal what the landing itself wrote (its own descriptors' records) and main's blobs:
  // files, links and entries main's tree does not list first, then the folders
  const sameAsWritten = (a, b) => {
    if (a === null || b === null) return a === b;
    if (a.ino !== b.ino || a.ctime !== b.ctime || a.mode !== b.mode) return false;
    return a.dir || (a.size === b.size && a.sha256 === b.sha256);
  };
  const all = [...new Set([...seal.keys(), ...baseline.keys()])].sort();
  const isDir = (n) => baseline.get(n)?.dir === true;
  for (const n of [...all.filter((x) => !isDir(x)), ...all.filter(isDir)]) {
    const want = baseline.get(n) ?? null;
    const got = seal.get(n) ?? null;
    if (want === null || got === null || !sameAsWritten(want, got)) {
      refuse(`main's own copy of the check changed while it ran: ${n}`);
    }
  }
  return { tmp, file, seal, base, names };
}

const cannotWrite = (p) => refuse(`main's own copy of the check cannot be written: ${p}`);

// The descriptor of a new file made with O_EXCL at its final read-only mode: no moment exists in which
// another process could open it for writing.
export function openCopyFile(file, executable) {
  return fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL, executable ? 0o500 : 0o400);
}

// Git's object id of `size` bytes read from `file`, in the repository's object format.
// The bytes are read through the descriptor the landing wrote them with (pread from offset 0), not by
// path. Returns the blob id and the sha256 of the same bytes.
function blobIdOf(format, fd, size) {
  const h = crypto.createHash(format);
  const s = crypto.createHash('sha256');
  h.update(`blob ${size}\0`);
  const buf = Buffer.alloc(1 << 16);
  for (let pos = 0; ; ) {
    const n = fs.readSync(fd, buf, 0, buf.length, pos);
    if (n === 0) break;
    h.update(buf.subarray(0, n));
    s.update(buf.subarray(0, n));
    pos += n;
  }
  return { id: h.digest('hex'), sha256: s.digest('hex') };
}

// A record of an entry as the landing's own descriptor saw it (the same fields a seal holds).
const recordOfStat = (st, sha256, dir = false) => ({ ino: st.ino, ctime: st.ctimeNs, mode: st.mode, size: st.size, sha256, dir });

// Streams blob `id` into a new file at its final mode (git writes straight into the open descriptor, so
// no blob is held in memory) and refuses when the bytes written do not hash to the blob's own id.
// `tamper(chunk)` is a test seam: it returns the first chunk to write over the bytes git wrote.
export function writeBlobFile(root, rel, id, file, executable, { tamper = null } = {}) {
  const format = objectFormat(root);
  let fd;
  try {
    fd = openCopyFile(file, executable);
  } catch {
    return cannotWrite(rel);
  }
  try {
    const r = spawnSync('git', ['cat-file', 'blob', id], { cwd: root, env: envOf(root), stdio: ['ignore', fd, 'pipe'] });
    if (r.status !== 0) return cannotWrite(rel);
    if (tamper !== null) {
      const size = fs.fstatSync(fd).size;
      const head = Buffer.alloc(Math.min(size, 1 << 16));
      const rd = fs.openSync(file, 'r');
      try {
        fs.readSync(rd, head, 0, head.length, 0);
      } finally {
        fs.closeSync(rd);
      }
      const bad = tamper(head);
      fs.writeSync(fd, bad, 0, bad.length, 0);
    }
    const st = fs.fstatSync(fd, { bigint: true });
    const got = blobIdOf(format, fd, Number(st.size));
    if (got.id !== id) refuse(`main's own copy of the check changed while it ran: ${rel}`);
    // the baseline: what this descriptor saw once the bytes were written and checked
    return recordOfStat(fs.fstatSync(fd, { bigint: true }), got.sha256);
  } finally {
    fs.closeSync(fd);
  }
}

// Writes main's copy of the check's folder (the check alone at the top level) from main's tree into
// `into`, an existing 0700 folder: the landing makes every entry itself, files at their final read-only
// mode, then turns every folder to 0500. `lsTree` is a test seam: the text of `ls-tree -r -t -z`.
export function writeMainCopy(root, ref, check, dir, into, { lsTree = null } = {}) {
  const listing = lsTree ?? gitIn(root, ['ls-tree', '-r', '-t', '-z', ref, '--', dir === '.' ? check : `${dir}/`]);
  // every folder the landing makes, with a descriptor opened on it when it was made
  const folders = new Map([['.', { full: into, fd: fs.openSync(into, fs.constants.O_RDONLY) }]]);
  const baseline = new Map();
  const makeFolder = (rel, mustBeNew) => {
    const full = path.join(into, ...rel.split('/'));
    if (folders.has(rel)) return mustBeNew ? cannotWrite(rel) : undefined;
    try {
      fs.mkdirSync(full, { mode: 0o700 });
      folders.set(rel, { full, fd: fs.openSync(full, fs.constants.O_RDONLY) });
    } catch {
      return cannotWrite(rel);
    }
  };
  try {
    for (const rec of listing.split('\0').filter(Boolean)) {
      const m = /^(\d+) (\w+) (\S+)\t([\s\S]*)$/.exec(rec);
      if (!m) return cannotWrite(rec);
      const [, mode, , id, p] = m;
      const parts = p.split('/');
      if (p.startsWith('/') || path.isAbsolute(p) || parts.some((s) => s === '' || s === '.' || s === '..' || s.toLowerCase() === '.git')) return cannotWrite(p);
      const full = path.join(into, ...parts);
      for (let i = 1; i < parts.length; i++) makeFolder(parts.slice(0, i).join('/'), false);
      if (mode === '040000' || mode === '160000') {
        makeFolder(p, false);
      } else if (mode === '100644' || mode === '100755') {
        baseline.set(p, writeBlobFile(root, p, id, full, mode === '100755'));
      } else if (mode === '120000') {
        // made from the blob's raw bytes, never decoded
        const target = gitIn(root, ['cat-file', 'blob', id], { buffer: true });
        let back;
        try {
          fs.symlinkSync(target, full);
          back = fs.readlinkSync(full, { encoding: 'buffer' });
        } catch {
          return cannotWrite(p);
        }
        if (!back.equals(target)) return cannotWrite(p);
        baseline.set(p, recordOfStat(fs.lstatSync(full, { bigint: true }), sha256Of(back)));
      } else {
        return cannotWrite(p);
      }
    }
    // read-only, innermost first and the top folder last; each baseline is taken after its own chmod
    for (const [rel, f] of [...folders].sort((a, b) => b[0].length - a[0].length)) {
      if (rel === '.') continue;
      fs.fchmodSync(f.fd, 0o500);
      baseline.set(rel, recordOfStat(fs.fstatSync(f.fd, { bigint: true }), null, true));
    }
    const top = folders.get('.');
    fs.fchmodSync(top.fd, 0o500);
    baseline.set('.', recordOfStat(fs.fstatSync(top.fd, { bigint: true }), null, true));
    return baseline;
  } finally {
    for (const f of folders.values()) fs.closeSync(f.fd);
  }
}

// Turns every folder of a copy writable again so it can be removed. A failure is left alone.
function unlockCopy(dir) {
  try {
    fs.chmodSync(dir, 0o700);
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) unlockCopy(path.join(dir, e.name));
  } catch {
    /* left behind */
  }
}

// Removes main's copies of the check and forgets them. A folder left behind is acceptable; the
// removal never replaces a line.
function removeCopies(copies) {
  for (const t of copies.splice(0)) {
    unlockCopy(t);
    try {
      fs.rmSync(t, { recursive: true, force: true });
    } catch {
      /* left behind */
    }
  }
}

// Whether `p` is a hand-over script that the landing tree holds exactly as the version does, runnable
// in both: the one change in the check's folder that an upgrade does not count. `files` is the
// version's, as readVersion gives them; null for every other form, which counts every change.
export function writtenByVersion(root, treeId, check, p, files) {
  const name = HANDOVER.find((n) => p === `scripts/${n}`);
  if (files === null || name === undefined || norm(p) === norm(check)) return false;
  const want = files.get(`core/scripts/handover/${name}`);
  if (want?.mode !== '100755' || modeIn(root, treeId, p)?.mode !== '100755') return false;
  return gitIn(root, ['cat-file', 'blob', `${treeId}:${p}`], { buffer: true }).equals(want.bytes);
}

// Runs main's `check:` on the merged checkout. When the landing changes the check file or anything in
// its folder, main's own copy of that folder is extracted outside the repository first and its check
// runs on the merged checkout too, so a branch cannot weaken the check it is judged by. With no
// `check:` nothing runs and the landing says so (noCheck). An upgrade alone passes the version's
// `files`, which leaves the scripts it writes out of what counts as such a change (writtenByVersion).
export async function runProjectCheck(c, finalId, branch = null, files = null) {
  narrowAgain(c.root);
  const check = c.project.check;
  if (typeof check !== 'string') {
    c.noCheck = true;
    return;
  }
  const where = branch ? `${branch} merged with main` : 'the landing tree';
  const dir = path.posix.dirname(check);
  const inFolder = (p) => (dir === '.' ? norm(p) === norm(check) : norm(p).startsWith(`${norm(dir)}/`) || norm(p) === norm(check));
  const folderChanged = diffNames(c.root, c.mainTree, finalId).some((p) => inFolder(p) && !writtenByVersion(c.root, finalId, check, p, files));
  const temps = live.copies;
  const outcome = (r, what, label) => {
    if (r.error !== undefined) refuse(`${label} could not be run: ${r.error}`);
    if (r.code !== 0) refuse(`${what} failed on ${where}`);
  };
  // the tracked files of the check's folder in the checkout (the check file alone at the top level)
  const folderPaths = () => (dir === '.' ? [check] : gitIn(c.root, ['ls-tree', '-r', '-z', '--name-only', finalId, '--', `${dir}/`]).split('\0').filter(Boolean));
  try {
    let main = null;
    if (folderChanged) {
      if (dir !== '.' && modeIn(c.root, c.head, dir) === null) refuse(`main has no ${dir}/ tree to run its own check from`);
      if (modeIn(c.root, c.head, check) === null) refuse(`main has no ${check} to run its own check`);
      // main's copy is taken once, before anything runs, so a broken one refuses first
      main = extractMainCheck(c, check, dir, temps);
    }
    const paths = folderPaths();
    const checkoutSeal = sealOf(c.root, paths);
    const requireCheckoutSealed = () => {
      const p = sealDiff(checkoutSeal, sealOf(c.root, paths));
      if (p !== null) refuse(`the check's folder changed while the check ran: ${p}`);
    };
    if (folderChanged) {
      // main's own check runs first, on the merged checkout
      const snap2 = snapshotFiltered(c, finalId);
      outcome(await runFile(c.root, main.file), "main's own check", `main's own check ${check}`);
      checkThenConfig(c, () => requireCheckUnchanged(c, finalId, `main's own check ${check}`, snap2));
      requireRefs(c);
      requireIndexIs(c, finalId);
      const p = sealDiff(main.seal, sealOf(main.base, main.names));
      if (p !== null) refuse(`main's own copy of the check changed while it ran: ${p}`);
      requireCheckoutSealed();
    }
    requireRunnable(c.root, check);
    const snap1 = snapshotFiltered(c, finalId);
    outcome(await runFile(c.root, path.join(c.root, check)), 'the check', `the check ${check}`);
    checkThenConfig(c, () => requireCheckUnchanged(c, finalId, `the check ${check}`, snap1));
    requireRefs(c);
    requireIndexIs(c, finalId);
    requireCheckoutSealed();
    requireHooks(c, finalId);
  } finally {
    removeCopies(temps);
  }
}

// The check's own comparison first (its refusals keep their words); then the configuration, which is
// also compared when that comparison could not read git at all (a broken config), and after it passes.
function checkThenConfig(c, compare) {
  try {
    compare();
  } catch (e) {
    if (!(e instanceof Refusal)) requireConfigSame(c);
    throw e;
  }
  requireConfigSame(c);
}

// ---- state checks ----

// The commit of main, or null when there is none; anything but one plain branch of that name is refused.
export function mainOrRefuse(root) {
  try {
    return commitOfMain((args) => git(root, ...args));
  } catch (e) {
    if (e.message !== NOT_ONE_MAIN) throw e;
    return refuse(NOT_ONE_MAIN);
  }
}

export function requireMain(root) {
  // the full name: the short one reads refs/main as main, and main beside a tag main as heads/main
  const cur = (gitTry(root, 'symbolic-ref', '-q', 'HEAD') || '').trim();
  if (cur !== 'refs/heads/main') refuse(`run from a checkout of main (this is ${cur.replace(/^refs\/heads\//, '') || 'a detached head'})`);
  // before any answer about the checkout: with another ref in main's name, HEAD reads the wrong commit
  const main = mainOrRefuse(root);
  if (main === null) refuse(NO_MAIN);
  if (main !== (gitTry(root, 'rev-parse', '--verify', '-q', 'HEAD^{commit}') || '').trim()) refuse(NOT_ONE_MAIN);
  for (const r of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    if (gitTry(root, 'rev-parse', '-q', '--verify', r) !== null) refuse(`a ${r.replace('_HEAD', '').toLowerCase().replace('_', '-')} is in progress on main`);
  }
}

// A shallow clone holds part of the history, so what a landing reads in it can be accepted where the
// whole history refuses. Anything but git's plain "false" counts as shallow.
export function requireWholeHistory(root) {
  const answer = (gitTry(root, 'rev-parse', '--is-shallow-repository') || '').trim();
  if (answer !== 'false') refuse('the repository is shallow, so its history is cut short; run git fetch --unshallow first');
}

// The filter drivers that main's committed attributes name (`filter=<name>` in any .gitattributes in
// HEAD's tree). Only committed files count: an uncommitted one names nothing.
export function filterDriversOfMain(root) {
  const names = new Set();
  const list = gitTry(root, 'ls-tree', '-r', '-z', '--name-only', 'HEAD');
  if (list === null) return names;
  for (const p of list.split('\0')) {
    if (p !== '.gitattributes' && !p.endsWith('/.gitattributes')) continue;
    const text = gitTry(root, 'show', `HEAD:${p}`);
    if (text === null) continue;
    // git's own separators only: any other white space, U+2028 among it, is part of a name
    for (const line of text.replace(/^\uFEFF/, '').split('\n')) {
      const words = line.split(/[ \t\r]+/).filter((w) => w !== '');
      if (words.length === 0 || words[0].startsWith('#')) continue;
      for (const word of words.slice(1)) {
        if (word.startsWith('filter=')) names.add(word.slice('filter='.length));
      }
    }
  }
  return names;
}

// The user's own values (system and global scope) for the filter drivers main names, as [key, value]
// pairs. Read under today's environment: reading config runs no program.
function userFilterValues(root, named) {
  const r = spawnSync('git', ['config', '--show-scope', '-z', '--get-regexp', '^filter\\.'], { cwd: root, encoding: 'utf8', env: runEnv(root), stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.status === 1) return [];
  if (r.status !== 0) throw new Refusal(UNREADABLE_USER_CONFIG);
  const parts = String(r.stdout).split('\0');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i] !== 'system' && parts[i] !== 'global') continue;
    const nl = parts[i + 1].indexOf('\n');
    const key = nl < 0 ? parts[i + 1] : parts[i + 1].slice(0, nl);
    const value = nl < 0 ? 'true' : parts[i + 1].slice(nl + 1);
    const k = splitKey(key);
    if (k && named.has(k.name) && ['clean', 'smudge', 'process', 'required'].includes(k.variable)) out.push([key, value]);
  }
  return out;
}

// The one place a user's filter drivers run: the status that asks whether main is clean. A checkout made
// through a driver (an LFS pointer, say) reads as changed unless the same driver cleans it, so that one
// status, and only it, carries the user's values for the drivers main's own attributes name. Nothing
// else in the landing carries them. It runs under the landing's environment with the repository's filters
// put back by value, so no config hook, driver or signing program runs there. That environment also sets
// the hooks folder to /dev/null, so no file hook runs at this one status either.
export function requireClean(root) {
  requireNothingHidden(root);
  // the user's values are read first: a failure there is the user's configuration, and says so
  const users = userFilterValues(root, filterDriversOfMain(root));
  const env = landingEnv(root, filterValues(root));
  let n = Number(env.GIT_CONFIG_COUNT);
  for (const [k, v] of users) {
    env[`GIT_CONFIG_KEY_${n}`] = k;
    env[`GIT_CONFIG_VALUE_${n}`] = v;
    n += 1;
  }
  env.GIT_CONFIG_COUNT = String(n);
  if (gitIn(root, ['status', '--ignore-submodules=dirty', '--porcelain', '-uall'], { env, what: 'status --porcelain -uall' }).trim() !== '') refuse('the working tree on main is not clean');
}
export function loadBranch(root, branch) {
  const run = (args) => git(root, ...args);
  let sha = null;
  try {
    sha = commitOfBranch(run, branch);
  } catch (e) {
    if (!(e instanceof NotPlain)) throw e;
    refuse(e.message);
  }
  if (sha === null) refuse(noBranchLine(run, branch));
  return sha;
}
export function mergeBase(root, head, sha, branch) {
  const b = (gitTry(root, 'merge-base', head, sha) || '').trim();
  if (!b) refuse(`${branch} shares no history with main`);
  return b;
}

// ---- the rules, together ----

// The version lines change only by land upgrade. Null when either side's project file does not
// read: mainRefusal and ruleSound own those.
export function versionLinesRefusal(before, after) {
  const a = loadProject(before).value;
  const b = loadProject(after).value;
  if (a === null || b === null) return null;
  if (['wideawake', 'core_hash', 'core_from'].some((k) => a[k] !== b[k])) {
    return 'refused: wideawake.yaml: the version lines (wideawake, core_hash, core_from) change only by land upgrade';
  }
  return null;
}

// No landing moves the records: the rules read every record where main's project file puts it, so a
// move would land the new place unread. The values compared are the resolved ones. Null when either
// side's project file does not read, as above.
export function recordsMoveRefusal(before, after) {
  const a = loadProject(before).value;
  const b = loadProject(after).value;
  if (a === null || b === null) return null;
  const key = ['root', 'top_page', 'specs', 'plans'].find((k) => a.records[k] !== b.records[k]);
  if (key === undefined) return null;
  const shown = (v) => (/\p{Cc}/u.test(v) ? JSON.stringify(v) : v);
  return `refused: wideawake.yaml changes records.${key} from ${shown(a.records[key])} to ${shown(b.records[key])}: no landing moves the records`;
}

// `move` is what land upgrade is about to do (ruleMove reads it), and null in every other form.
export function runRules(c, { form, stream, beforeId, afterId, baseId, branchId, versionLines = true, move = null }) {
  const before = refTree(c.root, beforeId);
  const after = refTree(c.root, afterId);
  const changed = diffNames(c.root, beforeId, afterId);
  const modeChanged = modeChanges(c.root, beforeId, afterId);
  const base = baseId ? refTree(c.root, baseId) : undefined;
  const branch = branchId ? refTree(c.root, branchId) : undefined;
  const trailers = c.trailers;
  ruled(mainRefusal(before));
  if (versionLines) ruled(versionLinesRefusal(before, after));
  ruled(ruleWorktrees({ changed, modeChanged, before, after }));
  const hooks = readHookTree(c, { beforeId, afterId, before, after });
  ruled(hooks.refusal);
  // After the hook line, which names a danger in the new place and so comes first.
  ruled(recordsMoveRefusal(before, after));
  const zone = zoneOfLanding(c, before, after, changed);
  const dates = landingDates(c, zone);
  const { derived, market } = hooks;
  const protectedSide = [...changed, ...hooks.attrChanged];
  const out = {};
  // Before the protected rule, so that a move's answer put to another use is told as that.
  ruled(ruleMove({ form, changed, before, after, trailers, move }));
  ruled(ruleProtected({ changed: protectedSide, modeChanged, trailers, before, after, ruleBlock: c.ruleBlock, derived, market, out }));
  c.namedProtected = out.named ?? new Map();
  c.extraNotes = c.registry.messageNotes.map((f) => f(c.namedProtected)).filter((x) => x !== null);
  ruled(ruleBlockSound({ before, after, changed, project: c.project }));
  ruled(ruleTrail({ before, after, trailers, ...dates }));
  ruled(ruleWords({ changed: protectedSide, modeChanged, before, after, trailers, ruleBlock: c.ruleBlock, derived, market, ...dates }));
  ruled(ruleShown({ before, after }));
  ruled(ruleOneWriter({ form, stream, base, branch, before, after }));
  ruled(ruleOutside({ form, changed, before, after, derived }));
  ruled(ruleSound({ before, after }));
  for (const check of c.registry.landingChecks) {
    ruled(check({ form, stream, changed, modeChanged, before, after, base, branch, trailers, project: c.project, ctx: c.ctx, message: c.message }));
  }
}

// ---- messages ----

// <head of the lead's message>, then Rulings: <piece> and its body, then the note, then the rest of
// the lead's message, so the lead's trailers stay the last paragraph.
export function composeMessage(lead, { rulings = null, note = null } = {}) {
  const i = lead.search(/\n\s*\n/);
  const headPart = i < 0 ? lead : lead.slice(0, i);
  const rest = i < 0 ? '' : lead.slice(i).replace(/^\s+/, '');
  const parts = [headPart];
  if (rulings) parts.push(`Rulings: ${rulings.piece}${rulings.body ? `\n${rulings.body}` : ''}`);
  if (note) parts.push(note);
  if (rest) parts.push(rest);
  return parts.join('\n\n');
}

// The list of protected paths a landing changes, each with the turns that name it, or null when
// the map is empty. One line per path in code order, the turns in the order the map holds them.
export function protectedNote(named) {
  if (named.size === 0) return null;
  for (const p of named.keys()) {
    if (/\p{Cc}/u.test(p)) refuse(`${JSON.stringify(p)} is protected and holds a line break or control character, which the landing message cannot list`);
  }
  const lines = [...named.keys()].sort(byCode).map((p) => `- ${p} (${named.get(p).join(', ')})`);
  return ["Protected paths landed, each named by the principal's turn:", ...lines].join('\n');
}

// The message with the note as its own paragraph just before the trailers paragraph, or as the last
// paragraph when the message holds no trailers. Each note an extra gives follows as its own paragraph,
// and sits where the protected note would when nothing protected changes. Unchanged when there is
// neither.
export function withProtectedNote(message, named, notes = []) {
  const note = [protectedNote(named), ...notes].filter((n) => n !== null).join('\n\n') || null;
  if (note === null) return message;
  const body = message.replace(/\s+$/, '');
  const tail = message.slice(body.length);
  const last = [...body.matchAll(/\n(?:[ \t]*\n)+/g)].at(-1);
  const result = last === undefined || messageTrailers(message).length === 0
    ? `${body}\n\n${note}${tail}`
    : `${body.slice(0, last.index)}\n\n${note}\n\n${body.slice(last.index + last[0].length)}${tail}`;
  const was = messageTrailers(message);
  const now = messageTrailers(result);
  if (was.length !== now.length || was.some((t, i) => t.key !== now[i].key || t.value !== now[i].value)) {
    refuse('the protected list would change the trailers of the landing message');
  }
  return result;
}

// The trailer keys a Rulings body may not hold.
export const bodyTrailerKeys = (c) => [c.wctx.trailer, 'Unfreeze', ...c.registry.trailerKeys];

const ATTRIBUTION = /co-authored-by|generated with/i;
export function requireNoAttribution(message) {
  if (ATTRIBUTION.test(message)) refuse('the landing message carries an attribution line (Co-Authored-By or Generated with)');
}

// Every commit the branch brings (main's own are left out) is read, the first match refused.
export function requireBranchUnattributed(c, sha, branch) {
  const out = git(c.root, 'log', '--encoding=UTF-8', '--reverse', '-z', '--format=%H%n%B', `${c.head}..${sha}`);
  for (const entry of String(out).split('\0')) {
    if (entry === '') continue;
    if (ATTRIBUTION.test(entry)) refuse(`commit ${entry.slice(0, 7)} on ${branch} carries an attribution line (Co-Authored-By or Generated with)`);
  }
}

// ---- the status files, writing, staging ----

// The status files for a tree, as edits. The records are checked first, so a broken record is a
// refusal and not a crash of the report. They are never read by a rule: the rules ran on the tree
// without them, and the two files are the only difference.
export function statusEdits(c, id) {
  const tree = refTree(c.root, id);
  ruled(ruleSound({ after: tree }));
  const rec = loadRecords(tree);
  if (rec.ctx === null) refuse('the status report cannot be built (the project file does not load)');
  let json;
  let md;
  try {
    json = statusJsonText(tree);
    md = renderStatusMd(buildStatus(tree));
  } catch (e) {
    refuse(`the status report cannot be built (${String(e.message).split('\n')[0]})`);
  }
  return new Map([[`${rec.ctx.root}/status.json`, json], [`${rec.ctx.root}/status.md`, md]]);
}

// The name a replacement of `p` is written under before it is renamed over it.
const newBeside = (p) => path.join(path.dirname(p), `.${path.basename(p)}.new`);

// Puts `bytes` at `p` as a new file of this mode, never written into the old one: whoever holds the
// old file open (the shell running scripts/land) reads on in it. The mode is set after the file is
// made, since a umask would cut one given at creation, and flushed before the rename, so a power cut
// cannot leave an empty file under the real name. A failure takes the new file away again; a file
// that `wx` found there is another's and stays.
export function replaceFile(root, p, bytes, mode) {
  const next = path.join(root, newBeside(p));
  let fd = fs.openSync(next, 'wx');
  try {
    fs.writeFileSync(fd, bytes);
    fs.fchmodSync(fd, mode);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(next, path.join(root, p));
  } catch (e) {
    // the first error is the one to report
    try {
      if (fd !== null) fs.closeSync(fd);
    } catch {}
    try {
      fs.unlinkSync(next);
    } catch {}
    throw e;
  }
}

// Refuses a file a replacement left beside `p`, tracked or not, so it is looked for on disk. One that
// main holds cannot be deleted in the same landing, since that is an edit of its own. With `onMain`
// one that main holds is refused though the checkout, on another branch, lacks it.
export function requireNoLeftover(c, p) {
  const left = newBeside(p);
  if (!c.onMain && !lstatOrNull(path.join(c.root, left))) return;
  if (refTree(c.root, c.mainTree).oid(left) !== null) refuse(`${left} is tracked on main, and the landing would write over it; take it off main in a landing of its own and run this again`);
  if (!lstatOrNull(path.join(c.root, left))) return;
  refuse(`${left} exists in the checkout, and the landing would write over it; delete it and run this again`);
}

// Writes edits (text or blob) into the working tree, remembering what was written so an undo can
// remove it. A blob edit with `replace` is renamed into place (replaceFile).
export function materialize(c, edits) {
  // A path that exists here but is not tracked on main is not the lander's to write over.
  const onMain = refTree(c.root, c.mainTree);
  // every path is checked before any is written: no link on the way, and an existing path is a plain file
  for (const [p, e] of edits) {
    const seg = linkOnTheWay(c.root, p);
    if (seg) refuse(`${p}: ${seg} is a link in the checkout, and the landing writes nothing through a link`);
    const st = lstatOrNull(path.join(c.root, p));
    if (st && !st.isFile()) refuse(`${p} is not a regular file in the checkout`);
    if (e?.replace) requireNoLeftover(c, p);
  }
  for (const p of edits.keys()) {
    if (onMain.oid(p) === null && !c.mergeAdded.has(p) && lstatOrNull(path.join(c.root, p))) refuse(`${p} exists in the checkout and is not tracked on main, so the landing would write over it`);
  }
  for (const [p, e] of edits) {
    const full = path.join(c.root, p);
    // remember the directories this makes, so an undo can take away the empty ones
    const missing = [];
    for (let d = path.dirname(p); d !== '.' && d !== '' && d !== '/' && !fs.existsSync(path.join(c.root, d)); d = path.dirname(d)) missing.push(d);
    c.madeDirs.push(...missing.reverse());
    fs.mkdirSync(path.dirname(full), { recursive: true });
    c.written.add(p);
    // only a path that did not exist before the write is the lander's to take away
    if (!lstatOrNull(full)) c.created.add(p);
    if (typeof e === 'string') {
      fs.writeFileSync(full, e);
      continue;
    }
    const bytes = gitIn(c.root, ['cat-file', 'blob', e.oid], { buffer: true });
    if (e.replace) replaceFile(c.root, p, bytes, parseInt(e.mode, 8) & 0o777);
    else fs.writeFileSync(full, bytes);
  }
}
// Stages the checkout's state of each path. A deletion already staged has nothing left to add.
export function stage(c, paths) {
  const present = paths.filter((p) => fs.existsSync(path.join(c.root, p)) || (gitTry(c.root, '--literal-pathspecs', 'ls-files', '--', p) || '').trim() !== '');
  if (present.length) gitIn(c.root, ['--literal-pathspecs', 'add', '-A', '--', ...present]);
}
export function requireIndexIs(c, finalId) {
  const got = git(c.root, 'write-tree').trim();
  if (got !== finalId) refuse('the tree to commit differs from the tree the rules read');
}
export function requireHeadIs(c, finalId, sha, message) {
  if ((gitTry(c.root, 'symbolic-ref', 'HEAD') || '').trim() !== 'refs/heads/main') throw new Error('HEAD no longer points at main');
  if (treeId(c.root, 'HEAD') !== finalId) throw new Error('the commit holds a different tree from the tree the rules read');
  const parents = git(c.root, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ').slice(1);
  const want = sha ? [c.head, sha] : [c.head];
  if (parents.length !== want.length || parents.some((x, i) => x !== want[i])) throw new Error('the commit has parents other than the commits that were read');
  if (git(c.root, 'log', '-1', '--format=%B', 'HEAD').replace(/\n$/, '') !== `${message}\n`) throw new Error('the committed message differs from the landing message');
}
// Between reading and committing nothing may move: main is the commit read at the start, and a
// merge in progress is the branch tip read once.
export function requirePinned(c, sha) {
  if ((gitTry(c.root, 'symbolic-ref', 'HEAD') || '').trim() !== 'refs/heads/main') refuse('HEAD no longer points at main');
  if (headSha(c.root) !== c.head) refuse('main moved during the landing');
  if (sha && (gitTry(c.root, 'rev-parse', '-q', '--verify', 'MERGE_HEAD') || '').trim() !== sha) refuse('MERGE_HEAD is not the branch tip that was read');
}

// After the commit: main is the new commit, and nothing but main moved, no hook changed.
export function requireAfterCommit(c) {
  requireRefs(c);
  // the commit holds the final tree (requireHeadIs ran first)
  requireHooks(c, treeId(c.root, 'HEAD'));
  requireConfigSame(c);
}

// The environment of a landing's git calls (the repository's own config is still read). On top of
// cleanEnv(root) it switches off these programs that config can name: filter drivers (empty commands,
// not required), merge drivers (`false`, so a path that needs one conflicts), config hooks (disabled; the
// hooks folder still runs), signing (commit, merge, log) and automatic gc and maintenance. It leaves on
// at least one: the `uploadpack` program of a remote, which git runs in a partial clone to fetch a missing
// object. Names come from the repository's own config, the one level left; a name
// that cannot be put into the environment refuses (programKeys), so no caller gets one without it unless
// it asks with `odd: 'leave out'` (the undo's ref-only steps).
// With `restore` (the undo: repository filter values held at the start), a filter key that the start
// held gets its start value, a key present now but not at the start stays emptied, and a key neither
// held is not set at all (an empty `process` would stop git from running the smudge).
export function landingEnv(root, restore = null, { odd } = {}) {
  const env = cleanEnv(root);
  const r = spawnSync('git', ['config', '--list', '--name-only', '-z', '--includes'], { cwd: root, env: cleanEnv(root), stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 });
  if (r.status !== 0 && r.status !== 1) throw new Refusal(`refused: ${UNREADABLE_REPO}`);
  const filters = new Set();
  const drivers = new Set();
  const hooks = new Set();
  const present = new Set();
  for (const { section, name, variable } of programKeys(r.stdout ?? Buffer.alloc(0), { odd })) {
    if (section === 'filter') {
      filters.add(name);
      present.add(`${name}\0${variable}`);
    }
    if (section === 'merge' && variable === 'driver') drivers.add(name);
    // a hook with an event and no command too: git stops at its event unless it is disabled
    if (section === 'hook' && (variable === 'command' || variable === 'event')) hooks.add(name);
  }
  const pairs = [];
  if (restore === null) {
    for (const name of filters) {
      for (const [k, v] of [['clean', ''], ['smudge', ''], ['process', ''], ['required', 'false']]) pairs.push([`filter.${name}.${k}`, v]);
    }
  } else {
    const held = new Map();
    for (const [key, value] of restore) {
      const { name, variable } = splitKey(key);
      held.set(`${name}\0${variable}`, value);
      filters.add(name);
    }
    for (const name of filters) {
      for (const [k, off] of [['clean', ''], ['smudge', ''], ['process', ''], ['required', 'false']]) {
        const id = `${name}\0${k}`;
        if (held.has(id)) pairs.push([`filter.${name}.${k}`, held.get(id)]);
        else if (present.has(id)) pairs.push([`filter.${name}.${k}`, off]);
      }
    }
  }
  for (const name of drivers) pairs.push([`merge.${name}.driver`, 'false']);
  for (const name of hooks) pairs.push([`hook.${name}.enabled`, 'false']);
  pairs.push(['commit.gpgsign', 'false'], ['merge.verifySignatures', 'false'], ['log.showSignature', 'false'], ['gc.auto', '0'], ['maintenance.auto', 'false'], ['branch.main.mergeOptions', ''], ['submodule.recurse', 'false']);
  // the undo runs no hook at all (the hooks folder, or a path a check set); restoreHooks reads the real value under the plain landing env
  if (restore !== null) pairs.push(['core.hooksPath', '/dev/null']);
  let n = Number(env.GIT_CONFIG_COUNT);
  for (const [k, v] of pairs) {
    env[`GIT_CONFIG_KEY_${n}`] = k;
    env[`GIT_CONFIG_VALUE_${n}`] = v;
    n += 1;
  }
  env.GIT_CONFIG_COUNT = String(n);
  return env;
}

// The repository-level filter values (local and worktree scope) as [key, value] pairs, read now.
// Taken at the start of a landing, so the undo can put the user's own filters back by value.
export function filterValues(root) {
  const r = spawnSync('git', ['config', '--show-scope', '-z', '--get-regexp', '^filter\\.'], { cwd: root, encoding: 'utf8', env: cleanEnv(root), stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 });
  if (r.status === 1) return [];
  if (r.status !== 0) throw new Refusal(`refused: ${UNREADABLE_REPO}`);
  const parts = String(r.stdout).split('\0');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i] !== 'local' && parts[i] !== 'worktree') continue;
    const nl = parts[i + 1].indexOf('\n');
    const key = nl < 0 ? parts[i + 1] : parts[i + 1].slice(0, nl);
    const value = nl < 0 ? 'true' : parts[i + 1].slice(nl + 1);
    const k = splitKey(key);
    if (k && ['clean', 'smudge', 'process', 'required'].includes(k.variable)) out.push([key, value]);
  }
  return out;
}

// The environment the undo runs under: the landing's, with every filter now in the config emptied (one
// a check added stays off), then the values the repository held at the start put back.
export function undoEnv(c) {
  return landingEnv(c.root, c.filters ?? []);
}

const UNREADABLE_REPO = "git cannot read the repository's configuration";

// git's effective configuration as an ordered list of [scope, key, value], read under the landing's
// environment, without the command scope (the core's own -c values) and without branch.* keys (other
// owners open worktrees and tracking branches while a check runs).
export function configList(root) {
  const r = spawnSync('git', ['config', '--list', '-z', '--includes', '--show-scope'], { cwd: root, encoding: 'utf8', env: envOf(root), stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Refusal(`refused: ${UNREADABLE_REPO}`);
  const parts = String(r.stdout).split('\0');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const scope = parts[i];
    const nl = parts[i + 1].indexOf('\n');
    const key = nl < 0 ? parts[i + 1] : parts[i + 1].slice(0, nl);
    const value = nl < 0 ? '' : parts[i + 1].slice(nl + 1);
    if (scope === 'command' || key.toLowerCase().startsWith('branch.')) continue;
    out.push([scope, key, value]);
  }
  return out;
}

// The configuration is as it was at the start of the landing (c.config). Refuses naming the first key
// that differs, never a value.
// The key as the refusal prints it: one line (white space and control characters become one space), and
// a middle part (a subsection, which can hold a secret) printed as *, except that of a filter, merge or
// diff key (compared without case) when it is plain: 1 to 64 of letters, digits, dot, underscore, hyphen.
function printableKey(key) {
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

// The key named is one that really changed: the first, in code order, held by only one list, or held with
// another value or scope. With none (the same entries in another order), the first place the lists differ.
export function requireConfigSame(c) {
  const line = (key) => refuse(`git's configuration changed during the landing: ${key}`);
  if (!Array.isArray(c.config)) line('(unknown)');
  const was = c.config;
  const now = configList(c.root);
  const id = (e) => `${e[0]}\0${e[1]}\0${e[2]}`;
  const count = (list) => {
    const m = new Map();
    for (const e of list) m.set(id(e), (m.get(id(e)) ?? 0) + 1);
    return m;
  };
  const a = count(was);
  const b = count(now);
  const keys = [];
  for (const [e, n] of a) if (b.get(e) !== n) keys.push(e.split('\0')[1]);
  for (const [e, n] of b) if (a.get(e) !== n) keys.push(e.split('\0')[1]);
  if (keys.length > 0) line(printableKey(keys.sort((p, q) => (p < q ? -1 : p > q ? 1 : 0))[0]));
  for (let i = 0; i < was.length; i++) {
    if (id(was[i]) !== id(now[i])) line(printableKey(was[i][1]));
  }
}

// Every form's commit runs the hooks: they are checked first, against the tree the index holds (the
// final tree: requireIndexIs ran first in every form).
export function commit(c, message, paths) {
  requireHooks(c, git(c.root, 'write-tree').trim());
  requireConfigSame(c);
  const args = ['--literal-pathspecs', 'commit', '-q', '--cleanup=verbatim', '-m', message];
  if (paths) args.push('--', ...paths);
  gitIn(c.root, args, { what: 'commit' });
}

// ---- the undo ----

// Each step of an undo runs whatever the others did.
// While the clean-up runs the undo, the undo environment is built before every step; when it cannot be
// built, the step is skipped (nothing writes the checkout under the start environment) and one line says
// so. A step marked `safe` writes no checkout and runs regardless, under refOnlyEnv: these are the ones
// that only set a ref (HEAD back on main, main back at its start), so main goes back even when that
// environment cannot be built. It stays where it is when the index was blocked, or when git itself will
// set no ref: a config it cannot read, or a hook with an event, no command and a name that is not UTF-8.
export const UNDO_FAILED = "refused: the landing could not be undone safely; main's checkout may differ from main";
function refreshUndoEnv() {
  if (!(live.hooks && live.hooks.filters && live.root)) return true;
  try {
    useEnvFor(live.root, undoEnv(live.hooks));
    return true;
  } catch {
    return false;
  }
}
// For a ref-only step when the undo environment cannot be built: everything that can be named is off, the
// hooks folder too, and no start value is put back. A hook whose name is not UTF-8 can still run at such a
// step. When git cannot read the configuration, the narrowest environment, which switches off no config hook.
function refOnlyEnv(root) {
  try {
    return landingEnv(root, [], { odd: 'leave out' });
  } catch {
    const env = cleanEnvCarryingNothing();
    const n = Number(env.GIT_CONFIG_COUNT);
    env[`GIT_CONFIG_KEY_${n}`] = 'core.hooksPath';
    env[`GIT_CONFIG_VALUE_${n}`] = '/dev/null';
    env.GIT_CONFIG_COUNT = String(n + 1);
    return env;
  }
}
export const safe = (fn) => {
  fn.safe = true;
  return fn;
};
export const steps = (...fns) => () => {
  let skipped = false;
  for (const f of fns) {
    if (live.undoing) {
      const built = refreshUndoEnv();
      if (!built && !f.safe) {
        skipped = true;
        continue;
      }
      // a ref-only step runs even so
      if (!built && live.root) useEnvFor(live.root, refOnlyEnv(live.root));
    }
    try {
      f();
    } catch {}
  }
  if (skipped) console.error(`land: ${UNDO_FAILED}`);
};
export const backOnMain = (root) => gitTry(root, 'symbolic-ref', 'HEAD', 'refs/heads/main');
// main back at the commit the landing started from; the index and the checkout are not touched
export const mainBack = (c) => headSha(c.root) !== c.head && gitTry(c.root, 'update-ref', 'refs/heads/main', c.head);
const underClaude = (p) => norm(p).replace(/^(\.\/)+/, '').startsWith('.claude/');

// What undoes a landing of a clean checkout: the merge, anything written, the commit if one was made.
export function armCleanUndo(c) {
  live.undo = steps(
    safe(() => backOnMain(c.root)),
    () => unstageForeign(c),
    () => !c.undoBlocked && gitTry(c.root, '-c', 'rerere.enabled=false', 'merge', '--abort'),
    () => !c.undoBlocked && gitTry(c.root, 'reset', '-q', '--hard', c.head),
    safe(() => !c.undoBlocked && mainBack(c)),
    () => removeWritten(c),
    () => reportLeft(c),
  );
}

// Before the reset: a path a check or a hook added to the index since the landing began, that is
// neither the merge's nor the lander's, comes out of the index and stays a file, so it is named.
function unstageForeign(c) {
  const added = git(c.root, 'diff', '--cached', '--no-renames', '--name-only', '--diff-filter=A', '-z', c.head).split('\0').filter(Boolean);
  const foreign = added.filter((p) => !c.mergeAdded?.has(p) && !c.written.has(p));
  if (foreign.length && gitTry(c.root, '--literal-pathspecs', 'rm', '-q', '--cached', '-f', '--', ...foreign) === null) {
    // never reset over what could not be taken out of the index
    c.undoBlocked = true;
    console.error(`land: error: could not unstage ${foreign.join(', ')}; the index and the checkout are left as they are`);
  }
}

// Removes the files the lander itself wrote that are still untracked (a new path of the landing),
// one by one and never recursively, then the empty directories it made for them. Nothing under
// .claude/. A directory that holds anything else stays: rmdir refuses it.
export function removeWritten(c) {
  for (const p of c.created) {
    if (underClaude(p) || linkOnTheWay(c.root, p)) continue;
    const full = path.join(c.root, p);
    try {
      if (fs.lstatSync(full).isFile() && gitTry(c.root, '--literal-pathspecs', 'ls-files', '--error-unmatch', '--', p) === null) fs.unlinkSync(full);
    } catch {}
  }
  for (const d of [...(c.madeDirs ?? [])].reverse()) {
    if (underClaude(d) || linkOnTheWay(c.root, d)) continue;
    try {
      fs.rmdirSync(path.join(c.root, d));
    } catch {}
  }
}
// After an undo: the paths that are new untracked files since the landing began, one line each.
export function reportLeft(c) {
  if (!c.untracked) return;
  for (const p of [...untracked(c.root)].sort()) {
    if (!c.untracked.has(p)) console.error(`land: left untracked: ${p}`);
  }
}

// ---- merge forms (prd, piece) ----

export function startMerge(c, sha, branch) {
  requireBranchUnattributed(c, sha, branch);
  c.branchRef = `refs/heads/${branch}`;
  // A merge treats an ignored file as expendable, and the undo would then delete it. So before the
  // checkout is touched, what the merge adds is read from the merge itself (renames and directory
  // renames included): none may sit under .claude/, exist in the checkout, or need a folder where
  // the checkout holds a file or a symlink.
  // The repository's config can choose another strategy, or a driver for every path: a landing takes neither.
  const mt = spawnSync('git', ['-c', 'merge.default=text', 'merge-tree', '--write-tree', '--no-messages', c.head, sha], { cwd: c.root, encoding: 'utf8', env: envOf(c.root), maxBuffer: 1 << 28 });
  const treeLine = String(mt.stdout ?? '').split('\n')[0].trim();
  if (!isObjectId(treeLine, c.format)) refuse(`merging ${branch} into main cannot be read before it is made (${String(mt.stderr ?? '').trim().split('\n')[0] || 'no tree'})`);
  const mainT = refTree(c.root, c.mainTree);
  const adds = git(c.root, 'diff', '--no-renames', '--name-only', '--diff-filter=A', '-z', c.head, treeLine).split('\0').filter(Boolean);
  // The tree the landing will commit, as far as the early check can tell: the merge, and for a piece
  // the closed brief that landPiece stamps after it. A turn on main that names a .claude/ path lets
  // it through only when its trailer also covers this landing (answered by the principal, brief closed here).
  let willLand = null;
  let covering = [];
  if (adds.some(underClaude)) {
    willLand = refTree(c.root, treeLine);
    if (c.form === 'piece') {
      const file = `${c.ctx.briefsDir}${c.name}.md`;
      const text = willLand.read(file);
      try {
        if (text !== null) willLand = refTree(c.root, treeWith(c.root, treeLine, new Map([[file, setBriefClosed(text, landingDay(c))]])));
      } catch {
        // the brief cannot be stamped: willLand stays the plain merge tree, which covers nothing (fails closed)
      }
    }
    covering = protectedCovered(mainT, willLand, c.trailers);
  }
  // What the merge deletes is main's own tracked paths: the disk may hold them where the merge adds
  // (a case-only rename on a case-insensitive disk) or needs a folder (a file or link becomes one).
  // A hit counts only when the entry on disk is that deleted file itself (same device and inode),
  // not another file whose name merely folds to the same.
  const gone = new Map();
  for (const q of git(c.root, 'diff', '--no-renames', '--name-only', '--diff-filter=D', '-z', c.head, treeLine).split('\0').filter(Boolean)) {
    if (!gone.has(norm(q))) gone.set(norm(q), []);
    gone.get(norm(q)).push(q);
  }
  const isDeleted = (p) => {
    const here = lstatOrNull(path.join(c.root, p));
    if (!here) return false;
    return (gone.get(norm(p)) ?? []).some((q) => {
      const st = lstatOrNull(path.join(c.root, q));
      return st && st.dev === here.dev && st.ino === here.ino;
    });
  };
  for (const p of adds) {
    // only a trailer that covers this landing may name the path (protectedCovered returns the raw values)
    if (underClaude(p) && !namedOnMain(mainT, covering.map((value) => ({ key: c.wctx.trailer, value })), p)) refuse(`merging ${branch} into main would add ${p}, which is under .claude/`);
    if (lstatOrNull(path.join(c.root, p)) && !isDeleted(p)) refuse(`merging ${branch} into main would overwrite ${p}, which already exists in the checkout`);
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) {
      const dirPath = parts.slice(0, i).join('/');
      const st = lstatOrNull(path.join(c.root, dirPath));
      if (st && !st.isDirectory() && !isDeleted(dirPath)) refuse(`merging ${branch} into main would need a folder at ${dirPath}, which is a file or a link in the checkout`);
    }
    c.mergeAdded.add(p);
  }
  // merge-tree names a file/folder conflict's file differently from the real merge, so any conflict
  // is refused here, before the checkout is touched.
  if (mt.status === 1) refuse(`merging ${branch} into main has conflicts`);
  armCleanUndo(c);
  gitTry(c.root, '-c', 'rerere.enabled=false', '-c', 'merge.default=text', 'merge', '-s', 'ort', '--no-ff', '--no-commit', sha);
  // The merge has written the branch's files and links: PATH is narrowed again, and every later git call of
  // the landing (and the undo's fallback) uses the PATH narrowed now, not the one judged before the merge.
  narrowAgain(c.root);
  useEnvFor(c.root, { ...envOf(c.root), PATH: process.env.PATH });
  if (gitTry(c.root, 'rev-parse', '-q', '--verify', 'MERGE_HEAD') === null) refuse(`merging ${branch} into main made no merge (nothing to land)`);
  if ((gitTry(c.root, 'ls-files', '-u') || '').trim() !== '') refuse(`merging ${branch} into main has conflicts`);
  return git(c.root, 'write-tree').trim();
}

export async function finishMerge(c, { mergedId, edits: given, rules, branch, message: composed, sha }) {
  let message = composed;
  let edits = given;
  let stage1 = edits.size ? treeWith(c.root, mergedId, edits) : mergedId;
  // A change of the project file re-places the rule page's block in the same commit.
  const placed = blockEdits(c, stage1);
  ruled(placed.refusal);
  if (placed.edits.size) {
    edits = new Map([...edits, ...placed.edits]);
    stage1 = treeWith(c.root, mergedId, edits);
  }
  runRules(c, { ...rules, beforeId: c.mainTree, afterId: stage1 });
  // The rows again, from main to the merged tree before the stamps above: the merge base can hold a
  // row that main does not.
  ruled(ruleOneWriter({ form: 'pages', before: refTree(c.root, c.mainTree), after: refTree(c.root, mergedId) }));
  message = withProtectedNote(message, c.namedProtected, c.extraNotes);
  requireNoAttribution(message);
  const all = new Map([...edits, ...statusEdits(c, stage1)]);
  const finalId = treeWith(c.root, mergedId, all);
  refuseFilteredWrites(c, finalId, all.keys());
  materialize(c, all);
  stage(c, [...all.keys()]);
  requireIndexIs(c, finalId);
  await runProjectCheck(c, finalId, branch);
  requirePinned(c, sha);
  commit(c, message, null);
  requireHeadIs(c, finalId, sha, message);
  requireAfterCommit(c);
  live.undo = null;
}

// The message of a landing with the project's no-check note when it has no check.
export const noteFor = (c) => (typeof c.project.check === 'string' ? null : NO_CHECK_LINE);
