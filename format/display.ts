import { COMMIT40_RE, FIELD_ORDER, V1_FIELD_NAMES, checkFieldsV2 } from './contract.js';
import { checkHeavyEntry } from '../heavy/proof.js';
export { ACTION_ID_RE, MAX_LIFETIME_MS } from '../heavy/proof.js';

export const MAX_HEAVY = 50;
const MAX_COPIED_LINES = 41;

export const FORMAT_VERSIONS = [1, 2] as const;
export type FieldName = (typeof FIELD_ORDER)[number];
export interface Field { name: FieldName; text: string }
export interface NewsLine { day: string; text: string }
export interface Track { stages: string[]; current: number }
export interface Group { id: string; name: string; track: Track; working: string; waitsOn: string; news: NewsLine[]; place?: number }
export interface Item { id: string; group: string | null; order: number; answerAt: string; fields: Field[]; waiting: number; offersNone?: true; replaces?: string }
export interface Reworked { id: string; group: string | null; text: string; day: string; replaces: string | null; replacedBy: string | null }
export interface Decided { id: string; group: string | null; text: string; day: string; by?: 'principal' | 'coordinator'; question?: string; why?: string }
export interface UsageRow { label: string; input: number; cachedRead: number; cacheWrite: number; output: number }
export interface Usage {
  weekStart: string;
  allowance: { usedPercent: number; at: string } | null;
  byModel: UsageRow[];
  byPlace: UsageRow[];
  outputByDay: { day: string; output: number }[];
}
export interface Vocab { group: string; groups: string; coordinator: string; answerPlace: string; looseGroup: string; noneOption?: string }
export interface HeavyEntry { key: string; project: string; action: string; group: string; params: Record<string, string>; title: string; text: string[] }
export const MAX_PLAN_LIST = 20;
export const MAX_PLAN_TEXT = 200;
export const MAX_PLAN_COUNT = 10_000;
export const MAX_PLAN_PIECES = 40, MAX_PLAN_SHORT = 28, MAX_PLAN_PAST = 20, MAX_WAITS = 10, MAX_PLACE = 39;
export type PieceState = 'done' | 'building' | 'todo';
export interface PlanPiece { id: string; title: string; group: string | null; state: PieceState; day: string | null; waits: string[] }
export interface PlanPast { id: string; title: string; day: string }
export interface PlanNow { id: string; title: string; done: number; total: number; short?: string; pieces?: PlanPiece[] }
export interface PlanNext { id: string; title: string }
export interface Plan { now: PlanNow | null; next: PlanNext[]; later: string[]; past?: PlanPast[]; asks?: string[] }
export interface Display {
  format: 1 | 2;
  project: { id: string; name: string };
  built: { commit: string; at: string };
  vocab: Vocab;
  groups: Group[];
  items: Item[];
  decided: Decided[];
  usage: Usage | null;
  heavy?: HeavyEntry[];
  reworked?: Reworked[];
  plan?: Plan;
}
export type Checked = { ok: true; display: Display; version: 1 | 2 } | { ok: false; error: string };

export const ID_RE = /^[a-z0-9][a-z0-9._#-]{0,95}$/;
export const COMMIT_RE = /^[0-9a-f]{7,40}$/;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_DISPLAY_BYTES = 1_048_576;

const MAX_STRING = 8000;
export const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const ALL_NAMES: readonly string[] = FIELD_ORDER;
const V1_NAMES: readonly string[] = V1_FIELD_NAMES;

class Bad extends Error {}
const bad = (path: string, what: string): never => {
  throw new Bad(`${path}: ${what}`);
};

type Obj = Record<string, unknown>;

function obj(v: unknown, path: string, keys: readonly string[], optional: readonly string[] = []): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return bad(path || 'display', 'must be an object');
  const o = v as Obj;
  for (const k of Object.keys(o)) {
    if (!keys.includes(k) && !optional.includes(k)) bad(/^[A-Za-z]{1,40}$/.test(k) ? (path ? `${path}.${k}` : k) : path || 'display', 'unexpected key');
  }
  for (const k of keys) if (!Object.prototype.hasOwnProperty.call(o, k)) bad(path ? `${path}.${k}` : k, 'missing');
  return o;
}
function arr(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) return bad(path, 'must be an array');
  return v as unknown[];
}
function str(v: unknown, path: string): string {
  if (typeof v !== 'string') return bad(path, 'must be a string');
  if (v.length > MAX_STRING) return bad(path, `longer than ${MAX_STRING} characters`);
  return v;
}
function matching(v: unknown, path: string, re: RegExp): string {
  const s = str(v, path);
  if (!re.test(s)) return bad(path, `does not match ${re}`);
  return s;
}
function day(v: unknown, path: string): string {
  const s = matching(v, path, DAY_RE);
  if (!realDay(s)) return bad(path, 'is not a day on the calendar');
  return s;
}
export function realDay(s: string): boolean {
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(2000, m - 1, d));
  t.setUTCFullYear(y);
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
function time(v: unknown, path: string): string {
  const s = matching(v, path, TIME_RE);
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(s);
  const ok =
    m !== null &&
    realDay(m[1]!) &&
    Number(m[2]) <= 23 &&
    Number(m[3]) <= 59 &&
    (m[4] === undefined || Number(m[4]) <= 59) &&
    (m[5] === undefined || (Number(m[5]) <= 23 && Number(m[6]) <= 59)) &&
    Number.isFinite(Date.parse(s));
  if (!ok) return bad(path, 'is not a real time');
  return s;
}
function num(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return bad(path, 'must be a finite number');
  if (v < 0) return bad(path, 'must not be negative');
  return v;
}
function list<T>(v: unknown, path: string, one: (x: unknown, p: string) => T): T[] {
  return arr(v, path).map((x, i) => one(x, `${path}[${i}]`));
}

function usageRow(v: unknown, p: string): UsageRow {
  const o = obj(v, p, ['label', 'input', 'cachedRead', 'cacheWrite', 'output']);
  return {
    label: str(o.label, `${p}.label`),
    input: num(o.input, `${p}.input`),
    cachedRead: num(o.cachedRead, `${p}.cachedRead`),
    cacheWrite: num(o.cacheWrite, `${p}.cacheWrite`),
    output: num(o.output, `${p}.output`),
  };
}

function usage(v: unknown, p: string): Usage | null {
  if (v === null) return null;
  const o = obj(v, p, ['weekStart', 'allowance', 'byModel', 'byPlace', 'outputByDay']);
  let allowance: Usage['allowance'] = null;
  if (o.allowance !== null) {
    const a = obj(o.allowance, `${p}.allowance`, ['usedPercent', 'at']);
    allowance = { usedPercent: num(a.usedPercent, `${p}.allowance.usedPercent`), at: time(a.at, `${p}.allowance.at`) };
  }
  return {
    weekStart: day(o.weekStart, `${p}.weekStart`),
    allowance,
    byModel: list(o.byModel, `${p}.byModel`, usageRow),
    byPlace: list(o.byPlace, `${p}.byPlace`, usageRow),
    outputByDay: list(o.outputByDay, `${p}.outputByDay`, (x, q) => {
      const d = obj(x, q, ['day', 'output']);
      return { day: day(d.day, `${q}.day`), output: num(d.output, `${q}.output`) };
    }),
  };
}

// One read of each data property; null when the value has an accessor or other non-data property.
function plainCopy(o: object): Obj | null {
  const proto = Object.getPrototypeOf(o);
  if (proto !== Object.prototype && proto !== null) return null;
  const out: Obj = {};
  for (const k of Object.keys(o)) {
    const d = Object.getOwnPropertyDescriptor(o, k);
    if (d === undefined || !('value' in d)) return null;
    Object.defineProperty(out, k, { value: d.value, enumerable: true, writable: true, configurable: true });
  }
  return out;
}
function listCopy(a: unknown[]): unknown[] | null {
  const n = Math.min(a.length, MAX_COPIED_LINES);
  const out: unknown[] = [];
  for (let i = 0; i < n; i++) {
    const d = Object.getOwnPropertyDescriptor(a, i);
    if (d === undefined || !('value' in d)) return null;
    out.push(d.value);
  }
  return out;
}
// A fresh copy of an entry, each property read once; null when any part is not plain data.
function entryCopy(x: unknown): Obj | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null;
  const e = plainCopy(x);
  if (e === null) return null;
  if (typeof e.params === 'object' && e.params !== null && !Array.isArray(e.params)) {
    const p = plainCopy(e.params);
    if (p === null) return null;
    e.params = p;
  }
  if (Array.isArray(e.text)) {
    const t = listCopy(e.text);
    if (t === null) return null;
    e.text = t;
  }
  return e;
}

function heavyList(v: unknown, projectId: string): HeavyEntry[] {
  if (!Array.isArray(v)) return bad('heavy', 'must be an array');
  if (v.length > MAX_HEAVY) return bad('heavy', `more than ${MAX_HEAVY} entries`);
  const keys = new Set<string>();
  return v.map((x: unknown, i): HeavyEntry => {
    const p = `heavy[${i}]`;
    const copy = entryCopy(x);
    if (copy === null) return bad(p, 'keys');
    const why = checkHeavyEntry(copy);
    if (why !== null) return bad(p, why);
    const e = copy as unknown as HeavyEntry;
    if (keys.has(e.key)) bad(`${p}.key`, 'duplicate key');
    keys.add(e.key);
    if (e.project !== projectId) bad(`${p}.project`, 'is not this display\'s project');
    return { key: e.key, project: e.project, action: e.action, group: e.group, params: { ...e.params }, title: e.title, text: [...e.text] };
  });
}

const has = (o: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const PIECE_STATES: readonly PieceState[] = ['done', 'building', 'todo'];

function planText(v: unknown, path: string, max: number = MAX_PLAN_TEXT): string {
  const s = str(v, path);
  if (!/\S/.test(s)) return bad(path, 'must hold a visible character');
  if (s.length > max) return bad(path, `longer than ${max} characters`);
  return s;
}
function planCount(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) return bad(path, 'must be a whole number');
  if (v < 0) return bad(path, 'must not be negative');
  if (v > MAX_PLAN_COUNT) return bad(path, `more than ${MAX_PLAN_COUNT}`);
  return v;
}
/** A function that takes each id once. */
function idOnce(): (x: unknown, p: string) => string {
  const ids = new Set<string>();
  return (x, p) => {
    const id = matching(x, p, ID_RE);
    if (ids.has(id)) bad(p, 'duplicate id');
    ids.add(id);
    return id;
  };
}
/** Ids of items waited on; one that names no waiting item refuses nothing. */
function waitList(v: unknown, path: string): string[] {
  const raw = arr(v, path);
  if (raw.length > MAX_WAITS) bad(path, `more than ${MAX_WAITS} entries`);
  return list(raw, path, idOnce());
}
function planPieces(v: unknown, planId: (x: unknown, p: string) => string): PlanPiece[] {
  const raw = arr(v, 'plan.now.pieces');
  if (raw.length < 1 || raw.length > MAX_PLAN_PIECES) bad('plan.now.pieces', `must hold 1 to ${MAX_PLAN_PIECES}`);
  return list(raw, 'plan.now.pieces', (x, p): PlanPiece => {
    const e = obj(x, p, ['id', 'title', 'group', 'state', 'day', 'waits']);
    const id = planId(e.id, `${p}.id`);
    const title = planText(e.title, `${p}.title`);
    const group = e.group === null ? null : matching(e.group, `${p}.group`, ID_RE);
    const state = PIECE_STATES.find((s) => s === e.state);
    if (state === undefined) return bad(`${p}.state`, 'must be done, building or todo');
    if (state !== 'done' && e.day !== null) bad(`${p}.day`, 'must be null until it is done');
    const when = e.day === null ? null : day(e.day, `${p}.day`);
    return { id, title, group, state, day: when, waits: waitList(e.waits, `${p}.waits`) };
  });
}
function planBlock(v: unknown): Plan {
  const o = obj(v, 'plan', ['now', 'next', 'later'], ['past', 'asks']);
  const planId = idOnce();
  let now: PlanNow | null = null;
  if (o.now !== null) {
    const n = obj(o.now, 'plan.now', ['id', 'title', 'done', 'total'], ['short', 'pieces']);
    const id = planId(n.id, 'plan.now.id');
    const title = planText(n.title, 'plan.now.title');
    const done = planCount(n.done, 'plan.now.done');
    const total = planCount(n.total, 'plan.now.total');
    if (done > total) bad('plan.now.done', 'is more than total');
    now = { id, title, done, total };
    if (has(n, 'short')) now.short = planText(n.short, 'plan.now.short', MAX_PLAN_SHORT);
    if (has(n, 'pieces')) {
      const pieces = planPieces(n.pieces, planId);
      if (pieces.length !== total) bad('plan.now.pieces', 'are not as many as total');
      if (pieces.filter((x) => x.state === 'done').length !== done) bad('plan.now.pieces', 'are not as many done as done');
      now.pieces = pieces;
    }
  }
  const nextRaw = arr(o.next, 'plan.next');
  if (nextRaw.length > MAX_PLAN_LIST) bad('plan.next', `more than ${MAX_PLAN_LIST} entries`);
  const next = list(nextRaw, 'plan.next', (x, p): PlanNext => {
    const e = obj(x, p, ['id', 'title']);
    return { id: planId(e.id, `${p}.id`), title: planText(e.title, `${p}.title`) };
  });
  const laterRaw = arr(o.later, 'plan.later');
  if (laterRaw.length > MAX_PLAN_LIST) bad('plan.later', `more than ${MAX_PLAN_LIST} entries`);
  const later = list(laterRaw, 'plan.later', planText);
  const plan: Plan = { now, next, later };
  if (has(o, 'past')) {
    const pastRaw = arr(o.past, 'plan.past');
    if (pastRaw.length > MAX_PLAN_PAST) bad('plan.past', `more than ${MAX_PLAN_PAST} entries`);
    plan.past = list(pastRaw, 'plan.past', (x, p): PlanPast => {
      const e = obj(x, p, ['id', 'title', 'day']);
      return { id: planId(e.id, `${p}.id`), title: planText(e.title, `${p}.title`), day: day(e.day, `${p}.day`) };
    });
  }
  if (has(o, 'asks')) plan.asks = waitList(o.asks, 'plan.asks');
  return plan;
}

function decidedBy(v: unknown, path: string): NonNullable<Decided['by']> {
  if (v !== 'principal' && v !== 'coordinator') return bad(path, 'must be principal or coordinator');
  return v;
}
// These are a decided entry's own keys, not the contract's field names; display-v2.test.ts holds the latter.
const DECIDED_MORE = { by: decidedBy, question: str, why: str };

function check(value: unknown): { display: Display; version: 1 | 2 } {
  // On format 2, heavy is an optional key; on format 1 it stays an unexpected key.
  let base = value;
  let heavyRaw: unknown;
  let hasHeavy = false;
  let reworkedRaw: unknown;
  let hasReworked = false;
  let planRaw: unknown;
  let hasPlan = false;
  if (typeof value === 'object' && value !== null && !Array.isArray(value) && (value as Obj).format === 2) {
    const rest: Obj = { ...(value as Obj) };
    if (Object.prototype.hasOwnProperty.call(rest, 'heavy')) {
      heavyRaw = rest.heavy;
      hasHeavy = true;
      delete rest.heavy;
    }
    if (Object.prototype.hasOwnProperty.call(rest, 'reworked')) {
      reworkedRaw = rest.reworked;
      hasReworked = true;
      delete rest.reworked;
    }
    if (Object.prototype.hasOwnProperty.call(rest, 'plan')) {
      planRaw = rest.plan;
      hasPlan = true;
      delete rest.plan;
    }
    base = rest;
  }
  const o = obj(base, '', ['format', 'project', 'built', 'vocab', 'groups', 'items', 'decided', 'usage']);
  const version = FORMAT_VERSIONS.find((v) => v === o.format);
  if (version === undefined) return bad('format', `must be one of ${FORMAT_VERSIONS.join(', ')}`);

  const pr = obj(o.project, 'project', ['id', 'name']);
  const project = { id: matching(pr.id, 'project.id', ID_RE), name: str(pr.name, 'project.name') };

  const bt = obj(o.built, 'built', ['commit', 'at']);
  const built = { commit: matching(bt.commit, 'built.commit', version === 2 ? COMMIT40_RE : COMMIT_RE), at: time(bt.at, 'built.at') };

  const vo = obj(o.vocab, 'vocab', ['group', 'groups', 'coordinator', 'answerPlace', 'looseGroup'], version === 2 ? ['noneOption'] : []);
  const vocab: Vocab = {
    group: str(vo.group, 'vocab.group'),
    groups: str(vo.groups, 'vocab.groups'),
    coordinator: str(vo.coordinator, 'vocab.coordinator'),
    answerPlace: str(vo.answerPlace, 'vocab.answerPlace'),
    looseGroup: str(vo.looseGroup, 'vocab.looseGroup'),
  };
  if (Object.prototype.hasOwnProperty.call(vo, 'noneOption')) vocab.noneOption = str(vo.noneOption, 'vocab.noneOption');

  const groupIds = new Set<string>();
  const places = new Set<number>();
  const groups = list(o.groups, 'groups', (x, p): Group => {
    const g = obj(x, p, ['id', 'name', 'track', 'working', 'waitsOn', 'news'], version === 2 ? ['place'] : []);
    const id = matching(g.id, `${p}.id`, ID_RE);
    if (groupIds.has(id)) bad(`${p}.id`, 'duplicate id');
    groupIds.add(id);
    const t = obj(g.track, `${p}.track`, ['stages', 'current']);
    const stages = list(t.stages, `${p}.track.stages`, str);
    if (typeof t.current !== 'number' || !Number.isInteger(t.current) || t.current < -1 || t.current > stages.length - 1) {
      bad(`${p}.track.current`, `must be an integer from -1 to ${stages.length - 1}`);
    }
    const group: Group = {
      id,
      name: str(g.name, `${p}.name`),
      track: { stages, current: t.current as number },
      working: str(g.working, `${p}.working`),
      waitsOn: str(g.waitsOn, `${p}.waitsOn`),
      news: list(g.news, `${p}.news`, (n, q) => {
        const l = obj(n, q, ['day', 'text']);
        return { day: day(l.day, `${q}.day`), text: str(l.text, `${q}.text`) };
      }),
    };
    if (has(g, 'place')) {
      const place = g.place;
      if (typeof place !== 'number' || !Number.isInteger(place) || place < 0 || place > MAX_PLACE) {
        return bad(`${p}.place`, `must be a whole number from 0 to ${MAX_PLACE}`);
      }
      if (places.has(place)) bad(`${p}.place`, 'is used twice');
      places.add(place);
      group.place = place;
    }
    return group;
  });
  if (places.size !== 0 && places.size !== groups.length) bad('groups', 'some have a place and some do not');

  const groupRef = (v: unknown, p: string): string | null => {
    if (v === null) return null;
    const s = str(v, p);
    if (!groupIds.has(s)) bad(p, 'refers to no group');
    return s;
  };

  const itemIds = new Set<string>();
  const items = list(o.items, 'items', (x, p): Item => {
    const it = obj(x, p, ['id', 'group', 'order', 'answerAt', 'fields', 'waiting'], version === 2 ? ['offersNone', 'replaces'] : []);
    const id = matching(it.id, `${p}.id`, ID_RE);
    if (itemIds.has(id)) bad(`${p}.id`, 'duplicate id');
    itemIds.add(id);
    const known = version === 2 ? ALL_NAMES : V1_NAMES;
    const group = groupRef(it.group, `${p}.group`);
    const order = num(it.order, `${p}.order`);
    const answerAt = str(it.answerAt, `${p}.answerAt`);
    const fields = list(it.fields, `${p}.fields`, (f, q): Field => {
      const fo = obj(f, q, ['name', 'text']);
      if (typeof fo.name !== 'string' || !known.includes(fo.name)) bad(`${q}.name`, 'not a known field name');
      return { name: fo.name as FieldName, text: str(fo.text, `${q}.text`) };
    });
    if (version === 2) {
      const why = checkFieldsV2(fields);
      if (why !== null) bad(`${p}.fields`, why);
    }
    const item: Item = { id, group, order, answerAt, fields, waiting: num(it.waiting, `${p}.waiting`) };
    if (Object.prototype.hasOwnProperty.call(it, 'offersNone')) {
      if (it.offersNone !== true) bad(`${p}.offersNone`, 'must be true');
      item.offersNone = true;
    }
    if (Object.prototype.hasOwnProperty.call(it, 'replaces')) item.replaces = matching(it.replaces, `${p}.replaces`, ID_RE);
    return item;
  });

  let reworked: Reworked[] | undefined;
  if (hasReworked) {
    const reworkedIds = new Set<string>();
    reworked = list(reworkedRaw, 'reworked', (x, p): Reworked => {
      const r = obj(x, p, ['id', 'group', 'text', 'day', 'replaces', 'replacedBy']);
      const id = matching(r.id, `${p}.id`, ID_RE);
      if (itemIds.has(id) || reworkedIds.has(id)) bad(`${p}.id`, 'duplicate id');
      reworkedIds.add(id);
      const link = (v: unknown, q: string): string | null => (v === null ? null : matching(v, q, ID_RE));
      return {
        id,
        group: groupRef(r.group, `${p}.group`),
        text: str(r.text, `${p}.text`),
        day: day(r.day, `${p}.day`),
        replaces: link(r.replaces, `${p}.replaces`),
        replacedBy: link(r.replacedBy, `${p}.replacedBy`),
      };
    });
    const byId = new Map(reworked.map((r) => [r.id, r]));
    const itemById = new Map(items.map((i) => [i.id, i]));
    reworked.forEach((r, i) => {
      if (r.replacedBy !== null) {
        const target = byId.get(r.replacedBy);
        const item = itemById.get(r.replacedBy);
        if (target === undefined && item === undefined) bad(`reworked[${i}].replacedBy`, 'refers to no item or reworked entry');
        const back = target !== undefined ? target.replaces : (item!.replaces ?? null);
        if (back !== r.id) bad(`reworked[${i}].replacedBy`, 'is not mirrored by the replaces of its target');
      }
      if (r.replaces !== null) {
        const earlier = byId.get(r.replaces);
        if (earlier === undefined) bad(`reworked[${i}].replaces`, 'refers to no reworked entry');
        if (earlier!.replacedBy !== r.id) bad(`reworked[${i}].replaces`, 'is not mirrored by the replacedBy of the earlier entry');
      }
    });
    items.forEach((it, i) => {
      if (it.replaces === undefined) return;
      const earlier = byId.get(it.replaces);
      if (earlier === undefined) bad(`items[${i}].replaces`, 'refers to no reworked entry');
      if (earlier!.replacedBy !== it.id) bad(`items[${i}].replaces`, 'is not mirrored by the replacedBy of the earlier entry');
    });
  } else {
    items.forEach((it, i) => {
      if (it.replaces !== undefined) bad(`items[${i}].replaces`, 'refers to no reworked entry');
    });
  }

  const decidedIds = new Set<string>();
  const decided = list(o.decided, 'decided', (x, p): Decided => {
    const d = obj(x, p, ['id', 'group', 'text', 'day'], version === 2 ? Object.keys(DECIDED_MORE) : []);
    const id = matching(d.id, `${p}.id`, ID_RE);
    if (decidedIds.has(id)) bad(`${p}.id`, 'duplicate id');
    decidedIds.add(id);
    const entry: Decided = { id, group: groupRef(d.group, `${p}.group`), text: str(d.text, `${p}.text`), day: day(d.day, `${p}.day`) };
    for (const k of Object.keys(DECIDED_MORE) as (keyof typeof DECIDED_MORE)[]) {
      if (has(d, k)) Object.assign(entry, { [k]: DECIDED_MORE[k](d[k], `${p}.${k}`) });
    }
    return entry;
  });

  const display: Display = { format: version, project, built, vocab, groups, items, decided, usage: usage(o.usage, 'usage') };
  if (hasHeavy) display.heavy = heavyList(heavyRaw, project.id);
  if (reworked !== undefined) display.reworked = reworked;
  if (hasPlan) display.plan = planBlock(planRaw);
  return { display, version };
}

export function chainIds(d: Display): string[] {
  const ids = new Set<string>();
  for (const r of d.reworked ?? []) ids.add(r.id);
  for (const i of d.items) if (i.replaces !== undefined) ids.add(i.id);
  return [...ids].sort();
}

export function validateDisplay(value: unknown): Checked {
  try {
    const { display, version } = check(value);
    return { ok: true, display, version };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, error: e.message };
    throw e;
  }
}
