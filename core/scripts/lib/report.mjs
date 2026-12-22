// The status report: status.json (the records as data) and status.md (the same for agents to read).
// Nothing here reads the clock or branches: the output is a function of the records alone.
import path from 'node:path';
import { loadRecords } from './records.mjs';

const FINISHED = new Set(['landed', 'stopped', 'replaced']);
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---- status.json ----

export function buildStatus(tree) {
  const rec = loadRecords(tree);
  const principal = rec.ctx ? rec.ctx.principal : '';

  const rows = [];
  for (const stream of rec.streams) {
    for (const feat of stream.features) for (const row of feat.rows) rows.push({ stream, feat, row });
  }
  const unfinished = (r) => !FINISHED.has(r.row.status);

  // A piece's landed date is the updated date of its closed piece brief.
  const landedOn = new Map();
  for (const b of rec.briefs) if (b.kind === 'piece' && b.state === 'closed') landedOn.set(b.piece, b.updated);
  const latestLanded = (list) => {
    let latest = '';
    for (const r of list) {
      const d = r.row.status === 'landed' ? landedOn.get(r.row.piece) : undefined;
      if (d && d > latest) latest = d;
    }
    return latest;
  };

  const streams = rec.streams.map((s) => ({
    stream: s.stream,
    summary: s.summary,
    state: s.state,
    scope_agreed: s.scope_agreed !== null,
    state_text: s.stateText,
    state_date: s.stateDate,
  }));

  const features = [];
  for (const s of rec.streams) {
    for (const f of s.features) {
      features.push({
        stream: s.stream,
        feature: f.name,
        key: f.key,
        why: f.why,
        state_line: f.stateLine,
        state_date: f.stateDate,
        live: f.live,
      });
    }
  }

  const pieces = rows.map(({ stream, feat, row }) => ({
    piece: row.piece,
    stream: stream.stream,
    feature: feat.key,
    status: row.status,
    decides: row.decides,
    after: row.after,
    agreed: row.agreed,
    design_doc: row.designDoc,
    plan: row.plan,
    replaces: row.replaces,
  }));

  const index = pieces
    .filter((p) => p.design_doc)
    .map((p) => ({
      date: (/^(\d{4}-\d{2}-\d{2})/.exec(path.posix.basename(p.design_doc)) || ['', ''])[1],
      stream: p.stream,
      feature: p.feature,
      piece: p.piece,
      design_doc: p.design_doc,
      status: p.status,
      replaces: p.replaces,
    }))
    .sort((a, b) => byCode(a.date, b.date) || byCode(a.piece, b.piece));

  // What each piece holds up: pieces not finished whose After chain reaches it, and itself.
  const dependents = new Map();
  for (const r of rows) {
    for (const a of r.row.after) {
      if (!dependents.has(a)) dependents.set(a, []);
      dependents.get(a).push(r);
    }
  }
  const holdsPiece = (piece) => {
    const seen = new Set([piece]);
    const todo = [piece];
    let n = 0;
    while (todo.length) {
      for (const r of dependents.get(todo.pop()) || []) {
        if (seen.has(r.row.piece)) continue;
        seen.add(r.row.piece);
        todo.push(r.row.piece);
        if (unfinished(r)) n++;
      }
    }
    return n + 1;
  };
  const holdsUp = (b) => {
    if (b.kind === 'piece') return holdsPiece(b.piece);
    if (b.kind === 'plan') return 1;
    if (b.kind === 'scope') return rows.filter((r) => r.stream.stream === b.stream && unfinished(r)).length + 1;
    return 0;
  };

  const principal_list = [];
  for (const b of rec.briefs) {
    for (const t of b.turns) {
      if (t.needs !== principal || t.answer.kind !== 'none') continue;
      principal_list.push({
        brief: b.brief,
        turn: `T${t.n}`,
        question: t.question,
        options: t.options,
        proposed: t.proposed,
        basis: t.basis,
        if_otherwise: t.ifOtherwise,
        meanwhile: t.meanwhile,
        asked: t.asked,
        ...(t.protectedPaths === null ? {} : { protected: t.protectedPaths }),
        ...(t.settles === null ? {} : { settles: t.settles }),
        where_this_sits: b.whereThisSits,
        what_it_is_for: b.whatItIsFor,
        holds_up: holdsUp(b),
      });
    }
  }
  principal_list.sort(
    (a, b) =>
      b.holds_up - a.holds_up ||
      byCode(a.asked, b.asked) ||
      byCode(a.brief, b.brief) ||
      Number(a.turn.slice(1)) - Number(b.turn.slice(1)),
  );

  const feed = { open: [], closed: [] };
  for (const b of rec.briefs) {
    if (b.state === 'open') {
      feed.open.push({
        brief: b.brief,
        kind: b.kind,
        stream: b.stream,
        feature: b.feature,
        piece: b.piece,
        updated: b.updated,
        turns: b.turns.map((t) => ({ n: t.n, question: t.question, needs: t.needs, asked: t.asked, answer: t.answer })),
      });
    } else if (b.state === 'closed') {
      const count = (k) => b.turns.filter((t) => t.answer.kind === k).length;
      feed.closed.push({
        brief: b.brief,
        closed: b.updated,
        turns: b.turns.length,
        principal: count('principal'),
        lead: count('lead'),
        void: count('void'),
      });
    }
  }

  const warnings = [];
  for (const s of rec.streams) {
    const late = latestLanded(rows.filter((r) => r.stream === s));
    if (late && s.stateDate && s.stateDate < late) warnings.push(`stale state: ${s.stream}`);
    for (const f of s.features) {
      const l = latestLanded(rows.filter((r) => r.feat === f));
      if (l && f.stateDate && f.stateDate < l) warnings.push(`stale state: ${s.stream}/${f.key}`);
    }
  }
  warnings.sort(byCode);

  const out = { streams, features, pieces, index, principal_list, feed, warnings };
  if (rec.ctx && (rec.top.destination !== null || rec.top.roadmap !== null)) out.plan = buildPlan(rec, rows);
  return out;
}

// ---- the plan block (only when the top page has a Destination or a Roadmap) ----

const isFinished = (m) => m.accepted !== null || m.dropped !== null;
const named = (m) => m !== '' && m !== 'none';

function buildPlan(rec, rows) {
  const road = rec.top.roadmap;
  const hasRoadmap = road !== null;
  const pagesById = new Map(rec.milestones.map((m) => [m.milestone, m]));
  const pieceBriefs = rec.briefs.filter((b) => b.kind === 'piece');
  const briefOf = new Map(pieceBriefs.map((b) => [b.piece, b]));
  const openPiece = (piece) => briefOf.get(piece)?.state === 'open';

  const nowEntry = hasRoadmap && road.now.length ? road.now[0] : null;
  const nextEntries = hasRoadmap ? road.next : [];
  const nowId = nowEntry ? nowEntry.id : null;

  let now = null;
  if (nowEntry) {
    const page = pagesById.get(nowEntry.id);
    const legs = page
      ? page.legs.map((l) => ({
          stream: l.stream,
          leg: l.leg,
          pieces: rows
            .filter((r) => r.stream.stream === l.stream && briefOf.get(r.row.piece)?.milestone === nowEntry.id)
            .map((r) => ({ piece: r.row.piece, status: r.row.status })),
        }))
      : [];
    now = { id: nowEntry.id, title: nowEntry.title, has_page: Boolean(page), legs, proof: page ? page.proof : '' };
  }
  const next = nextEntries.map((e) => ({ id: e.id, title: e.title, has_page: pagesById.has(e.id) }));
  const later = hasRoadmap ? [...road.later] : [];
  const done = rec.milestones
    .filter(isFinished)
    .map((m) => ({ id: m.milestone, title: m.title, date: (m.accepted ?? m.dropped).date, dropped: m.dropped !== null }))
    .sort((a, b) => byCode(b.date, a.date) || byCode(a.id, b.id));

  const designing = rows.filter((r) => r.row.status === 'next' && openPiece(r.row.piece));
  const inDesign = [...new Set(designing.map((r) => r.stream.stream))].sort(byCode);

  const warnings = [];
  if (hasRoadmap) {
    const limit = rec.ctx.designLimit;
    const pageOf = (id) => pagesById.get(id);
    const unfinished = rec.milestones.filter((m) => !isFinished(m));
    const byId = (a, b) => byCode(a.milestone, b.milestone);
    if (nowEntry) {
      for (const b of pieceBriefs.filter((x) => x.state === 'open' && x.milestone === '').sort((a, c) => byCode(a.brief, c.brief))) {
        warnings.push(`piece brief ${b.brief} names no milestone`);
      }
    }
    if (inDesign.length > limit) warnings.push(`${inDesign.length} areas in design, more than the limit of ${limit}: ${inDesign.join(', ')}`);
    if (nowEntry) {
      const p = pageOf(nowEntry.id);
      if (!p) warnings.push(`milestone ${nowEntry.id} is under Now and has no page`);
      else if (p.proof === '') warnings.push(`milestone ${nowEntry.id} names no proof`);
    }
    const streamNames = new Set(rec.top.streams.map((s) => s.stream));
    for (const m of [...unfinished].sort(byId)) {
      const bad = m.legs.map((l) => l.stream).filter((s) => !streamNames.has(s)).sort(byCode);
      for (const s of bad) warnings.push(`milestone ${m.milestone}: leg "${s}" is not a stream on the top page`);
    }
    if (!nowEntry) {
      const flying = rows
        .filter((r) => r.row.status === 'agreed' || (r.row.status === 'next' && openPiece(r.row.piece)))
        .map((r) => r.row.piece)
        .sort(byCode);
      if (flying.length) warnings.push(`pieces are in flight and Now is empty: ${flying.join(', ')}`);
    }
    for (const b of [...pieceBriefs].sort((a, c) => byCode(a.brief, c.brief))) {
      if (named(b.milestone) && !pagesById.has(b.milestone)) warnings.push(`brief ${b.brief} names milestone ${b.milestone}, which has no page`);
    }
    const listed = new Set([...road.now, ...nextEntries].map((e) => e.id));
    for (const m of [...unfinished].sort(byId)) {
      if (!listed.has(m.milestone)) warnings.push(`milestone ${m.milestone} is neither on the roadmap nor finished`);
    }
    const unchecked = [nowEntry, nextEntries[0] ?? null]
      .filter((e) => e && pageOf(e.id) && pageOf(e.id).check === '')
      .map((e) => e.id)
      .sort(byCode);
    for (const id of unchecked) warnings.push(`milestone ${id} has no check recorded`);
    const landed = rows
      .filter((r) => r.row.status === 'landed')
      .map((r) => ({ piece: r.row.piece, m: briefOf.get(r.row.piece)?.milestone ?? '' }))
      .filter((x) => named(x.m) && x.m !== nowId && !(pageOf(x.m) && isFinished(pageOf(x.m))))
      .sort((a, b) => byCode(a.piece, b.piece));
    for (const x of landed) warnings.push(`piece ${x.piece} has landed for milestone ${x.m}, which is not under Now and not finished`);
  }

  return { has_roadmap: hasRoadmap, destination: rec.top.destination, now, next, later, done, in_design: inDesign, warnings };
}

export function statusJsonText(tree) {
  return JSON.stringify(buildStatus(tree), null, 2) + '\n';
}

// ---- status.md ----

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

const orNone = (s) => (s === '' ? 'none' : s);

function planLines(p) {
  const out = ['## Plan', '', `Destination: ${p.destination === null || p.destination === '' ? 'none yet' : p.destination.split('\n').filter((l) => l.trim() !== '').join(' ')}`, ''];
  if (!p.has_roadmap) out.push('Now: No roadmap yet.');
  else if (p.now === null) out.push('Now: none');
  else {
    out.push(`Now: ${p.now.id}: ${p.now.title}`);
    for (const l of p.now.legs) {
      const pcs = l.pieces.map((x) => `${x.piece} ${x.status}`).join(', ');
      out.push(`- ${l.stream}: ${l.leg}${pcs ? ` (${pcs})` : ''}`);
    }
  }
  out.push(`Next: ${orNone(p.next.map((e) => `${e.id}: ${e.title}`).join('; '))}`);
  out.push(`Later: ${orNone(p.later.join('; '))}`);
  out.push(`Done: ${orNone(p.done.map((d) => `${d.id} (${d.dropped ? 'dropped' : 'accepted'} ${d.date})`).join('; '))}`);
  out.push(`In design: ${orNone(p.in_design.join(', '))}`);
  out.push('', '### Plan warnings', '');
  if (p.warnings.length) for (const w of p.warnings) out.push(`- ${w}`);
  else out.push('None.');
  return out;
}

export function renderStatusMd(status) {
  const out = ['# Status', '', 'Generated by `scripts/status` from the records. Do not edit.', '', '## Warnings', ''];
  if (status.warnings.length) for (const w of status.warnings) out.push(`- ${w}`);
  else out.push('None.');
  out.push('', '## Streams', '');
  for (const s of status.streams) out.push(`- ${s.stream} (${s.state}): ${s.summary} ${s.state_text}`.trimEnd());
  for (const s of status.streams) {
    out.push('', `### ${s.stream}`, '');
    for (const f of status.features.filter((x) => x.stream === s.stream)) out.push(`- ${f.feature}: ${f.state_line}`);
    out.push('', '| Piece | Feature | Status | Decides | After | Design doc |', '|---|---|---|---|---|---|');
    for (const p of status.pieces.filter((x) => x.stream === s.stream)) {
      out.push(`| ${cell(p.piece)} | ${cell(p.feature)} | ${p.status} | ${p.decides} | ${cell(p.after.join(', '))} | ${cell(p.design_doc)} |`);
    }
  }
  out.push('', '## Index of design docs', '');
  if (status.index.length) {
    out.push('| Date | Stream | Feature | Piece | Design doc | Status | Replaces |', '|---|---|---|---|---|---|---|');
    for (const i of status.index) {
      out.push(`| ${i.date} | ${cell(i.stream)} | ${cell(i.feature)} | ${cell(i.piece)} | ${cell(i.design_doc)} | ${i.status} | ${cell(i.replaces)} |`);
    }
  } else out.push('None.');
  if (status.plan) {
    const at = out.indexOf('## Streams');
    out.splice(at, 0, ...planLines(status.plan), '');
  }
  return out.join('\n') + '\n';
}
