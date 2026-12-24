// land upgrade <version> --from <wideawake repo>: moves main to another installed Wideawake
// version, or, when main already pins it, settles. The installed folder is copied to a private folder
// and hashed there, and only a copy that matches its change log entry runs its own block.mjs to make
// the rule page's new block. The landing writes what the version hands over itself (wideawake.yaml's
// two version lines, the rule page's block and the three scripts), and the status files the version
// writes in a trial of the result, made before main moves. A settle takes its files from the running
// copy (in the system form, the installed folder) and needs main's hash, the entry's and that copy's
// to be one. The lead's own edits may be only a brief or the notes page (the principal's answer, and
// the notes a version answers). It needs the principal's dated words, and it never crosses a major
// version.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { refTree, git, gitTry } from './tree.mjs';
import { refuseFilteredWrites } from './attrs.mjs';
import { treeWith, treeWithWorktree, porcelain } from './land-git.mjs';
import { HANDOVER, moveEdits, piecesInFlight, setVersionLines } from './move.mjs';
import { runTrial } from './trial.mjs';
import { OWN_ROOT } from './own.mjs';
import { readWordsTrailer } from './words.mjs';
import { VERSION_RE, NODE_RECORD, compareVersions, versionDir, readVersion } from './version.mjs';
import { entryOn } from './changelog.mjs';
import { systemVersion } from './install-record.mjs';
import { fetchLine, refetchLine } from './fetch-hint.mjs';
import { RULE_PAGE } from './rule-block.mjs';
import { NOT_UTF8, isUtf8, blobBytes } from './rule-place.mjs';
import {
  PROJECT_FILE, Refusal, refuse, ruled, live, lstatOrNull, linkOnTheWay, requireNoAttribution, requireIndexIs, requireHeadIs, requirePinned, requireAfterCommit,
  requireRefs, requireHooks, requireConfigSame, requireNoLeftover,
  runRules, statusEdits, runProjectCheck, materialize, replaceFile, stage, commit, composeMessage, withProtectedNote, noteFor, steps, safe, backOnMain, mainBack, removeWritten, reportLeft,
} from './landing.mjs';
const parts = (v) => v.split('.').map(Number);

export const crossesMajor = (a, b) => parts(a)[0] !== parts(b)[0];

export { compareVersions, setVersionLines };

export function parseUpgrade(rest) {
  const version = rest[0];
  if (typeof version !== 'string' || !VERSION_RE.test(version)) return null;
  const tail = rest.slice(1);
  const i = tail.indexOf('--from');
  if (i < 0 || i + 1 >= tail.length || tail.indexOf('--from', i + 1) >= 0) return null;
  const from = tail[i + 1];
  if (typeof from !== 'string' || from === '' || from.startsWith('-')) return null;
  // the version is not a name (names have no dots), so it travels in the options
  return { name: null, opts: { from, version }, args: [...tail.slice(0, i), ...tail.slice(i + 2)] };
}

const isLink = (p) => lstatOrNull(p)?.isSymbolicLink() === true;

// The lead's working-tree edits: only briefs and the notes page; the files the landing writes are
// refused by name, and so is a file a replacement left beside one of the scripts.
function requireEditsAllowed(c, entries) {
  const notes = `${c.ctx.root}/wideawake-notes.md`;
  const own = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
  const paths = [...new Set(entries.flatMap((e) => e.paths))];
  for (const name of HANDOVER) requireNoLeftover(c, `scripts/${name}`);
  const written = [PROJECT_FILE, RULE_PAGE, ...HANDOVER.map((name) => `scripts/${name}`)];
  for (const p of paths) {
    if (written.includes(p)) refuse(`land upgrade writes ${p} itself`);
  }
  for (const p of paths) {
    const brief = p.startsWith(c.ctx.briefsDir) && own.test(p.slice(c.ctx.briefsDir.length));
    if (!brief && p !== notes) refuse(`${p} is not a page land upgrade may change`);
    if (linkOnTheWay(c.root, p)) refuse(`${p} is under a link in the checkout`);
    const st = lstatOrNull(path.join(c.root, p));
    if (st !== null && (!st.isFile() || (st.mode & 0o111) !== 0)) refuse(`${p} is not a plain file`);
  }
  return paths;
}

// The copy's own block.mjs, run with the hand-over's environment.
function blockFrom(copy, home, page, projectText, node) {
  if (typeof node !== 'string' || !path.isAbsolute(node)) throw new TypeError('blockFrom needs the Node to run');
  const r = spawnSync(node, ['--disable-sigusr1', path.join(copy, 'core', 'scripts', 'block.mjs')], {
    input: JSON.stringify({ page, project: projectText }),
    env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: os.tmpdir() },
    cwd: copy,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 1 << 26,
  });
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    // no readable answer
  }
  const shaped = out !== null && typeof out === 'object' && !Array.isArray(out) && Array.isArray(out.problems) && out.problems.every((p) => typeof p === 'string');
  const first = shaped && out.problems.length > 0 ? out.problems[0] : null;
  let problem = null;
  if (r.error) problem = String(r.error.message);
  else if (r.signal) problem = `killed by ${r.signal}`;
  else if (!shaped) problem = `its answer is not {"value", "problems"} (exit ${r.status})`;
  else if (r.status === 0) {
    if (typeof out.value !== 'string') problem = 'its answer has no value';
    else if (out.problems.length > 0) problem = first;
  } else if (r.status === 1) {
    problem = first ?? 'it exited 1 with no problem named';
    if (out.value !== null) problem = 'it exited 1 with a value';
  } else problem = `exit ${r.status}`;
  if (problem !== null) return { value: null, problem: `the installed Wideawake's block.mjs made no rule page block: ${problem}` };
  return { value: out.value, problem: null };
}

// The one place the private copy exists, and wholly synchronous: nothing yields between the copy
// being made and removed, so no signal handler can run while it exists. It copies the installed
// folder, hashes the copy against `want`, and runs the copy's own block.mjs when a page is given.
// Returns the block result (null when no block is wanted) and the files hashed, with their bytes;
// refuses on a copy that does not hash.
export function copyAndBlock({ dir, v, from, want, home, page, yaml }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wideawake-upgrade-'));
  try {
    const copy = path.join(tmp, 'copy');
    try {
      fs.cpSync(dir, copy, { recursive: true, verbatimSymlinks: true });
    } catch (e) {
      refuse(`the installed Wideawake ${v} cannot be copied: ${String(e.message).split('\n')[0]}`);
    }
    if (!lstatOrNull(copy)?.isDirectory()) refuse(`the installed Wideawake ${v} is not a plain folder`);
    const got = readVersion(copy);
    if (got.hash === null) refuse(`the installed Wideawake ${v} does not hash: ${got.problems[0]}; ${refetchLine(v)}`);
    if (got.hash !== want) refuse(`the installed Wideawake ${v} hashes to ${got.hash}, and its change log entry on ${from}'s main says ${want}`);
    const block = page !== null && yaml !== null ? blockFrom(copy, home, page, yaml, process.execPath) : null;
    return { block, files: got.files };
  } finally {
    // a folder copied read-only would keep its files from being removed; folder modes are not hashed
    makeWritable(tmp);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// Gives every folder under `dir` (and `dir`) owner read, write and search, never following a link.
function makeWritable(dir) {
  try {
    fs.chmodSync(dir, 0o700);
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.isDirectory() && !d.isSymbolicLink()) makeWritable(path.join(dir, d.name));
    }
  } catch {
    // the removal that follows says what is left
  }
}

// The Node recorded on this machine for a user's own version, or null: the hand-over refuses without one.
function userNode(home) {
  try {
    return fs.readFileSync(path.join(home, NODE_RECORD), 'utf8').replace(/\n+$/, '');
  } catch {
    return null;
  }
}

// The one thing the trial's own folder hides: a Node that lies in the project, as written or behind
// its links.
function requireNodeOutside(root, node) {
  let real = node;
  try {
    real = fs.realpathSync(node);
  } catch {
    // it is judged as written
  }
  const tops = [root, fs.realpathSync(root)];
  if ([node, real].some((p) => tops.some((top) => p === top || p.startsWith(`${top}/`)))) refuse(`the recorded Node is inside the project folder: ${node}`);
}

// A check that ran and failed may have failed only because the two versions write other status files.
async function checkTheResult(c, finalId, files) {
  try {
    await runProjectCheck(c, finalId, null, files);
  } catch (e) {
    if (!(e instanceof Refusal) || !e.message.endsWith(' failed on the landing tree')) throw e;
    throw new Refusal(`${e.message}; if the check runs scripts/status --check, take that line out first`);
  }
}

// What the undo puts back at `p`: its bytes and mode, null where there was nothing, undefined where
// it cannot be read and is left alone.
function savedAt(root, p) {
  if (linkOnTheWay(root, p)) return undefined;
  const s = lstatOrNull(path.join(root, p));
  if (s === null) return null;
  if (!s.isFile()) return undefined;
  try {
    return { bytes: fs.readFileSync(path.join(root, p)), mode: s.mode & 0o777 };
  } catch {
    return undefined;
  }
}

// A script the undo cannot put back stays as the landing wrote it, so it is named.
function putBack(root, p, was) {
  try {
    replaceFile(root, p, was.bytes, was.mode);
  } catch (e) {
    console.error(`land: could not put back ${p}: ${String(e.message).split('\n')[0]}; restore it with: git restore ${p}`);
  }
}

// The lead's edits as the checkout holds them now.
function leadPaths(c) {
  const entries = porcelain(c.root);
  for (const e of entries) {
    if (e.xy.includes('U') || e.xy === 'AA' || e.xy === 'DD') refuse(`${e.paths[0]} is unmerged`);
  }
  return requireEditsAllowed(c, entries);
}

// The steps of land upgrade that plan-upgrade makes too, so that it refuses what the landing would and
// reads what the landing reads. Each refuses as land upgrade does.

export function requireSameMajor(cur, v) {
  if (!crossesMajor(cur, v)) return;
  if (compareVersions(v, cur) < 0) refuse(`going back from ${cur} to ${v} crosses a major version, which is refused`);
  refuse(`moving from ${cur} to ${v} crosses a major version, and Wideawake ${cur} runs no migration`);
}

// The installed folder of version `v`: in the system form its install record as `installed`, else the
// folder under `home` as `dir`; the other is null.
export function findVersion({ v, id, isSystem, system, home }) {
  if (isSystem) {
    // in place
    const installed = systemVersion(v, { system });
    if (installed.problems.length > 0) refuse(`the installed Wideawake ${v} in the system form: ${installed.problems[0]}`);
    if (!installed.record.projects.has(id)) refuse(`the install record for ${v} does not name ${id}; the principal installs it for this project`);
    return { installed, dir: null };
  }
  if (typeof home !== 'string' || !path.isAbsolute(home)) refuse('HOME is not an absolute path');
  const dir = versionDir(home, v);
  for (const p of [path.join(home, '.wideawake'), path.join(home, '.wideawake', 'versions'), dir]) {
    if (isLink(p)) refuse(`${p} is a link`);
  }
  const st = lstatOrNull(dir);
  if (st === null || !st.isDirectory()) refuse(`Wideawake ${v} is not installed on this machine; ${fetchLine(v)}`);
  return { installed: null, dir };
}

// The change log entry of `v` on `from`'s main; in the system form `installed`, findVersion's, must
// hash to it. The Node that runs the version may not lie in the project.
export function loggedEntry({ root, v, from, home, installed }) {
  const isSystem = installed !== null;
  const logged = entryOn(from, v);
  if (logged.entry === null) refuse(logged.problems[0]);
  const entry = logged.entry;
  if (isSystem) {
    if (installed.hash !== entry.hash) refuse(`the installed Wideawake ${v} in the system form hashes to ${installed.hash}, and its change log entry on ${from}'s main says ${entry.hash}`);
    if (typeof home !== 'string' || !path.isAbsolute(home)) refuse('HOME is not an absolute path');
  }
  const node = isSystem ? installed.record.node : userNode(home);
  if (node !== null) requireNodeOutside(root, node);
  return entry;
}

// What the version's block.mjs is given, from main's tree: the rule page, and the project file with
// the version lines moved to `v` (null where they cannot be set, which moveEdits refuses).
export function blockInput({ root, mainTree, v, hash }) {
  const mainT = refTree(root, mainTree);
  const set = setVersionLines(mainT.read(PROJECT_FILE), v, hash);
  const page = mainT.read(RULE_PAGE);
  if (page !== null && !isUtf8(blobBytes(root, mainT.oid(RULE_PAGE)))) refuse(NOT_UTF8);
  return { mainT, page, yaml: set.value };
}

// copyAndBlock for the system form, whose installed folder is read where it lies.
export function installedAndBlock({ installed, v, from, want, home, page, yaml }) {
  const block = page !== null && yaml !== null ? blockFrom(installed.dir, home, page, yaml, installed.record.node) : null;
  // the bytes that are hashed are the bytes that land
  const read = readVersion(installed.dir);
  if (read.hash === null) refuse(`the installed Wideawake ${v} in the system form does not hash: ${read.problems[0]}`);
  if (read.hash !== want) refuse(`the installed Wideawake ${v} in the system form hashes to ${read.hash}, and its change log entry on ${from}'s main says ${want}`);
  return { block, files: read.files };
}

// A settle's three hashes: main's pin, the entry's and the running copy's, which in the system form is
// the installed folder, judged in installedAndBlock. Returns the files the settle takes: the running
// copy's, or `files`, the installed folder's.
export function settleFiles({ pinned, entry, v, from, isSystem, files }) {
  if (pinned !== entry.hash) refuse(`wideawake.yaml on main pins ${v} as ${pinned}, and its change log entry on ${from}'s main says ${entry.hash}`);
  if (isSystem) return files;
  const own = readVersion(OWN_ROOT);
  if (own.hash === null) refuse(`the running Wideawake does not hash: ${own.problems[0]}`);
  if (own.hash !== entry.hash) refuse(`the running Wideawake hashes to ${own.hash}, and the change log entry of ${v} on ${from}'s main says ${entry.hash}`);
  return own.files;
}

// The mid-piece gate: another minor waits for the pieces in flight, unless its entry says otherwise.
export function requireNoPieceInFlight({ cur, v, entry, mainT }) {
  const sameMinor = parts(cur)[0] === parts(v)[0] && parts(cur)[1] === parts(v)[1];
  if (sameMinor || entry.safeMidPiece) return;
  const inFlight = piecesInFlight(mainT);
  if (inFlight.length > 0) refuse(`a move to ${v} waits while pieces are between plan confirmed and landed: ${inFlight.join(', ')}`);
}

export async function landUpgrade(c) {
  const root = c.root;
  const v = c.opts.version;
  const cur = c.project.wideawake;
  // 1-3. where main is, and where it may go; the version main pins already is a settle
  const isSystem = c.project.core_from === 'system';
  const settle = v === cur;
  requireSameMajor(cur, v);
  // 4. the principal's dated words
  const key = c.project.principal.words_trailer;
  if (!c.trailers.some((t) => t.key === key && readWordsTrailer(t.value) !== null)) {
    refuse(`land upgrade needs the principal's dated words: a ${key} trailer in the landing message`);
  }
  const home = process.env.HOME;
  const id = c.project.project;
  // 5. the installed folder
  const { installed, dir } = findVersion({ v, id, isSystem, system: c.system, home });
  // 6. the change log entry, and the installed folder's hash against it
  const from = path.resolve(process.cwd(), c.opts.from);
  const entry = loggedEntry({ root, v, from, home, installed });
  const { mainT, page, yaml } = blockInput({ root, mainTree: c.mainTree, v, hash: entry.hash });
  const given = { v, from, want: entry.hash, home, page, yaml };
  const copied = isSystem ? installedAndBlock({ installed, ...given }) : copyAndBlock({ dir, ...given });
  const { block } = copied;
  const files = settle ? settleFiles({ pinned: c.project.core_hash, entry, v, from, isSystem, files: copied.files }) : copied.files;
  // 7. what the version hands over, against main
  const move = moveEdits({ root, mainTree: c.mainTree, version: v, hash: entry.hash, files, block: () => block });
  if (move.problem !== null) refuse(move.problem);
  if (settle && move.edits.size === 0) refuse(`the project is on ${v} and holds everything it hands over`);
  // 8. the mid-piece gate
  requireNoPieceInFlight({ cur, v, entry, mainT });
  // 9. the lead's working-tree edits, and the tree
  const paths = leadPaths(c);
  refuseFilteredWrites(c, c.mainTree, paths);
  const tree1 = paths.length > 0 ? treeWithWorktree(root, c.mainTree, paths) : c.mainTree;
  const afterId = treeWith(root, tree1, move.edits);
  // 10. the rules
  runRules(c, {
    form: 'upgrade', beforeId: c.mainTree, afterId, baseId: c.mainTree, branchId: afterId, versionLines: false,
    move: { move: settle ? 'settle' : 'version', cur, to: v, hash: entry.hash, protectedPaths: move.protectedPaths },
  });
  const upgradeLine = settle
    ? `Upgrade: settled on ${v} (${entry.hash}), from the change log on ${from}'s main${isSystem ? `, installed for ${id}` : ''}.`
    : `Upgrade: ${cur} (${c.project.core_hash}) to ${v} (${entry.hash}), from the change log on ${from}'s main${isSystem ? `, installed for ${id}` : ''}.`;
  const note = [upgradeLine, noteFor(c)].filter((l) => l !== null).join('\n');
  const message = withProtectedNote(composeMessage(c.message, { note }), c.namedProtected, c.extraNotes);
  requireNoAttribution(message);
  // 11. the trial: the new version itself writes the status files, before main moves
  const statusPaths = [...statusEdits(c, afterId).keys()];
  const trial = await runTrial({ root, treeId: afterId, version: v, statusPaths, home, live });
  if (trial.problem !== null) refuse(trial.problem);
  // the trial takes long enough for main, a ref, a hook, the configuration or the checkout to have
  // changed. They are judged before the undo is armed, so that nothing is written and no edit made
  // meanwhile is "put back"; a file the landing is about to write must not hold one either. The lead's
  // edits must be the files read before the trial, since one saved meanwhile would stay out of the
  // commit (a change within one of those is caught by the index's tree)
  requirePinned(c, null);
  requireRefs(c);
  requireHooks(c, c.mainTree);
  requireConfigSame(c);
  const later = leadPaths(c);
  const moved = [...later.filter((p) => !paths.includes(p)), ...paths.filter((p) => !later.includes(p))].sort();
  if (moved.length > 0) refuse(`${moved[0]} changed during the trial; run this again`);
  const edits = new Map([...move.edits, ...trial.status]);
  const finalId = trial.treeId;
  // 12. write, check, commit
  const savedIndex = git(root, 'write-tree').trim();
  const saved = [...edits.keys()].map((p) => [p, savedAt(root, p)]);
  live.undo = steps(
    safe(() => backOnMain(root)),
    safe(() => mainBack(c)),
    () => gitTry(root, 'read-tree', savedIndex),
    ...saved.map(([p, was]) => () => {
      if (was === undefined || !c.written.has(p)) return;
      if (was === null) fs.rmSync(path.join(root, p), { force: true });
      // a script is replaced, never written into: the shell running it reads on in the old file
      else if (edits.get(p).replace) putBack(root, p, was);
      else fs.writeFileSync(path.join(root, p), was.bytes);
    }),
    () => removeWritten(c),
    () => reportLeft(c),
  );
  refuseFilteredWrites(c, finalId, [...paths, ...edits.keys()]);
  materialize(c, edits);
  const all = [...new Set([...paths, ...edits.keys()])];
  stage(c, all);
  requireIndexIs(c, finalId);
  await checkTheResult(c, finalId, files);
  requirePinned(c, null);
  commit(c, message, all);
  requireHeadIs(c, finalId, null, message);
  requireAfterCommit(c);
  live.undo = null;
  c.lines.push(upgradeLine);
}
