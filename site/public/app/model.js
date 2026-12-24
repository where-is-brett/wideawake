// @ts-check
// View model for the page: pure functions from the loaded state to what a screen shows.
// Imports only the contract's pure rules at runtime; the types below are type-only.

import { WAIT_SECONDS, answerable, kindOf } from './contract.js';

/**
 * The Undo wait the state reports, in seconds: 0, 10, 30 or 60. Absent or anything else is 60, so a site that does not
 * report one (an older one) counts the default.
 * @param {{ answering?: { undoWait?: unknown } | null } | null | undefined} state
 * @returns {0 | 10 | 30 | 60}
 */
export function undoWaitOf(state) {
  const w = state && state.answering ? state.answering.undoWait : undefined;
  return /** @type {0 | 10 | 30 | 60} */ (typeof w === 'number' && /** @type {readonly number[]} */ (WAIT_SECONDS).includes(w) ? w : 60);
}

/** @typedef {import('../../../format/display.ts').Display} Display */
/** @typedef {import('../../../format/display.ts').Item} Item */
/** @typedef {import('../../../format/display.ts').Group} Group */
/**
 * @typedef {{ me: { label: string, owner: boolean }, chat: boolean, display: Display | null,
 *   receivedAt: string | null, holds: string[], previousVisit: string | null, chats: object,
 *   registration?: boolean, rpId?: string | null, liveAnswers?: { item: string, at: string }[],
 *   answering?: Answering | null, mac?: { seenAt: string, wake: 'on' | 'off' | 'unloaded' | 'missing' | 'unknown' } | null }} State
 */
/**
 * @typedef {{ mode: 'on' | 'off', switchFrom: string | null, switchAt: string | null, offOffered: boolean,
 *   trustedKey: { fingerprint: string, from: string } | null, undoWait?: number }} Answering
 */
/**
 * @typedef {{ id: string, name: string, count: number, stage: string, stageIndex: number,
 *   stages: string[], working: string, news: string[] }} GroupCard
 */

/** @param {State} state @returns {boolean} */
export function chatOn(state) {
  return state.chat === true && state.me.owner === true;
}

/** Id used for items that belong to no group; real ids can never start with '#'. */
export const LOOSE_ID = '#loose';

const TWO_HOURS = 2 * 60 * 60 * 1000;

const MORE_ROWS = /** @type {const} */ ([
  ['why', 'Why'],
  ['otherwise', 'If otherwise'],
  ['meanwhile', 'Meanwhile'],
  ['context', 'Where this sits'],
  ['purpose', 'What it is for'],
  ['asked', 'Asked'],
]);

/** @param {Display} display @returns {Item[]} */
function sortedItems(display) {
  return display.items.map((it, i) => ({ it, i })).sort((a, b) => a.it.order - b.it.order || a.i - b.i).map((x) => x.it);
}

/** @param {Item} item @param {string} name */
function firstField(item, name) {
  const f = item.fields.find((x) => x.name === name);
  return f && f.text !== '' ? f.text : null;
}

/** @param {Item} item */
function groupKey(item) {
  return item.group === null ? LOOSE_ID : item.group;
}

/**
 * Groups that have items, as {id, name} plus their items, ordered by first item; the loose group goes last.
 * @param {Display} display
 * @returns {{ id: string, name: string, group: Group | null, items: Item[] }[]}
 */
function groupsWithItems(display) {
  const items = sortedItems(display);
  /** @type {Map<string, Item[]>} */
  const by = new Map();
  for (const it of items) {
    const k = groupKey(it);
    const list = by.get(k);
    if (list) list.push(it);
    else by.set(k, [it]);
  }
  const out = [];
  for (const [id, list] of by) {
    if (id === LOOSE_ID) continue;
    const group = display.groups.find((g) => g.id === id) ?? null;
    out.push({ id, name: group ? group.name : id, group, items: list });
  }
  const loose = by.get(LOOSE_ID);
  if (loose) out.push({ id: LOOSE_ID, name: display.vocab.looseGroup, group: null, items: loose });
  return out;
}

/** @param {Group} g @param {number} count @returns {GroupCard} */
function card(g, count) {
  const { stages, current } = g.track;
  return {
    id: g.id,
    name: g.name,
    count,
    stage: current >= 0 && current < stages.length ? (stages[current] ?? '') : '',
    stageIndex: current,
    stages,
    working: g.working,
    news: g.news.map((n) => n.text),
  };
}

/**
 * News and decided dates are days only, so a line dated on or after the visit's day counts as new:
 * a same-day line may show its dot once more, which is the cheaper error.
 * @param {string | null} previousVisit @param {string} day
 */
function isNew(previousVisit, day) {
  return previousVisit === null || day >= previousVisit.slice(0, 10);
}

/** @param {State} state @param {Date} now */
export function homeModel(state, now) {
  const display = state.display;
  if (!display) {
    return { count: 0, needs: [], moving: [], newsDot: new Set(), decidedNew: 0, allowance: null, stale: null };
  }
  const counts = new Map();
  for (const it of display.items) counts.set(groupKey(it), (counts.get(groupKey(it)) ?? 0) + 1);
  const withItems = groupsWithItems(display);
  /** @type {GroupCard[]} */
  const needs = withItems.map((w) =>
    w.group
      ? card(w.group, w.items.length)
      : { id: w.id, name: w.name, count: w.items.length, stage: '', stageIndex: -1, stages: [], working: '', news: [] },
  );
  const moving = display.groups.filter((g) => !counts.has(g.id)).map((g) => card(g, 0));
  const newsDot = new Set(
    display.groups.filter((g) => g.news.some((n) => isNew(state.previousVisit, n.day))).map((g) => g.id),
  );
  const decidedNew = display.decided.filter((d) => isNew(state.previousVisit, d.day)).length;
  const allowance = display.usage?.allowance ? display.usage.allowance.usedPercent : null;
  return { count: display.items.length, needs, moving, newsDot, decidedNew, allowance, stale: staleLine(state, now) };
}

/**
 * A text without what makes no other answer of it: case, how many spaces stand together or at the ends, and one mark
 * that ends it. Every other sign counts, as in "-5%" and "5%".
 * @param {string} s
 */
function normal(s) {
  // NFC comes last: it writes the Greek question mark as a semicolon. U+FEFF is in \s and shows as nothing.
  const spaced = s.toLowerCase().replace(/[^\S\uFEFF]+/gu, ' ').replace(/^ | $/gu, '');
  return (/[^\s.,;:!][.,;:!]$/.test(spaced.slice(-2)) ? spaced.slice(0, -1) : spaced).normalize('NFC');
}

/**
 * The options other than the proposal: an option is left out only when it equals the proposal
 * by `normal`. In doubt it stays: an option left out is one the person cannot choose.
 * @param {string | null} proposal @param {string[]} options
 */
export function otherOptions(proposal, options) {
  if (proposal === null) return [...options];
  const p = normal(proposal);
  return options.filter((o) => normal(o) !== p);
}

/** @param {Display} display @param {string} itemId */
export function itemModel(display, itemId) {
  const item = display.items.find((i) => i.id === itemId);
  if (!item) return null;
  const group = item.group === null ? null : display.groups.find((g) => g.id === item.group);
  const proposal = firstField(item, 'proposal');
  const options = item.fields.filter((f) => f.name === 'option').map((f) => f.text);
  const more = datedRows(item).map((r) => ({ ...r }));
  if (item.waiting > 0) more.push({ label: 'What waits on it', text: `${item.waiting} waiting` });
  return {
    id: item.id,
    groupName: group ? group.name : display.vocab.looseGroup,
    question: firstField(item, 'question') ?? '',
    proposal,
    others: otherOptions(proposal, options),
    more,
    answerAt: item.answerAt,
    waiting: item.waiting,
  };
}

/** @param {State} state @returns {Set<string>} state.holds while chatOn, else empty */
export function holdsOf(state) {
  return chatOn(state) ? new Set(state.holds) : new Set();
}

/**
 * The parts of a hash, as the router reads it: the leading `#` and slash dropped, and every empty part with them.
 * @param {string} hash @returns {string[]}
 */
export function hashParts(hash) {
  return String(hash || '').replace(/^#\/?/, '').split('/').filter((p) => p !== '');
}

/** The tap guard's wait, in milliseconds. */
export const TAP_GUARD_MS = 600;

/**
 * Whether the answering reads apply: the owner, with answering set to an object, on a version-2 display.
 * A missing answering is off (the strict reading, answer 9).
 * @param {State} state @returns {boolean}
 */
export function answersOn(state) {
  if (!state || typeof state !== 'object') return false;
  const a = state.answering;
  if (a === null || typeof a !== 'object' || Array.isArray(a)) return false;
  const me = state.me;
  if (!me || typeof me !== 'object' || me.owner !== true) return false;
  const d = state.display;
  return !!d && typeof d === 'object' && d.format === 2;
}

/** @param {unknown} v @returns {v is Record<string, any>} */
const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** @param {unknown} state @returns {boolean} */
export function switchOffered(state) {
  if (!isPlain(state)) return false;
  const me = state.me;
  if (!isPlain(me) || me.owner !== true) return false;
  const answering = state.answering;
  return isPlain(answering) && answering.offOffered === true && (answering.mode === 'on' || answering.mode === 'off');
}

/** Whether the item is an object whose fields are an array of objects with a string name and a string text. @param {any} item @returns {boolean} */
function fieldsOk(item) {
  return (
    !!item &&
    typeof item === 'object' &&
    Array.isArray(item.fields) &&
    item.fields.every((/** @type {any} */ f) => !!f && typeof f === 'object' && typeof f.name === 'string' && typeof f.text === 'string')
  );
}

/**
 * Whether a second tap may send an answer at once: answering is on and the state says so, nothing looser.
 * @param {State} state @returns {boolean}
 */
export function sendNowOn(state) {
  return answersOn(state) && /** @type {{ sendNow?: unknown }} */ (state).sendNow === true;
}

/** @param {Item} item @param {State} state @returns {'tap' | 'confirm' | 'session'} */
export function cardKind(item, state) {
  if (!answersOn(state) || !fieldsOk(item) || !answerable(item.fields)) return 'session';
  return kindOf(item.fields);
}

/** @param {State} state @param {string} itemId @returns {string | null} */
export function liveAt(state, itemId) {
  if (typeof itemId !== 'string' || !answersOn(state) || !Array.isArray(state.liveAnswers)) return null;
  for (const e of state.liveAnswers) {
    if (e && typeof e === 'object' && typeof e.item === 'string' && e.item === itemId && typeof e.at === 'string') return e.at;
  }
  return null;
}

/** @param {Item} item @returns {{ key: string, choice: 'proposed' | 'option', text: string }[]} */
export function offers(item) {
  if (!fieldsOk(item)) return [];
  const proposal = firstField(item, 'proposal');
  /** @type {{ key: string, choice: 'proposed' | 'option', text: string }[]} */
  const out = [];
  if (proposal !== null) out.push({ key: 'proposed', choice: 'proposed', text: proposal });
  let n = 0;
  for (const f of item.fields) {
    if (f.name !== 'option') continue;
    n += 1;
    if (proposal !== null && otherOptions(proposal, [f.text]).length === 0) continue;
    out.push({ key: `option-${n}`, choice: 'option', text: f.text });
  }
  return out;
}

/** @param {Item} item @param {string} key */
export function offerOf(item, key) {
  return offers(item).find((o) => o.key === key) ?? null;
}

/** @param {Item} item @returns {{ label: string, text: string }[]} */
export function fieldRows(item) {
  if (!fieldsOk(item)) return [];
  /** @type {{ label: string, text: string }[]} */
  const rows = [];
  for (const [name, label] of MORE_ROWS) {
    const text = firstField(item, name);
    if (text) rows.push({ label, text });
  }
  // Every line, not the first: a tap signs the whole item, so each is in the item's rows. On a narrow tap card those
  // rows are closed at first, so the guide tells adapters to leave this field empty for now.
  for (const f of item.fields) if (f.name === 'settles' && f.text !== '') rows.push({ label: 'This settles', text: f.text });
  return rows;
}

/**
 * fieldRows, with each standalone YYYY-MM-DD that is a real calendar day in its day form ("28 Nov").
 * A date inside a word or an id, or one that is not a real day, stays as typed.
 * @param {Item} item @returns {{ label: string, text: string }[]}
 */
export function datedRows(item) {
  return fieldRows(item).map((r) => ({
    ...r,
    text: r.text.replace(/(^|[^\w-])(\d{4})-(\d{2})-(\d{2})(?![\w-])/g, (all, before, y, mo, d) => (realDay(Number(y), Number(mo), Number(d)) ? before + dayLabel(all.slice(before.length)) : all)),
  }));
}

/** @param {number} y @param {number} mo @param {number} d */
function realDay(y, mo, d) {
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/**
 * @param {State} state
 * @returns {Set<string>} items and decided ids whose chat is not settled and whose newest message is not the principal's; empty unless chatOn
 */
export function repliesOf(state) {
  const out = new Set();
  if (!chatOn(state)) return out;
  const chats = /** @type {Record<string, { settledAt: string | null, messages: { from: string }[] }>} */ (state.chats ?? {});
  for (const [id, chat] of Object.entries(chats)) {
    if (!chat || chat.settledAt) continue;
    const last = chat.messages?.at(-1);
    if (last && last.from !== state.me.label) out.add(id);
  }
  return out;
}

/** The unheld items in order, then the held ones in order. @template {{ id: string }} T @param {T[]} items @param {Set<string>} held */
function heldLast(items, held) {
  return [...items.filter((it) => !held.has(it.id)), ...items.filter((it) => held.has(it.id))];
}

/** @param {Display} display @param {string | null} groupId @param {Set<string>} [held] @returns {string[]} */
export function runOrder(display, groupId, held = new Set()) {
  // The same order as listModel flattened: the list is the run's index. Held items come last.
  const ids = groupsWithItems(display)
    .filter((w) => groupId === null || w.id === groupId)
    .flatMap((w) => w.items.map((it) => ({ id: it.id })));
  return heldLast(ids, held).map((x) => x.id);
}

/**
 * The group and order of the run a run hash names, read by the rule renderRun uses: `#/run/<item>` is the
 * all-groups run, `#/run/<group>/<item>` a group's; a lone token that is no group is an item.
 * @param {State} state @param {string} hash @returns {{ group: string | null, order: string[] } | null}
 */
function runOfHash(state, hash) {
  const display = state.display;
  if (!display) return null;
  const parts = String(hash || '').replace(/^#\/?/, '').split('/').filter((p) => p !== '');
  if (parts[0] !== 'run' || (parts.length !== 2 && parts.length !== 3)) return null;
  /** @type {string} */
  let first;
  try {
    first = decodeURIComponent(parts[1]);
    // A hand-typed hash: a part that does not decode names no run, whatever the router would have made of it.
    if (parts.length === 3) decodeURIComponent(parts[2]);
  } catch {
    return null;
  }
  let group = null;
  if (parts.length === 3 || first === LOOSE_ID || display.groups.some((g) => g.id === first)) group = first;
  return { group, order: runOrder(display, group, holdsOf(state)) };
}

/** @param {string | null} group @param {string} token an item id, or the end token, unencoded */
function runHashOf(group, token) {
  return '#/run/' + (group === null ? '' : encodeURIComponent(group) + '/') + encodeURIComponent(token);
}

/**
 * The run hash of the card after an item, in the order of the run `fromHash` names, held cards last; the
 * end hash after the last card. Null when `fromHash` is no run hash or the item is not in that order.
 * @param {State} state @param {string} fromHash @param {string} itemId @returns {string | null}
 */
export function runNextHash(state, fromHash, itemId) {
  const run = runOfHash(state, fromHash);
  if (run === null) return null;
  const at = run.order.indexOf(itemId);
  if (at < 0) return null;
  return runHashOf(run.group, run.order[at + 1] ?? '#end');
}

/**
 * The item a run hash built by `runNextHash` or `runItemHash` names: its last part, decoded. Null for the end hash and
 * for anything that does not decode. Never throws.
 * @param {string} hash @returns {string | null}
 */
export function runHashItem(hash) {
  const last = String(hash || '').split('/').pop() ?? '';
  try {
    const id = decodeURIComponent(last);
    return id === '' || id === '#end' ? null : id;
  } catch {
    return null;
  }
}

/**
 * The item's own run hash, in the order of the run `currentHash` names. Null when not a run hash or the
 * item is not in that order.
 * @param {State} state @param {string} currentHash @param {string} itemId @returns {string | null}
 */
export function runItemHash(state, currentHash, itemId) {
  const run = runOfHash(state, currentHash);
  if (run === null || !run.order.includes(itemId)) return null;
  return runHashOf(run.group, itemId);
}

/** @param {Display} display @param {Set<string>} [held] */
export function listModel(display, held = new Set()) {
  return groupsWithItems(display).map((w) => ({
    group: { id: w.id, name: w.name },
    items: heldLast(w.items, held).map((it) => ({
      id: it.id,
      question: firstField(it, 'question') ?? '',
      proposal: firstField(it, 'proposal'),
      held: held.has(it.id),
    })),
  }));
}

/** The older of arrival and build, so an old build that arrives late still counts as old. @param {State} state */
function oldestTime(state) {
  const display = state.display;
  if (!display) return null;
  const plain = (/** @type {unknown} */ v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const builtAt = plain(display) && plain(display.built) ? display.built.at : undefined;
  const times = [builtAt, state.receivedAt].filter((t) => typeof t === 'string').map((t) => ({ t, ms: Date.parse(t) })).filter((x) => !Number.isNaN(x.ms));
  if (times.length === 0) return null;
  return times.reduce((a, b) => (b.ms < a.ms ? b : a));
}

/** When each fetched state's fetch began, on the page's `performance.now()` clock. @type {WeakMap<object, number>} */
const fetchedAt = new WeakMap();

/** Records when a state's fetch began. Never throws. @param {unknown} state @param {number} t @returns {void} */
export function markFetchedAt(state, t) {
  if (typeof state === 'object' && state !== null && Number.isFinite(t)) fetchedAt.set(state, t);
}

/** When a state's fetch began, or null for a state not marked. A pure read. @param {unknown} state @returns {number | null} */
export function fetchedAtOf(state) {
  if (typeof state !== 'object' || state === null) return null;
  return fetchedAt.get(state) ?? null;
}

/** @param {State} state @param {Date} now @returns {string | null} */
export function staleLine(state, now) {
  const oldest = oldestTime(state);
  if (!oldest || now.getTime() - oldest.ms <= TWO_HOURS) return null;
  return `Last brought up to date ${relativeTime(oldest.t, now)}`;
}

/** "at 14:05", or "on 2 Dec 2026 at 14:05" when it is not today, in local time. @param {Date} then @param {Date} now */
function clockTime(then, now) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const at = `at ${pad(then.getHours())}:${pad(then.getMinutes())}`;
  const sameDay = then.getFullYear() === now.getFullYear() && then.getMonth() === now.getMonth() && then.getDate() === now.getDate();
  return sameDay ? at : `on ${dateText(then)} ${at}`;
}

/**
 * The one quiet line that says how old the display is and which commit it is, in the stale wording past two hours.
 * @param {State} state @param {Date} now @returns {{ text: string, stale: boolean } | null}
 */
export function statusLine(state, now) {
  const oldest = oldestTime(state);
  if (!oldest || !state.display) return null;
  const stale = now.getTime() - oldest.ms > TWO_HOURS;
  const commit = String(state.display.built.commit ?? '').slice(0, 7);
  // Fresh: an absolute local time, which never goes out of date on screen. Stale: relative, which redraws hourly.
  const when = stale ? relativeTime(oldest.t, now) : clockTime(new Date(oldest.ms), now);
  const text = `${stale ? 'Last brought up' : 'Brought up'} to date ${when}${commit ? `, from build ${commit}` : ''}`;
  return { text, stale };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Every date the page draws, one way: "7 Dec 2026", in local time. @param {Date} d @returns {string} */
export function dateText(d) {
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** @param {number} n @param {string} unit */
const plural = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;

/** @param {string} iso @param {Date} now */
export function relativeTime(iso, now) {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return '';
  const diff = now.getTime() - then.getTime();
  if (diff < 60_000) return 'just now';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return plural(hours, 'hour');
  // Local days: the principal's "yesterday" starts at their own midnight, not UTC's.
  const dayOf = (/** @type {Date} */ d) => Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86_400_000);
  if (dayOf(now) - dayOf(then) === 1) return 'yesterday';
  return dateText(then);
}

/** @param {number} n @returns {string} 1.2M, 340k, 900 */
export function formatCount(n) {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v < 1000) return String(v);
  if (v < 10_000) return `${trim1(v / 1000)}k`;
  const k = Math.round(v / 1000);
  if (k < 1000) return `${k}k`;
  return `${trim1(v / 1_000_000)}M`;
}

/** @param {number} x */
function trim1(x) {
  return x.toFixed(1).replace(/\.0$/, '');
}

/** @param {string} day YYYY-MM-DD @returns {string} 2 Dec 2026 */
export function dayLabel(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return '';
  return MONTHS[Number(m[2]) - 1] === undefined ? '' : `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${Number(m[1])}`;
}

/** @param {State} state @param {string} id a group id, or LOOSE_ID */
export function groupModel(state, id) {
  const display = state.display;
  if (!display) return null;
  const isLoose = id === LOOSE_ID;
  const group = isLoose ? null : display.groups.find((g) => g.id === id);
  if (!isLoose && !group) return null;
  const items = listModel(display, holdsOf(state)).find((g) => g.group.id === id)?.items ?? [];
  const news = (group ? group.news : [])
    .map((n, i) => ({ n, i }))
    .sort((a, b) => (a.n.day < b.n.day ? 1 : a.n.day > b.n.day ? -1 : a.i - b.i))
    .map(({ n }) => ({ text: n.text, day: dayLabel(n.day), isNew: isNew(state.previousVisit, n.day) }));
  return {
    id,
    name: group ? group.name : display.vocab.looseGroup,
    stages: group ? group.track.stages : [],
    stageIndex: group ? group.track.current : -1,
    working: group ? group.working : '',
    waitsOn: group ? group.waitsOn : '',
    news,
    items,
  };
}

/** @param {Display} display @returns {Set<string>} the items that replace an earlier version: the heads of chains */
export function newVersionIds(display) {
  return new Set(display.items.filter((it) => typeof it.replaces === 'string').map((it) => it.id));
}

/**
 * What the group page draws for reworked entries. `afterItem` maps a head item's id to its Replaced entries,
 * newest first, found by walking `replaces`; `tail` is each Being-reworked entry of the group followed by its own
 * Replaced entries, newest first. Every walk stops at a missing id or after as many steps as there are entries.
 * @param {Display} display @param {string} groupId a group id, or LOOSE_ID
 * @returns {{ afterItem: Map<string, import('../../../format/display.ts').Reworked[]>, tail: import('../../../format/display.ts').Reworked[] }}
 */
export function reworkedRows(display, groupId) {
  const list = Array.isArray(display.reworked) ? display.reworked : [];
  /** @type {Map<string, import('../../../format/display.ts').Reworked[]>} */
  const afterItem = new Map();
  /** @type {import('../../../format/display.ts').Reworked[]} */
  const tail = [];
  if (list.length === 0) return { afterItem, tail };
  const byId = new Map(list.map((e) => [e.id, e]));
  /** @param {string | null | undefined} first @returns {import('../../../format/display.ts').Reworked[]} */
  const chainFrom = (first) => {
    const out = [];
    const seen = new Set();
    let id = first;
    for (let n = 0; n < list.length && typeof id === 'string'; n++) {
      const e = byId.get(id);
      if (!e || seen.has(id)) break;
      seen.add(id);
      out.push(e);
      id = e.replaces;
    }
    return out;
  };
  for (const it of display.items) {
    if (typeof it.replaces !== 'string' || groupKey(it) !== groupId) continue;
    const chain = chainFrom(it.replaces);
    if (chain.length > 0) afterItem.set(it.id, chain);
  }
  for (const e of list) {
    if (e.replacedBy !== null || (e.group === null ? LOOSE_ID : e.group) !== groupId) continue;
    tail.push(...chainFrom(e.id));
  }
  return { afterItem, tail };
}

/** @param {State} state */
export function decidedModel(state) {
  const display = state.display;
  if (!display) return [];
  return display.decided
    .map((d, i) => ({ d, i }))
    .sort((a, b) => (a.d.day < b.d.day ? 1 : a.d.day > b.d.day ? -1 : a.i - b.i))
    .map(({ d }) => ({ id: d.id, text: d.text, day: dayLabel(d.day), isNew: isNew(state.previousVisit, d.day) }));
}

/** @param {Display} display @param {string} id @returns {{ id: string, groupName: string, text: string, day: string } | null} */
export function decidedItemModel(display, id) {
  const row = display.decided.find((d) => d.id === id);
  if (!row) return null;
  const group = row.group === null ? null : display.groups.find((g) => g.id === row.group);
  return { id: row.id, groupName: group ? group.name : display.vocab.looseGroup, text: row.text, day: dayLabel(row.day) };
}

const WEEK_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Share of `max` as a whole percent from 0 to 100; anything above zero shows at least 1. @param {number} n @param {number} max */
export function share(n, max) {
  if (!(n > 0) || !(max > 0)) return 0;
  return Math.min(100, Math.max(1, Math.round((n / max) * 100)));
}

/** @param {State} state */
export function tokensModel(state) {
  const u = state.display?.usage;
  if (!u) return null;
  /** @param {import("../../../format/display.ts").UsageRow[]} rows_ */
  const rows = (rows_) => {
    const list = rows_.map((r) => ({
      label: r.label,
      input: r.input + r.cacheWrite,
      cached: r.cachedRead,
      output: r.output,
    }));
    const totals = list.map((r) => r.input + r.cached + r.output);
    const max = Math.max(0, ...totals);
    return list.map((r, i) => {
      const total = totals[i] ?? 0;
      return { ...r, total, length: share(total, max), parts: [share(r.input, total), share(r.cached, total), share(r.output, total)] };
    });
  };
  // Monday first: the seven days from the Monday on or before weekStart.
  const start = new Date(`${u.weekStart}T00:00:00Z`);
  const back = (start.getUTCDay() + 6) % 7;
  const monday = start.getTime() - back * 86_400_000;
  const by = new Map(u.outputByDay.map((d) => [d.day, d.output]));
  const days = WEEK_DAYS.map((name, i) => {
    const key = new Date(monday + i * 86_400_000).toISOString().slice(0, 10);
    return { name, output: by.get(key) ?? 0, known: by.has(key) };
  });
  const dayMax = Math.max(0, ...days.map((d) => d.output));
  const places = u.byPlace.map((p) => ({ label: p.label, output: p.output }));
  const placeMax = Math.max(0, ...places.map((p) => p.output));
  return {
    allowance: u.allowance ? Math.round(u.allowance.usedPercent) : null,
    models: rows(u.byModel),
    days: days.map((d) => ({ ...d, height: share(d.output, dayMax) })),
    places: places.map((p) => ({ ...p, length: share(p.output, placeMax) })),
  };
}

/** "14:05" today, else "2 Dec 2026, 14:05", in local time. @param {string} iso @param {Date} now */
export function shortTime(iso, now) {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return '';
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const clock = `${pad(then.getHours())}:${pad(then.getMinutes())}`;
  const sameDay = then.getFullYear() === now.getFullYear() && then.getMonth() === now.getMonth() && then.getDate() === now.getDate();
  return sameDay ? clock : `${dateText(then)}, ${clock}`;
}

/** @param {string} s */
export const upFirst = (s) => (s === '' ? s : s.charAt(0).toUpperCase() + s.slice(1));

/** How long after the principal's message was picked up the lead still counts as replying. */
export const REPLYING_MS = 10 * 60 * 1000;

/**
 * @typedef {{ kind: 'delivered' | 'replying' | 'read', text: string, until?: number }} ChatStatus
 * @typedef {{ mine: true, text: string, status: ChatStatus } | { mine: false, text: string, meta: string }} ChatEntry
 */
/**
 * The earlier versions of an id, oldest first: `replaces` walked back from the id's item or entry through the reworked
 * entries. The walk stops at a missing id, at an id it has seen, or after as many steps as there are entries.
 * @param {Display} display @param {string} id @returns {import('../../../format/display.ts').Reworked[]}
 */
function earlierOf(display, id) {
  const list = Array.isArray(display.reworked) ? display.reworked : [];
  if (list.length === 0) return [];
  const byId = new Map(list.map((e) => [e.id, e]));
  const own = display.items.find((i) => i.id === id) ?? byId.get(id);
  /** @type {import('../../../format/display.ts').Reworked[]} */
  const out = [];
  const seen = new Set([id]);
  let next = own ? own.replaces : null;
  for (let n = 0; n < list.length && typeof next === 'string' && !seen.has(next); n++) {
    const e = byId.get(next);
    if (!e) break;
    seen.add(next);
    out.push(e);
    next = e.replaces;
  }
  return out.reverse();
}

/**
 * The head of an id: `replacedBy` walked forward until a Being-reworked entry or a live item is reached; null when
 * the walk ends anywhere else. Bounded by the number of entries.
 * @param {Display} display @param {string} id @returns {string | null}
 */
function headOf(display, id) {
  const list = Array.isArray(display.reworked) ? display.reworked : [];
  const byId = new Map(list.map((e) => [e.id, e]));
  /** @type {string | null} */
  let cur = id;
  for (let n = 0; n <= list.length && typeof cur === 'string'; n++) {
    const e = byId.get(cur);
    if (!e) return display.items.some((i) => i.id === cur) ? cur : null;
    if (e.replacedBy === null) return e.id;
    cur = e.replacedBy;
  }
  return null;
}

/**
 * @typedef {{ id: string, question: string, entries: ChatEntry[] }} EarlierBlock
 */
/**
 * The chat on a waiting item, a decided row or a reworked entry; null unless chat is on and the display holds the id.
 * `earlier` is the chain's earlier threads, oldest first; `headId` is where a message to this question now belongs.
 * @param {State} state @param {string | null} id @param {Date} now
 * @returns {{ id: string, kind: 'waiting' | 'decided' | 'reworked' | 'replaced', question: string, groupName: string, back: string,
 *   settled: string | null, entries: ChatEntry[], coordinator: string, tap: boolean,
 *   earlier: EarlierBlock[], readOnly: boolean, headId: string | null } | null}
 */
export function chatModel(state, id, now) {
  const display = state.display;
  if (!chatOn(state) || !display || id === null) return null;
  /** @type {'waiting' | 'decided' | 'reworked' | 'replaced'} */
  let kind;
  let question;
  /** @type {string | null} */
  let groupId;
  let back;
  const item = display.items.find((i) => i.id === id);
  if (item) {
    kind = 'waiting';
    question = firstField(item, 'question') ?? '';
    groupId = item.group;
    back = '#/item/' + encodeURIComponent(id);
  } else {
    const row = display.decided.find((d) => d.id === id);
    if (row) {
      kind = 'decided';
      question = row.text;
      groupId = row.group;
      back = '#/decided/' + encodeURIComponent(id);
    } else {
      const entry = (Array.isArray(display.reworked) ? display.reworked : []).find((e) => e.id === id);
      if (!entry) return null;
      kind = entry.replacedBy === null ? 'reworked' : 'replaced';
      question = entry.text;
      groupId = entry.group;
      back = '#/group/' + encodeURIComponent(groupId === null ? LOOSE_ID : groupId);
    }
  }
  const group = groupId === null ? null : display.groups.find((g) => g.id === groupId);
  const chats = /** @type {Record<string, { settledAt: string | null, messages: { from: string, text: string, at: string, pickedUpAt: string | null }[] }>} */ (state.chats ?? {});
  const who = upFirst(display.vocab.coordinator);
  /** One thread's entries and settled time, built the same way for the live thread and the earlier ones. @param {string} threadId */
  const thread = (threadId) => {
  const chat = Object.hasOwn(chats, threadId) ? chats[threadId] : undefined;
  const messages = chat?.messages ?? [];
  const settled = chat?.settledAt ? shortTime(chat.settledAt, now) : null;
  const lastMineAt = messages.findLastIndex((m) => m.from === state.me.label);
  /** The last time a lead message was stored, in ms, or -Infinity. */
  let lastLead = -Infinity;
  for (const m of messages) {
    if (m.from !== state.me.label) lastLead = Math.max(lastLead, Date.parse(m.at));
  }
  /** @param {{ at: string, pickedUpAt: string | null }} m @param {boolean} last @returns {ChatStatus} */
  const statusOf = (m, last) => {
    if (!m.pickedUpAt) return { kind: 'delivered', text: `Delivered · ${shortTime(m.at, now)}` };
    const until = Date.parse(m.pickedUpAt) + REPLYING_MS;
    const replying = last && !settled && !(lastLead > Date.parse(m.at)) && now.getTime() < until;
    return replying
      ? { kind: 'replying', text: `${who} is replying`, until }
      : { kind: 'read', text: `Read by ${display.vocab.coordinator} · ${shortTime(m.pickedUpAt, now)}` };
  };
  /** @type {ChatEntry[]} */
  const entries = messages.map((m, i) =>
    m.from === state.me.label
      ? { mine: true, text: m.text, status: statusOf(m, i === lastMineAt) }
      : { mine: false, text: m.text, meta: shortTime(m.at, now) },
  );
  return { settled, entries };
  };
  const live = thread(id);
  return {
    id,
    kind,
    question,
    groupName: group ? group.name : display.vocab.looseGroup,
    back,
    settled: live.settled,
    entries: live.entries,
    coordinator: who,
    // A waiting card the principal can answer on the page: the card kind is not session. A decided row has no options to tap.
    tap: kind === 'waiting' && !!item && cardKind(item, state) !== 'session',
    earlier: earlierOf(display, id).map((e) => ({ id: e.id, question: e.text, entries: thread(e.id).entries })),
    readOnly: kind === 'replaced',
    headId: headOf(display, id),
  };
}
