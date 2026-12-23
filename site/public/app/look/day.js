// @ts-check
// What the day holds, counted as today's home counts it. It reads no clock and no document; what this page has just
// answered comes from view-run.js.
import { answersOn, holdsOf, homeModel, itemModel, runOrder, staleLine } from '../model.js';
import { isAnswered, needsYouOf, waitingOf } from '../view-run.js';
import { macLine } from '../view-home.js';
import { planOf } from '../view-plan.js';
import { headLine, plainLong } from '../text.js';
import { heavyGroups } from '../heavy.js';

/** @typedef {import('../model.js').State} State */
/** @typedef {{ kind: 'counted', title: string, done: number, total: number } | { kind: 'uncounted', title: string } | { kind: 'nothing' } | { kind: 'none' }} Goal */
/**
 * @typedef {{
 *   project: string,
 *   goal: Goal,
 *   count: { left: number, held: number, sending: number, checking: number },
 *   first: { id: string, area: string, question: string, href: string } | null,
 *   failed: { count: number, href: string } | null,
 *   areas: { id: string, name: string, href: string, left: number, held: number, sending: number, checking: number, fresh: boolean }[],
 *   decidedNew: number,
 *   allowance: number | null,
 * }} Day
 */
/** @typedef {'built' | 'building' | 'waits' | 'todo'} PartState */
/** @typedef {{ id: string, title: string, area: { id: string, name: string } | null, state: PartState, day: string | null, holds: { id: string, question: string, href: string }[] }} Part */
/**
 * @typedef {{ kind: 'pieces', title: string, short: string, done: number, total: number, waiting: number, parts: Part[] }
 *   | { kind: 'counted', title: string, short: string, done: number, total: number }
 *   | { kind: 'uncounted', title: string, short: string }
 *   | { kind: 'nothing', last: string | null }
 *   | { kind: 'none', project: string }} GoalView
 */
/** @typedef {{ id: string, area: string | null, areaName: string, question: string, href: string, heldBack: boolean }} Waiting */
/**
 * @typedef {Omit<Day, 'goal' | 'areas'> & {
 *   goal: GoalView,
 *   waiting: Waiting[],
 *   areas: (Day['areas'][number] & { place: number | null })[],
 *   heavy: number,
 *   stale: boolean,
 *   mac: boolean,
 *   at: string | null,
 * }} DayView
 */

/** @template T @param {T} value @returns {Readonly<T>} */
function frozen(value) {
  if (typeof value === 'object' && value !== null) {
    for (const part of Object.values(value)) frozen(part);
    Object.freeze(value);
  }
  return value;
}

/** @param {string} id */
const runHref = (id) => '#/run/' + encodeURIComponent(id);

/** The plan's current goal, read as the plan's own entry reads it. @param {State} state @returns {Goal} */
function goalOf(state) {
  const plan = planOf(state);
  if (plan === null) return { kind: 'none' };
  const now = plan.now;
  if (now === null || typeof now !== 'object') return { kind: 'nothing' };
  const title = String(now.title ?? '');
  const total = Number(now.total);
  if (!(total > 0)) return { kind: 'uncounted', title };
  return { kind: 'counted', title, done: Math.min(total, Math.max(0, Number(now.done) || 0)), total };
}

/**
 * The answers that need the principal again, in the run and not answered; the link leads to the oldest.
 * @param {State} state @param {string[]} order @returns {Day['failed']}
 */
function failedOf(state, order) {
  if (!answersOn(state)) return null;
  /** @type {Map<string, number>} */
  const need = new Map();
  for (const x of needsYouOf()) need.set(x.item, Math.min(x.at, need.get(x.item) ?? x.at));
  const hit = order.filter((x) => need.has(x) && !isAnswered(state, x));
  if (hit.length === 0) return null;
  const oldest = hit.reduce((a, b) => (/** @type {number} */ (need.get(b)) < /** @type {number} */ (need.get(a)) ? b : a));
  return { count: hit.length, href: runHref(oldest) };
}

/** @param {State} state one with a display @param {Date} now @returns {Readonly<Day>} */
export function dayOf(state, now) {
  const display = /** @type {NonNullable<State['display']>} */ (state.display);
  const m = homeModel(state, now);
  const holds = holdsOf(state);
  const order = runOrder(display, null, holds);
  const w = waitingOf(state, order);
  const id = w.left + w.held > 0 ? order.find((x) => !isAnswered(state, x)) : undefined;
  const item = id === undefined ? null : itemModel(display, id);
  const areas = [...m.needs, ...m.moving].map((g) => {
    const a = waitingOf(state, runOrder(display, g.id, holds));
    return {
      id: g.id,
      name: g.name,
      href: '#/group/' + encodeURIComponent(g.id),
      left: a.left,
      held: a.held,
      sending: a.sending,
      checking: a.checking,
      fresh: m.newsDot.has(g.id),
    };
  });
  return frozen({
    project: display.project.name,
    goal: goalOf(state),
    count: { left: w.left, held: w.held, sending: w.sending + w.away, checking: w.checking },
    first: item === null ? null : { id: item.id, area: item.groupName, question: headLine(item.question), href: runHref(item.id) },
    failed: failedOf(state, order),
    areas,
    decidedNew: m.decidedNew,
    allowance: m.allowance,
  });
}

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The title of the newest finished goal by day, the first of those with the same day. @param {unknown} past @returns {string | null} */
function lastFinished(past) {
  if (!Array.isArray(past)) return null;
  /** @type {{ title: string, day: string } | null} */
  let best = null;
  for (const e of past) {
    if (isObject(e) && typeof e.title === 'string' && typeof e.day === 'string' && (best === null || e.day > best.day)) {
      best = { title: e.title, day: e.day };
    }
  }
  return best === null ? null : best.title;
}

/**
 * The goal's pieces as parts. A decision holds a piece that is not built while it is in the run and not answered.
 * @param {State} state @param {Record<string, any>[]} pieces @returns {Part[]}
 */
function partsOf(state, pieces) {
  const display = /** @type {NonNullable<State['display']>} */ (state.display);
  const open = new Set(runOrder(display, null, holdsOf(state)).filter((x) => !isAnswered(state, x)));
  return pieces.map((p) => {
    const built = p.state === 'done';
    const waits = !built && Array.isArray(p.waits) ? [...new Set(p.waits)].filter((x) => open.has(x)) : [];
    const group = display.groups.find((g) => g.id === p.group);
    return {
      id: String(p.id ?? ''),
      title: String(p.title ?? ''),
      area: group === undefined ? null : { id: group.id, name: group.name },
      state: built ? 'built' : waits.length > 0 ? 'waits' : p.state === 'building' ? 'building' : 'todo',
      day: typeof p.day === 'string' ? p.day : null,
      holds: waits.map((id) => ({ id, question: itemModel(display, id)?.question ?? '', href: runHref(id) })),
    };
  });
}

/** The current goal with all the display holds of it. @param {State} state one with a display @returns {Readonly<GoalView>} */
export function goalView(state) {
  const goal = goalOf(state);
  if (goal.kind === 'none') return frozen({ kind: 'none', project: String(state.display?.project?.name ?? '') });
  const plan = planOf(state);
  if (goal.kind === 'nothing') return frozen({ kind: 'nothing', last: lastFinished(plan.past) });
  const title = goal.title;
  const short = typeof plan.now.short === 'string' && plan.now.short.trim() !== '' ? plan.now.short : title;
  if (goal.kind === 'uncounted') return frozen({ kind: 'uncounted', title, short });
  const { total } = goal;
  const pieces = plan.now.pieces;
  // Only a whole list is drawn piece by piece: with any other, the count says what is known.
  if (!Array.isArray(pieces) || pieces.length !== total || !pieces.every(isObject)) {
    return frozen({ kind: 'counted', title, short, done: goal.done, total });
  }
  const parts = partsOf(state, pieces);
  const waiting = new Set(parts.flatMap((p) => p.holds.map((x) => x.id))).size;
  return frozen({ kind: 'pieces', title, short, done: parts.filter((p) => p.state === 'built').length, total, waiting, parts });
}

/** The waiting decisions in the order of the run, the held back last. @param {State} state @returns {Waiting[]} */
function waitingList(state) {
  const display = /** @type {NonNullable<State['display']>} */ (state.display);
  const holds = holdsOf(state);
  return runOrder(display, null, holds)
    .filter((id) => !isAnswered(state, id))
    .map((id) => {
      const model = /** @type {NonNullable<ReturnType<typeof itemModel>>} */ (itemModel(display, id));
      const of = display.items.find((i) => i.id === id)?.group;
      return {
        id,
        area: display.groups.find((g) => g.id === of)?.id ?? null,
        areaName: model.groupName,
        question: plainLong(model.question),
        href: runHref(id),
        heldBack: holds.has(id),
      };
    });
}

/** @param {unknown} v */
const isLines = (v) => Array.isArray(v) && v.every((line) => typeof line === 'string');

/**
 * How many heavy decisions the home draws: one for each group of entries, the options of one decision. The entries are
 * read as view-heavy.js reads them, so the number is the number of its cards.
 * @param {State} state
 */
function heavyCards(state) {
  const block = /** @type {any} */ (state).heavy;
  const items = isObject(block) && Array.isArray(block.items) ? block.items : [];
  const live = items.filter(
    (x) =>
      isObject(x) && x.goneAt === null && typeof x.key === 'string' && typeof x.project === 'string' && typeof x.action === 'string' &&
      typeof x.group === 'string' && typeof x.title === 'string' && isObject(x.params) && isLines(x.text),
  );
  return heavyGroups(live).length;
}

/** The day, and what a look's own screens need besides. @param {State} state one with a display @param {Date} now @returns {Readonly<DayView>} */
export function dayView(state, now) {
  const day = dayOf(state, now);
  const groups = /** @type {any[]} */ (state.display?.groups ?? []);
  return frozen({
    ...day,
    goal: goalView(state),
    waiting: waitingList(state),
    areas: day.areas.map((a) => {
      const place = groups.find((g) => g.id === a.id)?.place;
      return { ...a, place: Number.isInteger(place) && place >= 0 ? /** @type {number} */ (place) : null };
    }),
    heavy: heavyCards(state),
    stale: staleLine(state, now) !== null,
    mac: macLine(state, now)?.marked === true,
    // The decision a home's panel stands on; only a home with one knows it.
    at: null,
  });
}
