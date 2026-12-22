// The plan block is made here and nowhere else, from the core's status plan. Only now (id, title, done,
// total), next (id, title) and later are carried. An entry the format would refuse is left out with a note.
import { ID_RE, MAX_PLAN_COUNT, MAX_PLAN_LIST, MAX_PLAN_TEXT } from '../../format/display.ts';
import type { Plan, PlanNext, PlanNow } from '../../format/display.ts';
import { screenText } from '../../format/screen.ts';
import { R_ID, R_LONG, R_SCREEN, R_TWICE } from './reasons.ts';

const R_BLANK = 'the text is blank';
const R_PAST = 'past 20 entries';
const R_COUNTS = 'the counts are too large';
const R_SHAPE = 'the shape cannot be read';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const textReason = (s: string): string | null =>
  !/\S/.test(s) ? R_BLANK : s.length > MAX_PLAN_TEXT ? R_LONG : screenText(s) !== null ? R_SCREEN : null;
const idReason = (id: string): string | null => (!ID_RE.test(id) ? R_ID : screenText(id) !== null ? R_SCREEN : null);

// The distinct pieces of now's legs, and how many have landed; null when the shape cannot be read.
function countPieces(legs: unknown): { total: number; done: number } | null {
  if (!Array.isArray(legs)) return null;
  const landed = new Map<string, boolean>();
  for (const l of legs) {
    if (!isObj(l) || !Array.isArray(l.pieces)) return null;
    for (const p of l.pieces) {
      if (!isObj(p) || typeof p.piece !== 'string' || typeof p.status !== 'string') return null;
      landed.set(p.piece, (landed.get(p.piece) ?? false) || p.status === 'landed');
    }
  }
  return { total: landed.size, done: [...landed.values()].filter(Boolean).length };
}

export function planFromStatus(status: unknown, note: (line: string) => void = () => {}): Plan | null {
  if (!isObj(status) || !isObj(status.plan)) return null;
  const raw = status.plan;
  const out = (label: string, reason: string): void => note(`plan: ${label}: left out: ${reason}`);

  let now: PlanNow | null = null;
  if (raw.now !== null && raw.now !== undefined) {
    const n = raw.now;
    const counts = isObj(n) ? countPieces(n.legs) : null;
    if (!isObj(n) || typeof n.id !== 'string' || typeof n.title !== 'string' || counts === null) out('Now', R_SHAPE);
    else {
      const reason = idReason(n.id) ?? textReason(n.title) ?? (counts.total > MAX_PLAN_COUNT ? R_COUNTS : null);
      if (reason !== null) out('Now', reason);
      else now = { id: n.id, title: n.title, done: counts.done, total: counts.total };
    }
  }

  const ids = new Set<string>(now ? [now.id] : []);
  const next: PlanNext[] = [];
  if (!Array.isArray(raw.next)) {
    if (raw.next !== undefined) out('Next', R_SHAPE);
  } else {
    // The cut at 20 is on the core's list, before the checks.
    for (const e of raw.next.slice(0, MAX_PLAN_LIST)) {
      if (!isObj(e) || typeof e.id !== 'string' || typeof e.title !== 'string') {
        out('Next', R_SHAPE);
        continue;
      }
      const bad = idReason(e.id);
      if (bad !== null) {
        out('Next', bad);
        continue;
      }
      const reason = textReason(e.title) ?? (ids.has(e.id) ? R_TWICE : null);
      if (reason !== null) out(`Next ${e.id}`, reason);
      else {
        ids.add(e.id);
        next.push({ id: e.id, title: e.title });
      }
    }
    if (raw.next.length > MAX_PLAN_LIST) out('Next', R_PAST);
  }

  const later: string[] = [];
  if (!Array.isArray(raw.later)) {
    if (raw.later !== undefined) out('Later', R_SHAPE);
  } else {
    // The cut at 20 is on the core's list, before the checks.
    for (const l of raw.later.slice(0, MAX_PLAN_LIST)) {
      const reason = typeof l !== 'string' ? R_SHAPE : textReason(l);
      if (reason !== null) out('a Later line', reason);
      else later.push(l as string);
    }
    if (raw.later.length > MAX_PLAN_LIST) out('Later', R_PAST);
  }

  return now === null && next.length === 0 && later.length === 0 ? null : { now, next, later };
}
