// Maps the made-up tea stand's record to the neutral display. Written for the example only.
import type { Display, Field, Group, Item, Plan, Usage } from '../../../format/display.ts';

export const LOOSE = 'loose';
const LOOSE_NAME = 'Loose ends';

export interface StatusRecord {
  project: { id: string; name: string };
  stages: string[];
  areas: { id: string; name: string; stage: number; working: string; waitsOn: string; items: { id: string; text: string; done: boolean }[] }[];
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
  decided: { id: string; area: string; text: string; day: string }[];
  plan?: PlanPart;
}

export interface PlanPart {
  current: { id: string; title: string; steps: { text: string; done: boolean }[] } | null;
  upcoming: { id: string; title: string }[];
  someday: string[];
}

export function planFrom(part: PlanPart): Plan {
  return {
    now: part.current
      ? {
          id: part.current.id,
          title: part.current.title,
          done: part.current.steps.filter((s) => s.done).length,
          total: part.current.steps.length,
        }
      : null,
    next: part.upcoming.map((u) => ({ id: u.id, title: u.title })),
    later: [...part.someday],
  };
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

  const items: Item[] = record.questions
    .filter((q) => q.answer === null)
    .map((q, i) => ({
      id: q.id.toLowerCase(),
      group: groupOf(q.area),
      order: i,
      answerAt: `${record.project.id} ${q.id}`,
      fields: fieldsOf(q, format),
      waiting: daysSince(q.asked, built.at),
    }));

  const display: Display = {
    format,
    project: { id: record.project.id, name: record.project.name },
    built,
    vocab: { group: 'area', groups: 'areas', coordinator: 'the lead', answerPlace: 'the answer card', looseGroup: LOOSE_NAME },
    groups,
    items,
    decided: record.decided.map((d) => ({ id: d.id, group: groupOf(d.area), text: d.text, day: d.day })),
    usage,
  };
  if (record.plan && format === 2) display.plan = planFrom(record.plan);
  return display;
}
