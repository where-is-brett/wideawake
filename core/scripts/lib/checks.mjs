// The record checks: what the readers report, plus every rule that needs more than one file.
// Every problem is "<path>: <what>"; an empty list means sound. Names and paths come from the
// project file through the records context.
import { loadRecords, settingFor, readSource } from './records.mjs';

export const WORD_LIMIT = 800;
export const DESTINATION_LIMIT = 100;
export const ROADMAP_LIMIT = 200;
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The line without the source the reader takes (the last one), when that source is the principal's.
function withoutSource(raw, ctx) {
  if (readSource(raw.trimEnd(), ctx).value?.kind !== 'principal') return raw;
  return raw.slice(0, raw.lastIndexOf(`(${ctx.principal}, "`));
}

// A value of the principal, wherever in a line it stands.
const valueMark = (ctx) => new RegExp(`\\(${escapeRe(ctx.principal)}, "|${escapeRe(ctx.principal)}, ".*", \\d{4}-\\d{2}-\\d{2}`);

// A value of the principal that shows only when the lines of one paragraph are read together, as a
// Markdown view reads them: null when `run` holds none. `run` is [{ line, raw }], none of which holds
// one by itself; the result is the line the value starts on and the joined text.
function joinedValue(run, mark) {
  let joined = '';
  const starts = [];
  for (const { line, raw } of run) {
    const part = raw.replace(/^[\s>]+/, '').replace(/\s+/g, ' ').trim();
    if (part === '') continue;
    if (joined !== '') joined += ' ';
    starts.push({ line, at: joined.length });
    joined += part;
  }
  const found = mark.exec(joined);
  if (found === null) return null;
  return { line: starts.findLast((s) => s.at <= found.index).line, text: joined };
}

// The lines a page shows other than as the reader reads them, in file order, as { line, text, why }:
// in the top page and a PRD (`kind` 'top' or 'prd'), a value of the principal inside a code fence, on
// one line or over the lines of a paragraph; in every record, a line holding "<!--".
export function shownWords(text, ctx, kind) {
  const mark = valueMark(ctx);
  const fences = kind === 'top' || kind === 'prd';
  const inFence = `has a ${ctx.principal} value inside a code fence`;
  const out = [];
  let fenced = false;
  let run = [];
  // The reader's fence may not be one to a Markdown view, which then joins the lines inside it.
  const endRun = () => {
    const hit = joinedValue(run, mark);
    if (hit !== null) out.push({ ...hit, why: inFence });
    run = [];
  };
  String(text ?? '').split(/\r?\n/).forEach((raw, i) => {
    const fence = /^\s*```/.test(raw);
    if (fence) fenced = !fenced;
    const inside = fences && fenced && !fence;
    // A line that holds a value is its own hit and ends the run, so a value split before or after it
    // is still new when the line itself already stands on main.
    const whole = inside && mark.test(raw);
    if (inside && raw.trim() !== '' && !whole) run.push({ line: i + 1, raw });
    else endRun();
    let why = null;
    if (whole) why = inFence;
    else if (raw.includes('<!--')) why = 'holds an HTML comment, which can hide a record';
    if (why !== null) out.push({ line: i + 1, text: raw, why });
  });
  endRun();
  return out.sort((a, b) => a.line - b.line);
}

// Problems for a principal value anywhere but a Holds or In force bullet's source, scope_agreed or a
// feature's Live line, and for any text between "## Features" and the first "### ". It reads the top
// page and stream PRDs; a milestone page has its own, smaller rule in misplacedPageWords.
function misplacedWords(file, text, ctx) {
  if (text === null) return [];
  const mark = valueMark(ctx);
  const msg = (n) => `line ${n} has a ${ctx.principal} value outside Holds or In force sources, scope_agreed and Live`;
  const out = [];
  const lines = text.split(/\r?\n/);
  // The reader trims trailing space, so "--- " opens and closes the front matter here too.
  let front = lines[0].trimEnd() === '---';
  let section = '';
  let inFeature = false;
  lines.forEach((raw, i) => {
    const n = i + 1;
    if (front) {
      if (i > 0 && raw.trimEnd() === '---') front = false;
      else if (/^scope_agreed:/.test(raw)) return;
      else if (mark.test(raw)) out.push(msg(n));
      return;
    }
    if (raw.startsWith('## ')) {
      section = raw.slice(3).trim();
      inFeature = false;
      return;
    }
    if (raw.startsWith('### ')) {
      if (section === 'Features') inFeature = true;
      return;
    }
    if (section === 'Features' && !inFeature && raw.trim() !== '') {
      out.push(`line ${n} is text between "## Features" and the first "### " feature heading`);
      return;
    }
    let rest = raw;
    if ((section === 'Holds for every stream' || section === 'In force') && raw.startsWith('- ')) rest = withoutSource(raw, ctx);
    else if (section === 'Features' && inFeature && /^Live:/.test(raw)) return;
    if (mark.test(rest)) out.push(msg(n));
  });
  return out;
}

// A milestone page: a principal value on its accepted: and dropped: front-matter lines and nowhere else.
function misplacedPageWords(text, ctx) {
  if (text === null) return [];
  const mark = valueMark(ctx);
  const out = [];
  let front = text.split(/\r?\n/)[0].trimEnd() === '---';
  text.split(/\r?\n/).forEach((raw, i) => {
    if (front) {
      if (i > 0 && raw.trimEnd() === '---') front = false;
      else if (/^(accepted|dropped):/.test(raw)) return;
    }
    if (mark.test(raw)) out.push(`line ${i + 1} has a ${ctx.principal} value outside accepted and dropped`);
  });
  return out;
}

export function checkRecords(tree) {
  const rec = loadRecords(tree);
  const problems = [...rec.problems];
  if (rec.ctx === null) return [...new Set(problems)].sort(byCode);
  const ctx = rec.ctx;
  const P = ctx.principal;
  const add = (file, msg) => problems.push(`${file}: ${msg}`);
  const AGREED = new RegExp(`^(lead|lead for ${escapeRe(P)}), \\d{4}-\\d{2}-\\d{2}, [0-9a-f]{7}$`);

  // Every row, with where it sits.
  const rows = [];
  for (const stream of rec.streams) {
    for (const feat of stream.features) {
      for (const row of feat.rows) rows.push({ stream, feat, row });
    }
  }
  const byPiece = new Map();
  for (const r of rows) {
    if (!byPiece.has(r.row.piece)) byPiece.set(r.row.piece, []);
    byPiece.get(r.row.piece).push(r);
  }

  // A piece name belongs to one stream.
  for (const [piece, list] of byPiece) {
    const files = [...new Set(list.map((r) => r.stream.file))].sort(byCode);
    if (files.length > 1) {
      const names = [...new Set(list.map((r) => r.stream.stream))].sort(byCode);
      add(files[0], `piece "${piece}" is in more than one stream: ${names.join(', ')}`);
    }
  }

  // Row by row.
  const cited = new Map(); // lower-cased design doc -> rows
  for (const { stream, feat, row } of rows) {
    const where = `feature "${feat.name}": piece "${row.piece}"`;
    if (row.designDoc) {
      if (tree.read(row.designDoc) === null) add(stream.file, `${where}: design doc "${row.designDoc}" does not exist`);
      const key = row.designDoc.toLowerCase();
      if (!cited.has(key)) cited.set(key, []);
      cited.get(key).push({ stream, row });
    }
    if (row.plan && tree.read(row.plan) === null) add(stream.file, `${where}: plan "${row.plan}" does not exist`);
    for (const name of row.replaces.split(',').map((s) => s.trim()).filter(Boolean)) {
      const target = byPiece.get(name);
      if (!target || !target.some((t) => t.row.status === 'replaced')) {
        add(stream.file, `${where}: replaces "${name}", which is not replaced`);
      }
    }
    for (const name of row.after) {
      if (!byPiece.has(name)) add(stream.file, `${where}: after "${name}" names no piece`);
    }
    if (row.agreed && !AGREED.test(row.agreed)) {
      add(stream.file, `${where}: Agreed "${row.agreed}" is not "lead, <date>, <sha7>" or "lead for ${P}, <date>, <sha7>"`);
    }
    if (row.status === 'next' || row.status === 'agreed') {
      const want = settingFor(rec.settings, 'decides', stream.stream, feat.key);
      if (want && want !== row.decides && (row.decides === P || row.decides === 'lead')) {
        add(stream.file, `${where}: Decides: ${row.decides}, but wideawake.yaml says ${want}`);
      }
    }
    if ((row.status === 'agreed' || row.status === 'landed') && row.decides === P) {
      const b = rec.briefs.find((x) => x.kind === 'piece' && x.piece === row.piece);
      if (!b) add(stream.file, `${where}: Decides: ${P}, but it has no piece brief (so no turn answered by ${P})`);
      else if (!b.turns.some((t) => t.answer.kind === 'principal')) add(stream.file, `${where}: Decides: ${P}, but its brief has no turn answered by ${P}`);
    }
  }

  // A design doc belongs to one row.
  for (const list of cited.values()) {
    if (list.length > 1) {
      const names = list.map((x) => x.row.piece).sort(byCode);
      add(list[0].stream.file, `design doc "${list[0].row.designDoc}" is cited by more than one row: ${names.join(', ')}`);
    }
  }

  // Briefs against the rows.
  const streamNames = new Set(rec.streams.map((s) => s.stream));
  for (const b of rec.briefs) {
    if (b.kind !== 'piece') continue;
    if (!b.stream || !b.piece || !b.feature) continue; // the reader already reported the missing key
    const mine = (byPiece.get(b.piece) || []).filter((r) => r.stream.stream === b.stream);
    if (!streamNames.has(b.stream)) {
      add(b.file, `its stream "${b.stream}" has no PRD`);
      continue;
    }
    if (mine.length === 0) {
      add(b.file, `piece "${b.piece}" has no row in stream "${b.stream}"`);
      continue;
    }
    if (!mine.some((r) => r.feat.key === b.feature)) add(b.file, `piece "${b.piece}" is not under feature "${b.feature}" in stream "${b.stream}"`);
    if (b.state === 'open' && mine.some((r) => r.row.status === 'landed')) add(b.file, `the brief is open but its piece "${b.piece}" is landed`);
  }

  // Briefs of a kind this project does not use: one problem per kind.
  for (const [kind, n] of Object.entries(rec.skipped)) {
    add(ctx.briefsDir, `${n} brief(s) of kind "${kind}" belong to an extra that is off`);
  }

  // Sources: specs of dead pieces, and (was ...) pointers.
  const lines = [
    ...rec.top.holds.map((l) => ({ file: ctx.top, label: 'Holds for every stream', l })),
    ...rec.streams.flatMap((s) => s.inForce.map((l) => ({ file: s.file, label: 'In force', l }))),
  ];
  for (const { file, label, l } of lines) {
    const src = l.source;
    if (!src) continue;
    if (src.kind === 'spec') {
      for (const r of rows) {
        if (r.row.designDoc.toLowerCase() === src.path.toLowerCase() && (r.row.status === 'replaced' || r.row.status === 'stopped')) {
          add(file, `${label}: "${l.text}" cites ${src.path}, whose piece "${r.row.piece}" is ${r.row.status}`);
        }
      }
    } else if (src.kind === 'was') {
      const text = tree.read(src.path);
      if (text === null) add(file, `${label}: "${l.text}" cites (was ${src.path}#${src.id}), but ${src.path} does not exist`);
      else {
        const n = text.split(`{#${src.id}}`).length - 1;
        if (n !== 1) add(file, `${label}: "${l.text}" cites "{#${src.id}}", which is in ${src.path} ${n} times, not once`);
      }
    }
  }

  // The principal's words only where they belong, read on the raw text of the top page and each stream PRD.
  for (const file of [ctx.top, ...rec.streams.map((s) => s.file)]) {
    for (const msg of misplacedWords(file, tree.read(file), ctx)) add(file, msg);
  }
  for (const m of rec.milestones) {
    for (const msg of misplacedPageWords(tree.read(m.file), ctx)) add(m.file, msg);
  }

  // A milestone still on the roadmap whose page is finished.
  if (rec.top.roadmap) {
    for (const [under, list] of [['Now', rec.top.roadmap.now], ['Next', rec.top.roadmap.next]]) {
      for (const e of list) {
        const file = `${ctx.milestonesDir}${e.id}.md`;
        const m = rec.milestones.find((x) => x.file === file);
        if (m && (m.accepted || m.dropped)) add(ctx.top, `Roadmap: milestone "${e.id}" is under ${under} and its page ${file} is finished`);
      }
    }
  }

  // The top page against the stream files.
  if (rec.top.words > WORD_LIMIT) add(ctx.top, `has ${rec.top.words} words; the limit is ${WORD_LIMIT}`);
  if (rec.top.destinationWords > DESTINATION_LIMIT) add(ctx.top, `Destination has ${rec.top.destinationWords} words; the limit is ${DESTINATION_LIMIT}`);
  if (rec.top.roadmapWords > ROADMAP_LIMIT) add(ctx.top, `Roadmap has ${rec.top.roadmapWords} words; the limit is ${ROADMAP_LIMIT}`);
  const files = new Set(rec.streams.map((s) => s.file));
  const listed = new Set(rec.top.streams.map((s) => `${ctx.streamsDir}${s.stream}.md`));
  for (const f of files) if (!listed.has(f)) add(f, `is not in the Streams table of ${ctx.top}`);
  for (const s of rec.top.streams) {
    const f = `${ctx.streamsDir}${s.stream}.md`;
    if (!files.has(f)) add(ctx.top, `stream "${s.stream}" has no file ${f}`);
  }

  return [...new Set(problems)].sort(byCode);
}
