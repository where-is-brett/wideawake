// The checks of an answer and the lines that record it, for any project. Made-up values only: every key is made here
// or by package/made-up-answers.ts, held in memory and never written anywhere.
import { readFileSync } from 'node:fs';
import { madeUpAnswers } from '../package/made-up-answers.ts';
import type { MadeUpAnswersOptions } from '../package/made-up-answers.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../site/src/passkey.ts';
import {
  MARK_NAMES, answerLine, answerMark, certificateReason, checkAnswer, landingMarks, parseAnswerLine, parseMark, parseMarks,
  sessionMark, spoolAnswerOk, spoolSessionOk,
} from './answer-rules.js';
import { RECEIPT_REASONS, base64urlEncode } from './contract.js';
import { ID_RE } from './display.ts';
import type { Field } from './display.ts';

const PROJECT = 'example-project';
const ITEM = 'lamps.shade_1#t3';
const HOSTNAME = 'dash.example.test';
const ZONE = 'UTC';
const DAY = '2026-12-03';
const OTHER_ID = 'MNPQRSTVWXYZ0123456789ABCD';
const CRYPTO = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw };
const FIELDS: Field[] = [
  { name: 'question', text: 'Ship the made-up thing?' },
  { name: 'proposal', text: 'Yes' },
  { name: 'option', text: 'No' },
  { name: 'why', text: 'A made-up reason.' },
  { name: 'otherwise', text: 'Nothing happens.' },
  { name: 'meanwhile', text: 'We wait.' },
  { name: 'context', text: 'A made-up place.' },
  { name: 'purpose', text: 'A made-up purpose.' },
  { name: 'asked', text: '2026-12-01' },
  { name: 'by', text: 'tap' },
];
const withField = (name: string, text: string): Field[] => FIELDS.map((f) => (f.name === name ? { ...f, text } : { ...f }));
const entryOf = (fields: Field[] = FIELDS, item: string = ITEM) => ({ item, fields: fields.map((f) => ({ ...f })) });

/** A genuine answer and everything the checks are given with it. */
async function world(o: Partial<MadeUpAnswersOptions> = {}) {
  const fields = o.fields ?? FIELDS;
  const made = await madeUpAnswers({ project: PROJECT, item: ITEM, hostname: HOSTNAME, ...o, fields });
  const [answer] = made.answers;
  const [session] = made.sessions;
  return {
    answer, session, project: PROJECT, hostname: HOSTNAME,
    keys: [{ spki: base64urlEncode(made.passkey.spki), from: '2026-01-01', until: null as string | null }],
    entryNow: entryOf(fields) as unknown, entryAt: entryOf(fields) as unknown, onMain: true,
    days: { built: DAY, next: null as string | null, landing: DAY },
    usedIds: new Set<string>(), sessionsOnMain: new Map<string, string>(),
  };
}
type World = Awaited<ReturnType<typeof world>>;
const check = (input: unknown) => checkAnswer(input, CRYPTO, ZONE);
const refused = (reason: string) => ({ ok: false, reason });
/** Another canonical signature of the same length: one character inside it changed. */
const bump = (s: string) => s.slice(0, 5) + (s[5] === 'A' ? 'B' : 'A') + s.slice(6);

let GOOD: World;
beforeAll(async () => {
  GOOD = await world();
});

describe('checkAnswer', () => {
  it('takes a genuine answer', async () => {
    expect(await check(GOOD)).toEqual({ ok: true });
  });

  // One row for each reason, in the order of the checks. Each changes one thing of the genuine case.
  const rows: [string, string, () => Promise<object>][] = [
    ['signature', 'another site name than the passkey signed for', async () => ({ ...GOOD, hostname: 'other.example.test' })],
    ['answer-signature', 'another signature', async () => ({ ...GOOD, answer: { ...GOOD.answer, signature: bump(GOOD.answer.signature) } })],
    ['session', 'an answer that names another session', async () => ({ ...GOOD, answer: { ...GOOD.answer, session: OTHER_ID } })],
    ['retired-key', 'a key that ended before the session', async () => ({ ...GOOD, keys: [{ ...GOOD.keys[0], until: '2026-12-01' }] })],
    ['not-waiting', 'no entry now', async () => ({ ...GOOD, entryNow: null })],
    ['kind', 'an entry that now asks to be confirmed', async () => ({ ...GOOD, entryNow: entryOf(withField('by', 'confirm')) })],
    ['changed', 'another question now', async () => ({ ...GOOD, entryNow: entryOf(withField('question', 'Ship another thing?')) })],
    ['not-on-main', 'not on main', async () => ({ ...GOOD, onMain: false })],
    ['before-display', 'built two days after the answer', async () => ({ ...GOOD, days: { ...GOOD.days, built: '2026-12-05' } })],
    ['behind', 'a next build three days before the answer', async () => ({ ...GOOD, days: { ...GOOD.days, next: '2026-11-30' } })],
    ['too-old', 'a landing eight days after the answer', async () => ({ ...GOOD, days: { ...GOOD.days, landing: '2026-12-11' } })],
    ['outside-session', 'a session that began long after the answer day', async () => world({ day: DAY, from: '2026-12-20T10:00:00Z' })],
    ['text', 'a signed text the entry does not offer', async () => world({ text: 'Maybe' })],
    ['barred', 'an entry that holds a reordering character', async () => world({ fields: withField('why', `A made-up${String.fromCharCode(0x202e)} reason.`) })],
    ['answered', 'an id already used', async () => ({ ...GOOD, usedIds: new Set([GOOD.answer.id]) })],
    ['check-off', 'an answer given with the check off', async () => world({ mode: 'off' })],
  ];
  it.each(rows)('%s: %s', async (reason, _what, input) => {
    expect(await check(await input())).toEqual(refused(reason));
  });

  it('the rows above are every receipt reason, each once', () => {
    expect(rows.map(([reason]) => reason).sort()).toEqual([...RECEIPT_REASONS].sort());
  });

  it('has no default zone: without one the genuine answer is not accepted', async () => {
    // @ts-expect-error the zone is not optional
    const r = await checkAnswer(GOOD, CRYPTO);
    expect(r.ok).toBe(false);
  });

  it('certificateReason has no default zone either', async () => {
    const ctx = { project: PROJECT, hostname: HOSTNAME, keys: GOOD.keys, sessionsOnMain: GOOD.sessionsOnMain };
    expect(await certificateReason(GOOD.session, ctx, CRYPTO, ZONE)).toBeNull();
    // @ts-expect-error the zone is not optional
    const r = await certificateReason(GOOD.session, ctx, CRYPTO);
    expect(typeof r).toBe('string');
  });
});

describe('an entry is exactly { item, fields }, each field exactly { name, text }', () => {
  let calls = 0;
  /** The same object with one property turned into an accessor that counts its calls. */
  function accessor<T extends object>(base: T, key: keyof T & (string | number)): T {
    const value = base[key];
    Object.defineProperty(base, key, { enumerable: true, get() { calls++; return value; } });
    return base;
  }
  class Entry {
    item = ITEM;
    fields = entryOf().fields;
  }
  class OneField {
    name = 'question';
    text = 'Ship the made-up thing?';
  }
  const first = (field: unknown) => ({ item: ITEM, fields: [field, ...entryOf().fields.slice(1)] });
  const hole = () => {
    const e = entryOf();
    delete (e.fields as unknown[])[2];
    return e;
  };

  const rows: [string, () => unknown][] = [
    ['an accessor as item', () => accessor(entryOf(), 'item')],
    ['an accessor as fields', () => accessor(entryOf(), 'fields')],
    ['an accessor as a place in the list', () => {
      const e = entryOf();
      accessor(e.fields, 0);
      return e;
    }],
    ['an accessor as a name', () => first(accessor({ ...FIELDS[0] }, 'name'))],
    ['an accessor as a text', () => first(accessor({ ...FIELDS[0] }, 'text'))],
    ['one key too many', () => ({ ...entryOf(), extra: 1 })],
    ['a class instance', () => new Entry()],
    ['another item', () => entryOf(FIELDS, 'lamps.shade_1#t4')],
    ['fields that are no list', () => ({ item: ITEM, fields: {} })],
    ['a field with one key too many', () => first({ ...FIELDS[0], extra: 'x' })],
    ['a field with no text', () => first({ name: 'question' })],
    ['a text that is a number', () => first({ name: 'question', text: 5 })],
    ['a name that is a number', () => first({ name: 5, text: 'Ship the made-up thing?' })],
    ['a field that is a class instance', () => first(new OneField())],
    ['a list with a hole', hole],
  ];
  it.each(rows)('%s is not-waiting, and no accessor is called', async (_what, entry) => {
    calls = 0;
    expect(await check({ ...GOOD, entryNow: entry() })).toEqual(refused('not-waiting'));
    expect(calls).toBe(0);
  });

  it('a reference is an item id of the display shape, and nothing else', () => {
    expect(spoolAnswerOk(GOOD.answer)).toBe(true);
    expect(spoolSessionOk(GOOD.session)).toBe(true);
    for (const item of ['q-1', 'a', 'a'.repeat(96), ITEM]) expect(spoolAnswerOk({ ...GOOD.answer, item })).toBe(true);
    for (const item of ['', 'Q-1', 'q 1', 'q:1', '#t3', 'a'.repeat(97)]) expect(spoolAnswerOk({ ...GOOD.answer, item })).toBe(false);
  });
});

describe('the lines', () => {
  const KINDS = [
    ['tap', 'on', 'Answer-tap', 'By tap, '],
    ['confirmed', 'on', 'Answer-confirmed', 'By tap, confirmed, '],
    ['tap-off', 'off', 'Answer-tap-off', 'By tap, '],
    ['confirmed-off', 'off', 'Answer-confirmed-off', 'By tap, confirmed, '],
  ] as const;

  it('MARK_NAMES is the six, in order, and frozen', () => {
    expect(MARK_NAMES).toEqual(['Answer-session', 'Answer-session-off', 'Answer-tap', 'Answer-confirmed', 'Answer-tap-off', 'Answer-confirmed-off']);
    expect(Object.isFrozen(MARK_NAMES)).toBe(true);
  });

  it.each([
    ['on', 'session', 'Answer-session'],
    ['off', 'session-off', 'Answer-session-off'],
  ] as const)('the session line, %s, parses back to the same session', async (mode, name, mark) => {
    const { session } = await world({ mode });
    const line = sessionMark(session) as string;
    expect(line.startsWith(`${mark}: `)).toBe(true);
    expect(line.toLowerCase().startsWith('answer-')).toBe(true);
    expect(parseMark(line)).toEqual({ name, session });
  });

  it.each(KINDS)('the %s line parses back to the same id and item', async (kind, mode, mark) => {
    const { answer } = await world({ mode, kind });
    const line = answerMark(answer, ITEM) as string;
    expect(line.startsWith(`${mark}: ${ITEM}: `)).toBe(true);
    expect(line.toLowerCase().startsWith('answer-')).toBe(true);
    expect(parseMark(line)).toMatchObject({ name: 'answer', answer: { id: answer.id, item: ITEM } });
    expect(parseMark(line)).toMatchObject({ answer });
  });

  it('no line is made under another reference than the item', () => {
    expect(answerMark(GOOD.answer, 'lamps.shade_1#t4')).toBeNull();
    expect(answerMark(GOOD.answer, undefined)).toBeNull();
  });

  it.each(KINDS)('the %s answer line names no one and parses back', async (kind, mode, _mark, head) => {
    const { answer } = await world({ mode, kind });
    const line = answerLine(answer) as string;
    expect(line.startsWith(head)).toBe(true);
    expect(line.endsWith(`, "Yes", ${DAY}, ${answer.id}`)).toBe(true);
    expect(parseAnswerLine(line)).toEqual({ kind, text: 'Yes', day: DAY, id: answer.id });
  });

  it.each(['on', 'off'] as const)('the lines of a landing, %s, parse back together', async (mode) => {
    const { answer, session } = await world({ mode });
    const lines = landingMarks([{ answer, session }]) as string[];
    expect(lines).toEqual([sessionMark(session), answerMark(answer, ITEM)]);
    expect(parseMarks(lines)).toMatchObject({ ok: true, sessions: [session], answers: [{ answer }] });
  });
});

/** The genuine fields without the one of this name. */
const without = (name: string): Field[] => FIELDS.filter((f) => f.name !== name).map((f) => ({ ...f }));

describe('an entry whose list is not the full list does not wait', () => {
  const swapped = (): Field[] => {
    const f = entryOf().fields;
    const why = f.findIndex((x) => x.name === 'why');
    [f[why], f[why + 1]] = [f[why + 1], f[why]];
    return f;
  };
  const rows: [string, () => Field[]][] = [
    ['an empty list', () => []],
    ['no by', () => without('by')],
    ['by twice', () => [...entryOf().fields, { name: 'by', text: 'tap' }]],
    ['two fields in another order', swapped],
    ['a name that is not a known one', () => entryOf().fields.map((f) => (f.name === 'why' ? { name: 'reason' as Field['name'], text: f.text } : f))],
  ];
  it.each(rows)('%s is not-waiting', async (_what, fields) => {
    expect(await check({ ...GOOD, entryNow: { item: ITEM, fields: fields() } })).toEqual(refused('not-waiting'));
  });
});

describe('the entry as built must be the one that was answered', () => {
  const rows: [string, () => unknown][] = [
    ['no entry', () => null],
    ['another item with the same fields', () => entryOf(FIELDS, 'lamps.shade_1#t4')],
    ['another why', () => entryOf(withField('why', 'Another made-up reason.'))],
    ['no by', () => entryOf(without('by'))],
  ];
  it.each(rows)('%s is changed', async (_what, entry) => {
    expect(await check({ ...GOOD, entryAt: entry() })).toEqual(refused('changed'));
  });

  it('an accessor as fields is changed, and is never called', async () => {
    let calls = 0;
    const entry = entryOf();
    const fields = entry.fields;
    Object.defineProperty(entry, 'fields', { enumerable: true, get() { calls++; return fields; } });
    expect(await check({ ...GOOD, entryAt: entry })).toEqual(refused('changed'));
    expect(calls).toBe(0);
  });
});

describe('an entry is read only from what it holds itself', () => {
  class List<T> extends Array<T> {}
  const listed = (change: (fields: Field[]) => unknown) => {
    const e = entryOf();
    return { item: e.item, fields: change(e.fields) };
  };
  /** A Proxy whose every trap throws. */
  function thrower<T extends object>(target: T): T {
    const no = (): never => {
      throw new Error('a trap that throws');
    };
    return new Proxy(target, { get: no, getOwnPropertyDescriptor: no, getPrototypeOf: no, has: no, ownKeys: no });
  }
  const rows: [string, () => unknown][] = [
    ['an inherited entry', () => Object.create(entryOf())],
    ['a list with an extra property', () => listed((f) => Object.assign(f, { extra: 1 }))],
    ['a list with a symbol property', () => listed((f) => Object.assign(f, { [Symbol('extra')]: 1 }))],
    ['a list of an Array subclass', () => listed((f) => List.from(f))],
    ['an entry that is a Proxy whose traps throw', () => thrower(entryOf())],
    ['a list that is a Proxy whose traps throw', () => listed((f) => thrower(f))],
    ['a field that is a Proxy whose traps throw', () => listed((f) => [thrower(f[0]), ...f.slice(1)])],
  ];
  it.each(rows)('%s is not-waiting', async (_what, entry) => {
    expect(await check({ ...GOOD, entryNow: entry() })).toEqual(refused('not-waiting'));
  });

  it('an entry with a null prototype is taken', async () => {
    expect(await check({ ...GOOD, entryNow: Object.assign(Object.create(null), entryOf()) })).toEqual({ ok: true });
  });
});

describe('a mark has one spelling', () => {
  const tap = () => answerMark(GOOD.answer, ITEM) as string;
  const rows: [string, (line: string) => string][] = [
    ['the name in small letters', (l) => l.replace('Answer-tap', 'answer-tap')],
    ['the kind with a capital', (l) => l.replace('Answer-tap', 'Answer-Tap')],
    ['two spaces after the colon', (l) => l.replace('Answer-tap: ', 'Answer-tap:  ')],
    ['a reference in upper case', (l) => l.replace(ITEM, ITEM.toUpperCase())],
    ['a reference with a space', (l) => l.replace(ITEM, 'lamps shade#t3')],
    ['a reference that begins with a hash', (l) => l.replace(ITEM, '#t3')],
    ['a reference of 97 characters', (l) => l.replace(ITEM, 'a'.repeat(97))],
    ['an unknown name', (l) => l.replace('Answer-tap', 'Answer-words')],
  ];
  it.each(rows)('parseMark gives null for %s', (_what, change) => {
    const line = tap();
    expect(parseMark(line)).not.toBeNull();
    expect(change(line)).not.toBe(line);
    expect(parseMark(change(line))).toBeNull();
  });

  it.each([
    ['on', 'Answer-session'],
    ['off', 'Answer-session-off'],
  ] as const)('parseMark gives null for another spelling of the session line, %s', async (mode, name) => {
    const { session } = await world({ mode });
    const line = sessionMark(session) as string;
    expect(parseMark(line)).not.toBeNull();
    for (const other of [name.toLowerCase(), name.toUpperCase(), name.replace('session', 'Session')]) {
      expect(parseMark(line.replace(`${name}: `, `${other}: `))).toBeNull();
    }
    expect(parseMark(line.replace(`${name}: `, `${name}:  `))).toBeNull();
  });

  it.each(['answer-tap: nonsense', 'ANSWER-SESSION: x', 'Answer-words: something'])('parseMarks refuses a list that also holds %s, at its line', (bad) => {
    const lines = landingMarks([{ answer: GOOD.answer, session: GOOD.session }]) as string[];
    expect(parseMarks(lines)).toMatchObject({ ok: true });
    expect(parseMarks([...lines, bad])).toEqual({ ok: false, line: 2 });
    expect(parseMarks([bad, ...lines])).toEqual({ ok: false, line: 0 });
  });
});

describe('the Answer line has one spelling', () => {
  const ID = '0123456789ABCDEFGHJKMNPQRS';
  const TAIL = `, ${DAY}, ${ID}`;
  const FORMS = [
    ['tap', `By tap, "Yes", 2026-12-03, ${ID}`],
    ['confirmed', `By tap, confirmed, "Yes", 2026-12-03, ${ID}`],
    ['tap-off', `By tap, with the check off, "Yes", 2026-12-03, ${ID}`],
    ['confirmed-off', `By tap, confirmed, with the check off, "Yes", 2026-12-03, ${ID}`],
  ] as const;
  const answer = (kind: string, text: string) => ({ ...GOOD.answer, id: ID, kind, text });

  it.each(FORMS)('%s: the line, written out, is made and parsed', (kind, line) => {
    expect(answerLine(answer(kind, 'Yes'))).toBe(line);
    expect(parseAnswerLine(line)).toEqual({ kind, text: 'Yes', day: DAY, id: ID });
  });

  it.each(FORMS)('%s: null for another spelling', (_kind, line) => {
    for (const other of [
      line.replace('By tap', 'by tap'),
      line.replace(', "Yes"', ',"Yes"'),
      line.replace(', "Yes"', ',  "Yes"'),
      line.replace('"Yes"', '42'),
    ]) {
      expect(other).not.toBe(line);
      expect(parseAnswerLine(other)).toBeNull();
    }
  });

  // An empty text is a line of the one shape. Check 8 is what refuses the answer.
  it.each(FORMS)('%s: an empty text is made and parsed back', (kind, line) => {
    const empty = line.replace('"Yes"', '""');
    expect(answerLine(answer(kind, ''))).toBe(empty);
    expect(parseAnswerLine(empty)).toEqual({ kind, text: '', day: DAY, id: ID });
  });

  it.each(FORMS)('%s: a text that looks like a form comes back as that text', (kind) => {
    for (const text of ['confirmed, "x"', 'with the check off, "x"', `"Yes"${TAIL}`]) {
      expect(parseAnswerLine(answerLine(answer(kind, text)))).toEqual({ kind, text, day: DAY, id: ID });
    }
  });

  it.each(FORMS)('%s: a text of 8,000 units is made and parsed back, one of 8,001 is not', (kind) => {
    const text = 'x'.repeat(8000);
    const line = answerLine(answer(kind, text)) as string;
    const mark = answerMark(answer(kind, text), ITEM) as string;
    expect(parseAnswerLine(line)).toEqual({ kind, text, day: DAY, id: ID });
    expect(parseMark(mark)).toMatchObject({ name: 'answer', answer: { kind, text } });
    expect(answerLine(answer(kind, `${text}x`))).toBeNull();
    expect(answerMark(answer(kind, `${text}x`), ITEM)).toBeNull();
    expect(parseAnswerLine(line.replace('"x', '"xx'))).toBeNull();
    expect(parseMark(mark.replace('"x', '"xx'))).toBeNull();
  });

  // Every unit a quote, which doubles: the units that would take six characters are all barred.
  it('the longest lines with a reference of 96 characters parse back', () => {
    const item = 'a'.repeat(96);
    const text = '"'.repeat(8000);
    const long = { ...answer('confirmed-off', text), item };
    const mark = answerMark(long, item) as string;
    expect(parseMark(mark)).toMatchObject({ name: 'answer', answer: long });
    expect(parseAnswerLine(answerLine(long))).toEqual({ kind: 'confirmed-off', text, day: DAY, id: ID });
  });
});

describe('an entry may say where it sits', () => {
  const placed = (place: unknown) => ({ ...entryOf(), place });

  it.each([
    ['now', { entryNow: placed('a made-up place') }],
    ['as built', { entryAt: placed('a made-up place') }],
    ['now and as built, in two places', { entryNow: placed('one place'), entryAt: placed('another place') }],
  ])('a good entry with a place is taken, %s', async (_when, entries) => {
    expect(await check({ ...GOOD, ...entries })).toEqual({ ok: true });
  });

  let calls = 0;
  const rows: [string, () => unknown][] = [
    ['a place that is a number', () => placed(5)],
    ['a place that is null', () => placed(null)],
    ['a place that is an accessor', () => Object.defineProperty(entryOf(), 'place', { enumerable: true, get() { calls++; return 'a made-up place'; } })],
    ['a place that is not enumerable', () => Object.defineProperty(entryOf(), 'place', { enumerable: false, value: 'a made-up place' })],
    ['a place and one more key', () => ({ ...placed('a made-up place'), extra: 1 })],
  ];
  it.each(rows)('%s is not-waiting', async (_what, entry) => {
    calls = 0;
    expect(await check({ ...GOOD, entryNow: entry() })).toEqual(refused('not-waiting'));
    expect(calls).toBe(0);
  });
});

it('the shared file holds the id shape of format/display.ts', () => {
  expect(readFileSync(new URL('./answer-rules.js', import.meta.url), 'utf8')).toContain(String(ID_RE));
});
