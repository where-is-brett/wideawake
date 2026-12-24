// The landing rules as pure functions over trees. Each returns null (the rule lets it through) or
// one line starting "refused: ". When a case is unclear, it refuses. Every rule that reads main
// takes main's project file from `before`, never the branch's own.
import { caseClashes, changedPaths } from './tree.mjs';
import { briefMargins, readBrief } from './records.mjs';
import { keptList, loadProject } from './project.mjs';
import { checkRecords, shownWords } from './checks.mjs';
import { byCode, cutAtGlob, hasGlob, isProtected, norm, protectedChanges, protectedMatcher } from './protected.mjs';
import { coverage, mainRecords, namingCover, oldOnceFolded, principalChanges, protectedCovered, readUnfreeze, readWordsTrailer, realDate, refusedTrailer, wordsContext } from './words.mjs';
import { askedPaths, asksAMove, isMoveBrief, isYes } from './move-brief.mjs';

const PROJECT_FILE = 'wideawake.yaml';
const KEPT_STATUSES = ['agreed', 'landed', 'stopped', 'replaced'];
const ALLOWED_MOVES = new Set(['agreed>stopped', 'agreed>replaced', 'landed>replaced']);
const STATUSES = ['next', 'agreed', 'landed', 'stopped', 'replaced'];

// Any run of whitespace (\s covers U+2028 and U+2029), U+0085 or control characters becomes one
// space.
const one = (s) => String(s).replace(/[\s\u0085\p{Cc}]+/gu, ' ').trim();
// Whitespace in a named path (a newline, say) is collapsed, so a refusal is always one line.
export const refuse = (why) => `refused: ${one(why)}`;

// ---- main's project file ----

export function mainRefusal(before) {
  const loaded = loadProject(before);
  if (loaded.value !== null) return null;
  return refuse(`the project file on main does not load: ${one(loaded.problems[0] ?? PROJECT_FILE)}`);
}

// ---- rule 1: the protected set ----

// The protected paths a landing changes: the union of what main's project file and the landed one
// protect (a path the landing's own project file adds to the set is named like any other).
function protectedUnion({ changed, modeChanged, before, after, ruleBlock, derived }) {
  const mainProject = loadProject(before).value;
  const landed = loadProject(after).value;
  const projects = [mainProject, landed].filter(Boolean);
  const hit = new Set();
  for (const project of projects) {
    for (const p of protectedChanges({ changed: changed ?? [], modeChanged: modeChanged ?? [], before, after, project, ruleBlock, derived })) hit.add(p);
  }
  return { hit: [...hit].sort(byCode), projects, mainProject };
}

// `out`, when given, receives `named`: the changed protected path -> the turns naming it.
export function ruleProtected({ changed, modeChanged, trailers, before, after, ruleBlock, derived = [], market = [], out = null }) {
  const gone = mainRefusal(before);
  if (gone) return gone;
  const { hit, projects, mainProject } = protectedUnion({ changed, modeChanged, before, after, ruleBlock, derived });
  const trailer = mainProject.principal.words_trailer;
  const more = (n) => (n > 1 ? ` and ${n - 1} more` : '');
  if (protectedCovered(before, after, trailers ?? []).length === 0) {
    if (hit.length === 0) return null;
    return refuse(`${hit[0]}${more(hit.length)} is protected and the commit message carries no ${trailer} trailer that covers it`);
  }
  const cover = namingCover(before, after, trailers ?? [], { project: projects, changedProtected: hit, derived, market });
  if (out) out.named = cover.named;
  if (cover.unnamed.length > 0) {
    return refuse(`${cover.unnamed[0]}${more(cover.unnamed.length)} is protected and no turn on main covered by this landing's ${trailer} trailers names it`);
  }
  if (cover.unmatched.length > 0) {
    return refuse(`the turn ${cover.unmatched[0].turn} names ${cover.unmatched[0].entry} and the landing does not change it`);
  }
  return null;
}

// ---- a move's answer ----

// A yes to a move is good for that move and nothing else. `move` is what land upgrade is about to do,
// `{ move, cur, to, hash, protectedPaths }`; every other form gives none. The brief that asks must be
// moveBrief's text on main and as it lands, and its landed answer a yes. Outside land upgrade a
// trailer naming such a turn is refused, except in a land pages that changes nothing but briefs, so
// that a "no" can be recorded.
export function ruleMove({ form, changed, before, after, trailers, move }) {
  if (!trailers?.length) return null;
  const gone = mainRefusal(before);
  if (gone) return gone;
  const project = loadProject(before).value;
  const ctx = wordsContext(before.read(PROJECT_FILE));
  const fileOf = (name) => `${ctx.briefsDir}${name}.md`;
  const read = (tree, name) => {
    const text = tree.read(fileOf(name));
    return text === null ? null : { text, brief: readBrief(text, fileOf(name), ctx).value };
  };
  const turnOf = (trailer) => {
    const words = trailer.key === ctx.trailer ? readWordsTrailer(trailer.value) : null;
    return words?.brief ? { id: `${words.brief}#T${words.turn}`, name: words.brief, n: words.turn } : null;
  };
  const asks = ({ name, n }) => [before, after].some((tree) => (read(tree, name)?.brief.turns ?? []).some((t) => t.n === n && asksAMove(t.question)));
  // the turns the trailers name, each once, in the order of the message
  const named = [...new Map(trailers.map(turnOf).filter(Boolean).map((t) => [t.id, t])).values()];
  const moves = named.filter(asks);

  if (form !== 'upgrade') {
    if (moves.length === 0) return null;
    const isBrief = (p) => p.startsWith(ctx.briefsDir) && /^[^/]+\.md$/.test(p.slice(ctx.briefsDir.length));
    if (form === 'pages' && changed?.length > 0 && changed.every(isBrief)) return null;
    return refuse(`${moves[0].id} asks a move, and only land upgrade uses its answer`);
  }

  if (named.length === 0) return null;
  if (moves.length > 1) return refuse(`a landing uses one move's answer, and this one names ${moves[0].id} and ${moves[1].id}`);
  const notThis = (name) => refuse(`the brief ${name} does not ask this move; plan-upgrade prints it`);
  if (moves.length === 0) return notThis(named[0].name);
  const [asked] = moves;
  const file = fileOf(asked.name);
  const protectedPaths = askedPaths({ protectedPaths: move.protectedPaths, file, project });
  // No turn of another brief may cover a path of the move, "cover" as the naming rule has it.
  const cover = namingCover(before, after, trailers.filter((t) => turnOf(t)?.id !== asked.id), {
    project: [project, loadProject(after).value].filter(Boolean), changedProtected: protectedPaths,
  });
  const [other] = cover.named.values();
  if (other) return notThis(other[0].split('#')[0]);
  const fixed = (side, askedOn) => side !== null && isMoveBrief({ ...side, file, move, project, asked: askedOn });
  const was = read(before, asked.name);
  const now = read(after, asked.name);
  if (!fixed(was) || !fixed(now, was.brief.turns[0].asked)) return notThis(asked.name);
  const notYes = refuse(`${asked.id} is not answered yes, so nothing moves`);
  const isNo = (answer) => answer.kind !== 'principal' || !isYes(answer.quote);
  // An answer on main uses the brief up: a "no" stands, and a yes was for a landing before this one.
  // The move is asked again in a new brief.
  const { answer: onMain } = was.brief.turns[0];
  if (onMain.kind !== 'none') {
    return isNo(onMain) ? notYes : refuse(`${asked.id} was answered in an earlier landing, and a move takes only an answer that lands with it; plan-upgrade prints a new question`);
  }
  // an open brief covers nothing, and the protected rule says so
  if (now.brief.state === 'open') return null;
  return isNo(now.brief.turns[0].answer) ? notYes : null;
}

// ---- the worktrees rule: no landing tracks anything under .claude/worktrees ----

export function ruleWorktrees({ changed, modeChanged, before, after }) {
  const all = [...new Set([...(changed ?? []), ...(modeChanged ?? []), ...changedPaths(before, after)])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const p of all) {
    const n = norm(p);
    if (n === '.claude/worktrees' || n.startsWith('.claude/worktrees/')) {
      return refuse(`${p} is under .claude/worktrees/, which no landing may track`);
    }
  }
  return null;
}

// ---- rule 2 ----

export function ruleAhead({ form, piece, row, brief, stream, branchTipSubject, designOnMain, ctx }) {
  if (!ctx) return refuse(`the project file on main does not load: no records context from ${PROJECT_FILE}`);
  if (form !== 'design' && form !== 'piece') return null;
  const what = `land ${form} ${piece}`;
  if (!row) return refuse(`${what}: the piece's row is missing or does not parse`);
  if (!stream) return refuse(`${what}: the stream's PRD is missing or does not parse`);
  const status = String(row.status ?? '').trim();
  if (!status) return refuse(`${what}: the row has no Status`);
  if (!STATUSES.includes(status)) return refuse(`${what}: the row's Status "${status}" is not one of ${STATUSES.join(', ')}`);
  if (row.decides !== ctx.principal && row.decides !== 'lead') return refuse(`${what}: the row's Decides "${row.decides ?? ''}" is not ${ctx.principal} or lead`);
  if (!brief) return refuse(`${what}: the piece has no brief`);
  const turns = brief.turns ?? [];
  const waiting = turns.find((x) => x.needs === ctx.principal && !['principal', 'void'].includes(x.answer?.kind));
  if (waiting) return refuse(`${what}: turn T${waiting.n} of its brief waits on ${ctx.principal}`);
  if (!stream.scope_agreed) return refuse(`${what}: the stream's scope_agreed is empty`);
  if (form === 'design' && row.decides === ctx.principal && !turns.some((x) => x.answer?.kind === 'principal')) {
    return refuse(`${what}: the row says Decides: ${ctx.principal} and its brief has no turn answered by ${ctx.principal}`);
  }
  if (form === 'piece') {
    if (status !== 'agreed') return refuse(`${what}: the row is "${status}", not agreed`);
    if (designOnMain !== true) return refuse(`${what}: its design doc is not on main`);
    if (branchTipSubject !== `Rulings: ${piece}`) return refuse(`${what}: the branch does not end in a "Rulings: ${piece}" commit`);
  }
  return null;
}

// ---- rule 3 ----

const FRONT = ['brief', 'kind', 'stream', 'feature', 'piece'];

// `day` is the day the landing stamps; without it a new question's Asked is not held to it.
// `first` and `last` are the dates that count as that day.
export function ruleTrail({ before, after, trailers, day, first = day, last = day }) {
  const gone = mainRefusal(before);
  if (gone) return gone;
  const ctx = wordsContext(before.read(PROJECT_FILE));
  const specsDir = norm(`${ctx.specs}/`);
  const briefsDir = norm(ctx.briefsDir);
  const frozen = [`${ctx.root}/features/`, `${ctx.root}/history/`].map(norm);
  const differs = new Set(changedPaths(before, after));
  for (const p of before.list('')) {
    if (norm(p).startsWith(specsDir) && differs.has(p)) {
      return refuse(`${p} is a spec on main and is changed, renamed or deleted`);
    }
  }
  const briefFiles = before.list('').filter((p) => norm(p).startsWith(briefsDir) && /^[^/]+\.md$/.test(norm(p).slice(briefsDir.length)));
  for (const p of briefFiles) {
    const old = readBrief(before.read(p) ?? '', p, ctx).value;
    const now = after.read(p);
    if (old.state !== 'open') {
      if (differs.has(p)) return refuse(`${p} is a closed brief and is changed, renamed or deleted`);
      continue;
    }
    if (!differs.has(p)) continue;
    if (now === null) return refuse(`${p} is an open brief and is deleted or renamed`);
    const cur = readBrief(now, p, ctx).value;
    for (const k of FRONT) if (old[k] !== cur[k]) return refuse(`${p}: the open brief's "${k}" is changed`);
    const identities = new Set(cur.turns.map((x) => x.identity));
    for (const turn of old.turns) {
      if (!identities.has(turn.identity)) return refuse(`${p}: turn T${turn.n} is changed or removed (only its Answer may change)`);
    }
    // A plan or scope question rests on the text above the turns, so a yes would move with it. A
    // stream has one scope brief, so only a plan's change can go to a new brief.
    const held = ['plan', 'scope'].includes(old.kind) && old.turns.some((x) => x.needs === ctx.principal);
    if (held && JSON.stringify(briefMargins(before.read(p)).above) !== JSON.stringify(briefMargins(now).above)) {
      return refuse(`${p}: the text above the turns is changed, and a question of ${ctx.principal}'s stands on it; put the change in a new ${old.kind === 'plan' ? 'brief' : 'question'}`);
    }
  }
  const isBrief = (p) => norm(p).startsWith(briefsDir) && /^[^/]+\.md$/.test(norm(p).slice(briefsDir.length));
  // Text before the first turn belongs to no question and can redefine them all. A line main already
  // has there, counted by its text, stops nothing.
  for (const p of after.list('').filter((x) => isBrief(x) && differs.has(x))) {
    const was = before.read(p);
    const left = was === null ? [] : briefMargins(was).lead.map((l) => l.text);
    for (const { line, text } of briefMargins(after.read(p)).lead) {
      const i = left.indexOf(text);
      if (i < 0) return refuse(`${p}: line ${line} is text before the first turn`);
      left.splice(i, 1);
    }
  }
  // A new question's Asked must be a day the calendar has: under another, no answer ever counts. A
  // turn already on main is not judged, so an old one stops nothing. A question of the principal's
  // that arrives unanswered is asked on the day it lands: under an earlier Asked, words said before
  // anyone saw the question could answer it, and under a later one no answer counts until that day
  // while the turn cannot be changed.
  for (const p of after.list('').filter((x) => isBrief(x) && differs.has(x))) {
    const was = before.read(p);
    const onMain = new Set(was === null ? [] : readBrief(was, p, ctx).value.turns.map((x) => x.n));
    for (const turn of readBrief(after.read(p), p, ctx).value.turns) {
      if (onMain.has(turn.n) || !/^\d{4}-\d{2}-\d{2}$/.test(turn.asked ?? '')) continue;
      if (!realDate(turn.asked)) return refuse(`${p}: T${turn.n}: Asked "${turn.asked}" is not a date`);
      if (day !== undefined && turn.needs === ctx.principal && turn.answer.kind === 'none' && (turn.asked < first || turn.asked > last)) {
        return refuse(`${p}: T${turn.n}: Asked ${turn.asked} is ${turn.asked < day ? 'before' : 'after'} ${day}, the day it lands: re-date the question`);
      }
    }
  }
  const unfrozen = new Set(
    (trailers ?? []).filter((x) => x.key === 'Unfreeze').map((x) => readUnfreeze(x.value)).filter(Boolean).map((u) => norm(u.path)),
  );
  for (const p of before.list('')) {
    if (!frozen.some((d) => norm(p).startsWith(d))) continue;
    if (differs.has(p) && !unfrozen.has(norm(p))) {
      return refuse(`${p} is frozen and is changed, renamed or deleted, and the commit message carries no "Unfreeze: ${p}, <reason>"`);
    }
  }
  const clashes = caseClashes(after);
  if (clashes.length > 0) return refuse(`paths that differ only in case: ${clashes[0]}${clashes.length > 1 ? ` and ${clashes.length - 1} more` : ''}`);
  return null;
}

// ---- rule 4 ----

// `day` is the day the landing stamps; without it no trailer's date is judged.
export function ruleWords({ changed, modeChanged, before, after, trailers, ruleBlock, derived = [], market = [], day, last = day }) {
  const gone = mainRefusal(before);
  if (gone) return gone;
  const text = before.read(PROJECT_FILE);
  const wctx = wordsContext(text);
  // A later date would pass every Asked and make any old words new, and an unseen character makes
  // old words look new: both are refused before anything is covered.
  const bad = refusedTrailer(before, trailers ?? [], day, last);
  if (bad?.unseen) {
    const which = bad.parsed.brief ? `the ${wctx.trailer} trailer for ${bad.parsed.brief}#T${bad.parsed.turn}` : `a ${wctx.trailer} trailer`;
    return refuse(`${which} has an invisible character (${bad.unseen}) in its words: leave it out, in the record and the trailer`);
  }
  if (bad !== null) return refuse(`the ${wctx.trailer} trailer ${one(bad.raw)} is dated after ${bad.after}, the day it lands`);
  const { hit, projects } = protectedUnion({ changed, modeChanged, before, after, ruleBlock, derived });
  const used = hit.length > 0 ? namingCover(before, after, trailers ?? [], { project: projects, changedProtected: hit, derived, market }).used : [];
  const { uncovered, unused } = coverage(principalChanges(before, after), trailers ?? [], after, used, wctx);
  if (uncovered.length > 0) {
    // a change that carries its own plain line (a finish in a landing that moves the records) goes first
    const c = uncovered.find((x) => x.refusal !== undefined) ?? uncovered[0];
    if (c.refusal !== undefined) return refuse(c.refusal);
    // Say why, where the trailer alone does not tell: an earlier date, or else only the folding left it
    // uncovered and the words would have served as written.
    const folded = c.early || c.older ? [] : oldOnceFolded(before, trailers ?? []);
    const asWritten = folded.length === 0 ? null : coverage(principalChanges(before, after, { exact: true }), trailers ?? [], after, used, wctx).uncovered;
    let why = '';
    if (c.early) why = ': it is dated before its question was asked';
    else if (c.older) why = `: it is dated before the ${c.kind} it replaces`;
    else if (asWritten !== null && !asWritten.some((x) => x.kind === c.kind && x.where === c.where)) {
      // A change with no words of its own cannot say which trailer was meant for it, so all are named.
      const meant = folded.includes(c.quote) ? [c.quote] : [...new Set(folded)];
      why = `: ${meant.map((q) => `"${q}"`).join(' or ')} reads as words already on main; quote more of what ${wctx.principal} said, or ask again`;
    }
    return refuse(`${c.kind} change at ${c.where} has no ${wctx.trailer} trailer that covers it${uncovered.length > 1 ? ` (and ${uncovered.length - 1} more)` : ''}${why}`);
  }
  if (unused.length > 0) return refuse(`the ${wctx.trailer} trailer ${one(unused[0])} covers no change${unused.length > 1 ? ` (and ${unused.length - 1} more trailers)` : ''}`);
  return null;
}

// ---- what a page shows and the records do not hold ----

// Refuses the first line of shownWords that a record holds more often after than before, by file and
// line text: what main already has stops nothing. The later copy of a repeated line is the added one.
export function ruleShown({ before, after }) {
  const gone = mainRefusal(before);
  if (gone) return gone;
  const ctx = wordsContext(before.read(PROJECT_FILE));
  const inDir = (p, d) => p.startsWith(d) && /^[^/]+\.md$/.test(p.slice(d.length));
  const kindOf = (p) => {
    if (p === ctx.top) return 'top';
    if (inDir(p, ctx.streamsDir)) return 'prd';
    if (inDir(p, ctx.briefsDir)) return 'brief';
    return inDir(p, ctx.milestonesDir) ? 'milestone' : null;
  };
  for (const p of changedPaths(before, after)) {
    const kind = kindOf(p);
    if (kind === null) continue;
    const had = new Map();
    for (const h of shownWords(before.read(p), ctx, kind)) had.set(h.text, (had.get(h.text) ?? 0) + 1);
    for (const h of shownWords(after.read(p), ctx, kind)) {
      const left = had.get(h.text) ?? 0;
      if (left === 0) return refuse(`${p}: line ${h.line} ${h.why}`);
      had.set(h.text, left - 1);
    }
  }
  return null;
}

// ---- rule 5 ----

function rowsByPiece(tree, before) {
  const m = new Map();
  for (const s of mainRecords(before, tree).streams) {
    for (const f of s.features) {
      for (const r of f.rows) {
        if (!m.has(r.piece)) m.set(r.piece, []);
        m.get(r.piece).push(r);
      }
    }
  }
  return m;
}

export function ruleOneWriter({ form, stream, base, branch, before, after }) {
  const gone = mainRefusal(before);
  if (gone) return gone;
  const text = before.read(PROJECT_FILE);
  const ctx = wordsContext(text);
  const productDir = `${ctx.root}/`;
  const [from, to] = form === 'pages' ? [before, after] : [base, branch];
  if (form === 'prd' || form === 'design' || form === 'piece') {
    const own = `${ctx.streamsDir}${stream}.md`;
    for (const p of changedPaths(base, branch)) {
      if (norm(p).startsWith(norm(productDir)) && p !== own) return refuse(`${p} is changed, and a branch may change only ${own} under ${productDir}`);
    }
  }
  const was = rowsByPiece(from, before);
  const now = rowsByPiece(to, before);
  for (const [piece, rows] of now) {
    const old = was.get(piece) ?? [];
    for (const r of rows) {
      if (old.length > 0 && !old.some((o) => o.status === r.status)) {
        const prev = old.find((o) => KEPT_STATUSES.includes(o.status))?.status;
        if (prev && !ALLOWED_MOVES.has(`${prev}>${r.status}`)) return refuse(`the row of ${piece} moves from ${prev} to ${r.status}, which is not allowed`);
      }
      if ((r.status === 'agreed' || r.status === 'landed') && !old.some((o) => o.status === r.status && o.agreed === r.agreed)) {
        return refuse(`the row of ${piece} is set to ${r.status}, which only scripts/land writes`);
      }
      if (old.length === 0 ? r.agreed !== '' : !old.some((o) => o.agreed === r.agreed)) return refuse(`the Agreed cell of ${piece} is changed, which only scripts/land writes`);
      const kept = old.filter((o) => KEPT_STATUSES.includes(o.status));
      if (kept.length > 0 && !kept.some((o) => String(o.designDoc ?? '').toLowerCase() === String(r.designDoc ?? '').toLowerCase())) {
        return refuse(`the Design doc cell of ${piece} is changed, and its row is ${kept[0].status}`);
      }
    }
  }
  for (const [piece, rows] of was) {
    if (!now.has(piece) && rows.some((r) => KEPT_STATUSES.includes(r.status))) {
      return refuse(`the row of ${piece} is "${rows.find((r) => KEPT_STATUSES.includes(r.status)).status}" and is deleted`);
    }
  }
  // A design doc cited on the from-tree stays cited by exactly one row.
  const cites = (m) => {
    const c = new Map();
    for (const rows of m.values()) for (const r of rows) if (r.designDoc) c.set(r.designDoc.toLowerCase(), (c.get(r.designDoc.toLowerCase()) ?? 0) + 1);
    return c;
  };
  const citedBefore = cites(was);
  const citedAfter = cites(now);
  for (const doc of [...citedBefore.keys()].sort()) {
    const n = citedAfter.get(doc) ?? 0;
    if (n !== 1) return refuse(`the design doc ${doc} is cited by ${n === 0 ? 'no row' : `${n} rows`} after the change, not exactly one`);
  }
  return null;
}

// ---- rule 6 ----

// With `before` (a landing), the after tree is also read under main's project file: a brief of a kind
// that main's project skips is refused, so an extra and its kind's briefs never arrive together (the
// words rule never read those briefs' answers).
export function ruleSound({ before, after }) {
  const problems = checkRecords(after);
  if (problems.length > 0) return refuse(`${one(problems[0])}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}`);
  if (before === undefined) return null;
  const rec = mainRecords(before, after);
  if (rec.ctx === null) return null;
  for (const [kind, n] of Object.entries(rec.skipped ?? {}).sort(([a], [b]) => byCode(a, b))) {
    if (n > 0) return refuse(`${rec.ctx.briefsDir}: ${n} brief(s) of kind "${kind}" belong to an extra that is off on main`);
  }
  return null;
}

// ---- rule 7: outside paths ----

export function ruleOutside({ form, changed, before, after, derived = [] }) {
  if (typeof form !== 'string' || form === '') return refuse('no landing form given');
  const gone = mainRefusal(before);
  if (gone) return gone;
  const project = loadProject(before).value;
  const outside = project.outside ?? [];
  // What the method keeps, whatever spelling outside uses: the protected set and the records,
  // specs and plans folders.
  const ctx = wordsContext(before.read(PROJECT_FILE));
  const folder = (d) => `${norm(String(d).replace(/\/+$/, ''))}/`;
  const kept = [ctx?.root, ctx?.specs, ctx?.plans].filter((d) => typeof d === 'string' && d !== '').map(folder);
  const protectedSet = keptList({ protected: project.protected, check: project.check })
    .filter((k) => k.protected)
    .map((k) => norm(cutAtGlob(norm(k.path))));
  // A gated form cuts a glob entry to its folder, as a protected entry is cut; land outside admits
  // only a path under an entry holding no glob.
  const gated = outside.map((e) => norm(cutAtGlob(norm(e))));
  const plain = outside.map(norm).filter((e) => !hasGlob(e));
  const paths = [...new Set([...(changed ?? []), ...changedPaths(before, after)])].sort();
  const matcher = protectedMatcher(project, derived);
  for (const p of paths) {
    if (form === 'outside' && (matcher(p) || isProtected(p, protectedSet) || isProtected(p, kept))) {
      return refuse(`${p} is kept by the method, and land outside lands no such path`);
    }
    const under = isProtected(p, form === 'outside' ? plain : gated);
    if (form === 'outside' && !under) return refuse(`${p} is not under outside, and land outside lands only outside paths`);
    if (form !== 'outside' && under) return refuse(`${p} is under outside, and land ${form} lands no outside path`);
  }
  return null;
}
