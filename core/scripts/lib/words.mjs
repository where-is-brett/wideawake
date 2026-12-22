// The principal's words: the commit trailers that carry them, the record changes that need them, and
// the matching of one to the other. When in doubt a change stays uncovered.
// The project is read from the base side (main), never from the side being landed: both sides are
// loaded with main's project file laid over them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { cleanEnvCarryingNothing, overlay } from './tree.mjs';
import { baseName, loadRecords, planSections, readSource, recordsContext } from './records.mjs';
import { readProject } from './project.mjs';
import { byCode, fileByFile, norm } from './protected.mjs';

const PROJECT_FILE = 'wideawake.yaml';

const PLAIN = /^"(.*)" \((\d{4}-\d{2}-\d{2})\)$/;
const NAMED = /^([a-z0-9]+(?:-[a-z0-9]+)*)#T(\d+): "(.*)" \((\d{4}-\d{2}-\d{2})\)$/;

export function realDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// The trailers of a commit message, as `git interpret-trailers --parse` sees them.
export function messageTrailers(message) {
  // Run in a fresh folder under the temp directory, and stop git looking for a repository above
  // it: a temp directory inside a repository cannot bring that repository's trailer.* config in.
  const parent = os.tmpdir();
  const cwd = fs.mkdtempSync(path.join(parent, 'trailers-'));
  let out;
  try {
    out = execFileSync('git', ['interpret-trailers', '--parse', '--no-divider'], {
      input: String(message ?? ''),
      encoding: 'utf8',
      cwd,
      env: { ...cleanEnvCarryingNothing(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CEILING_DIRECTORIES: parent },
      maxBuffer: 1 << 26,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
  const trailers = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const i = line.indexOf(':');
    if (i <= 0) continue;
    trailers.push({ key: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
  }
  return trailers;
}

export function readWordsTrailer(value) {
  const v = String(value ?? '').trim();
  let m = NAMED.exec(v);
  if (m) {
    const n = Number(m[2]);
    if (m[1] && m[3] !== '' && String(n) === m[2] && n >= 1 && realDate(m[4])) return { quote: m[3], date: m[4], brief: m[1], turn: n };
    return null;
  }
  m = PLAIN.exec(v);
  if (m && m[1] !== '' && realDate(m[2])) return { quote: m[1], date: m[2] };
  return null;
}

export function readUnfreeze(value) {
  const v = String(value ?? '').trim();
  const i = v.indexOf(', ');
  if (i < 0) return null;
  const path = v.slice(0, i).trim();
  const reason = v.slice(i + 2).trim();
  return path && reason ? { path, reason } : null;
}

// ---- the project ----

// The words context from a project file's text: the records context plus the trailer key and the
// text itself. Null when the text does not read as a project.
export function wordsContext(projectText) {
  if (projectText === null || projectText === undefined) return null;
  const r = readProject(projectText);
  if (r.value === null) return null;
  return { ...recordsContext(r.value), trailer: r.value.principal.words_trailer, projectText };
}

// A tree with the given project text laid over its project file.
const pinned = (tree, text) => overlay(tree, new Map([[PROJECT_FILE, text]]));

// The records of `tree`, read under main's project file: `before`'s project text laid over `tree`.
export function mainRecords(before, tree) {
  return loadRecords(pinned(tree, before.read(PROJECT_FILE)));
}

// ---- reading both sides ----

const samePrincipal = (a, b) => a?.kind === 'principal' && b?.kind === 'principal' && a.quote === b.quote && a.date === b.date;

function briefMap(rec) {
  const m = new Map();
  for (const b of rec.briefs) if (b.brief) m.set(b.brief, b);
  return m;
}

function lineMap(rec, ctx) {
  const m = new Map();
  const add = (where, lines) => {
    const list = [];
    lines.forEach((l, idx) => {
      if (l.source?.kind === 'principal') list.push({ text: l.text, quote: l.source.quote, date: l.source.date, idx });
    });
    m.set(where, list);
  };
  add(`${ctx.top}#holds`, rec.top.holds);
  for (const s of rec.streams) add(`${s.file}#in-force`, s.inForce);
  return m;
}

const lineKey = (l) => `${l.text}\u0000${l.quote}\u0000${l.date}`;

function counts(list) {
  const c = new Map();
  for (const l of list) c.set(lineKey(l), (c.get(lineKey(l)) ?? 0) + 1);
  return c;
}

function lineChanges(before, after, oldWords) {
  const out = [];
  const wheres = new Set([...before.keys(), ...after.keys()]);
  for (const where of [...wheres].sort()) {
    const b = before.get(where) ?? [];
    const a = after.get(where) ?? [];
    const bc = counts(b);
    const ac = counts(a);
    const added = [];
    for (const l of a) {
      const left = bc.get(lineKey(l)) ?? 0;
      if (left > 0) bc.set(lineKey(l), left - 1);
      else added.push(l);
    }
    const removed = [];
    for (const l of b) {
      const left = ac.get(lineKey(l)) ?? 0;
      if (left > 0) ac.set(lineKey(l), left - 1);
      else removed.push(l);
    }
    // A removed line pairs one-to-one with an added line of the same quote, date and position: that
    // is a changed line, listed once as an added line. Every other removal is a removal.
    const taken = new Set();
    for (const l of removed) {
      const i = added.findIndex((x, k) => !taken.has(k) && x.quote === l.quote && x.date === l.date && x.idx === l.idx);
      if (i >= 0) taken.add(i);
      else out.push({ kind: 'line-removed', where, quote: l.quote, date: l.date });
    }
    for (const l of added) out.push({ kind: 'line', where, quote: l.quote, date: l.date, stale: isStale(oldWords, l.quote, l.date) });
  }
  return out;
}

// The top page without its principal-sourced Holds bullets (those are `line` changes).
function maskTop(text, ctx) {
  if (text === null) return null;
  let section = '';
  const kept = [];
  for (const raw of text.split(/\r?\n/)) {
    if (raw.startsWith('## ')) section = raw.slice(3).trim();
    if (section === 'Holds for every stream' && raw.startsWith('- ') && readSource(raw.trimEnd(), ctx).value?.kind === 'principal') continue;
    kept.push(raw);
  }
  return kept.join('\n');
}

function deciderMap(rec) {
  const m = new Map();
  for (const s of rec.streams) for (const f of s.features) for (const r of f.rows) if (!m.has(r.piece)) m.set(r.piece, r.decides);
  return m;
}

function featureMap(rec) {
  const m = new Map();
  for (const s of rec.streams) for (const f of s.features) m.set(`${s.file}\u0000${f.key}`, { stream: s.stream, feature: f.key, live: f.live });
  return m;
}

const isStale = (set, quote, date) => set.has(quote, date);

const exactKey = (quote, date) => `${quote}\u0000${date}`;

// Words compared by what a reader of them would take as the same: the letters and numbers, in one
// form and one case. A quote with neither (an emoji answer, say) is compared as written, and its key
// never meets a folded one.
function foldedKey(quote, date) {
  const form = quote.normalize('NFKC').toLowerCase().normalize('NFKC');
  const kept = (form.match(/[\p{L}\p{N}]/gu) ?? []).filter((c) => !/\p{Default_Ignorable_Code_Point}/u.test(c)).join('');
  return kept === '' ? `written\u0000${exactKey(quote, date)}` : `folded\u0000${exactKey(kept, date)}`;
}

// An answer dated before its turn's Asked date counts for nothing, and so does any answer under an
// Asked that is given but is not a real calendar date (the way planTurns judges it). A turn with no
// Asked line, or an empty one, is not judged by this: records refuses it elsewhere.
const beforeAsked = (t) => {
  const a = t.asked ?? '';
  if (a === '') return false;
  return !(/^\d{4}-\d{2}-\d{2}$/.test(a) && realDate(a)) || t.answer.date < a;
};

// Every principal value (quote and date) that a record on `before` holds: a turn's answer, a Holds or
// In force source, scope_agreed, Live, and a milestone's accepted and dropped. These are old: they
// cannot be fresh words again. Words kept only in the history/ and features/ folders are not read.
function principalValues(rec) {
  const out = [];
  const add = (v) => {
    if (v && v.quote !== undefined && v.date !== undefined && (v.kind === undefined || v.kind === 'principal')) out.push(v);
  };
  for (const b of rec.briefs) for (const t of b.turns) add(t.answer);
  for (const l of rec.top.holds) add(l.source);
  for (const s of rec.streams) {
    for (const l of s.inForce) add(l.source);
    add(s.scope_agreed);
    for (const f of s.features) add(f.live);
  }
  for (const m of rec.milestones ?? []) {
    add(m.accepted);
    add(m.dropped);
  }
  return out;
}

function staleSet(rec, key = foldedKey) {
  const set = new Set(principalValues(rec).map((v) => key(v.quote, v.date)));
  return { has: (quote, date) => set.has(key(quote, date)) };
}

// A character that shows nothing, or changes how the text around it shows.
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

// The first words trailer that no landing on `day` may carry: one with an unseen character in its
// words, or dated after `day`. Words and date that already stand on `before` exactly are let through.
// Null when there is none, and always without a `day`.
export function refusedTrailer(before, trailers, day, last = day) {
  if (day === undefined) return null;
  const wctx = wordsContext(before.read(PROJECT_FILE));
  if (wctx === null) return null;
  const onMain = staleSet(mainRecords(before, before), exactKey);
  for (const { raw, parsed } of wordsTrailers(trailers, wctx)) {
    if (!parsed || isStale(onMain, parsed.quote, parsed.date)) continue;
    const unseen = UNSEEN.exec(parsed.quote);
    if (unseen) return { raw, parsed, unseen: `U+${unseen[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}` };
    if (parsed.date > last) return { raw, parsed, after: day };
  }
  return null;
}

// The words of the trailers that are old on main only after folding: not there as written.
export function oldOnceFolded(before, trailers) {
  const wctx = wordsContext(before.read(PROJECT_FILE));
  if (wctx === null) return [];
  const rec = mainRecords(before, before);
  const folded = staleSet(rec);
  const exact = staleSet(rec, exactKey);
  return wordsTrailers(trailers, wctx)
    .filter(({ parsed }) => parsed && isStale(folded, parsed.quote, parsed.date) && !isStale(exact, parsed.quote, parsed.date))
    .map(({ parsed }) => parsed.quote);
}

// ---- the milestones' two lines and the roadmap's moves ----

function milestoneMap(rec) {
  const m = new Map();
  for (const p of rec.milestones ?? []) m.set(baseName(p.file), p);
  return m;
}

// Does `id` stand under one of the roadmap's parts?
const standsUnder = (road, id, parts) => road !== null && road !== undefined && parts.some((k) => road[k].some((e) => e.id === id));

// The bullet texts of a roadmap under each sub-heading, so blank lines do not count.
const roadTexts = (road) => ({ now: road.now.map((e) => e.text), next: road.next.map((e) => e.text), later: [...road.later] });

// main's roadmap with the finished milestone removed; when it stood under Now, the first Next moves up.
function roadAfterFinishing(road, id) {
  const wasNow = road.now.some((e) => e.id === id);
  let now = road.now.filter((e) => e.id !== id);
  let next = road.next.filter((e) => e.id !== id);
  if (wasNow && road.next.length > 0 && road.next[0].id !== id) {
    now = [...now, road.next[0]];
    next = road.next.slice(1).filter((e) => e.id !== id);
  }
  return roadTexts({ now, next, later: road.later });
}

// Changes to the milestones' accepted and dropped lines, read item by item by page id: `before` is
// main's reading on main, `side` the landed one. A page that is gone or renamed shows with no quote.
function milestoneChanges(bRec, side, plan, suffix) {
  const bm = milestoneMap(bRec);
  const am = milestoneMap(side);
  const out = [];
  for (const id of [...new Set([...bm.keys(), ...am.keys()])].sort()) {
    const old = bm.get(id);
    const now = am.get(id);
    for (const [line, kind, verb, parts] of [['accepted', 'accepted', 'accept', ['now']], ['dropped', 'dropped', 'drop', ['now', 'next']]]) {
      const o = old?.[line] ?? null;
      const n = now?.[line] ?? null;
      if ((n?.quote ?? null) === (o?.quote ?? null) && (n?.date ?? null) === (o?.date ?? null)) continue;
      out.push({
        kind, where: `${(now ?? old).file}${suffix}`, id, quote: n?.quote, date: n?.date,
        wasEmpty: o === null, placed: standsUnder(bRec.top.roadmap, id, parts), settles: `${verb} ${id}`, planTurns: plan,
      });
    }
  }
  return out;
}

// The finishing exception: the landing fills exactly one milestone line, and the roadmap after it is
// main's with that milestone removed (and the first Next moved up when it stood under Now).
function finishingOf(bRec, side, ms) {
  if (ms.length !== 1) return undefined;
  const [m] = ms;
  if (m.quote === undefined || !m.wasEmpty || !m.placed) return undefined;
  const was = bRec.top.roadmap;
  const landed = side.top.roadmap;
  if (!was || !landed) return undefined;
  if (JSON.stringify(roadAfterFinishing(was, m.id)) !== JSON.stringify(roadTexts(landed))) return undefined;
  return { settles: m.settles, quote: m.quote, date: m.date };
}

// A turn whose Answer was empty or absent on `before`.
const wasEmpty = (was) => !was || was.answer.kind === 'none';

// Fresh: the turn's Answer was empty or absent on `before`, and it now holds the principal's words.
function freshTurnKeys(bb, ab, ctx) {
  const keys = [];
  for (const [name, b] of ab) {
    for (const t of b.turns) {
      if (t.needs !== ctx.principal || t.answer.kind !== 'principal' || beforeAsked(t)) continue;
      if (wasEmpty(bb.get(name)?.turns.find((x) => x.n === t.n))) keys.push(`${name}#T${t.n}`);
    }
  }
  return keys;
}

// The turns that can also cover a first scope: absent on main, so written and answered in this
// landing, with Needs the principal and an answer in their words, not dated before Asked, words and
// date not standing on main. Keyed `<brief>#T<n>`.
function writtenHere(br, ar, ctx, oldWords) {
  const bb = briefMap(br);
  const out = new Set();
  for (const [name, b] of briefMap(ar)) {
    const was = bb.get(name);
    if (was && was.kind !== b.kind) continue;
    for (const t of b.turns) {
      if (was?.turns.some((x) => x.n === t.n)) continue;
      if (t.needs !== ctx.principal || t.answer.kind !== 'principal') continue;
      if (beforeAsked(t) || isStale(oldWords, t.answer.quote, t.answer.date)) continue;
      out.add(`${name}#T${t.n}`);
    }
  }
  return out;
}

// The turns that can cover a scope or Live change, a removed line, a moved Decides or a change to the
// rest of the top page (a first scope has writtenHere too): on main with Needs the principal and an
// empty answer, answered on the landed side with the same identity in their words, not dated before
// Asked, words and date not standing on main. Keyed `<brief>#T<n>`, with the brief's kind, stream
// and piece.
function freshAnswers(br, ar, ctx, oldWords) {
  const bb = briefMap(br);
  const out = new Map();
  for (const [name, b] of briefMap(ar)) {
    const was = bb.get(name);
    if (!was || was.kind !== b.kind) continue;
    for (const t of b.turns) {
      const w = was.turns.find((x) => x.n === t.n);
      if (!w || w.needs !== ctx.principal || !wasEmpty(w)) continue;
      if (t.needs !== ctx.principal || t.identity !== w.identity || t.answer.kind !== 'principal') continue;
      if (beforeAsked(t) || isStale(oldWords, t.answer.quote, t.answer.date)) continue;
      out.set(`${name}#T${t.n}`, { kind: b.kind, stream: b.stream, piece: b.piece });
    }
  }
  return out;
}

// The plan turns that can cover a change to the destination or the roadmap: a turn of a
// `plan` brief that is on main with Needs the principal, an empty answer and a Settles line, and that
// the landing answers with the same identity, in their words, dated no earlier than Asked, words and
// date not already standing on main. Keyed `<brief>#T<n>`.
function planTurns(br, ar, ctx, oldWords) {
  const bb = briefMap(br);
  const out = new Map();
  for (const [name, b] of briefMap(ar)) {
    const was = bb.get(name);
    if (b.kind !== 'plan' || was?.kind !== 'plan') continue;
    for (const t of b.turns) {
      const w = was.turns.find((x) => x.n === t.n);
      if (!w || w.needs !== ctx.principal || !wasEmpty(w) || !Array.isArray(w.settles)) continue;
      if (t.needs !== ctx.principal || t.identity !== w.identity || t.answer.kind !== 'principal') continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(t.asked) || !realDate(t.asked)) continue;
      if (t.answer.date < t.asked || isStale(oldWords, t.answer.quote, t.answer.date)) continue;
      out.set(`${name}#T${t.n}`, { names: [...w.settles], quote: t.answer.quote, date: t.answer.date });
    }
  }
  return out;
}

// Every record change that needs the principal's words. The project is main's: read from `before`, and laid
// over both sides so a branch's own project file does not judge it. `exact` compares old words as
// written, which tells a refusal the folding caused from any other.
export function principalChanges(before, after, { exact = false } = {}) {
  const text = before.read(PROJECT_FILE);
  const ctx = wordsContext(text);
  if (ctx === null) return [{ kind: 'no-project', where: PROJECT_FILE }];
  const br = mainRecords(before, before);
  const ar = mainRecords(before, after);
  const bb = briefMap(br);
  const ab = briefMap(ar);
  const oldWords = staleSet(br, exact ? exactKey : foldedKey);
  const fresh = freshTurnKeys(bb, ab, ctx);
  const needsFresh = { needsTurn: { kinds: ctx.briefKinds, fresh: true }, freshTurns: fresh };
  const plan = planTurns(br, ar, ctx, oldWords);
  const freshBy = freshAnswers(br, ar, ctx, oldWords);
  const written = writtenHere(br, ar, ctx, oldWords);
  const streamOfFile = new Map([...ar.streams, ...br.streams].map((s) => [s.file, s.stream]));
  const changes = [];
  // An answer is stale when it re-answers a turn with words already on main, is dated before the
  // principal's answer it replaces (those words may be ones they have since withdrawn), or is dated before
  // Asked. `older` marks the second of these and `early` the third where both dates are real: the
  // refusal names them.
  const older = (old, t) => old?.answer.kind === 'principal' && t.answer.date < old.answer.date;
  const early = (t) => beforeAsked(t) && realDate(t.asked) && realDate(t.answer.date);
  const staleAnswer = (old, t) => (!wasEmpty(old) && isStale(oldWords, t.answer.quote, t.answer.date)) || older(old, t) || beforeAsked(t);

  // answers of the principal's that are gone
  for (const [name, b] of [...bb].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
    for (const t of b.turns) {
      if (t.answer.kind !== 'principal') continue;
      const now = ab.get(name)?.turns.find((x) => x.n === t.n);
      if (now?.answer.kind !== 'principal') changes.push({ kind: 'answer-removed', where: `${name}#T${t.n}` });
    }
  }

  // turns
  for (const [name, b] of [...ab].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
    const bTurns = bb.get(name)?.turns ?? [];
    for (const t of b.turns) {
      const old = bTurns.find((x) => x.n === t.n);
      const where = `${name}#T${t.n}`;
      if (t.answer.kind === 'principal') {
        if (!samePrincipal(old?.answer, t.answer)) {
          // Stale: re-answered with words already on main, or answered under a date before Asked (or an
          // Asked that is no real date). A first answer with other words is not: the trailer naming it binds.
          const stale = staleAnswer(old, t);
          changes.push({ kind: 'answer', where, quote: t.answer.quote, date: t.answer.date, needsTurn: { kinds: [b.kind], brief: name, n: t.n }, ...(stale ? { stale: true } : {}), ...(older(old, t) ? { older: true } : {}), ...(early(t) ? { early: true } : {}) });
        }
      } else if ((t.answer.kind === 'lead' || t.answer.kind === 'void') && t.needs === ctx.principal) {
        const same = old?.answer.kind === t.answer.kind && old.answer.date === t.answer.date;
        if (same) continue;
        // Only a void rides on an earlier turn of the principal's answered in this landing; a lead answer never does.
        const earlier = t.answer.kind === 'void' && b.turns.some((x) => x.n < t.n && x.answer.kind === 'principal' && !samePrincipal(bTurns.find((y) => y.n === x.n)?.answer, x.answer));
        if (!earlier) changes.push({ kind: 'void-or-lead', where });
      } else if (t.answer.kind === 'none' && t.needs === ctx.principal && (old?.answer.kind === 'lead' || old?.answer.kind === 'void')) {
        // Blanked, the question would take a fresh answer again, which it could not while closed.
        changes.push({ kind: 'void-or-lead', where });
      }
    }
  }

  changes.push(...lineChanges(lineMap(br, ctx), lineMap(ar, ctx), oldWords).map((c) => {
    if (c.kind !== 'line-removed') return c;
    const file = c.where.endsWith('#in-force') ? c.where.slice(0, -'#in-force'.length) : null;
    const belongs = file === null ? { kinds: ['plan'] } : { kinds: ['scope', 'piece'], stream: streamOfFile.get(file) };
    return { ...c, fresh: freshBy, belongs };
  }));

  // scope_agreed and Live, over the streams and features of both sides: one set on `before` and
  // missing on `after` (renamed or deleted) is removed, the same as blanking it in place.
  const bStreams = new Map(br.streams.map((s) => [s.file, s]));
  const aStreams = new Map(ar.streams.map((s) => [s.file, s]));
  for (const file of new Set([...aStreams.keys(), ...bStreams.keys()])) {
    const s = aStreams.get(file) ?? bStreams.get(file);
    const old = bStreams.get(file)?.scope_agreed ?? null;
    const now = aStreams.get(file)?.scope_agreed ?? null;
    if ((now?.quote ?? null) !== (old?.quote ?? null) || (now?.date ?? null) !== (old?.date ?? null)) {
      // A scope dated before the one it replaces brings an earlier decision of the principal's back: nothing covers it.
      const stale = old !== null && now !== null && now.date < old.date;
      changes.push({ kind: 'scope', where: file, quote: now?.quote, date: now?.date, wasEmpty: old === null, needsTurn: { kinds: ['scope'], stream: s.stream }, planTurns: plan, fresh: freshBy, written, ...(stale ? { stale: true, older: true } : {}) });
    }
  }
  const bFeatures = featureMap(br);
  const aFeatures = featureMap(ar);
  for (const key of new Set([...aFeatures.keys(), ...bFeatures.keys()])) {
    const f = aFeatures.get(key) ?? bFeatures.get(key);
    const old = bFeatures.get(key)?.live ?? null;
    const now = aFeatures.get(key)?.live ?? null;
    if ((now?.quote ?? null) !== (old?.quote ?? null) || (now?.date ?? null) !== (old?.date ?? null)) {
      changes.push({
        kind: 'live', where: `${f.stream}/${f.feature}`, quote: now?.quote, date: now?.date,
        needsTurn: { kinds: ['go-live'], stream: f.stream, feature: f.feature },
        fresh: freshBy,
      });
    }
  }

  // the top page, the project file, decides
  const bTop = before.read(ctx.top);
  const aTop = after.read(ctx.top);
  const restOf = (text) => (text === null ? null : planSections(text).rest);
  if (maskTop(restOf(bTop), ctx) !== maskTop(restOf(aTop), ctx)) changes.push({ kind: 'top-page', where: ctx.top, needsTurn: needsFresh.needsTurn, fresh: freshBy });
  // The plan records (destination, roadmap, the milestones' two lines) are read by the project of the
  // landing on the landed tree when the landing moves the records' place, and by main's otherwise.
  // A move adds " (records moved)" to where.
  const landedCtx = wordsContext(after.read(PROJECT_FILE));
  const moved = landedCtx !== null && (landedCtx.root !== ctx.root || landedCtx.top !== ctx.top);
  const side = moved ? loadRecords(pinned(after, after.read(PROJECT_FILE))) : ar;
  const sideTop = moved ? landedCtx.top : ctx.top;
  const suffix = moved ? ' (records moved)' : '';
  const bPlan = planSections(bTop ?? '');
  const aPlan = planSections((moved ? after.read(sideTop) : aTop) ?? '');
  const ms = milestoneChanges(br, side, plan, suffix);
  const finishing = moved ? undefined : finishingOf(br, side, ms);
  for (const sec of ['destination', 'roadmap']) {
    if (bPlan[sec] === aPlan[sec]) continue;
    changes.push({
      kind: sec, where: `${sideTop}#${sec}${suffix}`, settles: sec, planTurns: plan,
      ...(sec === 'roadmap' && finishing ? { finishing } : {}),
    });
  }
  changes.push(...ms);
  // A landing that moves the records and fills a milestone line is refused whatever turns it carries:
  // nothing covers this kind, and the gate shows its line.
  if (moved) {
    for (const m of ms) {
      if (m.quote === undefined || !m.wasEmpty) continue;
      changes.push({
        kind: 'finished-and-moved', where: m.where, id: m.id,
        refusal: `${m.id} is finished in the landing that moves the records: finish it and move the records in two landings`,
      });
    }
  }
  if (before.read(PROJECT_FILE) !== after.read(PROJECT_FILE)) changes.push({ kind: 'settings', where: PROJECT_FILE, ...needsFresh });
  const bd = deciderMap(br);
  const ad = deciderMap(ar);
  const pieceStream = new Map();
  for (const s of br.streams) for (const f of s.features) for (const r of f.rows) if (!pieceStream.has(r.piece)) pieceStream.set(r.piece, s.stream);
  for (const [piece, decides] of bd) {
    if (decides === ctx.principal && ad.get(piece) !== ctx.principal) {
      changes.push({ kind: 'decides', where: piece, fresh: freshBy, belongs: { scope: pieceStream.get(piece), piece } });
    }
  }
  return changes;
}

// ---- matching ----

// A trailer whose value is not a string is skipped: it covers nothing and is not counted unused.
const wordsTrailers = (trailers, wctx) =>
  (trailers ?? []).filter((t) => t.key === wctx.trailer && typeof t.value === 'string').map((t) => ({ raw: t.value, parsed: readWordsTrailer(t.value) }));

// A turn-named trailer's turn, in `after`, when it is the principal's and says what the trailer quotes.
function validTurn(rec, parsed, wctx) {
  if (!parsed?.brief) return null;
  const b = briefMap(rec).get(parsed.brief);
  const t = b?.turns.find((x) => x.n === parsed.turn);
  if (!t || t.needs !== wctx.principal) return null;
  if (t.answer.kind !== 'principal' || t.answer.quote !== parsed.quote || t.answer.date !== parsed.date) return null;
  return { brief: b, turn: t };
}

// The trailer values a protected change can use: a turn-named trailer for a turn the principal answered in
// a brief not closed on `before` and closed on `after`.
export function protectedCovered(before, after, trailers) {
  const text = before.read(PROJECT_FILE);
  const wctx = wordsContext(text);
  if (wctx === null) return [];
  const ar = mainRecords(before, after);
  const br = mainRecords(before, before);
  const bb = briefMap(br);
  const old = staleSet(br);
  const used = [];
  for (const { raw, parsed } of wordsTrailers(trailers, wctx)) {
    if (!parsed?.brief) continue;
    // The principal's answer covers a guarded change only in the landing that closes its brief: open (or
    // absent) on `before`, closed on `after`. The words must be this turn's own: in place on `before`, or a
    // turn empty or absent there; the same words anywhere else on `before` are old.
    const prev = bb.get(parsed.brief);
    const where = prev?.turns.find((x) => x.n === parsed.turn);
    const inPlace = samePrincipal(where?.answer, { kind: 'principal', quote: parsed.quote, date: parsed.date });
    const closes = briefMap(ar).get(parsed.brief)?.state === 'closed';
    const turnOnAfter = validTurn(ar, parsed, wctx);
    const ok = turnOnAfter !== null && (inPlace || !beforeAsked(turnOnAfter.turn)) && prev?.state !== 'closed' && closes && (inPlace || wasEmpty(where) || !isStale(old, parsed.quote, parsed.date));
    if (ok && !used.includes(raw)) used.push(raw);
  }
  return used;
}

// ---- the naming rule ----

// Does a Protected: entry name this path? A file entry names the path it equals; a folder entry
// (ending in /) names every path under it that is not named file by file. `projects` is every
// project file whose file-by-file kinds count.
function entryNames(entry, path, projects, derived = [], sides = {}) {
  const e = norm(entry);
  const p = norm(path);
  if (e.endsWith('/')) return p.startsWith(e) && !projects.some((pr) => fileByFile(pr, path, derived, sides));
  return p === e;
}
const asProjects = (project) => [].concat(project ?? []).filter(Boolean);

// Which changed protected paths the turns on main name. A turn names a path when its trailer passes
// protectedCovered, the brief on main holds a turn with the same number and the same identity (so
// the same Protected: field), and one of its entries names the path. `project` is one project
// reading or a list of them (main's and the landed one).
export function namingCover(before, after, trailers, { project, changedProtected, derived = [], market = [] }) {
  const projects = asProjects(project);
  const sides = { market, before, after };
  const wctx = wordsContext(before.read(PROJECT_FILE));
  const named = new Map();
  const unmatched = [];
  const usedValues = [];
  const covering = protectedCovered(before, after, trailers);
  if (wctx === null || covering.length === 0) return { named, unnamed: [...changedProtected], unmatched, used: [] };
  const onMain = briefMap(mainRecords(before, before));
  const landed = briefMap(mainRecords(before, after));
  const seen = new Set();
  for (const { raw, parsed } of wordsTrailers(trailers, wctx)) {
    if (!covering.includes(raw) || !parsed?.brief) continue;
    const id = `${parsed.brief}#T${parsed.turn}`;
    const was = onMain.get(parsed.brief)?.turns.find((x) => x.n === parsed.turn);
    const now = landed.get(parsed.brief)?.turns.find((x) => x.n === parsed.turn);
    if (!was || !now || was.identity !== now.identity || !Array.isArray(now.protectedPaths)) continue;
    let names = false;
    for (const path of changedProtected) {
      if (now.protectedPaths.some((e) => entryNames(e, path, projects, derived, sides))) {
        names = true;
        if (!named.has(path)) named.set(path, []);
        if (!named.get(path).includes(id)) named.get(path).push(id);
      }
    }
    if (names && !usedValues.includes(raw)) usedValues.push(raw);
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of now.protectedPaths) {
      if (!changedProtected.some((path) => entryNames(e, path, projects, derived, sides))) unmatched.push({ turn: id, entry: e });
    }
  }
  unmatched.sort((a, b) => byCode(a.entry, b.entry) || byCode(a.turn, b.turn));
  return { named, unnamed: changedProtected.filter((p) => !named.has(p)), unmatched, used: usedValues };
}

// Does a trailer's turn on main name this path in its Protected: field? The caller passes only
// trailers that protectedCovered returned for the tree that will land, with the brief stamped closed.
export function namedOnMain(before, trailers, path) {
  const text = before.read(PROJECT_FILE);
  const wctx = wordsContext(text);
  if (wctx === null) return false;
  const project = readProject(text).value;
  const onMain = briefMap(mainRecords(before, before));
  for (const { parsed } of wordsTrailers(trailers, wctx)) {
    if (!parsed?.brief) continue;
    const t = onMain.get(parsed.brief)?.turns.find((x) => x.n === parsed.turn);
    if (Array.isArray(t?.protectedPaths) && t.protectedPaths.some((e) => entryNames(e, path, asProjects(project)))) return true;
  }
  return false;
}

// Does the trailer name a plan turn on main that names `name` and holds exactly these words?
function namedBy(c, parsed, name, quote, date) {
  const turn = parsed.brief ? c.planTurns?.get(`${parsed.brief}#T${parsed.turn}`) : undefined;
  return turn !== undefined && turn.names.includes(name) && turn.quote === quote && turn.date === date && parsed.quote === quote && parsed.date === date;
}

function covers(rec, c, parsed, wctx) {
  if (c.kind === 'void-or-lead' || !parsed) return false;
  const sameWords = parsed.quote === c.quote && parsed.date === c.date;
  switch (c.kind) {
    case 'answer':
      return !c.stale && sameWords && parsed.brief === c.needsTurn.brief && parsed.turn === c.needsTurn.n && validTurn(rec, parsed, wctx) !== null;
    case 'line':
      return !c.stale && sameWords && (!parsed.brief || validTurn(rec, parsed, wctx) !== null);
    case 'scope':
    case 'live': {
      if (c.stale || !sameWords || c.quote === undefined) return false;
      const v = validTurn(rec, parsed, wctx);
      if (!v) return false;
      const n = c.needsTurn;
      // a fresh answer; for a first scope, also a question asked and answered in this landing
      const key = `${parsed.brief}#T${parsed.turn}`;
      const given = c.fresh?.has(key) || (c.kind === 'scope' && c.wasEmpty === true && c.written?.has(key));
      if (n.kinds.includes(v.brief.kind) && v.brief.stream === n.stream && (n.feature === undefined || v.brief.feature === n.feature) && given) return true;
      // a plan turn on main naming `scope <stream>` settles a first scope
      return c.kind === 'scope' && c.wasEmpty === true && namedBy(c, parsed, `scope ${n.stream}`, c.quote, c.date);
    }
    case 'destination':
    case 'roadmap': {
      if (validTurn(rec, parsed, wctx) === null) return false;
      if (namedBy(c, parsed, c.settles, parsed.quote, parsed.date)) return true;
      const f = c.finishing;
      return f !== undefined && namedBy(c, parsed, f.settles, f.quote, f.date);
    }
    case 'accepted':
    case 'dropped':
      // the line holds the turn's words, was empty, and the milestone stood where the name allows
      return c.quote !== undefined && c.wasEmpty === true && c.placed === true && validTurn(rec, parsed, wctx) !== null && namedBy(c, parsed, c.settles, c.quote, c.date);
    case 'line-removed':
    case 'decides': {
      const f = c.fresh?.get(`${parsed.brief}#T${parsed.turn}`);
      if (!f || validTurn(rec, parsed, wctx) === null) return false;
      const b = c.belongs;
      if (b.kinds) return b.kinds.includes(f.kind) && (b.stream === undefined || f.stream === b.stream);
      return (f.kind === 'scope' && f.stream === b.scope) || (f.kind === 'piece' && f.piece === b.piece);
    }
    // the rest of the top page needs a fresh answer to a turn of a plan brief
    case 'top-page':
      return validTurn(rec, parsed, wctx) !== null && c.fresh?.get(`${parsed.brief}#T${parsed.turn}`)?.kind === 'plan';
    case 'settings':
      return validTurn(rec, parsed, wctx) !== null && (c.freshTurns ?? []).includes(`${parsed.brief}#T${parsed.turn}`);
    default:
      return false;
  }
}

// Which changes are left without the principal's words, and which trailers did nothing. `protectedUsed` holds
// the trailer values the protected check already used. With no project every change is uncovered.
export function coverage(changes, trailers, after, protectedUsed = [], wctx = null) {
  if (!wctx) return { uncovered: [...changes], unused: [] };
  const rec = loadRecords(pinned(after, wctx.projectText));
  const ts = wordsTrailers(trailers, wctx);
  const usedByProtected = new Set((protectedUsed ?? []).map((v) => String(v).trim()));
  const useful = new Set();
  const uncovered = [];
  for (const c of changes) {
    let done = false;
    ts.forEach((t, i) => {
      if (covers(rec, c, t.parsed, wctx)) {
        done = true;
        useful.add(i);
      }
    });
    if (!done) uncovered.push(c);
  }
  const unused = [];
  ts.forEach((t, i) => {
    if (!useful.has(i) && !usedByProtected.has(t.raw.trim())) unused.push(t.raw);
  });
  return { uncovered, unused };
}
