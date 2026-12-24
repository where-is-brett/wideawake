// What a move to another version writes, worked out from main's tree: the two version lines, the rule
// block, and the hand-over scripts that differ. Two refusals read more than main: whether git ignores a
// script that main lacks, and core.fileMode. The status files are not part of it: they come from the
// trial of the move.
import { refTree, gitTry } from './tree.mjs';
import { modeIn, writeBlob } from './land-git.mjs';
import { readProject } from './project.mjs';
import { norm } from './protected.mjs';
import { RULE_PAGE } from './rule-block.mjs';
import { NOT_UTF8, isUtf8, blobBytes } from './rule-place.mjs';
import { mainRecords } from './words.mjs';

// The pieces between plan confirmed and landed on main's tree, each once, sorted. A move to another
// minor waits for them unless its change log entry says it need not.
export function piecesInFlight(tree) {
  const pieces = [];
  for (const s of mainRecords(tree, tree).streams) {
    for (const f of s.features) for (const r of f.rows) if (r.status === 'agreed' && r.plan) pieces.push(r.piece);
  }
  return [...new Set(pieces)].sort();
}

// The scripts a version hands to a project, under scripts/.
export const HANDOVER = ['land', 'check', 'status'];
const PROJECT_FILE = 'wideawake.yaml';
const inProject = (name) => `scripts/${name}`;
const inVersion = (name) => `core/scripts/handover/${name}`;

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

// The names of the scripts that are missing on the tree, are not of mode 100755 there or hold other
// bytes than the version's. `files` is readVersion's, and holds all of them. It reads only, and writes
// no git object.
export function staleScripts(root, treeId, files) {
  const tree = refTree(root, treeId);
  return HANDOVER.filter((name) => {
    const p = inProject(name);
    if (modeIn(root, treeId, p)?.mode !== '100755') return true;
    return !blobBytes(root, tree.oid(p)).equals(files.get(inVersion(name)).bytes);
  });
}

// Those scripts, as edits that replace the file in the checkout.
export function scriptEdits(root, treeId, files) {
  const edits = new Map();
  for (const name of staleScripts(root, treeId, files)) {
    const oid = writeBlob(root, files.get(inVersion(name)).bytes);
    edits.set(inProject(name), { oid, mode: '100755', replace: true });
  }
  return edits;
}

const isPlain = (entry) => entry.mode === '100644' || entry.mode === '100755';

// The file whose line makes git ignore `p`, as git names it, or null.
function ignoredBy(root, p) {
  // exits 1, so null, when no line matches; a line that takes a file back is a match too
  const out = gitTry(root, '-c', 'core.quotePath=false', 'check-ignore', '-v', '--', p);
  if (out === null) return null;
  // <source>:<line number>:<pattern><tab><path>
  const m = /^(.+?):\d+:(.*)\t[^\t]*$/.exec(out.replace(/\n$/, ''));
  return m === null || m[2].startsWith('!') ? null : m[1];
}

// Why the version's scripts cannot be written over main's, or null. `check` is main's `check:`.
function scriptProblem(root, mainTree, version, files, check) {
  // whether or not that script differs: a settle would otherwise write over it later
  if (typeof check === 'string' && HANDOVER.some((name) => norm(inProject(name)) === norm(check))) {
    return `wideawake.yaml says "check: ${check}", and the move writes that file, so it would replace the project's own check; move the check to another file and name that file there first`;
  }
  const folder = modeIn(root, mainTree, 'scripts');
  if (folder !== null && folder.type !== 'tree') return 'scripts on main is not a folder, and the move writes files in it; make it a folder first';
  for (const name of HANDOVER) {
    if (!files.has(inVersion(name))) return `the installed Wideawake ${version} hands over no ${inProject(name)}`;
    const there = modeIn(root, mainTree, inProject(name));
    if (there !== null && !isPlain(there)) return `${inProject(name)} on main is not a plain file, and the move writes one there; take it away first`;
    // git adds an ignored file only where it has it already
    const by = there === null ? ignoredBy(root, inProject(name)) : null;
    if (by !== null) return `${inProject(name)} is ignored by git, so the move cannot add it; take the line that ignores it out of ${by} first`;
  }
  // git records a mode only for a script that is not already runnable on main
  const unrunnable = HANDOVER.find((name) => modeIn(root, mainTree, inProject(name))?.mode !== '100755');
  if (unrunnable !== undefined && gitTry(root, 'config', '--type=bool', 'core.fileMode')?.trim() === 'false') {
    return `core.fileMode is false, so git would not record ${inProject(unrunnable)} as runnable; set it to true and run this again`;
  }
  return null;
}

// block(page, projectText) returns { value, problem }. With a problem there are no edits. A file
// whose text would not change is not an edit.
export function moveEdits({ root, mainTree, version, hash, files, block }) {
  const stop = (problem) => ({ edits: new Map(), protectedPaths: [], problem });
  const tree = refTree(root, mainTree);
  const there = modeIn(root, mainTree, RULE_PAGE);
  if (there !== null && !isPlain(there)) return stop(`${RULE_PAGE} is not a regular file on main`);
  const page = tree.read(RULE_PAGE);
  if (page !== null && !isUtf8(blobBytes(root, tree.oid(RULE_PAGE)))) return stop(NOT_UTF8);
  const yaml = tree.read(PROJECT_FILE);
  const set = setVersionLines(yaml, version, hash);
  if (set.value === null) return stop(set.problem);
  const problem = scriptProblem(root, mainTree, version, files, readProject(yaml).value.check);
  if (problem !== null) return stop(problem);
  const edits = new Map();
  if (set.value !== yaml) edits.set(PROJECT_FILE, set.value);
  if (page !== null) {
    const made = block(page, set.value);
    if (made.value === null) return stop(made.problem);
    if (made.value !== page) edits.set(RULE_PAGE, made.value);
  }
  for (const [p, e] of scriptEdits(root, mainTree, files)) edits.set(p, e);
  return { edits, protectedPaths: [...edits.keys()].sort(), problem: null };
}
