// Maps the made-up tea stand's record to the neutral display. Written for the example only.
import { MAX_PLACE, MAX_PLAN_PAST, MAX_PLAN_PIECES } from '../../../format/display.ts';
import type { Decided, Display, Field, Group, Item, PieceState, Plan, PlanPast, PlanPiece, Usage } from '../../../format/display.ts';

export const LOOSE = 'loose';
const LOOSE_NAME = 'Loose ends';

export interface StatusRecord {
  project: { id: string; name: string };
  stages: string[];
  areas: { id: string; name: string; stage: number; working: string; waitsOn: string; place?: number; items: { id: string; text: string; done: boolean }[] }[];
  questions: {
    id: string;
    area: string;
    question: string;
    proposal: string;
    options: string[];
    why: string;
    otherwise: string;
    meanwhile: string;
    context: string;
    purpose: string;
    asked: string;
    by: string;
    answer: string | null;
  }[];
  // `about` is the question it answered.
  decided: { id: string; area: string; text: string; day: string; by?: Decided['by']; about?: string; why?: string }[];
  plan?: PlanPart;
  loose?: { place?: number };
}

interface Step {
  text: string;
  done: boolean;
  id?: string;
  area?: string;
  state?: PieceState;
  day?: string;
  waits?: string[];
}

export interface PlanPart {
  current: { id: string; title: string; short?: string; steps: Step[] } | null;
  upcoming: { id: string; title: string }[];
  someday: string[];
  past?: PlanPast[];
  asks?: string[];
}

// A question's id as its item has it.
const itemId = (question: string): string => question.toLowerCase();
// The items a list of questions waits on: each once, in the order first named.
const waitedOn = (questions: string[]): string[] => [...new Set(questions.map(itemId))];

// The steps as pieces, or null when they cannot all be sent: none, too many, or one without an id.
function piecesOf(steps: Step[]): PlanPiece[] | null {
  if (steps.length === 0 || steps.length > MAX_PLAN_PIECES) return null;
  const pieces: PlanPiece[] = [];
  for (const s of steps) {
    if (s.id === undefined) return null;
    pieces.push({
      id: s.id,
      title: s.text,
      group: s.area ?? null,
      state: s.done ? 'done' : s.state === 'building' ? 'building' : 'todo',
      day: s.done ? (s.day ?? null) : null,
      waits: waitedOn(s.waits ?? []),
    });
  }
  return pieces;
}

export function planFrom(part: PlanPart): Plan {
  let now: Plan['now'] = null;
  if (part.current) {
    const { id, title, short, steps } = part.current;
    now = { id, title, done: steps.filter((s) => s.done).length, total: steps.length };
    if (short !== undefined) now.short = short;
    const pieces = piecesOf(steps);
    if (pieces) now.pieces = pieces;
  }
  const plan: Plan = {
    now,
    next: part.upcoming.map((u) => ({ id: u.id, title: u.title })),
    later: [...part.someday],
  };
  // The record writes past goals newest first, so the ones past the format's count are the oldest.
  if (part.past) plan.past = part.past.slice(0, MAX_PLAN_PAST).map((p) => ({ id: p.id, title: p.title, day: p.day }));
  if (part.asks) plan.asks = waitedOn(part.asks);
  return plan;
}

// A place for each area and then for the loose group, or null: the format takes a place on every group or on none.
// The loose group's is the one the record names, or else the smallest free one.
function placesOf(areas: StatusRecord['areas'], loose: number | undefined): number[] | null {
  const taken = new Set<number>();
  const fits = (place: number): boolean => Number.isInteger(place) && place >= 0 && place <= MAX_PLACE && !taken.has(place);
  for (const { place } of areas) {
    if (place === undefined || !fits(place)) return null;
    taken.add(place);
  }
  if (loose !== undefined) return fits(loose) ? [...taken, loose] : null;
  let free = 0;
  while (taken.has(free)) free++;
  return taken.size === 0 || free > MAX_PLACE ? null : [...taken, free];
}

export interface NewsLine { group: string; day: string; text: string }

const DAY_MS = 86_400_000;
const dayOf = (iso: string): string => iso.slice(0, 10);

// Whole days between a day and a time, never negative.
const daysSince = (day: string, at: string): number => Math.max(0, Math.floor((Date.parse(dayOf(at)) - Date.parse(day)) / DAY_MS));

function fieldsOf(q: StatusRecord['questions'][number], format: 1 | 2): Field[] {
  const fields: Field[] = [
    { name: 'question', text: q.question },
    { name: 'proposal', text: q.proposal },
    ...q.options.map((text): Field => ({ name: 'option', text })),
    { name: 'why', text: q.why },
    { name: 'otherwise', text: q.otherwise },
    { name: 'meanwhile', text: q.meanwhile },
    { name: 'context', text: q.context },
    { name: 'purpose', text: q.purpose },
    { name: 'asked', text: q.asked },
  ];
  if (format === 2) fields.push({ name: 'by', text: q.by });
  return fields;
}

export function mapStatus(
  record: StatusRecord,
  built: { commit: string; at: string },
  format: 1 | 2 = 2,
  news: NewsLine[] = [],
  usage: Usage | null = null,
): Display {
  const ids = new Set(record.areas.map((a) => a.id));
  const groupOf = (id: string): string => (ids.has(id) ? id : LOOSE);
  const newsFor = (group: string) =>
    news
      .filter((n) => groupOf(n.group) === group)
      .map((n) => ({ day: n.day, text: n.text }))
      .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));

  const groups: Group[] = record.areas.map((a) => ({
    id: a.id,
    name: a.name,
    track: { stages: record.stages, current: a.stage },
    working: a.working,
    waitsOn: a.waitsOn,
    news: newsFor(a.id),
  }));
  groups.push({ id: LOOSE, name: LOOSE_NAME, track: { stages: [], current: -1 }, working: '', waitsOn: '', news: newsFor(LOOSE) });
  const places = format === 2 ? placesOf(record.areas, record.loose?.place) : null;
  if (places) groups.forEach((g, i) => (g.place = places[i]!));

  const items: Item[] = record.questions
    .filter((q) => q.answer === null)
    .map((q, i) => ({
      id: itemId(q.id),
      group: groupOf(q.area),
      order: i,
      answerAt: `${record.project.id} ${q.id}`,
      fields: fieldsOf(q, format),
      waiting: daysSince(q.asked, built.at),
    }));

  const decided = record.decided.map((d) => {
    const entry: Decided = { id: d.id, group: groupOf(d.area), text: d.text, day: d.day };
    if (format === 2) {
      if (d.by !== undefined) entry.by = d.by;
      if (d.about !== undefined) entry.question = d.about;
      if (d.why !== undefined) entry.why = d.why;
    }
    return entry;
  });

  const display: Display = {
    format,
    project: { id: record.project.id, name: record.project.name },
    built,
    vocab: { group: 'area', groups: 'areas', coordinator: 'the lead', answerPlace: 'the answer card', looseGroup: LOOSE_NAME },
    groups,
    items,
    decided,
    usage,
  };
  if (record.plan && format === 2) display.plan = planFrom(record.plan);
  return display;
}
