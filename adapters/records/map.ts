import { splitOptions } from '../../format/contract.js';
import { DAY_RE, ID_RE, realDay } from '../../format/display.ts';
import type { Decided, Display, Field, Group, Item, NewsLine, Vocab } from '../../format/display.ts';
import { screenText } from '../../format/screen.ts';
import { cleanNote } from './clean.ts';
import { buildStatus, loadRecords } from './core.ts';
import type { CoreBrief, CoreTurn } from './core.ts';
import { planFromStatus } from './plan.ts';
import { R_DAY, R_ID, R_LONG, R_SCREEN, R_TWICE, R_UNIQUE } from './reasons.ts';

export interface CoreTree {
  list(prefix?: string): string[];
  read(path: string): string | null;
}

export const VOCAB: Vocab = {
  group: 'stream',
  groups: 'streams',
  coordinator: 'the lead',
  answerPlace: 'the turn in its brief',
  looseGroup: 'Not in a stream',
};

const MAX_TEXT = 8000;
const NEWS_LIMIT = 10;
const DECIDED_LIMIT = 30;

// Why a text cannot be shown, or null.
function textReason(text: string): string | null {
  if (text.length > MAX_TEXT) return R_LONG;
  if (screenText(text) !== null) return R_SCREEN;
  return null;
}
const firstReason = (texts: string[]): string | null => {
  for (const t of texts) {
    const r = textReason(t);
    if (r !== null) return r;
  }
  return null;
};

const goodDay = (day: string): boolean => DAY_RE.test(day) && realDay(day);
const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function waitingDays(asked: string, at: string): number {
  if (!goodDay(asked)) return 0;
  const [y, m, d] = asked.split('-').map(Number) as [number, number, number];
  const from = new Date(Date.UTC(2000, m - 1, d));
  from.setUTCFullYear(y);
  const ms = Date.parse(at);
  const to = Number.isNaN(ms) ? Date.parse(`${at.slice(0, 10)}T00:00:00Z`) : Math.floor(ms / 86_400_000) * 86_400_000;
  return Math.max(0, Math.floor((to - from.getTime()) / 86_400_000));
}

function fieldsOf(b: CoreBrief, t: CoreTurn): Field[] {
  return [
    { name: 'question', text: t.question },
    { name: 'proposal', text: t.proposed },
    ...splitOptions(t.options).map((o): Field => ({ name: 'option', text: o })),
    { name: 'why', text: t.basis },
    { name: 'otherwise', text: t.ifOtherwise },
    { name: 'meanwhile', text: t.meanwhile },
    { name: 'context', text: b.whereThisSits },
    { name: 'purpose', text: b.whatItIsFor },
    { name: 'asked', text: t.asked },
    { name: 'by', text: 'session' },
  ];
}

export function mapRecords(
  tree: CoreTree,
  built: { commit: string; at: string },
): { display: Display; notes: string[] } | { refusal: string } {
  const rec = loadRecords(tree);
  if (rec.project === null) {
    return { refusal: `not a project on the core at main: ${cleanNote(rec.problems[0] ?? 'the project file cannot be read')}` };
  }
  const projectId = rec.project.project;
  if (!ID_RE.test(projectId) || screenText(projectId) !== null) return { refusal: "the project's id cannot be shown" };
  const status = buildStatus(tree);
  const principal = rec.project.principal.name;

  // The notes are given as: the waiting decisions left out, the adapter's other notes, the core's problems.
  const leftOut: string[] = [];
  const others: string[] = [];
  const note = (line: string): void => {
    others.push(cleanNote(line));
  };

  // Groups, one per stream file read.
  const groupOf = new Map<string, Group>();
  for (const s of rec.streams) {
    const reason = !ID_RE.test(s.stream) ? R_ID : groupOf.has(s.stream) ? R_TWICE : textReason(s.stream);
    if (reason !== null) {
      note(`${s.file}: not shown as a group: ${reason}`);
      continue;
    }
    const agreed = s.features.flatMap((f) => f.rows).filter((r) => r.status === 'agreed').map((r) => r.piece);
    let working = agreed.length > 0 ? `Under way: ${agreed.join(', ')}` : '';
    const wr = textReason(working);
    if (wr !== null) {
      note(`${s.file}: its pieces under way are not shown: ${wr}`);
      working = '';
    }
    const lines: { day: string; text: string }[] = [];
    const addNews = (file: string, day: string, text: string): void => {
      const r = !goodDay(day) ? R_DAY : textReason(text);
      if (r !== null) note(`${file}: a news line left out: ${r}`);
      else lines.push({ day, text });
    };
    if (s.stateText !== '') addNews(s.file, s.stateDate, s.stateText);
    for (const b of rec.briefs) {
      if (b.stream !== s.stream || b.state !== 'closed') continue;
      addNews(b.file, b.updated, b.kind === 'piece' ? `Landed: ${b.piece}` : `Closed: ${b.brief}`);
    }
    const news: NewsLine[] = lines
      .map((l, i) => ({ l, i }))
      .sort((a, b) => byCode(a.l.day, b.l.day) || a.i - b.i)
      .map((x) => x.l)
      .slice(-NEWS_LIMIT);
    groupOf.set(s.stream, { id: s.stream, name: s.stream, track: { stages: [], current: -1 }, working, waitsOn: '', news });
  }
  const groupFor = (b: CoreBrief): string | null => (groupOf.has(b.stream) ? b.stream : null);

  const filesOfName = new Map<string, number>();
  for (const b of rec.briefs) filesOfName.set(b.brief, (filesOfName.get(b.brief) ?? 0) + 1);
  const nameReason = (b: CoreBrief): string | null => (b.brief === '' || (filesOfName.get(b.brief) ?? 0) > 1 ? R_UNIQUE : null);

  // Items, in the core's order for what waits on the principal.
  const waiting = new Map<string, { b: CoreBrief; t: CoreTurn }[]>();
  for (const b of rec.briefs) {
    for (const t of b.turns) {
      if (t.needs !== principal || t.answer.kind !== 'none') continue;
      const key = `${b.brief}\0${t.n}`;
      waiting.set(key, [...(waiting.get(key) ?? []), { b, t }]);
    }
  }
  const taken = new Set<CoreTurn>();
  const items: Item[] = [];
  const itemIds = new Set<string>();
  const shownGroups = new Set<string>();
  for (const entry of status.principal_list) {
    const n = Number(entry.turn.slice(1));
    const candidates = waiting.get(`${entry.brief}\0${n}`) ?? [];
    // The entry is matched to its own turn by what it says, so a duplicate keeps its own place.
    const free = candidates.filter((c) => !taken.has(c.t));
    const hit = free.find((c) => c.t.question === entry.question && c.t.asked === entry.asked) ?? free[0];
    if (!hit) continue;
    taken.add(hit.t);
    const first = candidates[0] === hit;
    const { b, t } = hit;
    const id = `${b.brief}.t${t.n}`;
    const answerAt = `${b.brief} T${t.n}`;
    const fields = fieldsOf(b, t);
    const reason =
      nameReason(b) ??
      (!ID_RE.test(id) ? R_ID : !first || itemIds.has(id) ? R_TWICE : firstReason([...fields.map((f) => f.text), answerAt]));
    if (reason !== null) {
      leftOut.push(cleanNote(`${b.file} T${t.n}: left out: ${reason}`));
      continue;
    }
    itemIds.add(id);
    const group = groupFor(b);
    if (group !== null) shownGroups.add(group);
    items.push({ id, group, order: items.length, answerAt, fields, waiting: waitingDays(t.asked, built.at) });
  }

  // Decided: the turns the principal answered, newest first.
  const decidedIds = new Set<string>();
  const decidedAll: Decided[] = [];
  for (const b of rec.briefs) {
    for (const t of b.turns) {
      if (t.answer.kind !== 'principal') continue;
      const id = `${b.brief}.t${t.n}`;
      const text = `${t.question} (answered: "${t.answer.quote}")`;
      const day = t.answer.date ?? '';
      const reason =
        nameReason(b) ?? (!ID_RE.test(id) ? R_ID : decidedIds.has(id) ? R_TWICE : !goodDay(day) ? R_DAY : firstReason([id, text]));
      if (reason !== null) {
        note(`${b.file} T${t.n}: left out: ${reason}`);
        continue;
      }
      decidedIds.add(id);
      decidedAll.push({ id, group: groupFor(b), text, day });
    }
  }
  const turnOf = (id: string): number => Number(id.slice(id.lastIndexOf('.t') + 2));
  const decided = decidedAll
    .sort((a, b) => byCode(b.day, a.day) || byCode(a.id.slice(0, a.id.lastIndexOf('.')), b.id.slice(0, b.id.lastIndexOf('.'))) || turnOf(a.id) - turnOf(b.id))
    .slice(0, DECIDED_LIMIT);

  // Who each group waits on.
  for (const s of rec.streams) {
    const g = groupOf.get(s.stream);
    if (!g || g.waitsOn !== '' || rec.streams.find((x) => x.stream === s.stream) !== s) continue;
    if (shownGroups.has(g.id)) g.waitsOn = 'you';
    else if (rec.briefs.some((b) => b.stream === s.stream && b.state === 'open' && b.turns.some((t) => t.needs === 'lead' && t.answer.kind === 'none'))) g.waitsOn = 'the lead';
  }

  const display: Display = {
    format: 2,
    project: { id: projectId, name: projectId },
    built: { commit: built.commit, at: built.at },
    vocab: VOCAB,
    groups: [...groupOf.values()],
    items,
    decided,
    usage: null,
  };
  const plan = planFromStatus(status, note);
  if (plan !== null) display.plan = plan;
  return { display, notes: [...leftOut, ...others, ...rec.problems.map(cleanNote)] };
}
