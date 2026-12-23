import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expectTypeOf } from 'vitest';
import { findProjectNames } from '../scripts/no-project-names.ts';
import {
  ANSWER_ID_RE,
  ANSWER_KINDS,
  answerable,
  BARRED,
  BY_RE,
  checkFieldsV2,
  CHOICES,
  COMMIT40_RE,
  DEFAULT_DAY_TIME_ZONE,
  FIELD_ORDER,
  hasBarred,
  HEX64_RE,
  isChoiceText,
  KINDS,
  kindOf,
  RECEIPT_REASON_RE,
  RECEIPT_REASONS,
  RECEIPT_STATES,
  rev,
  siteDay,
  SINGLE_FIELDS,
  splitOptions,
  V1_FIELD_NAMES,
} from './contract.js';

const webSha = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));
const nodeSha = async (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());

const f = (name: string, text: string) => ({ name, text });
const full = (opts: string[] = [], by = 'session') => [
  f('question', 'Which?'),
  f('proposal', 'Yes'),
  ...opts.map((o) => f('option', o)),
  f('why', ''),
  f('otherwise', ''),
  f('meanwhile', ''),
  f('context', ''),
  f('purpose', ''),
  f('asked', '2026-12-03'),
  f('by', by),
];

// The inclusive ranges, written out here as in the plan's table (amended 2026-12-03), never read from the constant.
const WRITTEN: [number, number][] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
];
const inWritten = (cp: number) => WRITTEN.some(([a, b]) => cp >= a && cp <= b);

test('the lists', () => {
  expect(FIELD_ORDER).toEqual(['question', 'proposal', 'option', 'why', 'otherwise', 'meanwhile', 'context', 'purpose', 'asked', 'by', 'settles']);
  expect(SINGLE_FIELDS).toEqual(['question', 'proposal', 'why', 'otherwise', 'meanwhile', 'context', 'purpose', 'asked', 'by']);
  expect(V1_FIELD_NAMES).toEqual(['question', 'proposal', 'option', 'why', 'otherwise', 'meanwhile', 'context', 'purpose', 'asked']);
  expect(KINDS).toEqual(['tap', 'confirm', 'session']);
  expect(ANSWER_KINDS).toEqual(['tap', 'confirmed', 'tap-off', 'confirmed-off']);
  expect(CHOICES).toEqual(['proposed', 'option']);
  expect(RECEIPT_STATES).toEqual(['picked-up', 'landed', 'not-recorded']);
  expect(RECEIPT_REASONS).toHaveLength(16);
  expect(RECEIPT_REASONS).toEqual(['signature', 'answer-signature', 'retired-key', 'not-waiting', 'session', 'kind', 'changed', 'not-on-main', 'before-display', 'behind', 'too-old', 'outside-session', 'check-off', 'text', 'barred', 'answered']);
  expect(BY_RE).toEqual(/^[a-z-]{1,16}$/);
  expect(RECEIPT_REASON_RE).toEqual(/^[a-z-]{1,32}$/);
  expect(ANSWER_ID_RE).toEqual(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  expect(COMMIT40_RE).toEqual(/^[0-9a-f]{40}$/);
  expect(HEX64_RE).toEqual(/^[0-9a-f]{64}$/);
  expect(DEFAULT_DAY_TIME_ZONE).toBe('UTC');
  for (const list of [FIELD_ORDER, SINGLE_FIELDS, V1_FIELD_NAMES, KINDS, ANSWER_KINDS, CHOICES, RECEIPT_STATES, RECEIPT_REASONS, BARRED]) {
    expect(Object.isFrozen(list)).toBe(true);
  }
});

test('FieldName is not plain string', () => {
  expectTypeOf<(typeof FIELD_ORDER)[number]>().toEqualTypeOf<'question' | 'proposal' | 'option' | 'why' | 'otherwise' | 'meanwhile' | 'context' | 'purpose' | 'asked' | 'by' | 'settles'>();
  expectTypeOf<(typeof FIELD_ORDER)[number]>().not.toEqualTypeOf<string>();
});

test('splitOptions as map.ts has it', () => {
  expect(splitOptions('one; two; ')).toEqual(['one', 'two']);
  expect(splitOptions('a;b')).toEqual(['a;b']);
  expect(splitOptions(' a ;  b ')).toEqual(['a', 'b']);
  expect(splitOptions('; ; ')).toEqual([]);
  expect(splitOptions('')).toEqual([]);
  expect(splitOptions('x;  y')).toEqual(['x', 'y']); // the plan's ['x;  y'] was an error; map.ts splits on "; "
});

test('hasBarred, by code point', () => {
  expect(BARRED).toEqual(WRITTEN);
  for (const [a, b] of WRITTEN) {
    expect(hasBarred(String.fromCodePoint(a))).toBe(true);
    expect(hasBarred(String.fromCodePoint(b))).toBe(true);
    if (a > 0 && !inWritten(a - 1)) expect(hasBarred(String.fromCodePoint(a - 1))).toBe(false);
    if (!inWritten(b + 1)) expect(hasBarred(String.fromCodePoint(b + 1))).toBe(false);
  }
  for (const s of ['\uD800', 'a\uDC00', '\uDE00\uD83D', '\u{1F468}\u200D\u{1F469}', '\u180E', '\uFFFA', '\u{E0041}', '\u{E0100}', '\u{E0200}']) {
    expect(hasBarred(s)).toBe(true);
  }
  for (const s of [' ', '\u00E9', '\u{1F600}', '\u00A0', '2026-12-03']) {
    expect(hasBarred(s)).toBe(false);
  }
});

test('every default-ignorable code point is barred', () => {
  const re = /\p{Default_Ignorable_Code_Point}/u;
  const missed: number[] = [];
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    if (re.test(String.fromCodePoint(cp)) && !hasBarred(String.fromCodePoint(cp))) missed.push(cp);
  }
  expect(missed).toEqual([]); // one direction only: the written list may bar more
});

test('a variation selector is refused, U+FE0F among them', () => {
  expect(hasBarred('a' + String.fromCodePoint(0xfe0f))).toBe(true);
  expect(hasBarred('a' + String.fromCodePoint(0xfe00))).toBe(true);
  expect(answerable([f('option', 'a' + String.fromCodePoint(0xfe0f))])).toBe(false);
});

test('answerable', () => {
  expect(answerable([f('question', 'Which one?'), f('option', 'Left'), f('option', 'Right')])).toBe(true);
  for (const bad of ['a\nb', 'a\u202Eb', 'a\u2028b']) {
    expect(answerable([f('question', 'Which?'), f('why', bad)])).toBe(false);
  }
});

test('checkFieldsV2', () => {
  expect(checkFieldsV2(full())).toBeNull(); // zero options
  expect(checkFieldsV2(full(['a']))).toBeNull();
  expect(checkFieldsV2(full(['a', 'b', 'c']))).toBeNull(); // several options
  for (const by of ['check', 'maybe']) expect(checkFieldsV2(full([], by))).toBeNull();
  const without = (name: string) => full().filter((x) => x.name !== name);
  const swap = (i: number, j: number) => {
    const l = full(['a']);
    [l[i], l[j]] = [l[j], l[i]];
    return l;
  };
  const bad: Record<string, { name: string; text: string }[]> = {
    'asked missing': without('asked'),
    'question missing': without('question'),
    'proposal missing': without('proposal'),
    'why missing': without('why'),
    'purpose missing': without('purpose'),
    'by missing': without('by'),
    'by before asked': swap(full(['a']).length - 2, full(['a']).length - 1),
    'proposal before question': swap(0, 1),
    'option after why': swap(2, 3),
    'question twice': [f('question', 'R'), ...full()],
    'asked twice': [...full().slice(0, -1), f('asked', 'x'), f('by', 'tap')],
    'by twice': [...full(), f('by', 'tap')],
    'unknown name': [...full().slice(0, -2), f('notAField', 'x'), f('asked', 'd'), f('by', 'tap')],
    'empty option': full(['']),
    'option of spaces': full(['   ']),
    'by upper': full([], 'TAP'),
    'by with space': full([], 'a b'),
    'by empty': full([], ''),
    'by too long': full([], 'abcdefghijklmnopq'),
    'empty list': [],
  };
  for (const [label, fields] of Object.entries(bad)) {
    const reason = checkFieldsV2(fields);
    expect(typeof reason, label).toBe('string');
    for (const x of fields) if (x.text.length > 2) expect(reason, label).not.toContain(x.text);
  }
});

test('checkFieldsV2 refuses a text that is not a string', () => {
  for (const bad of [undefined, null, 7, {}]) {
    const l: { name: string; text: unknown }[] = full();
    l[l.length - 1] = { name: 'by', text: bad };
    expect(() => checkFieldsV2(l as { name: string; text: string }[])).not.toThrow();
    expect(typeof checkFieldsV2(l as { name: string; text: string }[])).toBe('string');
    const m: { name: string; text: unknown }[] = full(['a']);
    m[2] = { name: 'option', text: bad };
    expect(typeof checkFieldsV2(m as { name: string; text: string }[])).toBe('string');
    const q: { name: string; text: unknown }[] = full();
    q[0] = { name: 'question', text: bad };
    expect(typeof checkFieldsV2(q as { name: string; text: string }[])).toBe('string');
  }
});

test('kindOf', () => {
  for (const k of ['tap', 'confirm', 'session']) expect(kindOf([f('question', 'Q'), f('asked', 'd'), f('by', k)])).toBe(k);
  expect(kindOf([f('question', 'Q'), f('asked', 'd')])).toBe('session');
  expect(kindOf([f('question', 'Q'), f('asked', 'd'), f('by', 'maybe')])).toBe('session');
  expect(kindOf([f('question', 'Q'), f('asked', 'd'), f('by', 'check')])).toBe('session');
});

test('isChoiceText', () => {
  const fields = [f('question', 'Q'), f('proposal', 'Go ahead'), f('option', 'Left'), f('option', 'Right')];
  expect(isChoiceText(fields, 'proposed', 'Go ahead')).toBe(true);
  expect(isChoiceText([f('question', 'Q'), f('proposal', '')], 'proposed', '')).toBe(false);
  expect(isChoiceText(fields, 'option', 'Right')).toBe(true);
  expect(isChoiceText(fields, 'option', 'Go ahead')).toBe(false);
  expect(isChoiceText(fields, 'option', 'Right ')).toBe(false);
});

test('isChoiceText refuses an empty option', () => {
  const fields = [f('question', 'Q'), f('option', ''), f('option', 'a')];
  expect(isChoiceText(fields, 'option', '')).toBe(false);
});

test('siteDay', () => {
  expect(siteDay(Date.UTC(2026, 11, 2, 11, 0), 'Pacific/Auckland')).toBe('2026-12-03');
  expect(siteDay(Date.UTC(2026, 11, 2, 10, 59), 'Pacific/Auckland')).toBe('2026-12-02');
  expect(siteDay(Date.UTC(2026, 5, 30, 12, 0), 'Pacific/Auckland')).toBe('2026-07-01');
  expect(siteDay(Date.UTC(2026, 11, 31, 11, 0), 'Pacific/Auckland')).toBe('2027-01-01');
  expect(siteDay(Date.UTC(2026, 11, 31, 10, 59), 'Pacific/Auckland')).toBe('2026-12-31');
});

test('siteDay assembles the day from the parts, not from a formatted string', () => {
  const Real = Intl.DateTimeFormat;
  // A stand-in whose formatted string is in another layout; only the parts are right.
  class Other extends Real {
    format(d?: Date | number): string {
      const p = Object.fromEntries(super.formatToParts(d).map((x) => [x.type, x.value]));
      return `${p.day}/${p.month}/${p.year}`;
    }
  }
  const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (l?: string | string[], o?: Intl.DateTimeFormatOptions) {
    return new Other(l, o);
  } as unknown as typeof Intl.DateTimeFormat);
  try {
    expect(siteDay(Date.UTC(2026, 11, 2, 11, 0), 'Pacific/Auckland')).toBe('2026-12-03');
    expect(siteDay(Date.UTC(2026, 11, 31, 11, 0), 'Pacific/Auckland')).toBe('2027-01-01');
  } finally {
    spy.mockRestore();
  }
});

test('rev', async () => {
  const project = 'example-project';
  const item = 'q-1';
  const lists = [
    [f('question', 'Which?'), f('option', 'a'), f('asked', '2026-12-03'), f('by', 'tap')],
    [f('question', '"q"'), f('why', '\\'), f('context', '\u{1F600}'), f('purpose', '\uD800'), f('otherwise', '\u2028'), f('meanwhile', '\u00E9')],
  ];
  const expected = (fields: { name: string; text: string }[]) => createHash('sha256').update(JSON.stringify([project, item, fields.map((x) => [x.name, x.text])]), 'utf8').digest('hex');
  for (const fields of lists) {
    const a = await rev(project, item, fields, webSha);
    expect(a).toBe(await rev(project, item, fields, nodeSha));
    expect(a).toBe(expected(fields));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  }
  const changed = [f('question', 'Which?'), f('option', 'b'), f('asked', '2026-12-03'), f('by', 'tap')];
  expect(await rev(project, item, changed, nodeSha)).not.toBe(await rev(project, item, lists[0], nodeSha));
});

test('RECEIPT_REASON_RE', () => {
  for (const r of RECEIPT_REASONS) expect(RECEIPT_REASON_RE.test(r)).toBe(true);
  for (const r of ['', 'a'.repeat(33), 'Changed', 'too_old', 'too old']) expect(RECEIPT_REASON_RE.test(r)).toBe(false);
});

test('ANSWER_ID_RE', () => {
  expect(ANSWER_ID_RE.test('0123456789ABCDEFGHJKMNPQRS')).toBe(true);
  expect(ANSWER_ID_RE.test('TVWXYZ0123456789ABCDEFGHJK')).toBe(true);
  expect(ANSWER_ID_RE.test('0'.repeat(25))).toBe(false);
  expect(ANSWER_ID_RE.test('0'.repeat(27))).toBe(false);
  expect(ANSWER_ID_RE.test('a'.repeat(26))).toBe(false);
  for (const c of 'ILOU') expect(ANSWER_ID_RE.test('0'.repeat(25) + c)).toBe(false);
});

test('the contract stands alone', () => {
  const text = readFileSync(new URL('./contract.js', import.meta.url), 'utf8');
  expect(text).not.toContain('import ');
  expect(text).not.toContain('require(');
  expect(findProjectNames([{ path: 'format/contract.js', text }])).toEqual([]);
  for (const [a, b] of WRITTEN) {
    for (let cp = a; cp <= b; cp++) {
      if (cp === 0x0a || cp === 0x09) continue; // newline and tab are layout, not content
      expect(text.includes(String.fromCodePoint(cp)), `U+${cp.toString(16)}`).toBe(false);
    }
  }
});
