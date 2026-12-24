// Readers of the records: the top page, stream PRDs, briefs and milestone pages. Settings come from the project file.
// Every reader returns { value, problems }; problems are strings prefixed with the file path;
// no reader throws on bad input. Lines are split on \r?\n and trailing spaces are trimmed.
// Every path, section title and name comes from ctx (see recordsContext), never from this file.
import path from 'node:path';
import { loadProject } from './project.mjs';
import { registryFor } from './kinds.mjs';
import { norm } from './protected.mjs';

export { readSettings, settingFor } from './settings.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const STREAM_KEYS = ['stream', 'summary', 'state', 'scope_agreed'];
const STREAM_STATES = ['proposed', 'active', 'paused', 'done'];
const STREAM_SECTIONS = ['State', 'What it is', 'Not in this stream', 'Needs from other streams', 'In force', 'Features'];
const PIECE_HEADER = ['Piece', 'Status', 'Decides', 'After', 'Agreed', 'Design doc', 'Plan', 'Replaces'];
const ROW_STATUSES = ['next', 'agreed', 'landed', 'stopped', 'replaced'];
const MILESTONE_KEYS = ['milestone', 'accepted', 'dropped'];
const MILESTONE_SECTIONS = ['Path', 'Legs', 'Joins', 'Proof', 'Unknowns', 'Check', 'Result', 'Review'];
const BRIEF_KEYS = ['brief', 'kind', 'stream', 'feature', 'piece', 'state', 'updated'];
const BRIEF_OPTIONAL_KEYS = ['milestone'];
const BRIEF_SECTIONS = ['Where this sits', 'What it is for', 'Turns'];
const TURN_LABELS = ['Needs', 'Options', 'Proposed', 'Basis', 'If otherwise', 'Meanwhile', 'Asked', 'Answer'];

// A turn's optional "- Protected:" line: entries are split on "; ". Returns a short fixed reason
// when one entry is not allowed, else null.
export function protectedEntryProblem(entry) {
  const e = String(entry);
  return rawEntryProblem(e) ?? (norm(e) === e ? null : rawEntryProblem(norm(e)));
}

function rawEntryProblem(e) {
  if (e === '') return 'is empty';
  if (e.includes(';')) return 'has a semicolon';
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(e) || e.includes(String.fromCodePoint(0xa0))) return 'has a control or invisible character';
  if (e !== e.trim()) return 'has a space at its start or end';
  if (e.includes('\\')) return 'has a backslash';
  if (e.startsWith('/')) return 'starts with a slash';
  if (e.split('/').some((s) => s === '.' || s === '..')) return 'has a "." or ".." segment';
  if (e === '**') return 'would protect every path';
  if (/[*?[{]/.test(e)) return 'has a glob character';
  return null;
}

// A turn's optional "- Settles:" line: entries are split on ", ". Returns the reason an entry is
// not allowed, else null.
export function settlesEntryProblem(entry) {
  const e = String(entry);
  if (e === 'destination' || e === 'roadmap') return null;
  const m = /^(scope|accept|drop) (.+)$/.exec(e);
  if (m && NAME.test(m[2])) return null;
  return 'is not destination, roadmap, scope <stream>, accept <milestone> or drop <milestone>';
}

const at = (file, msg) => (file ? `${file}: ${msg}` : msg);
const splitLines = (text) => String(text ?? '').split(/\r?\n/).map((l) => l.trimEnd());
const stripTicks = (s) => s.replace(/^`(.*)`$/, '$1');
// For a text kept as it stands in its line; every other text is trimmed, which drops the mark too.
const dropMark = (s) => s.replace(/^\uFEFF+/, '');
export const baseName = (file) => path.posix.basename(String(file || '')).replace(/\.[^.]*$/, '');
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The values every reader needs, from the project (see Project in project.mjs).
export function recordsContext(project) {
  const root = project.records.root;
  return {
    principal: project.principal.name,
    deciders: [project.principal.name, 'lead'],
    root,
    top: `${root}/${project.records.top_page}`,
    streamsDir: `${root}/streams/`,
    briefsDir: `${root}/briefs/`,
    milestonesDir: `${root}/milestones/`,
    specs: project.records.specs,
    plans: project.records.plans,
    settings: { ahead: project.ahead, decides: project.decides },
    briefKinds: registryFor(project).briefKinds,
    designLimit: Number(project.planning?.design_limit ?? '3'),
  };
}

const principalValueRe = (ctx) => new RegExp(`^${escapeRe(ctx.principal)}, "(.+)", (\\d{4}-\\d{2}-\\d{2})$`);

export function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function countWords(text) {
  const kept = [];
  let fenced = false;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) kept.push(line);
  }
  return kept.join('\n').split(/\s+/).filter(Boolean).length;
}

export function readPrincipalValue(s, ctx) {
  const m = principalValueRe(ctx).exec(String(s ?? '').trim());
  return { value: m ? { quote: m[1], date: m[2] } : null, problems: [] };
}

// ---- sources ----

function findSource(line, ctx) {
  const t = String(line ?? '').trimEnd();
  // The source is the last group: a principal source starts at the last `(<name>, "`.
  const open = t.lastIndexOf(`(${ctx.principal}, "`);
  if (open >= 0) {
    const m = new RegExp(`^\\(${escapeRe(ctx.principal)}, "(.+)", (\\d{4}-\\d{2}-\\d{2})\\)$`).exec(t.slice(open));
    if (m) return { source: { kind: 'principal', quote: m[1], date: m[2] }, text: t.slice(0, open).trimEnd() };
  }
  const others = [
    [/\(specs\/([A-Za-z0-9._-]+\.md)\)$/, (m) => ({ kind: 'spec', path: `${ctx.specs}/${m[1]}` })],
    [/\(lead, (\d{4}-\d{2}-\d{2})\)$/, (m) => ({ kind: 'lead', date: m[1] })],
    [/\(was ((?:features|history)\/[^\s()#]+)#([^\s()#]+)\)$/, (m) => ({ kind: 'was', path: `${ctx.root}/${m[1]}`, id: m[2] })],
  ];
  for (const [re, make] of others) {
    const m = re.exec(t);
    if (m) return { source: make(m), text: t.slice(0, m.index).trimEnd() };
  }
  return null;
}

export function readSource(line, ctx) {
  const f = findSource(line, ctx);
  return { value: f ? f.source : null, problems: f ? [] : ['no source at the end of the line'] };
}

// ---- front matter ----

// `optional` keys may be absent; when present they are read like the required ones.
function frontMatter(lines, keys, file, optional = []) {
  const problems = [];
  const fields = {};
  if (lines[0] !== '---') {
    problems.push(at(file, 'no front matter (the first line must be ---)'));
    return { fields, problems, end: -1 };
  }
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === '---') {
      end = i;
      break;
    }
    if (lines[i] === '') continue;
    const m = /^([A-Za-z0-9_-]+):(.*)$/.exec(lines[i]);
    if (!m) {
      problems.push(at(file, `front matter line ${i + 1} is not "key: value"`));
      continue;
    }
    const key = m[1];
    if (!keys.includes(key) && !optional.includes(key)) problems.push(at(file, `front matter key "${key}" is unknown`));
    else if (Object.hasOwn(fields, key)) problems.push(at(file, `front matter key "${key}" is repeated`));
    else fields[key] = m[2].trim();
  }
  if (end < 0) problems.push(at(file, 'front matter is not closed with ---'));
  for (const k of keys) if (!Object.hasOwn(fields, k)) problems.push(at(file, `front matter key "${k}" is missing`));
  return { fields, problems, end };
}

export function readFrontMatter(text, keys, file = '', optional = []) {
  const lines = splitLines(text);
  const fm = frontMatter(lines, keys, file, optional);
  const body = fm.end >= 0 ? lines.slice(fm.end + 1).join('\n') : lines.join('\n');
  return { value: { fields: fm.fields, body }, problems: fm.problems };
}

// ---- headings, bullets, tables ----

// `## ` sections from index `from`: [{ name, line, end }] (end exclusive); fenced code is skipped.
function sectionsOf(lines, from, marker = '## ') {
  const out = [];
  let fenced = false;
  for (let i = from; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) {
      fenced = !fenced;
      continue;
    }
    if (!fenced && lines[i].startsWith(marker) && lines[i].length > marker.length) {
      out.push({ name: lines[i].slice(marker.length).trim(), line: i, end: lines.length });
    }
  }
  return out;
}

function closeSections(secs, limit) {
  for (let i = 0; i < secs.length; i++) secs[i].end = i + 1 < secs.length ? secs[i + 1].line : limit;
  return secs;
}

function checkSections(secs, expected, file) {
  const problems = [];
  const seen = [];
  for (const s of secs) {
    if (!expected.includes(s.name)) problems.push(at(file, `unknown section "${s.name}" (line ${s.line + 1})`));
    else if (seen.includes(s.name)) problems.push(at(file, `section "${s.name}" appears more than once`));
    else seen.push(s.name);
  }
  for (const e of expected) if (!seen.includes(e)) problems.push(at(file, `section "${e}" is missing`));
  const order = seen.map((n) => expected.indexOf(n));
  if (order.some((v, i) => i > 0 && v < order[i - 1])) problems.push(at(file, `sections are out of order (expected ${expected.join(', ')})`));
  return problems;
}

function checkTitle(lines, from, file) {
  for (let i = from; i < lines.length; i++) {
    if (lines[i] === '') continue;
    return /^# \S/.test(lines[i]) ? [] : [at(file, 'the first line after the front matter must be a "# " title')];
  }
  return [at(file, 'the file has no "# " title')];
}

function bulletsIn(lines, from, to, file, label, ctx) {
  const out = [];
  const problems = [];
  for (let i = from; i < to; i++) {
    if (lines[i] === '') continue;
    if (!lines[i].startsWith('- ')) {
      problems.push(at(file, `${label}: line ${i + 1} is not a "- " bullet`));
      continue;
    }
    const f = findSource(lines[i], ctx);
    if (!f) {
      problems.push(at(file, `${label}: line ${i + 1} has no source at its end`));
      out.push({ text: lines[i].slice(2).trim(), source: null });
    } else {
      out.push({ text: f.text.slice(2).trim(), source: f.source });
    }
  }
  return { lines: out, problems };
}

const cellsOf = (line) => {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
};

// One table with the exact header, between lines [from, to). Rows carry their 1-based file line.
function tableIn(lines, from, to, header, file, label) {
  const problems = [];
  const rows = [];
  let blocks = 0;
  let i = from;
  while (i < to) {
    if (!lines[i].startsWith('|')) {
      i++;
      continue;
    }
    blocks++;
    let j = i;
    while (j < to && lines[j].startsWith('|')) j++;
    if (blocks > 1) {
      problems.push(at(file, `${label}: more than one table (line ${i + 1})`));
    } else {
      const head = cellsOf(lines[i]);
      if (head.length !== header.length || head.some((c, k) => c !== header[k])) {
        problems.push(at(file, `${label}: the table header (line ${i + 1}) is not "| ${header.join(' | ')} |"`));
      } else if (!(i + 1 < j && /^\|[\s:|-]+$/.test(lines[i + 1]) && lines[i + 1].includes('-'))) {
        problems.push(at(file, `${label}: the table has no separator line after its header`));
      } else {
        for (let k = i + 2; k < j; k++) {
          const cells = cellsOf(lines[k]);
          if (cells.length !== header.length) {
            problems.push(at(file, `${label}: row on line ${k + 1} has ${cells.length} cells, expected ${header.length}`));
          } else {
            rows.push({ cells, line: k + 1 });
          }
        }
      }
    }
    i = j;
  }
  return { rows, problems, found: blocks > 0 };
}

// ---- the top page ----

const PLAN_SECTIONS = ['Destination', 'Roadmap'];
const ROADMAP_PARTS = ['Now', 'Next', 'Later'];

// The raw text of the top page's two optional sections and the rest of the page. Sections are found
// as the reader finds them (over the trimmed lines) and cut from the lines split on "\n" only, so
// a "\r" or a trailing space stays in the texts. A section named twice is cut twice and joined.
export function planSections(text) {
  const raw = String(text ?? '').split('\n');
  const secs = closeSections(sectionsOf(splitLines(text), 0), raw.length);
  const cut = new Set();
  const texts = { Destination: [], Roadmap: [] };
  for (const s of secs) {
    if (!PLAN_SECTIONS.includes(s.name)) continue;
    texts[s.name].push(raw.slice(s.line, s.end).join('\n'));
    for (let i = s.line; i < s.end; i++) cut.add(i);
  }
  return {
    destination: texts.Destination.join('\n'),
    roadmap: texts.Roadmap.join('\n'),
    rest: raw.filter((_, i) => !cut.has(i)).join('\n'),
  };
}

const bodyWords = (sectionText) => countWords(sectionText.split('\n').slice(1).join('\n'));

// The Roadmap section [from, to): `### Now`, `### Next`, `### Later`, each once, in that order.
function readRoadmap(lines, sec, file, problems) {
  const out = { now: [], next: [], later: [] };
  const heads = closeSections(sectionsOf(lines.slice(0, sec.end), sec.line + 1, '### '), sec.end);
  const names = heads.map((h) => h.name);
  if (names.length !== 3 || names.some((n, i) => n !== ROADMAP_PARTS[i])) {
    problems.push(at(file, 'Roadmap: the sub-headings must be ### Now, ### Next, ### Later, each once, in that order'));
  }
  const firstHead = heads.length ? heads[0].line : sec.end;
  for (let i = sec.line + 1; i < firstHead; i++) {
    if (lines[i] !== '') problems.push(at(file, `Roadmap: line ${i + 1} is not under ### Now, ### Next or ### Later`));
  }
  for (const h of heads) {
    if (!ROADMAP_PARTS.includes(h.name)) continue;
    for (let i = h.line + 1; i < h.end; i++) {
      const line = lines[i];
      if (line === '') continue;
      if (line !== '-' && !line.startsWith('- ')) {
        problems.push(at(file, `Roadmap: line ${i + 1} is not a "- " bullet`));
        continue;
      }
      const text = line.slice(2);
      if (h.name === 'Later') {
        const later = dropMark(text);
        if (later === '') problems.push(at(file, `Roadmap: Later: line ${i + 1} is empty`));
        else out.later.push(later);
        continue;
      }
      const m = /^([a-z0-9]+(?:-[a-z0-9]+)*): (\S.*)$/.exec(text);
      if (!m) {
        problems.push(at(file, `Roadmap: ${h.name}: line ${i + 1} is not "- <id>: <title>"`));
        continue;
      }
      out[h.name.toLowerCase()].push({ id: m[1], title: m[2], text, line: i + 1 });
    }
  }
  if (out.now.length > 1) problems.push(at(file, 'Roadmap: Now holds more than one milestone'));
  const seen = new Set();
  const repeated = new Set();
  for (const e of [...out.now, ...out.next]) {
    if (e.id === 'none') problems.push(at(file, 'Roadmap: "none" is not a milestone id'));
    if (seen.has(e.id) && !repeated.has(e.id)) {
      repeated.add(e.id);
      problems.push(at(file, `Roadmap: milestone "${e.id}" is listed more than once`));
    }
    seen.add(e.id);
  }
  return out;
}

export function readTopPage(text, ctx, file = ctx.top) {
  const order = ['What it is', 'Destination', 'Roadmap', 'Holds for every stream', 'Streams', `What is ${ctx.principal}'s`];
  const lines = splitLines(text);
  const problems = [];
  const plan = planSections(text);
  const value = {
    sections: [], holds: [], streams: [], words: countWords(plan.rest),
    destination: null, roadmap: null,
    destinationWords: plan.destination ? bodyWords(plan.destination) : 0,
    roadmapWords: plan.roadmap ? bodyWords(plan.roadmap) : 0,
  };
  if (lines[0] === '---') problems.push(at(file, 'the top page has no front matter'));
  problems.push(...checkTitle(lines, 0, file));
  const secs = closeSections(sectionsOf(lines, 0), lines.length);
  const sections = order.filter((n) => !PLAN_SECTIONS.includes(n) || secs.some((s) => s.name === n));
  problems.push(...checkSections(secs, sections, file));
  value.sections = secs.map((s) => s.name);
  for (const s of secs) {
    if (s.name === 'Destination' && value.destination === null) {
      value.destination = lines.slice(s.line + 1, s.end).join('\n').trim();
    } else if (s.name === 'Roadmap' && value.roadmap === null) {
      value.roadmap = readRoadmap(lines, s, file, problems);
    } else if (s.name === 'Holds for every stream') {
      const b = bulletsIn(lines, s.line + 1, s.end, file, 'Holds for every stream', ctx);
      value.holds = b.lines;
      problems.push(...b.problems);
    } else if (s.name === 'Streams') {
      const t = tableIn(lines, s.line + 1, s.end, ['Stream', 'Summary', 'PRD'], file, 'Streams');
      problems.push(...t.problems);
      if (!t.found) problems.push(at(file, 'Streams: there is no table'));
      for (const r of t.rows) {
        const [stream, summary, prdCell] = r.cells;
        const prd = stripTicks(prdCell);
        if (!NAME.test(stream)) problems.push(at(file, `Streams: line ${r.line}: "${stream}" is not a stream name`));
        else if (prd !== `${ctx.streamsDir}${stream}.md`) problems.push(at(file, `Streams: line ${r.line}: the PRD of "${stream}" must be ${ctx.streamsDir}${stream}.md`));
        value.streams.push({ stream, summary, prd });
      }
    }
  }
  return { value, problems };
}

// ---- streams ----

export function readStream(text, file, ctx) {
  const lines = splitLines(text);
  const fm = frontMatter(lines, STREAM_KEYS, file);
  const problems = [...fm.problems];
  const f = fm.fields;
  const value = {
    stream: f.stream ?? '',
    summary: f.summary ?? '',
    state: f.state ?? '',
    scope_agreed: null,
    stateText: '',
    stateDate: '',
    inForce: [],
    features: [],
  };
  if (f.stream !== undefined && f.stream !== baseName(file)) problems.push(at(file, `front matter "stream" is "${f.stream}", not the file name "${baseName(file)}"`));
  if (f.state !== undefined && !STREAM_STATES.includes(f.state)) problems.push(at(file, `state "${f.state}" is not one of ${STREAM_STATES.join(', ')}`));
  if (f.scope_agreed) {
    const b = readPrincipalValue(f.scope_agreed, ctx).value;
    if (!b) problems.push(at(file, `scope_agreed is neither empty nor a ${ctx.principal} value`));
    value.scope_agreed = b;
  }
  const from = fm.end + 1;
  problems.push(...checkTitle(lines, from, file));
  const secs = closeSections(sectionsOf(lines, from), lines.length);
  problems.push(...checkSections(secs, STREAM_SECTIONS, file));
  for (const s of secs) {
    const body = lines.slice(s.line + 1, s.end);
    if (s.name === 'State') {
      value.stateText = dropMark(body.filter(Boolean).join(' '));
      const dates = value.stateText.match(/\d{4}-\d{2}-\d{2}/g);
      if (dates) value.stateDate = dates[dates.length - 1];
      else problems.push(at(file, 'the State section holds no date'));
    } else if (s.name === 'In force') {
      const b = bulletsIn(lines, s.line + 1, s.end, file, 'In force', ctx);
      value.inForce = b.lines;
      problems.push(...b.problems);
    } else if (s.name === 'Features') {
      readFeatures(lines, s, file, value, problems, ctx);
    }
  }
  return { value, problems };
}

// A milestone page: front matter, a title, eight sections, and a Legs table.
export function readMilestone(text, file, ctx) {
  const lines = splitLines(text);
  const fm = frontMatter(lines, MILESTONE_KEYS, file);
  const problems = [...fm.problems];
  const f = fm.fields;
  const name = baseName(file);
  const value = {
    milestone: f.milestone ?? '',
    accepted: null,
    dropped: null,
    title: '',
    path: '',
    legs: [],
    joins: '',
    proof: '',
    unknowns: '',
    check: '',
    result: '',
    review: '',
  };
  if (f.milestone !== undefined && f.milestone !== name) problems.push(at(file, `front matter "milestone" is "${f.milestone}", not the file name "${name}"`));
  // The file name and the value, each once, when it is not in the id grammar ("none" is one that is).
  const badIds = [];
  for (const id of [name, f.milestone]) {
    if (id === undefined || badIds.includes(id)) continue;
    if (id === 'none' || !NAME.test(id)) badIds.push(id);
  }
  for (const id of badIds) problems.push(at(file, `"${id}" is not a milestone id`));
  for (const key of ['accepted', 'dropped']) {
    if (f[key]) {
      const b = readPrincipalValue(f[key], ctx).value;
      if (!b) problems.push(at(file, `${key} is neither empty nor a ${ctx.principal} value`));
      value[key] = b;
    }
  }
  if (f.accepted && f.dropped) problems.push(at(file, 'accepted and dropped are both filled'));
  const from = fm.end + 1;
  problems.push(...checkTitle(lines, from, file));
  for (let i = from; i < lines.length; i++) {
    if (lines[i] === '') continue;
    if (/^# \S/.test(lines[i])) value.title = lines[i].slice(2).trim();
    break;
  }
  const secs = closeSections(sectionsOf(lines, from), lines.length);
  problems.push(...checkSections(secs, MILESTONE_SECTIONS, file));
  const keyOf = { Path: 'path', Joins: 'joins', Proof: 'proof', Unknowns: 'unknowns', Check: 'check', Result: 'result', Review: 'review' };
  for (const s of secs) {
    if (s.name === 'Legs') {
      const t = tableIn(lines, s.line + 1, s.end, ['Stream', 'Leg'], file, 'Legs');
      problems.push(...t.problems);
      if (!t.found) problems.push(at(file, 'Legs: there is no table'));
      for (const row of t.rows) {
        if (!NAME.test(row.cells[0])) problems.push(at(file, `Legs: line ${row.line}: "${row.cells[0]}" is not a stream name`));
        value.legs.push({ stream: row.cells[0], leg: row.cells[1], line: row.line });
      }
    } else if (keyOf[s.name] && value[keyOf[s.name]] === '') {
      value[keyOf[s.name]] = dropMark(lines.slice(s.line + 1, s.end).filter(Boolean).join('\n'));
    }
  }
  return { value, problems };
}

function readFeatures(lines, sec, file, value, problems, ctx) {
  const heads = closeSections(sectionsOf(lines.slice(0, sec.end), sec.line + 1, '### '), sec.end);
  const keys = new Set();
  const pieces = new Set();
  for (const h of heads) {
    const label = `feature "${h.name}"`;
    const key = slug(h.name);
    if (!key) problems.push(at(file, `${label}: the name has no letters or digits`));
    if (keys.has(key)) problems.push(at(file, `duplicate feature key "${key}" (${label})`));
    keys.add(key);
    const feat = { name: h.name, key, why: '', stateLine: '', stateDate: '', live: null, rows: [] };
    const seen = {};
    for (let i = h.line + 1; i < h.end; i++) {
      const m = /^(Why|State|Live):\s*(.*)$/.exec(lines[i]);
      if (!m) continue;
      if (seen[m[1]]) {
        problems.push(at(file, `${label}: "${m[1]}:" appears more than once`));
        continue;
      }
      seen[m[1]] = true;
      const v = m[2].trim();
      if (m[1] === 'Why') {
        feat.why = v;
        if (!v) problems.push(at(file, `${label}: "Why:" is empty`));
      } else if (m[1] === 'State') {
        feat.stateLine = v;
        const d = /(\d{4}-\d{2}-\d{2})$/.exec(v);
        if (d) feat.stateDate = d[1];
        else problems.push(at(file, `${label}: "State:" must end with a date`));
      } else if (v) {
        feat.live = readPrincipalValue(v, ctx).value;
        if (!feat.live) problems.push(at(file, `${label}: "Live:" is neither empty nor a ${ctx.principal} value`));
      }
    }
    for (const k of ['Why', 'State', 'Live']) if (!seen[k]) problems.push(at(file, `${label}: "${k}:" is missing`));
    const t = tableIn(lines, h.line + 1, h.end, PIECE_HEADER, file, label);
    problems.push(...t.problems);
    if (!t.found) problems.push(at(file, `${label}: there is no piece table`));
    for (const r of t.rows) {
      const [piece, status, decides, after, agreed, designDoc, plan, replaces] = r.cells;
      const where = `${label}: line ${r.line}`;
      if (!NAME.test(piece)) problems.push(at(file, `${where}: "${piece}" is not a piece name`));
      else if (pieces.has(piece)) problems.push(at(file, `${where}: piece "${piece}" appears more than once in the stream`));
      pieces.add(piece);
      if (!ROW_STATUSES.includes(status)) problems.push(at(file, `${where}: status "${status}" is not one of ${ROW_STATUSES.join(', ')}`));
      if (!ctx.deciders.includes(decides)) problems.push(at(file, `${where}: decides "${decides}" is not ${ctx.principal} or lead`));
      feat.rows.push({
        piece,
        status,
        decides,
        after: after.split(',').map((s) => s.trim()).filter(Boolean),
        agreed,
        designDoc: stripTicks(designDoc),
        plan: stripTicks(plan),
        replaces: stripTicks(replaces),
        line: r.line,
      });
    }
    value.features.push(feat);
  }
}

// ---- briefs ----

export function readBrief(text, file, ctx) {
  const lines = splitLines(text);
  const fm = frontMatter(lines, BRIEF_KEYS, file, BRIEF_OPTIONAL_KEYS);
  const problems = [...fm.problems];
  const f = fm.fields;
  const value = {
    brief: f.brief ?? '',
    kind: f.kind ?? '',
    stream: f.stream ?? '',
    feature: f.feature ?? '',
    piece: f.piece ?? '',
    milestone: f.milestone ?? '',
    state: f.state ?? '',
    updated: f.updated ?? '',
    whereThisSits: '',
    whatItIsFor: '',
    turns: [],
  };
  const name = baseName(file);
  if (f.brief !== undefined && f.brief !== name) problems.push(at(file, `front matter "brief" is "${f.brief}", not the file name "${name}"`));
  if (f.kind !== undefined && !ctx.briefKinds.includes(f.kind)) problems.push(at(file, `kind "${f.kind}" is not one of ${ctx.briefKinds.join(', ')}`));
  if (f.state !== undefined && !['open', 'closed'].includes(f.state)) problems.push(at(file, `state "${f.state}" is not open or closed`));
  if (f.updated !== undefined && !DATE.test(f.updated)) problems.push(at(file, `updated "${f.updated}" is not a date`));
  if (f.kind === 'piece') {
    if (f.piece !== name) problems.push(at(file, `a piece brief is named for its piece; "${name}" is not "${f.piece}"`));
    if (!f.stream) problems.push(at(file, 'a piece brief names its stream'));
    if (!f.feature) problems.push(at(file, 'a piece brief names its feature'));
  } else if (f.kind === 'scope') {
    if (name !== `scope-${f.stream}`) problems.push(at(file, `a scope brief is named scope-<stream>; "${name}" is not "scope-${f.stream}"`));
  } else if (f.kind === 'plan') {
    if (f.stream || f.feature || f.piece) problems.push(at(file, 'a plan brief names no stream, feature or piece'));
  }
  if (f.milestone !== undefined) {
    if (f.milestone !== 'none' && !NAME.test(f.milestone)) problems.push(at(file, `milestone "${f.milestone}" is not none or a milestone id`));
    if (f.kind !== 'piece') problems.push(at(file, 'only a piece brief names a milestone'));
  }
  const from = fm.end + 1;
  problems.push(...checkTitle(lines, from, file));
  const secs = closeSections(sectionsOf(lines, from), lines.length);
  problems.push(...checkSections(secs, BRIEF_SECTIONS, file));
  for (const s of secs) {
    const body = lines.slice(s.line + 1, s.end).filter(Boolean);
    if (s.name === 'Where this sits' || s.name === 'What it is for') {
      if (body.length > 3) problems.push(at(file, `"${s.name}" has ${body.length} lines; the limit is 3`));
      if (s.name === 'Where this sits') value.whereThisSits = dropMark(body.join('\n'));
      else value.whatItIsFor = dropMark(body.join('\n'));
    } else if (s.name === 'Turns') {
      readTurns(lines, s, file, value, problems, ctx, String(text ?? '').split(/\r?\n/));
    }
  }
  return { value, problems };
}

// The non-blank lines of a brief that no turn holds, found by the reader's own headings: `above`,
// from the end of the front matter to "## Turns", and `lead`, from there to the first "### ", each of
// those with its line number.
export function briefMargins(text) {
  const lines = splitLines(text);
  const from = lines[0] === '---' ? lines.indexOf('---', 1) + 1 : 0;
  const turns = closeSections(sectionsOf(lines, from), lines.length).find((s) => s.name === 'Turns');
  const above = lines.slice(from, turns ? turns.line : lines.length).filter(Boolean);
  if (!turns) return { above, lead: [] };
  const first = sectionsOf(lines.slice(0, turns.end), turns.line + 1, '### ')[0]?.line ?? turns.end;
  const lead = [];
  for (let i = turns.line + 1; i < first; i++) if (lines[i] !== '') lead.push({ line: i + 1, text: lines[i] });
  return { above, lead };
}

// `rawLines` are the same lines before trailing characters were trimmed: the Settles field is read
// from them, so a trailing invisible character fails the grammar instead of vanishing.
function readTurns(lines, sec, file, value, problems, ctx, rawLines) {
  const heads = closeSections(sectionsOf(lines.slice(0, sec.end), sec.line + 1, '### '), sec.end);
  heads.forEach((h, idx) => {
    const m = /^T(\d+): (.+)$/.exec(h.name);
    if (!m) {
      problems.push(at(file, `line ${h.line + 1}: "### ${h.name}" is not "### T<n>: <question>"`));
      return;
    }
    const n = Number(m[1]);
    const label = `turn T${n}`;
    if (n !== idx + 1) problems.push(at(file, `${label}: turns must be numbered T1, T2, ... in order (this is number ${idx + 1})`));
    const turn = {
      n, question: m[2].trim(), needs: '', options: '', proposed: '', basis: '', ifOtherwise: '',
      meanwhile: '', asked: '', protectedPaths: null, settles: null, answer: { kind: 'none' }, identity: '', answerLine: 0,
    };
    const body = [];
    for (let i = h.line + 1; i < h.end; i++) if (lines[i] !== '') body.push(i);
    const found = TURN_LABELS.map((l) => body.find((i) => lines[i].startsWith(`- ${l}:`)));
    TURN_LABELS.forEach((l, k) => {
      if (found[k] === undefined) problems.push(at(file, `${label}: the line "- ${l}:" is missing`));
    });
    const foundP = body.find((i) => lines[i].startsWith('- Protected:'));
    const foundS = body.find((i) => lines[i].startsWith('- Settles:'));
    const present = [...found.slice(0, 7), foundP, foundS, found[7]].filter((i) => i !== undefined);
    if (present.some((v, i) => i > 0 && v < present[i - 1])) problems.push(at(file, `${label}: its lines are out of order`));
    for (const i of body) if (!present.includes(i)) problems.push(at(file, `${label}: line ${i + 1} is not one of its lines`));
    const val = (k) => (found[k] === undefined ? '' : lines[found[k]].slice(`- ${TURN_LABELS[k]}:`.length).trim());
    turn.needs = val(0);
    turn.options = val(1);
    turn.proposed = val(2);
    turn.basis = val(3);
    turn.ifOtherwise = val(4);
    turn.meanwhile = val(5);
    turn.asked = val(6);
    if (foundP !== undefined) {
      const rawField = lines[foundP].slice('- Protected:'.length);
      turn.protectedPaths = rawField.trim().split('; ');
      const seen = new Set();
      // The reader trims the field, so a leading invisible character would vanish: look at it first.
      const afterSpace = rawField.startsWith(' ') ? rawField.slice(1) : rawField;
      if (afterSpace.trim() !== '' && /^[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(afterSpace)) {
        problems.push(at(file, `${label}: Protected entry "${turn.protectedPaths[0]}" has a control or invisible character`));
      }
      for (const e of turn.protectedPaths) {
        const why = protectedEntryProblem(e);
        if (why !== null) problems.push(at(file, `${label}: Protected entry "${e}" ${why}`));
        else if (seen.has(norm(e))) problems.push(at(file, `${label}: Protected entry "${e}" is repeated`));
        seen.add(norm(e));
      }
    }
    if (foundS !== undefined) {
      const rawField = rawLines[foundS].slice('- Settles:'.length);
      turn.settles = (rawField.startsWith(' ') ? rawField.slice(1) : rawField).split(', ');
      const seen = new Set();
      for (const e of turn.settles) {
        const why = settlesEntryProblem(e);
        if (why !== null) problems.push(at(file, `${label}: Settles entry "${e}" ${why}`));
        else if (seen.has(e)) problems.push(at(file, `${label}: Settles entry "${e}" is repeated`));
        seen.add(e);
      }
      if (value.kind !== 'plan') problems.push(at(file, `${label}: Settles is only for a turn in a plan brief`));
      else if (turn.needs !== ctx.principal) problems.push(at(file, `${label}: Settles is only for a turn whose Needs is ${ctx.principal}`));
    }
    if (found[0] !== undefined && !ctx.deciders.includes(turn.needs)) problems.push(at(file, `${label}: Needs "${turn.needs}" is not ${ctx.principal} or lead`));
    if (found[3] !== undefined && !/^(sourced: .+|guess)$/.test(turn.basis)) problems.push(at(file, `${label}: Basis must be "sourced: <where>" or "guess"`));
    if (found[6] !== undefined && !DATE.test(turn.asked)) problems.push(at(file, `${label}: Asked "${turn.asked}" is not a date`));
    if (found[7] !== undefined) {
      turn.answerLine = found[7] + 1;
      const a = val(7);
      const b = principalValueRe(ctx).exec(a);
      const o = /^(lead|void), (\d{4}-\d{2}-\d{2})$/.exec(a);
      if (a === '') turn.answer = { kind: 'none' };
      else if (b) turn.answer = { kind: 'principal', quote: b[1], date: b[2] };
      else if (o) turn.answer = { kind: o[1], date: o[2] };
      else {
        turn.answer = { kind: 'invalid', text: a };
        problems.push(at(file, `${label}: Answer is not empty, a ${ctx.principal} value, "lead, <date>" or "void, <date>"`));
      }
    }
    turn.identity = [lines[h.line], ...[...found.slice(0, 7), foundP, foundS].filter((i) => i !== undefined).map((i) => lines[i])].join('\n');
    value.turns.push(turn);
  });
}

// ---- the whole set ----

export function loadRecords(tree) {
  const loaded = loadProject(tree);
  const skipped = {};
  if (loaded.value === null) {
    return {
      project: null,
      ctx: null,
      top: { sections: [], holds: [], streams: [], words: 0, destination: null, roadmap: null, destinationWords: 0, roadmapWords: 0 },
      settings: { ahead: { streams: {}, features: {} }, decides: { streams: {}, features: {} } },
      streams: [],
      briefs: [],
      milestones: [],
      skipped,
      problems: [...loaded.problems],
    };
  }
  const project = loaded.value;
  const ctx = recordsContext(project);
  const problems = [];
  let top = { sections: [], holds: [], streams: [], words: 0, destination: null, roadmap: null, destinationWords: 0, roadmapWords: 0 };

  const ptext = tree.read(ctx.top);
  if (ptext === null) problems.push(at(ctx.top, 'is missing'));
  else {
    const r = readTopPage(ptext, ctx);
    top = r.value;
    problems.push(...r.problems);
  }

  const streams = [];
  for (const file of tree.list(ctx.streamsDir)) {
    if (!/^[^/]+\.md$/.test(file.slice(ctx.streamsDir.length))) continue;
    const r = readStream(tree.read(file) ?? '', file, ctx);
    streams.push({ ...r.value, file });
    problems.push(...r.problems);
  }
  const briefs = [];
  for (const file of tree.list(ctx.briefsDir)) {
    if (!/^[^/]+\.md$/.test(file.slice(ctx.briefsDir.length))) continue;
    const r = readBrief(tree.read(file) ?? '', file, ctx);
    problems.push(...r.problems);
    // A brief whose kind is given but not used by this project keeps its reader problem and is left
    // out; a brief with no kind or an empty one stays in, with its front-matter problem.
    if (r.value.kind !== '' && !ctx.briefKinds.includes(r.value.kind)) {
      skipped[r.value.kind] = (skipped[r.value.kind] ?? 0) + 1;
      continue;
    }
    briefs.push({ ...r.value, file });
  }

  const milestones = [];
  for (const file of tree.list(ctx.milestonesDir)) {
    if (!/^[^/]+\.md$/.test(file.slice(ctx.milestonesDir.length))) continue;
    const r = readMilestone(tree.read(file) ?? '', file, ctx);
    milestones.push({ ...r.value, file });
    problems.push(...r.problems);
  }

  return { project, ctx, top, settings: ctx.settings, streams, briefs, milestones, skipped, problems };
}

// ---- writers ----

// Splits into [line, eol, line, eol, ..., line]; join('') restores the text exactly.
const keepEnds = (text) => String(text).split(/(\r?\n)/);

export function setRowCells(prdText, piece, cells) {
  const index = { Status: 2, Agreed: 5 }; // segment index in line.split('|')
  for (const k of Object.keys(cells)) if (!(k in index)) throw new Error(`setRowCells: cannot set cell "${k}"`);
  const parts = keepEnds(prdText);
  const hits = [];
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i];
    if (!line.trimStart().startsWith('|') || !line.trimEnd().endsWith('|')) continue;
    const segs = line.split('|');
    if (segs.length === PIECE_HEADER.length + 2 && segs[1].trim() === piece) hits.push(i);
  }
  if (hits.length !== 1) throw new Error(`setRowCells: ${hits.length === 0 ? 'no row' : 'more than one row'} for piece "${piece}"`);
  const segs = parts[hits[0]].split('|');
  for (const [k, v] of Object.entries(cells)) {
    if (v === undefined) continue;
    segs[index[k]] = v === '' ? ' ' : ` ${v} `;
  }
  parts[hits[0]] = segs.join('|');
  return parts.join('');
}

export function setBriefClosed(briefText, date) {
  const parts = keepEnds(briefText);
  if (parts[0].trimEnd() !== '---') throw new Error('setBriefClosed: the brief has no front matter');
  let end = -1;
  for (let i = 2; i < parts.length; i += 2) {
    if (parts[i].trimEnd() === '---') {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('setBriefClosed: the front matter is not closed');
  let state = 0;
  let updated = 0;
  for (let i = 2; i < end; i += 2) {
    if (/^state:/.test(parts[i])) {
      parts[i] = 'state: closed';
      state++;
    } else if (/^updated:/.test(parts[i])) {
      parts[i] = `updated: ${date}`;
      updated++;
    }
  }
  if (state !== 1 || updated !== 1) throw new Error('setBriefClosed: the front matter needs one "state:" and one "updated:" line');
  return parts.join('');
}
