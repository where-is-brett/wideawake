// land upgrade <version> --from <wideawake repo>: moves main to another installed Wideawake
// version. The installed folder is copied to a private folder and hashed there, and only a copy
// that matches its change log entry runs its own block.mjs to make the rule page's new block. The
// landing writes wideawake.yaml's two version lines and the rule page itself; the lead's own edits
// may be only a brief or the notes page (the principal's answer, and the notes a version answers).
// It needs the principal's dated words, and it never crosses a major version.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { refTree, git, gitTry } from './tree.mjs';
import { refuseFilteredWrites } from './attrs.mjs';
import { treeWith, treeWithWorktree, headSha, porcelain } from './land-git.mjs';
import { readProject } from './project.mjs';
import { mainRecords, readWordsTrailer } from './words.mjs';
import { VERSION_RE, versionDir, dirHash } from './version.mjs';
import { entryOn } from './changelog.mjs';
import { systemVersion } from './install-record.mjs';
import { fetchLine, refetchLine } from './fetch-hint.mjs';
import { RULE_PAGE } from './rule-block.mjs';
import { NOT_UTF8, isUtf8, blobBytes } from './rule-place.mjs';
import {
  PROJECT_FILE, refuse, ruled, live, lstatOrNull, linkOnTheWay, requireNoAttribution, requireIndexIs, requireHeadIs, requirePinned, requireAfterCommit,
  runRules, statusEdits, runProjectCheck, materialize, stage, commit, composeMessage, withProtectedNote, noteFor, steps, backOnMain, removeWritten, reportLeft,
} from './landing.mjs';
const parts = (v) => v.split('.').map(Number);

export function compareVersions(a, b) {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}

export const crossesMajor = (a, b) => parts(a)[0] !== parts(b)[0];

// Replaces the values of the two version lines, each of which must appear once as
// `<key>: <plain value>` with an optional comment; the comment and every other line stay.
export function setVersionLines(text, version, hash) {
  const bad = (problem) => ({ value: null, problem });
  if (typeof text !== 'string') return bad('wideawake.yaml is not text');
  const before = readProject(text);
  if (before.value === null) return bad(`wideawake.yaml does not read: ${before.problems[0]}`);
  const lines = text.split('\n');
  const want = { wideawake: version, core_hash: hash };
  for (const [key, value] of Object.entries(want)) {
    const at = lines.map((l, i) => (l.startsWith(`${key}:`) ? i : -1)).filter((i) => i >= 0);
    if (at.length !== 1) return bad(`wideawake.yaml: ${key} must appear on exactly one line (found ${at.length})`);
    const m = /^([a-z_]+: )[^\s"'#]+((?: +#.*)?\r?)$/.exec(lines[at[0]]);
    if (m === null) return bad(`wideawake.yaml: the ${key} line is not "${key}: <value>" with an optional comment`);
    lines[at[0]] = `${m[1]}${value}${m[2]}`;
  }
  const out = lines.join('\n');
  const after = readProject(out);
  if (after.value === null) return bad(`wideawake.yaml would not read: ${after.problems[0]}`);
  const strip = (p) => JSON.stringify({ ...p, wideawake: null, core_hash: null });
  if (strip(before.value) !== strip(after.value) || after.value.wideawake !== version || after.value.core_hash !== hash) {
    return bad('wideawake.yaml: the version lines would change more than the two values');
  }
  return { value: out, problem: null };
}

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

// The lead's working-tree edits: only briefs and the notes page; the two files the landing writes
// are refused by name.
function requireEditsAllowed(c, entries) {
  const notes = `${c.ctx.root}/wideawake-notes.md`;
  const own = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
  const paths = [...new Set(entries.flatMap((e) => e.paths))];
  for (const p of paths) {
    if (p === PROJECT_FILE || p === RULE_PAGE) refuse(`land upgrade writes ${p} itself`);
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
// Returns the block result (or null when no block is wanted); refuses on a copy that does not hash.
function copyAndBlock({ dir, v, from, want, home, page, yaml }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wideawake-upgrade-'));
  try {
    const copy = path.join(tmp, 'copy');
    try {
      fs.cpSync(dir, copy, { recursive: true, verbatimSymlinks: true });
    } catch (e) {
      refuse(`the installed Wideawake ${v} cannot be copied: ${String(e.message).split('\n')[0]}`);
    }
    if (!lstatOrNull(copy)?.isDirectory()) refuse(`the installed Wideawake ${v} is not a plain folder`);
    const got = dirHash(copy, { scope: true });
    if (got.hash === null) refuse(`the installed Wideawake ${v} does not hash: ${got.problems[0]}; ${refetchLine(v)}`);
    if (got.hash !== want) refuse(`the installed Wideawake ${v} hashes to ${got.hash}, and its change log entry on ${from}'s main says ${want}`);
    return page !== null && yaml !== null ? blockFrom(copy, home, page, yaml, process.execPath) : null;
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

export async function landUpgrade(c) {
  const root = c.root;
  const v = c.opts.version;
  const cur = c.project.wideawake;
  // 1-3. where main is, and where it may go
  const isSystem = c.project.core_from === 'system';
  if (v === cur) refuse(`the project is already on ${v}`);
  if (crossesMajor(cur, v)) {
    if (compareVersions(v, cur) < 0) refuse(`going back from ${cur} to ${v} crosses a major version, which is refused`);
    refuse(`moving from ${cur} to ${v} crosses a major version, and Wideawake ${cur} runs no migration`);
  }
  // 4. the principal's dated words
  const key = c.project.principal.words_trailer;
  if (!c.trailers.some((t) => t.key === key && readWordsTrailer(t.value) !== null)) {
    refuse(`land upgrade needs the principal's dated words: a ${key} trailer in the landing message`);
  }
  const home = process.env.HOME;
  const id = c.project.project;
  let installed = null;
  let dir = null;
  if (isSystem) {
    // 5. the installed folder, in place
    installed = systemVersion(v, { system: c.system });
    if (installed.problems.length > 0) refuse(`the installed Wideawake ${v} in the system form: ${installed.problems[0]}`);
    if (!installed.record.projects.has(id)) refuse(`the install record for ${v} does not name ${id}; the principal installs it for this project`);
  } else {
    // 5. the installed folder
    if (typeof home !== 'string' || !path.isAbsolute(home)) refuse('HOME is not an absolute path');
    dir = versionDir(home, v);
    for (const p of [path.join(home, '.wideawake'), path.join(home, '.wideawake', 'versions'), dir]) {
      if (isLink(p)) refuse(`${p} is a link`);
    }
    const st = lstatOrNull(dir);
    if (st === null || !st.isDirectory()) refuse(`Wideawake ${v} is not installed on this machine; ${fetchLine(v)}`);
  }
  // 6. the change log entry, and the installed folder's hash against it
  const from = path.resolve(process.cwd(), c.opts.from);
  const logged = entryOn(from, v);
  if (logged.entry === null) refuse(logged.problems[0]);
  const entry = logged.entry;
  if (isSystem) {
    if (installed.hash !== entry.hash) refuse(`the installed Wideawake ${v} in the system form hashes to ${installed.hash}, and its change log entry on ${from}'s main says ${entry.hash}`);
    if (typeof home !== 'string' || !path.isAbsolute(home)) refuse('HOME is not an absolute path');
  }
  const mainT = refTree(root, c.mainTree);
  const set = setVersionLines(mainT.read(PROJECT_FILE), v, entry.hash);
  const page = mainT.read(RULE_PAGE);
  if (page !== null && !isUtf8(blobBytes(root, mainT.oid(RULE_PAGE)))) refuse(NOT_UTF8);
  let block;
  if (isSystem) block = page !== null && set.value !== null ? blockFrom(installed.dir, home, page, set.value, installed.record.node) : null;
  else block = copyAndBlock({ dir, v, from, want: entry.hash, home, page, yaml: set.value });
  {
    // 7. the mid-piece gate
    const sameMinor = parts(cur)[0] === parts(v)[0] && parts(cur)[1] === parts(v)[1];
    if (!sameMinor && !entry.safeMidPiece) {
      const inFlight = [];
      for (const s of mainRecords(mainT, mainT).streams) {
        for (const f of s.features) for (const r of f.rows) if (r.status === 'agreed' && r.plan) inFlight.push(r.piece);
      }
      if (inFlight.length > 0) refuse(`a move to ${v} waits while pieces are between plan confirmed and landed: ${[...new Set(inFlight)].sort().join(', ')}`);
    }
    // 8. the lead's working-tree edits
    const entries = porcelain(root);
    for (const e of entries) {
      if (e.xy.includes('U') || e.xy === 'AA' || e.xy === 'DD') refuse(`${e.paths[0]} is unmerged`);
    }
    const paths = requireEditsAllowed(c, entries);
    // 9. the tree
    refuseFilteredWrites(c, c.mainTree, paths);
    const tree1 = paths.length > 0 ? treeWithWorktree(root, c.mainTree, paths) : c.mainTree;
    if (set.value === null) refuse(set.problem);
    if (block !== null && block.value === null) refuse(block.problem);
    const pageEdits = new Map([[PROJECT_FILE, set.value]]);
    if (block !== null) pageEdits.set(RULE_PAGE, block.value);
    const afterId = treeWith(root, tree1, pageEdits);
    // 10. the rules
    runRules(c, { form: 'upgrade', beforeId: c.mainTree, afterId, baseId: c.mainTree, branchId: afterId, versionLines: false });
    // 11. the status files, the check, the commit
    const edits = new Map([...pageEdits, ...statusEdits(c, afterId)]);
    const finalId = treeWith(root, afterId, new Map(edits));
    const upgradeLine = `Upgrade: ${cur} (${c.project.core_hash}) to ${v} (${entry.hash}), from the change log on ${from}'s main${isSystem ? `, installed for ${id}` : ''}.`;
    const note = [upgradeLine, noteFor(c)].filter((l) => l !== null).join('\n');
    const message = withProtectedNote(composeMessage(c.message, { note }), c.namedProtected, c.extraNotes);
    requireNoAttribution(message);

    const savedIndex = git(root, 'write-tree').trim();
    const saved = [...edits.keys()].map((p) => {
      if (linkOnTheWay(root, p)) return [p, undefined];
      const s = lstatOrNull(path.join(root, p));
      if (s === null) return [p, null];
      if (!s.isFile()) return [p, undefined];
      try {
        return [p, fs.readFileSync(path.join(root, p))];
      } catch {
        return [p, undefined];
      }
    });
    live.undo = steps(
      () => backOnMain(root),
      () => headSha(root) !== c.head && gitTry(root, 'reset', '-q', '--soft', c.head),
      () => gitTry(root, 'read-tree', savedIndex),
      ...saved.map(([p, content]) => () => {
        if (content === undefined || !c.written.has(p)) return;
        if (content === null) fs.rmSync(path.join(root, p), { force: true });
        else fs.writeFileSync(path.join(root, p), content);
      }),
      () => removeWritten(c),
      () => reportLeft(c),
    );
    refuseFilteredWrites(c, finalId, [...paths, ...edits.keys()]);
    materialize(c, edits);
    const all = [...new Set([...paths, ...edits.keys()])];
    stage(c, all);
    requireIndexIs(c, finalId);
    await runProjectCheck(c, finalId);
    requirePinned(c, null);
    commit(c, message, all);
    requireHeadIs(c, finalId, null, message);
    requireAfterCommit(c);
    live.undo = null;
    c.lines.push(upgradeLine);
  }
}
