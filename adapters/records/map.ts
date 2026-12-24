import { splitOptions } from '../../format/contract.js';
import { DAY_RE, ID_RE, realDay } from '../../format/display.ts';
import type { Decided, Display, Field, Group, Item, NewsLine, Vocab } from '../../format/display.ts';
import { screenText } from '../../format/screen.ts';
import { cleanNote } from './clean.ts';
import { briefMargins, buildStatus, loadRecords, realDate } from './core.ts';
import type { CoreBrief, CoreMargins, CoreTurn } from './core.ts';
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

// An item's brief and turn: its id split at the last ".t".
export function splitId(id: string): { brief: string; n: number } {
  const at = id.lastIndexOf('.t');
  return { brief: id.slice(0, at), n: Number(id.slice(at + 2)) };
}

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// Whether the core names a problem in this brief's own file.
export const hasProblem = (b: CoreBrief, problems: string[]): boolean => problems.some((p) => p.startsWith(`${b.file}:`));

const marginsOf = (tree: CoreTree, b: CoreBrief): CoreMargins => briefMargins(tree.read(b.file) ?? '');

const lineCount = (text: string): number => text.split('\n').filter(Boolean).length;

// Whether a title line is the brief's name and nothing more, as in "# rope-test" or "# Rope test".
const isName = (title: string, name: string): boolean =>
  /^# [A-Za-z0-9 -]+$/.test(title) && title.slice(2).toLowerCase().replaceAll(' ', '-') === name;

// The brief's title, and whether the brief is bare: outside its turns stand only its name as the title, the two headings
// and the lines of those two sections, which the card shows. Other text there, in the title too, belongs to no question,
// is shown nowhere and can redefine every one of them.
export function outsideTurns(tree: CoreTree, b: CoreBrief): { title: string; bare: boolean } {
  const { above, lead } = marginsOf(tree, b);
  const shown = 3 + lineCount(b.whereThisSits) + lineCount(b.whatItIsFor);
  const title = above.find((line) => line.startsWith('# ')) ?? '';
  return { title, bare: lead.length === 0 && above.length === shown && isName(title, b.brief) };
}

// Who may answer: a tap only for a sound question of an open piece brief that guards nothing. A closed brief takes no
// change and an unsound one does not land, so a tap there would be lost. Nor where text stands outside
// the brief's questions that the card does not show: the stream and the feature are not on it, so each must be a name;
// that they are there is for the core's check. Its other questions and other pages are not looked at. And under an Asked
// that is no day, no answer ever counts.
function byOf(b: CoreBrief, t: CoreTurn, problems: string[], bare: boolean): 'tap' | 'session' {
  const tap =
    b.kind === 'piece' &&
    b.state === 'open' &&
    t.protectedPaths === null &&
    t.settles === null &&
    b.turns.filter((x) => x.n === t.n).length === 1 &&
    [b.brief, b.stream, b.feature].every((name) => NAME.test(name)) &&
    bare &&
    realDate(t.asked) &&
    !hasProblem(b, problems);
  return tap ? 'tap' : 'session';
}

// The core allows more than one line here, and a line break is barred in what is signed.
const oneLine = (text: string): string => text.replace(/\r\n|\r|\n/g, ' ');

export function fieldsOf(b: CoreBrief, t: CoreTurn, problems: string[], bare: boolean): Field[] {
  return [
    { name: 'question', text: t.question },
    { name: 'proposal', text: t.proposed },
    ...splitOptions(t.options).map((o): Field => ({ name: 'option', text: o })),
    { name: 'why', text: t.basis },
    { name: 'otherwise', text: t.ifOtherwise },
    { name: 'meanwhile', text: t.meanwhile },
    { name: 'context', text: oneLine(b.whereThisSits) },
    { name: 'purpose', text: oneLine(b.whatItIsFor) },
    { name: 'asked', text: t.asked },
    { name: 'by', text: byOf(b, t, problems, bare) },
  ];
}

// A note of the adapter's own, in its parts: where (`name`, which may hold a file's path), what it is called for the
// person who runs the build (`id`: the question's or the stream's, or with `plan` the label of a plan line) and what is
// said of it, in fixed words.
export interface OwnNote { name: string; id: string; said: string; question: boolean; plan?: true }

export function mapRecords(
  tree: CoreTree,
  built: { commit: string; at: string },
): { display: Display; notes: string[]; own: OwnNote[] } | { refusal: string } {
  const rec = loadRecords(tree);
  if (rec.project === null) {
    return { refusal: `not a project on the core at main: ${cleanNote(rec.problems[0] ?? 'the project file cannot be read')}` };
  }
  const projectId = rec.project.project;
  if (!ID_RE.test(projectId) || screenText(projectId) !== null) return { refusal: "the project's id cannot be shown" };
  const status = buildStatus(tree);
  const principal = rec.project.principal.name;

  // The notes are given as: the waiting decisions left out, the adapter's other notes, the core's problems.
  const leftOut: OwnNote[] = [];
  const others: OwnNote[] = [];
  const note = (name: string, id: string, said: string): void => {
    others.push({ name, id, said, question: false });
  };

  // Groups, one per stream file read.
  const groupOf = new Map<string, Group>();
  for (const s of rec.streams) {
    const reason = !ID_RE.test(s.stream) ? R_ID : groupOf.has(s.stream) ? R_TWICE : textReason(s.stream);
    if (reason !== null) {
      note(s.file, s.stream, `not shown as a group: ${reason}`);
      continue;
    }
    const agreed = s.features.flatMap((f) => f.rows).filter((r) => r.status === 'agreed').map((r) => r.piece);
    let working = agreed.length > 0 ? `Under way: ${agreed.join(', ')}` : '';
    const wr = textReason(working);
    if (wr !== null) {
      note(s.file, s.stream, `its pieces under way are not shown: ${wr}`);
      working = '';
    }
    const lines: { day: string; text: string }[] = [];
    const addNews = (file: string, day: string, text: string): void => {
      const r = !goodDay(day) ? R_DAY : textReason(text);
      if (r !== null) note(file, s.stream, `a news line left out: ${r}`);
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
    const fields = fieldsOf(b, t, rec.problems, outsideTurns(tree, b).bare);
    const reason =
      nameReason(b) ??
      (!ID_RE.test(id) ? R_ID : !first || itemIds.has(id) ? R_TWICE : firstReason([...fields.map((f) => f.text), answerAt]));
    if (reason !== null) {
      leftOut.push({ name: `${b.file} T${t.n}`, id, said: `left out: ${reason}`, question: true });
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
        others.push({ name: `${b.file} T${t.n}`, id, said: `left out: ${reason}`, question: true });
        continue;
      }
      decidedIds.add(id);
      decidedAll.push({ id, group: groupFor(b), text, day });
    }
  }
  const decided = decidedAll
    .sort((a, b) => byCode(b.day, a.day) || byCode(splitId(a.id).brief, splitId(b.id).brief) || splitId(a.id).n - splitId(b.id).n)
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
  const plan = planFromStatus(status, (line) => {
    const at = line.lastIndexOf(': left out: ');
    const label = line.slice(0, at);
    others.push({ name: label, id: label, said: line.slice(at + 2), question: false, plan: true });
  });
  if (plan !== null) display.plan = plan;
  const own = [...leftOut, ...others];
  return { display, notes: [...own.map((o) => cleanNote(`${o.name}: ${o.said}`)), ...rec.problems.map(cleanNote)], own };
}
