// The landing's forms, each a function of the Landing object:
//   prd <stream>      a stream's PRD branch (stream/<stream>)
//   design <piece>    an agreed design: the design doc and the PRD row (piece/<piece>)
//   piece <piece>     a finished piece (piece/<piece>), ending in a "Rulings: <piece>" commit
//   pages             the lead's page edits, as the checkout holds them
// FORMS is the table the command reads its usage and its dispatch from.
import fs from 'node:fs';
import path from 'node:path';
import { refTree, git, gitTry } from './tree.mjs';
import { gitIn, treeId, diffNames, modeIn, treeWith, treeWithWorktree, mergeFile, porcelain } from './land-git.mjs';
import { setRowCells, setBriefClosed } from './records.mjs';
import { messageTrailers, mainRecords } from './words.mjs';
import { norm } from './protected.mjs';
import { ruleAhead, ruleOneWriter } from './gate.mjs';
import { loadProject } from './project.mjs';
import { placeRuleBlock } from './pages.mjs';
import { refuseFilteredWrites } from './attrs.mjs';
import { RULE_PAGE } from './rule-block.mjs';
import { landOutside } from './land-outside.mjs';
import { landInstall, parseInstall } from './land-install.mjs';
import { landUpgrade, parseUpgrade } from './land-upgrade.mjs';
import { NotPlain, commitOfBranch } from './main-ref.mjs';
import { isUtf8, blobBytes, NOT_UTF8 } from './rule-place.mjs';
import {
  PROJECT_FILE, Refusal, refuse, ruled, live, lstatOrNull, linkOnTheWay, requireAfterCommit, landingDay, requireClean, loadBranch, mergeBase, requireNoAttribution, requireIndexIs, requirePinned,
  versionLinesRefusal,
  requireHeadIs, runRules, statusEdits, materialize, stage, commit, armCleanUndo, startMerge, finishMerge, composeMessage, withProtectedNote,
  bodyTrailerKeys, noteFor, steps, safe, backOnMain, mainBack, removeWritten, reportLeft,
} from './landing.mjs';

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// ---- reading records ----

function findRows(rec, piece) {
  const out = [];
  for (const stream of rec.streams) for (const feat of stream.features) for (const row of feat.rows) if (row.piece === piece) out.push({ stream, feat, row });
  return out;
}
function validDocPath(c, p) {
  return typeof p === 'string' && p.startsWith(`${c.ctx.specs}/`) && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..') && !p.includes('\\');
}
function briefOf(c, rec, piece) {
  const file = `${c.ctx.briefsDir}${piece}.md`;
  const b = rec.briefs.find((x) => x.file === file) ?? null;
  if (b && (b.kind !== 'piece' || b.piece !== piece)) refuse(`${file} is not the piece brief of ${piece}`);
  return { file, brief: b };
}

// ---- prd ----

export async function landPrd(c) {
  const stream = c.name;
  const branch = `stream/${stream}`;
  const own = `${c.ctx.streamsDir}${stream}.md`;
  requireClean(c.root);
  const sha = loadBranch(c.root, branch);
  const baseId = treeId(c.root, mergeBase(c.root, c.head, sha, branch));
  const branchId = treeId(c.root, sha);
  const names = diffNames(c.root, baseId, branchId);
  if (names.length === 0) refuse(`${branch} changes nothing from its merge base`);
  const stray = names.find((p) => p !== own);
  if (stray) refuse(`${branch} changes ${stray}, and a stream branch may change only ${own}`);
  const message = composeMessage(c.message, { rulings: null, note: noteFor(c) });
  const mergedId = startMerge(c, sha, branch);
  await finishMerge(c, { mergedId, edits: new Map(), rules: { form: 'prd', stream, baseId, branchId }, branch, message, sha });
}

// ---- piece ----

export async function landPiece(c) {
  const piece = c.name;
  const branch = `piece/${piece}`;
  requireClean(c.root);
  const sha = loadBranch(c.root, branch);
  const baseId = treeId(c.root, mergeBase(c.root, c.head, sha, branch));
  const branchId = treeId(c.root, sha);
  const mainT = refTree(c.root, c.mainTree);
  const baseT = refTree(c.root, baseId);
  const branchT = refTree(c.root, branchId);
  const mrec = mainRecords(mainT, mainT);
  const hits = findRows(mrec, piece);
  if (hits.length !== 1) refuse(`main has ${hits.length === 0 ? 'no row' : 'more than one row'} for ${piece}`);
  const { stream, row } = hits[0];
  const { file: briefPath, brief } = briefOf(c, mrec, piece);
  const doc = row.designDoc;
  const designOnMain = validDocPath(c, doc) && mainT.oid(doc) !== null;
  const full = gitIn(c.root, ['log', '-1', '--format=%B', sha]);
  const tipSubject = gitIn(c.root, ['log', '-1', '--format=%s', sha]).trim();
  ruled(ruleAhead({ form: 'piece', piece, row, brief, stream, branchTipSubject: tipSubject, designOnMain, ctx: c.ctx }));
  const body = gitIn(c.root, ['log', '-1', '--format=%b', sha]).trim();
  const keys = new RegExp(`^(${bodyTrailerKeys(c).map(escapeRe).join('|')}):`, 'im');
  if (messageTrailers(full).length > 0 || messageTrailers(`x\n\n${body}`).length > 0 || keys.test(body)) {
    refuse(`the "Rulings: ${piece}" commit holds a trailer in its body`);
  }
  ruled(ruleOneWriter({ form: 'piece', stream: stream.stream, base: baseT, branch: branchT, before: mainT, after: mainT }));
  if (brief.state !== 'open') refuse(`the brief of ${piece} is not open`);
  const message = composeMessage(c.message, { rulings: { piece, body }, note: noteFor(c) });
  requireNoAttribution(message);
  const lead = messageTrailers(c.message).map((t) => `${t.key}\0${t.value}`);
  const got = messageTrailers(message).filter((t) => t.key !== 'Rulings').map((t) => `${t.key}\0${t.value}`);
  if (lead.length !== got.length || lead.some((t, i) => t !== got[i])) refuse('the Rulings body would change the trailers of the landing message');

  const mergedId = startMerge(c, sha, branch);
  const mergedT = refTree(c.root, mergedId);
  const mm = findRows(mainRecords(mainT, mergedT), piece);
  if (mm.length !== 1 || mm[0].row.status !== 'agreed') refuse(`the row of ${piece} is not agreed on the merged tree`);
  const prdPath = mm[0].stream.file;
  const prdText = mergedT.read(prdPath);
  const briefText = mergedT.read(briefPath);
  if (prdText === null || briefText === null) refuse(`${prdPath} or ${briefPath} is missing on the merged tree`);
  let edits;
  try {
    edits = new Map([[prdPath, setRowCells(prdText, piece, { Status: 'landed' })], [briefPath, setBriefClosed(briefText, landingDay(c))]]);
  } catch (e) {
    if (e instanceof Refusal) throw e;
    refuse(`the row or the brief of ${piece} cannot be stamped (${e.message})`);
  }
  await finishMerge(c, { mergedId, edits, rules: { form: 'piece', stream: stream.stream, baseId, branchId }, branch, message, sha });
}

// ---- design ----

export async function landDesign(c) {
  const piece = c.name;
  const branch = `piece/${piece}`;
  requireClean(c.root);
  const sha = loadBranch(c.root, branch);
  const baseId = treeId(c.root, mergeBase(c.root, c.head, sha, branch));
  const branchId = treeId(c.root, sha);
  const mainT = refTree(c.root, c.mainTree);
  const baseT = refTree(c.root, baseId);
  const branchT = refTree(c.root, branchId);
  const hits = findRows(mainRecords(mainT, branchT), piece);
  if (hits.length !== 1) refuse(`${branch} has ${hits.length === 0 ? 'no row' : 'more than one row'} for ${piece} in its PRDs`);
  const { stream, row } = hits[0];
  const prdPath = stream.file;
  const mhits = findRows(mainRecords(mainT, mainT), piece);
  if (mhits.length > 1) refuse(`main has more than one row for ${piece}`);
  if (mhits.length === 1 && (mhits[0].row.status !== 'next' || mhits[0].stream.file !== prdPath)) {
    refuse(`the row of ${piece} on main is "${mhits[0].row.status}" in ${mhits[0].stream.file}, not next in ${prdPath}`);
  }
  ruled(ruleOneWriter({ form: 'design', stream: stream.stream, base: baseT, branch: branchT, before: mainT, after: mainT }));

  const doc = row.designDoc;
  if (!validDocPath(c, doc)) refuse(`the design doc "${doc}" of ${piece} is not a file under ${c.ctx.specs}/`);
  const docInfo = modeIn(c.root, branchId, doc);
  if (!docInfo || docInfo.type !== 'blob' || docInfo.mode !== '100644' || branchT.oid(doc) === null) refuse(`${doc} is not a plain file on ${branch}`);
  if (mainT.list('').some((p) => norm(p) === norm(doc))) refuse(`${doc} is already on main`);

  const mainText = mainT.read(prdPath);
  const baseText = baseT.read(prdPath);
  const branchText = branchT.read(prdPath);
  if (mainText === null) refuse(`${prdPath} is not on main`);
  if (baseText === null) refuse(`${prdPath} is not on the merge base of ${branch}`);
  const merged = mergeFile(mainText, baseText, branchText);
  if (merged === null) refuse(`${prdPath} on ${branch} conflicts with main`);

  const t1 = refTree(c.root, treeWith(c.root, c.mainTree, new Map([[prdPath, merged], [doc, { oid: branchT.oid(doc), mode: docInfo.mode }]])));
  const rec1 = mainRecords(mainT, t1);
  const r1 = findRows(rec1, piece);
  if (r1.length !== 1 || r1[0].row.status !== 'next' || r1[0].row.designDoc !== doc) refuse(`the row of ${piece} on the merged PRD is not one "next" row naming ${doc}`);
  const { brief } = briefOf(c, rec1, piece);
  ruled(ruleAhead({ form: 'design', piece, row: r1[0].row, brief, stream: r1[0].stream, branchTipSubject: '', designOnMain: false, ctx: c.ctx }));

  let stamped;
  try {
    const who = r1[0].row.decides === c.ctx.principal ? `lead for ${c.ctx.principal}` : 'lead';
    stamped = setRowCells(merged, piece, { Status: 'agreed', Agreed: `${who}, ${landingDay(c)}, ${sha.slice(0, 7)}` });
  } catch (e) {
    if (e instanceof Refusal) throw e;
    refuse(`the row of ${piece} cannot be stamped (${e.message})`);
  }
  const edits = new Map([[prdPath, stamped], [doc, { oid: branchT.oid(doc), mode: docInfo.mode }]]);
  // A branch that holds only its PRD and its design doc comes in as a merge, so that bringing main
  // into the branch afterwards finds the stamped row already there. Any other branch is copied in.
  const onlyTwo = diffNames(c.root, baseId, branchId).every((p) => p === prdPath || p === doc);
  if (onlyTwo) {
    const mergedId = startMerge(c, sha, branch);
    if (treeWith(c.root, mergedId, edits) !== treeWith(c.root, c.mainTree, edits)) refuse(`merging ${branch} into main does not give the tree land design reads`);
  } else {
    c.branchRef = `refs/heads/${branch}`;
    armCleanUndo(c);
  }
  const stage1 = treeWith(c.root, c.mainTree, edits);
  runRules(c, { form: 'design', stream: stream.stream, beforeId: c.mainTree, afterId: stage1, baseId, branchId });
  // The rows again, from main to the merged tree before the stamp: the merge base can hold a row
  // that main does not.
  ruled(ruleOneWriter({ form: 'pages', before: mainT, after: t1 }));
  const message = withProtectedNote(c.message, c.namedProtected, c.extraNotes);
  requireNoAttribution(message);
  const all = new Map([...edits, ...statusEdits(c, stage1)]);
  const finalId = treeWith(c.root, c.mainTree, all);
  refuseFilteredWrites(c, finalId, all.keys());
  materialize(c, all);
  stage(c, [...all.keys()]);
  requireIndexIs(c, finalId);
  requirePinned(c, onlyTwo ? sha : null);
  commit(c, message, onlyTwo ? null : [...all.keys()]);
  requireHeadIs(c, finalId, onlyTwo ? sha : null, message);
  requireAfterCommit(c);
  live.undo = null;
}

// ---- pages ----

// The pages `land pages` may change: the project file, the top page, three named pages under the
// records root, a stream PRD, a brief, a milestone page, and the files an extra registers. Null for anything else.
export function pagePaths(c) {
  const root = `${c.ctx.root}/`;
  const files = new Set([PROJECT_FILE, c.ctx.top, ...['lead.md', 'architecture.md', 'wideawake-notes.md', ...c.registry.pageFiles].map((f) => `${root}${f}`)]);
  const own = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
  return (p) => {
    if (files.has(p)) return { kind: 'file' };
    if (p.startsWith(c.ctx.briefsDir) && own.test(p.slice(c.ctx.briefsDir.length))) return { kind: 'brief' };
    if (p.startsWith(c.ctx.milestonesDir) && own.test(p.slice(c.ctx.milestonesDir.length))) return { kind: 'milestone' };
    if (p.startsWith(c.ctx.streamsDir)) {
      const m = own.exec(p.slice(c.ctx.streamsDir.length));
      if (m) return { kind: 'stream', stream: m[1] };
    }
    return null;
  };
}

// The branch that owns a stream, or null: a local stream/<s>, or a piece/<p> of the stream with
// work that is not on main. A branch that is there and is not plain refuses, naming the page.
function streamOwner(root, page, s, pieces) {
  for (const name of [`stream/${s}`, ...[...pieces].map((p) => `piece/${p}`)]) {
    let tip = null;
    try {
      tip = commitOfBranch((args) => git(root, ...args), name);
    } catch (e) {
      if (!(e instanceof NotPlain)) throw e;
      refuse(`${page}: its owner cannot be told: ${e.message}`);
    }
    if (tip !== null && gitTry(root, 'merge-base', '--is-ancestor', tip, 'HEAD') === null) return name;
  }
  return null;
}

export async function landPages(c) {
  const root = c.root;
  const entries = porcelain(root);
  if (entries.length === 0) refuse('nothing to land');
  for (const e of entries) {
    if (e.xy.includes('U') || e.xy === 'AA' || e.xy === 'DD') refuse(`${e.paths[0]} is unmerged`);
  }
  const paths = [...new Set(entries.flatMap((e) => e.paths))];
  const headT = refTree(root, c.mainTree);
  const kindOf = pagePaths(c);
  const streams = new Set();
  for (const p of paths) {
    const k = kindOf(p);
    if (!k) refuse(`${p} is not a page that land pages may change`);
    const st = lstatOrNull(path.join(root, p));
    if (st !== null && (!st.isFile() || (st.mode & 0o111) !== 0)) refuse(`${p} is not a plain file`);
    if (k.kind === 'stream') streams.add(k.stream);
  }
  refuseFilteredWrites(c, c.mainTree, paths);
  const tree1 = treeWithWorktree(root, c.mainTree, paths);
  if (streams.size > 0) {
    const pieces = new Map();
    for (const rec of [mainRecords(headT, headT), mainRecords(headT, refTree(root, tree1))]) {
      for (const s of rec.streams) for (const f of s.features) for (const r of f.rows) {
        if (!pieces.has(s.stream)) pieces.set(s.stream, new Set());
        pieces.get(s.stream).add(r.piece);
      }
    }
    for (const s of [...streams].sort()) {
      const page = `${c.ctx.streamsDir}${s}.md`;
      const owner = streamOwner(root, page, s, pieces.get(s) ?? []);
      if (owner) refuse(`${page} belongs to ${owner}, which has work that is not on main`);
    }
  }
  if (tree1 === c.mainTree) refuse('nothing to land');
  // A change of the project file re-places the rule page's block in the same landing (the page is
  // main's own text, the project is the landed one).
  let treeR = tree1;
  const pageEdits = new Map();
  const landedT = refTree(root, tree1);
  const landedProject = loadProject(landedT).value;
  if (headT.read(PROJECT_FILE) !== landedT.read(PROJECT_FILE) && landedProject !== null) {
    ruled(versionLinesRefusal(headT, landedT));
    // re-place, never create: a main with no rule page gets none
    const page = headT.read(RULE_PAGE);
    if (page !== null) {
      if (!isUtf8(blobBytes(root, headT.oid(RULE_PAGE)))) refuse(NOT_UTF8);
      const placed = placeRuleBlock(page, landedProject);
      if (placed.value === null) refuse(`${RULE_PAGE}: ${placed.problems[0]}`);
      if (placed.value !== page) {
        pageEdits.set(RULE_PAGE, placed.value);
        treeR = treeWith(root, tree1, pageEdits);
      }
    }
  }
  runRules(c, { form: 'pages', beforeId: c.mainTree, afterId: treeR });
  const message = withProtectedNote(c.message, c.namedProtected, c.extraNotes);
  requireNoAttribution(message);
  const edits = new Map([...pageEdits, ...statusEdits(c, treeR)]);
  const finalId = treeWith(root, treeR, new Map(edits));
  refuseFilteredWrites(c, finalId, paths);

  // Everything is allowed: write, stage and commit by path. The undo restores the index and the
  // two status files; the lead's own edits are never touched.
  const savedIndex = git(root, 'write-tree').trim();
  // Only a path that is a regular file with no link on its way is read; an absent one is removed on
  // undo; anything else (a link, a folder) is never read or written, and only a path the landing
  // wrote is restored.
  const saved = [...edits.keys()].map((p) => {
    if (linkOnTheWay(root, p)) return [p, undefined];
    const st = lstatOrNull(path.join(root, p));
    if (st === null) return [p, null];
    if (!st.isFile()) return [p, undefined];
    try {
      return [p, fs.readFileSync(path.join(root, p))];
    } catch {
      return [p, undefined];
    }
  });
  live.undo = steps(
    safe(() => backOnMain(root)),
    safe(() => mainBack(c)),
    () => gitTry(root, 'read-tree', savedIndex),
    ...saved.map(([p, content]) => () => {
      if (content === undefined || !c.written.has(p)) return;
      if (content === null) fs.rmSync(path.join(root, p), { force: true });
      else fs.writeFileSync(path.join(root, p), content);
    }),
    () => removeWritten(c),
    () => reportLeft(c),
  );
  refuseFilteredWrites(c, finalId, edits.keys());
  materialize(c, edits);
  const all = [...new Set([...paths, ...edits.keys()])];
  stage(c, all);
  requireIndexIs(c, finalId);
  requirePinned(c, null);
  commit(c, message, all);
  requireHeadIs(c, finalId, null, message);
  requireAfterCommit(c);
  live.undo = null;
}

// ---- the table ----

export const FORMS = {
  prd: { takesName: true, usage: 'scripts/land prd <stream> [-m <message> | -F <file>]', land: landPrd },
  design: { takesName: true, usage: 'scripts/land design <piece> [-m <message> | -F <file>]', land: landDesign },
  piece: { takesName: true, usage: 'scripts/land piece <piece> [-m <message> | -F <file>]', land: landPiece },
  outside: { takesName: true, usage: 'scripts/land outside <name> [-m <message> | -F <file>]', land: landOutside },
  install: { takesName: false, bare: true, usage: 'land install --from <wideawake repo> (-m <message> | -F <file>)', parse: parseInstall, land: landInstall },
  upgrade: { takesName: false, usage: 'scripts/land upgrade <version> --from <wideawake repo> (-m <message> | -F <file>)', parse: parseUpgrade, land: landUpgrade },
  pages: { takesName: false, usage: 'scripts/land pages (-m <message> | -F <file> | <message words>)', land: landPages },
};

export const NAME_PATTERN = NAME;
