import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateDisplay } from '../../format/display.ts';
import type { Display, Plan, PlanNow, Usage } from '../../format/display.ts';
import { exampleDisplay } from '../../format/example-display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeBin, runZsh, testCopy } from './harness.ts';

// The courier takes all of format 2: every optional key, each value held as format/display.ts holds it alone, but for a few that are
// the site's to judge: a barred character in a heavy title or text, the length of a title with emoji, a short built.commit, a decided by.
const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-courier-format2-'));
const home = join(dir, 'home');
mkdirSync(home);
// No case here asserts "late", so the copy has the clock lifted.
const copy = testCopy(script, join(dir, 'bin'), 'lifted');
const fakes = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let counter = 0;
function verdict(content: unknown): string {
  const file = join(dir, `f${counter++}.json`);
  writeFileSync(file, JSON.stringify(content));
  const r = runZsh(copy, ['--check', file, '--kind', 'display'], { path: fakes, home, cwd: dir });
  return `${r.code} ${r.out.trimEnd()}${r.err}`;
}
const siteTakes = (content: unknown): string => {
  const r = validateDisplay(content);
  return r.ok ? 'ok' : r.error;
};

// ---- one made-up list that holds every optional key ----------------------------------------------------------------

/** The type with every optional key demanded. */
type Full<T> = T extends readonly (infer U)[] ? Full<U>[] : T extends object ? { [K in keyof T]-?: Full<T[K]> } : T;
type Everything = Omit<Full<Display>, 'plan' | 'usage'> & { plan: Full<Plan> & { now: Full<PlanNow> }; usage: NonNullable<Full<Usage | null>> };

const everything = (): Everything => ({
  format: 2,
  project: { id: 'tea-stand', name: 'Tea stand' },
  built: { commit: 'a'.repeat(40), at: '2026-12-02T09:30:00Z' },
  vocab: { group: 'area', groups: 'areas', coordinator: 'the lead', answerPlace: "the lead's session", looseGroup: 'General', noneOption: 'None of these' },
  groups: [{ id: 'counter', name: 'Counter', place: 0, track: { stages: ['Idea', 'Build'], current: 1 }, working: 'The menu board', waitsOn: 'Nothing', news: [{ day: '2026-12-01', text: 'The board is up' }] }],
  items: [{ id: 'q-new', group: 'counter', order: 1, answerAt: "the lead's session", fields: structuredClone(exampleDisplayV2.items[0]!.fields), waiting: 1, offersNone: true, replaces: 'q-mid' }],
  reworked: [
    { id: 'q-old', group: 'counter', text: 'An older question', day: '2026-11-28', replaces: null, replacedBy: 'q-mid' },
    { id: 'q-mid', group: null, text: 'The question in other words', day: '2026-11-29', replaces: 'q-old', replacedBy: 'q-new' },
  ],
  decided: [{ id: 'd-1', group: 'counter', text: 'The board is white', day: '2026-12-01', by: 'principal', question: 'Which colour?', why: 'It is easy to read.' }],
  usage: {
    weekStart: '2026-11-30',
    allowance: { usedPercent: 41.5, at: '2026-12-02T09:30:00Z' },
    byModel: [{ label: 'Large', input: 1, cachedRead: 2, cacheWrite: 3, output: 4 }],
    byPlace: [{ label: 'Lead', input: 1, cachedRead: 2, cacheWrite: 3, output: 4 }],
    outputByDay: [{ day: '2026-12-01', output: 4 }],
  },
  heavy: [{ key: 'b'.repeat(64), project: 'tea-stand', action: 'pick-option', group: 'counter', params: { option: 'one' }, title: 'Pick one', text: ['Pick option one.'] }],
  plan: {
    now: { id: 'now-1', title: 'The first cup', done: 0, total: 1, short: 'First cup', pieces: [{ id: 'piece-1', title: 'A piece', group: 'counter', state: 'todo', day: null, waits: ['q-new'] }] },
    next: [{ id: 'next-1', title: 'Paying by card' }],
    later: ['A loyalty card'],
    past: [{ id: 'past-1', title: 'The name', day: '2026-11-20' }],
    asks: ['q-new'],
  },
});

/** Every optional member of every exported interface of the source text, as `Interface.member`. */
function optionalMembers(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const out: string[] = [];
  for (const m of code.matchAll(/export interface (\w+)[^{]*\{/g)) {
    const start = m.index + m[0].length;
    let at = start;
    for (let depth = 1; depth > 0 && at < code.length; at++) depth += code[at] === '{' ? 1 : code[at] === '}' ? -1 : 0;
    for (const member of code.slice(start, at - 1).matchAll(/(\w+)\?\s*:/g)) out.push(`${m[1]}.${member[1]}`);
  }
  return out;
}

/** The objects of the made-up list that are of each interface. */
function holders(d: Everything): Record<string, object[]> {
  const u = d.usage;
  return {
    Display: [d],
    Vocab: [d.vocab],
    Group: d.groups,
    Track: d.groups.map((g) => g.track),
    NewsLine: d.groups.flatMap((g) => g.news),
    Item: d.items,
    Field: d.items.flatMap((i) => i.fields),
    Reworked: d.reworked,
    Decided: d.decided,
    Usage: [u],
    UsageRow: [...u.byModel, ...u.byPlace],
    HeavyEntry: d.heavy,
    Plan: [d.plan],
    PlanNow: [d.plan.now],
    PlanNext: d.plan.next,
    PlanPast: d.plan.past,
    PlanPiece: d.plan.now.pieces,
  };
}
/** The optional members of the source that the made-up list does not hold. */
function missing(source: string): string[] {
  const held = holders(everything());
  return optionalMembers(source).filter((name) => {
    const [kind, key] = name.split('.') as [string, string];
    return !(held[kind] ?? []).some((o) => Object.prototype.hasOwnProperty.call(o, key));
  });
}

const source = readFileSync(new URL('../../format/display.ts', import.meta.url), 'utf8');
const OPTIONAL = optionalMembers(source);

/** The made-up list with one optional key taken out, and with it what only mirrored that key. */
function without(name: string): unknown {
  const d = everything();
  const [kind, key] = name.split('.') as [string, string];
  for (const o of holders(d)[kind]!) delete (o as Record<string, unknown>)[key];
  const loose = d as unknown as Display;
  if (name === 'Item.replaces') loose.reworked![1]!.replacedBy = null;
  if (name === 'Display.reworked') for (const i of loose.items) delete i.replaces;
  return d;
}

describe('the made-up list holds every optional key of the format', () => {
  it('the source has optional members, and the list holds them all', () => {
    expect(OPTIONAL).toContain('Item.offersNone');
    expect(OPTIONAL).toContain('Display.heavy');
    expect(missing(source)).toEqual([]);
  });

  it.each([
    ['in an interface', 'export interface Item {', 'Item.ghost'],
    ['in a one-line interface', 'export interface NewsLine {', 'NewsLine.ghost'],
  ])('a member added %s is reported', (_what, opening, name) => {
    const changed = source.replace(opening, `${opening} ghost?: string;`);
    expect(changed).not.toBe(source);
    expect(missing(changed)).toEqual([name]);
  });

  it('a member of a new interface is reported', () => {
    expect(missing(`${source}\nexport interface Newer { odd?: number }\n`)).toEqual(['Newer.odd']);
  });

  it('passes the site and the courier whole', () => {
    expect(siteTakes(everything())).toBe('ok');
    expect(verdict(everything())).toBe('0 ok');
  });

  it.each(OPTIONAL)('passes both without %s', (name) => {
    const d = without(name);
    expect(siteTakes(d)).toBe('ok');
    expect(verdict(d)).toBe('0 ok');
  });

  it.each([['heavy'], ['reworked'], ['plan'], ['heavy', 'reworked'], ['heavy', 'plan'], ['reworked', 'plan'], []])('passes both with only these of the three at the root: %s %s', (...kept: string[]) => {
    const d = everything() as unknown as Record<string, unknown> & Display;
    for (const k of ['heavy', 'reworked', 'plan']) if (!kept.includes(k)) delete d[k];
    if (!kept.includes('reworked')) delete d.items[0]!.replaces;
    expect(siteTakes(d)).toBe('ok');
    expect(verdict(d)).toBe('0 ok');
  });

  it('another root key beside them is refused', () => {
    expect(verdict({ ...everything(), more: [] })).toBe('1 refused display shape');
  });
});

// ---- wrong values, and right ones at their limits ----------------------------------------------------------------

type Loose = Record<string, any>;
/** The made-up list with `value` at the place `at`, written as a refusal writes it. */
function put(at: string, value: unknown): Loose {
  const out = everything() as unknown as Loose;
  const keys = at.split(/[.[\]]+/).filter(Boolean);
  const last = keys.pop()!;
  let holder = out;
  for (const k of keys) holder = holder[k] as Loose;
  holder[last] = value;
  return out;
}
const times = <T>(length: number, one: (i: number) => T): T[] => Array.from({ length }, (_, i) => one(i));
const hexKey = (i: number) => i.toString(16).padStart(64, '0');
const entries = (n: number) => times(n, (i) => ({ ...everything().heavy[0]!, key: hexKey(i) }));
const paramsOf = (n: number) => Object.fromEntries(times(n, (i) => [`p${i}`, 'v']));
/** A copy of the dictionary at `at` with a key more, or less. */
const extra = (at: string, key: string, value: unknown) => put(`${at}.${key}`, value);
const lacking = (at: string, key: string) => {
  const d = put(`${at}.${key}`, null);
  const keys = at.split(/[.[\]]+/).filter(Boolean);
  delete keys.reduce<Loose>((o, k) => o[k] as Loose, d)[key];
  return d;
};

/** [the place, a wrong value, the courier's refusal] */
const at = (place: string, values: unknown[], why = 'shape'): [string, unknown, string][] => values.map((v) => [place, v, `${place} ${why}`]);
const WRONG: [string, unknown, string][] = [
  ...at('heavy', [{}, null, 5, 'x', entries(51)]),
  ...at('heavy[0]', ['x', null, []]),
  ...at('heavy[0].key', ['A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 12, null]),
  ...at('heavy[0].project', ['Bad Id', 5, null]),
  ...at('heavy[0].action', ['a', 'Ab', '1ab', 'a_b', 'a'.repeat(33), 5, null]),
  ...at('heavy[0].group', ['', 'a b', 'x'.repeat(129), 5, null]),
  ...at('heavy[0].params', [{}, paramsOf(9), [], 'x', 5, null, { Ab: 'v' }, { '1a': 'v' }, { 'a-b': 'v' }, { a_1: 'v' }, { ['a'.repeat(33)]: 'v' }]),
  ...at('heavy[0].params.option', ['', 'a b', 'x'.repeat(129), 5, true, null, {}]),
  ...at('heavy[0].title', ['', 7, null, {}, []]),
  ...at('heavy[0].title', ['x'.repeat(201)], 'too-long'),
  ...at('heavy[0].text', [[], times(41, () => 'x'), 'x', 5, null, {}]),
  ...at('heavy[0].text', [['x'.repeat(8000), 'x'.repeat(8000), 'x'.repeat(385)], ['\u00e9'.repeat(8000), '\u00e9'.repeat(193)]], 'too-long'),
  ...at('heavy[0].text[0]', ['', 3, null, {}, []]),
  ...at('heavy[0].text[0]', ['x'.repeat(8001)], 'too-long'),
  ...at('reworked', [{}, null, 5, 'x']),
  ...at('reworked[0]', ['x', null, []]),
  ...at('reworked[0].id', [null, 'Bad Id', 5]),
  ...at('reworked[0].group', ['Bad Id', 5, true]),
  ...at('reworked[0].text', [null, 5, true, {}, []]),
  ...at('reworked[0].text', ['x'.repeat(8001)], 'too-long'),
  ...at('reworked[0].day', [null, '2026-12-0', 5]),
  ...at('reworked[0].replaces', ['Bad Id', 5, true, {}]),
  ...at('reworked[0].replacedBy', ['Bad Id', 5, true, []]),
  ...at('items[0].offersNone', [false, 'true', 1, null, {}]),
  ...at('items[0].replaces', [null, 'Bad Id', 5, true, {}]),
  ...at('vocab.noneOption', [5, true, null]),
];

describe('a wrong value at a new place', () => {
  it.each(WRONG)('%s as %o is refused by both', (place, value, refusal) => {
    const d = put(place, value);
    expect(siteTakes(d)).not.toBe('ok');
    expect(verdict(d)).toBe(`1 refused ${refusal}`);
  });

  it.each<[string, () => Loose, string]>([
    ['a heavy entry with a key more', () => extra('heavy[0]', 'more', 'x'), 'heavy[0]'],
    ['a heavy entry with a key that holds a digit', () => extra('heavy[0]', 'x1', 'x'), 'heavy[0]'],
    ...['action', 'group', 'key', 'params', 'project', 'text', 'title'].map((k): [string, () => Loose, string] => [`a heavy entry without ${k}`, () => lacking('heavy[0]', k), 'heavy[0]']),
    ['a reworked entry with a key more', () => extra('reworked[0]', 'more', 'x'), 'reworked[0]'],
    ...['id', 'group', 'text', 'day', 'replaces', 'replacedBy'].map((k): [string, () => Loose, string] => [`a reworked entry without ${k}`, () => lacking('reworked[0]', k), 'reworked[0]']),
    ['a key with a digit in vocab', () => extra('vocab', 'a1', 'x'), 'vocab'],
    ['a key with a digit in a dictionary named params elsewhere', () => extra('groups[0]', 'params', { a1: 'x' }), 'groups[0].params'],
  ])('%s is refused by both', (_what, make, place) => {
    const d = make();
    expect(siteTakes(d)).not.toBe('ok');
    expect(verdict(d)).toBe(`1 refused ${place} shape`);
  });
});

describe('right values at their limits pass both', () => {
  it.each<[string, () => Loose]>([
    ['a title of 200 characters', () => put('heavy[0].title', 'x'.repeat(200))],
    ['40 lines', () => put('heavy[0].text', times(40, () => 'A line'))],
    ['a line of 8,000 characters', () => put('heavy[0].text', ['x'.repeat(8000)])],
    ['lines of 16,384 bytes together', () => put('heavy[0].text', ['x'.repeat(8000), 'x'.repeat(8000), 'x'.repeat(384)])],
    ['lines of 16,384 bytes in characters of two', () => put('heavy[0].text', ['\u00e9'.repeat(8000), '\u00e9'.repeat(192)])],
    ['no entry', () => put('heavy', [])],
    ['50 entries', () => put('heavy', entries(50))],
    ['8 params, their keys with digits', () => put('heavy[0].params', paramsOf(8))],
    ['a param key of 32 letters and digits', () => put('heavy[0].params', { [`a${'1'.repeat(31)}`]: 'v' })],
    ['a param value of 128 characters', () => put('heavy[0].params.option', 'A.b_c#d-'.repeat(16))],
    ['a group of 128 characters', () => put('heavy[0].group', 'A.b_c#d-'.repeat(16))],
    ['an action of 2 characters', () => put('heavy[0].action', 'ab')],
    ['an action of 32 characters', () => put('heavy[0].action', `a${'-'.repeat(31)}`)],
    ['a hash whose digits look like a telephone number', () => put('heavy[0].key', `2025550143${'a'.repeat(54)}`)],
    ['a reworked text with a line break and quotation marks', () => put('reworked[0].text', 'He said "no",\nthen / later.')],
  ])('%s', (_what, make) => {
    const d = make();
    expect(siteTakes(d)).toBe('ok');
    expect(verdict(d)).toBe('0 ok');
  });
});

const EMAIL = 'x@y.z';
const PHONE = '202 555 0143';
describe('the new texts are screened', () => {
  it.each(['vocab.noneOption', 'reworked[0].text', 'heavy[0].title', 'heavy[0].text[0]'])('%s', (place) => {
    expect(verdict(put(place, `write to ${EMAIL} now`))).toBe(`1 refused ${place} email`);
    expect(verdict(put(place, `ring ${PHONE} now`))).toBe(`1 refused ${place} phone`);
  });

  it('a line of over 2,000 characters with a backslash, which plutil is asked for', () => {
    expect(verdict(put('heavy[0].text[0]', `\\${'a'.repeat(2000)} ${EMAIL}`))).toBe('1 refused heavy[0].text[0] email');
    expect(verdict(put('heavy[0].text', [`\\${'a'.repeat(8000 - 1)}`, `\\${'a'.repeat(8000 - 1)}`, 'x'.repeat(385)]))).toBe('1 refused heavy[0].text too-long');
  });
});

describe('the new keys on format 1', () => {
  const one = (): Loose => structuredClone(exampleDisplay) as unknown as Loose;
  it.each<[string, (d: Loose) => void, string]>([
    ['heavy', (d) => (d.heavy = []), 'display'],
    ['reworked', (d) => (d.reworked = []), 'display'],
    ['plan', (d) => (d.plan = { now: null, next: [], later: [] }), 'display'],
    ['offersNone', (d) => (d.items[0].offersNone = true), 'items[0].offersNone'],
    ['replaces', (d) => (d.items[0].replaces = 'q-0'), 'items[0].replaces'],
    ['noneOption', (d) => (d.vocab.noneOption = 'None of these'), 'vocab.noneOption'],
  ])('%s is refused by both', (_what, add, place) => {
    const d = one();
    add(d);
    expect(siteTakes(d)).not.toBe('ok');
    expect(verdict(d)).toBe(`1 refused ${place} shape`);
  });

  it('the list without them passes', () => {
    expect(verdict(one())).toBe('0 ok');
  });
});
