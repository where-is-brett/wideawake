import { answerMessage, requestMessage, certJson, hasBarred, REQUEST_SKEW_MS, SETTLES_MAX } from './contract.js';
import { ID_RE } from './display.ts';
import {
  RUNNING_CHAT, SAY_MAX, LIVE_REPLY_MAX, CARD_REASON_MAX, CARD_LINE_MAX, NAMES_MAX, CHOICE_RE, ITEM_ID_RE, STOP_REASONS,
  sayMessage, againMessage, cardMessage, sayFault, againFault, cardFault, textFault, timeFault,
} from './live-message.js';
import type { Say, Again, Card } from './live-message.js';

const SESSION = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const OTHER = '01ARZ3NDEKTSV4RRFFQ69G5FB0';

const say: Say = { id: '01ARZ3NDEKTSV4RRFFQ69G5FAW', project: 'demo', chat: '~lead', text: 'Hello there', model: null, effort: 'high', at: '2026-01-10T12:00:00.000Z' };
const again: Again = { id: '01ARZ3NDEKTSV4RRFFQ69G5FAX', project: 'demo', chat: 'item-1', messages: ['01ARZ3NDEKTSV4RRFFQ69G5FAW'], at: '2026-01-10T12:01:00.000Z' };
const card: Card = {
  id: '01ARZ3NDEKTSV4RRFFQ69G5FAY', project: 'demo', chat: '~lead', words: 'Use the blue one', settles: ['which colour'],
  reason: 'it was chosen', replaces: null, at: '2026-01-10T12:02:00.000Z',
};

/** An emoji and the two things no text may hold, made from numbers so this file stays plain. */
const EMOJI = String.fromCodePoint(0x1f600);
const LONE_HIGH = String.fromCharCode(0xd800);
const LONE_LOW = String.fromCharCode(0xdc00);
const NUL = String.fromCharCode(0);
const BLANKS = ['', ' ', '\n\t  '];

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`);
const ids = (n: number) => Array.from({ length: n }, (_, i) => `01ARZ3NDEKTSV4RRFFQ69G${String(i).padStart(4, '0')}`);
const without = (value: object, key: string) => Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));

it('gives the three texts, byte for byte', () => {
  expect(sayMessage(SESSION, say)).toBe(
    '["chat","say","01ARZ3NDEKTSV4RRFFQ69G5FAV","01ARZ3NDEKTSV4RRFFQ69G5FAW","demo","~lead","Hello there",null,"high","2026-01-10T12:00:00.000Z"]',
  );
  expect(againMessage(SESSION, again)).toBe(
    '["chat","again","01ARZ3NDEKTSV4RRFFQ69G5FAV","01ARZ3NDEKTSV4RRFFQ69G5FAX","demo","item-1",["01ARZ3NDEKTSV4RRFFQ69G5FAW"],"2026-01-10T12:01:00.000Z"]',
  );
  expect(cardMessage(SESSION, card)).toBe(
    '["chat","card","01ARZ3NDEKTSV4RRFFQ69G5FAV","01ARZ3NDEKTSV4RRFFQ69G5FAY","demo","~lead","Use the blue one",["which colour"],"it was chosen",null,"2026-01-10T12:02:00.000Z"]',
  );
  expect(JSON.parse(cardMessage(SESSION, { ...card, replaces: { card: OTHER } }))[9]).toEqual(['card', OTHER]);
  expect(JSON.parse(cardMessage(SESSION, { ...card, replaces: { item: 'item-1' } }))[9]).toEqual(['item', 'item-1']);
});

it('no text of one kind can be read as another kind, an answer, a request or a certificate', () => {
  const texts = [
    sayMessage(SESSION, say),
    againMessage(SESSION, again),
    cardMessage(SESSION, card),
    answerMessage(SESSION, 'a'.repeat(64)),
    requestMessage(SESSION, '1', 'GET', '/api/state', '-'),
    certJson({ session: SESSION, project: 'demo', mode: 'on', publicKey: 'k', from: say.at, until: say.at }),
  ];
  const heads = texts.map((t) => {
    const [first, second] = JSON.parse(t);
    return first === 'chat' ? `${first} ${second}` : String(first);
  });
  expect(heads).toEqual(['chat say', 'chat again', 'chat card', 'answer', 'request', 'session']);
});

it('every single changed value changes the text', () => {
  const check = <T extends object>(make: (session: string, value: T) => string, value: T, changes: { [K in keyof T]-?: T[K] }) => {
    const before = make(SESSION, value);
    expect(make(OTHER, value)).not.toBe(before);
    expect(Object.keys(changes).sort()).toEqual(Object.keys(value).sort());
    for (const [key, changed] of Object.entries(changes)) expect(make(SESSION, { ...value, [key]: changed }), key).not.toBe(before);
  };
  check(sayMessage, say, { id: OTHER, project: 'other', chat: 'item-1', text: 'Hello there.', model: 'model-1', effort: null, at: '2026-01-10T12:00:00.001Z' });
  check(againMessage, again, { id: OTHER, project: 'other', chat: '~lead', messages: [OTHER], at: '2026-01-10T12:01:00.001Z' });
  check(cardMessage, card, {
    id: OTHER, project: 'other', chat: 'item-1', words: 'Use the red one', settles: [], reason: 'another', replaces: { card: OTHER },
    at: '2026-01-10T12:02:00.001Z',
  });
  const three = [null, { card: OTHER }, { item: OTHER }].map((replaces) => cardMessage(SESSION, { ...card, replaces }));
  expect(new Set(three).size).toBe(3);
});

it('takes emoji, line breaks, quotes and 2,000 characters; refuses 2,001, a blank, a lone surrogate, U+0000', () => {
  expect([SAY_MAX, LIVE_REPLY_MAX, CARD_REASON_MAX, CARD_LINE_MAX, NAMES_MAX]).toEqual([2000, 16_000, 500, 200, 50]);
  const rich = `"quoted" 'single' \\ ${EMOJI}\r\nsecond line`;
  const long = EMOJI + 'x'.repeat(SAY_MAX - EMOJI.length);
  expect(long).toHaveLength(2000);
  for (const text of [rich, long]) {
    expect(sayFault({ ...say, text })).toBeNull();
    expect(cardFault({ ...card, words: text })).toBeNull();
    expect(JSON.parse(sayMessage(SESSION, { ...say, text }))[6]).toBe(text);
  }
  const bad = [long + 'x', ...BLANKS, `a${LONE_HIGH}b`, `a${LONE_LOW}b`, `ab${LONE_HIGH}`, `a${NUL}b`];
  for (const text of bad) {
    expect(sayFault({ ...say, text }), JSON.stringify(text)).toBe('text');
    expect(cardFault({ ...card, words: text }), JSON.stringify(text)).toBe('text');
  }

  expect(cardFault({ ...card, reason: 'r'.repeat(CARD_REASON_MAX) })).toBeNull();
  expect(cardFault({ ...card, settles: [] })).toBeNull();
  expect(cardFault({ ...card, settles: Array(SETTLES_MAX).fill('s'.repeat(CARD_LINE_MAX)) })).toBeNull();
  for (const reason of ['r'.repeat(CARD_REASON_MAX + 1), ' ', `a${NUL}`]) expect(cardFault({ ...card, reason }), JSON.stringify(reason)).toBe('text');
  for (const line of ['s'.repeat(CARD_LINE_MAX + 1), '', ' ', LONE_HIGH]) expect(cardFault({ ...card, settles: ['fine', line] }), JSON.stringify(line)).toBe('text');
});

it('a value with a missing key, a wrong type or an extra key is shape, and nothing throws', () => {
  const kinds: [string, (v: unknown) => 'shape' | 'text' | null, object][] = [['say', sayFault, say], ['again', againFault, again], ['card', cardFault, card]];
  for (const [name, fault, good] of kinds) {
    expect(fault(good), name).toBeNull();
    for (const v of [undefined, null, true, 1, 'text', [], {}, [good]]) expect(fault(v), `${name} ${JSON.stringify(v)}`).toBe('shape');
    expect(fault({ ...good, extra: 1 }), `${name} extra`).toBe('shape');
    for (const key of Object.keys(good)) {
      expect(fault(without(good, key)), `${name} without ${key}`).toBe('shape');
      expect(fault({ ...good, [key]: 7 }), `${name} ${key} 7`).toBe('shape');
      expect(fault({ ...good, [key]: undefined }), `${name} ${key} undefined`).toBe('shape');
    }
    for (const id of ['', 'abc', SESSION.toLowerCase(), SESSION + 'A']) expect(fault({ ...good, id }), `${name} id ${id}`).toBe('shape');
    for (const chat of [RUNNING_CHAT, 'demo.item#1', 'a'.repeat(96)]) expect(fault({ ...good, chat }), `${name} chat ${chat}`).toBeNull();
    for (const chat of ['', '~other', 'Upper', 'a b', 'a'.repeat(97)]) expect(fault({ ...good, chat }), `${name} chat ${chat}`).toBe('shape');
    for (const project of ['demo', 'demo.item#1', 'a'.repeat(96)]) expect(fault({ ...good, project }), `${name} project ${project}`).toBeNull();
    for (const project of ['', '~lead', 'Upper', 'a b', 'a'.repeat(97)]) expect(fault({ ...good, project }), `${name} project ${project}`).toBe('shape');
    const times = ['', 'yesterday', '2026-01-10T12:00:00Z', '2026-01-10T12:00:00.000+00:00', '2026-02-30T12:00:00.000Z', '2026-13-01T12:00:00.000Z', '2026-01-10T24:00:00.000Z'];
    for (const at of times) expect(fault({ ...good, at }), `${name} at ${at}`).toBe('shape');
  }

  for (const key of ['model', 'effort']) {
    for (const v of [null, 'a', '1.5', 'model-1.5', 'a'.repeat(40)]) expect(sayFault({ ...say, [key]: v }), `${key} ${v}`).toBeNull();
    for (const v of ['', 'A', '-a', 'a b', 'a'.repeat(41)]) expect(sayFault({ ...say, [key]: v }), `${key} ${v}`).toBe('shape');
  }
  expect(CHOICE_RE.test('a'.repeat(40))).toBe(true);
  expect(STOP_REASONS).toEqual(['stop', 'time', 'tries', 'check', 'old']);

  expect(againFault({ ...again, messages: ids(NAMES_MAX) })).toBeNull();
  for (const messages of [[], ids(NAMES_MAX + 1), [OTHER, OTHER], ['abc'], [7], [OTHER, null], OTHER]) {
    expect(againFault({ ...again, messages }), JSON.stringify(messages)).toBe('shape');
  }

  for (const settles of [lines(SETTLES_MAX + 1), [7], ['fine', null], 'fine']) expect(cardFault({ ...card, settles }), JSON.stringify(settles)).toBe('shape');
  for (const replaces of [{ card: OTHER }, { item: 'item-1' }]) expect(cardFault({ ...card, replaces })).toBeNull();
  const wrong = [{}, [], 'item-1', { card: 'abc' }, { item: '~lead' }, { item: 7 }, { other: OTHER }, { card: OTHER, item: 'item-1' }, { card: OTHER, extra: 1 }];
  for (const replaces of wrong) expect(cardFault({ ...card, replaces }), JSON.stringify(replaces)).toBe('shape');

  // A shape fault beside a text fault is shape.
  expect(sayFault({ ...say, text: '', at: 'yesterday' })).toBe('shape');
  expect(cardFault({ ...card, words: '', settles: [' ', 7] })).toBe('shape');
});

it('textFault: 1 and max characters pass; 0, max + 1, a blank and a text that is no string do not', () => {
  for (const max of [CARD_LINE_MAX, SAY_MAX, LIVE_REPLY_MAX]) {
    expect(textFault('x', max)).toBeNull();
    expect(textFault('x'.repeat(max), max)).toBeNull();
    expect(textFault('x'.repeat(max + 1), max)).toBe('text');
  }
  for (const text of [...BLANKS, undefined, null, 7, true, ['x'], { length: 1 }]) expect(textFault(text, 10), JSON.stringify(text)).toBe('text');
  // UTF-16 units: an emoji counts two.
  expect(textFault(EMOJI, 2)).toBeNull();
  expect(textFault(EMOJI, 1)).toBe('text');
});

it('timeFault: each edge, one millisecond inside and one outside; a time that does not parse is session', () => {
  const session = { from: '2026-01-10T10:00:00.000Z', until: '2026-01-10T18:00:00.000Z' };
  const noon = Date.parse('2026-01-10T12:00:00.000Z');
  const hour = 3_600_000;
  const day = 24 * hour;
  const iso = (ms: number) => new Date(ms).toISOString();
  expect(REQUEST_SKEW_MS).toBe(300_000);

  const first = Date.parse(session.from) - REQUEST_SKEW_MS;
  expect(timeFault(iso(first), session, noon, day)).toBeNull();
  expect(timeFault(iso(first - 1), session, noon, day)).toBe('session');

  const last = Date.parse(session.until) + REQUEST_SKEW_MS;
  expect(timeFault(iso(last), session, last, day)).toBeNull();
  expect(timeFault(iso(last + 1), session, last + 1, day)).toBe('session');

  expect(timeFault(iso(noon + REQUEST_SKEW_MS), session, noon, day)).toBeNull();
  expect(timeFault(iso(noon + REQUEST_SKEW_MS + 1), session, noon, day)).toBe('ahead');

  expect(timeFault(iso(noon - hour), session, noon, hour)).toBeNull();
  expect(timeFault(iso(noon - hour - 1), session, noon, hour)).toBe('old');

  // Outside the session and too old is session; too old for now but inside the session is old.
  expect(timeFault(iso(first - 1), session, noon, hour)).toBe('session');
  expect(timeFault(session.from, session, noon, hour)).toBe('old');

  for (const bad of ['', '-', 'yesterday']) {
    expect(timeFault(bad, session, noon, day), `at ${bad}`).toBe('session');
    expect(timeFault(iso(noon), { ...session, from: bad }, noon, day), `from ${bad}`).toBe('session');
    expect(timeFault(iso(noon), { ...session, until: bad }, noon, day), `until ${bad}`).toBe('session');
  }
});

const chars = (...points: number[]) => String.fromCodePoint(...points);
const hex = (cp: number) => `U+${cp.toString(16).toUpperCase()}`;

it('refuses characters that reorder words or that nobody sees, and a text with nothing to see', () => {
  const unseen = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0xe0000, 0xe0041, 0xe0fff];
  for (const cp of unseen) {
    const text = `ab${chars(cp)}cd`;
    expect(textFault(text, 100), hex(cp)).toBe('text');
    expect(sayFault({ ...say, text }), hex(cp)).toBe('text');
    expect(cardFault({ ...card, words: text }), hex(cp)).toBe('text');
  }
  for (const nothing of [chars(0x200b), chars(0x200b, 0x200b), chars(0x200d, 0xfe0f), chars(0x2060), chars(0x3164), chars(0x7f), ` ${chars(0x200b)}\n\t`]) {
    expect(textFault(nothing, 100), JSON.stringify(nothing)).toBe('text');
  }
  const technologist = chars(0x1f469, 0x200d, 0x1f4bb);
  const heart = chars(0x2764, 0xfe0f);
  for (const seen of ['a\nb', 'a\r\nb', 'a\tb', technologist, heart]) {
    expect(textFault(seen, 100), JSON.stringify(seen)).toBeNull();
    expect(cardFault({ ...card, words: seen }), JSON.stringify(seen)).toBeNull();
  }
  for (const beside of [`a${chars(0x200b)}`, `${chars(0x200b)}a`]) expect(textFault(beside, 100), JSON.stringify(beside)).toBe('text');
});

it('refuses every barred character inside a text but tab, line breaks and the two an emoji needs', () => {
  for (const cp of [0x200e, 0x200f, 0x061c]) {
    for (const text of [`a${chars(cp)}1`, `1${chars(cp)}a`, `a ${chars(cp)} 1`]) expect(textFault(text, 100), `${hex(cp)} ${text.length}`).toBe('text');
  }
  for (const cp of [0x200b, 0x200c, 0x2060, 0xfe00, 0xad, 0x08, 0x1b, 0x85, 0x2028, 0xfeff]) {
    const text = `ab${chars(cp)}cd`;
    expect(textFault(text, 100), hex(cp)).toBe('text');
    expect(sayFault({ ...say, text }), hex(cp)).toBe('text');
    expect(cardFault({ ...card, words: text }), hex(cp)).toBe('text');
  }
});

it('takes U+FE0F only after a visible character, and U+200D only after one or after U+FE0F', () => {
  const vs = chars(0xfe0f);
  const zwj = chars(0x200d);
  const blank = chars(0x2800);
  const wrong = [`a${vs}${vs}`, `${vs}a`, `a ${vs}`, `a\n${vs}`, `a${blank}${vs}`, `a${zwj}${zwj}b`, `${zwj}a`, `a ${zwj}b`, `a${zwj}${vs}`, blank, `${blank}${blank}`, `${blank} \n`];
  for (const text of wrong) expect(textFault(text, 100), JSON.stringify(text)).toBe('text');

  const family = [0x1f468, 0x1f469, 0x1f467, 0x1f466].map((cp) => chars(cp)).join(zwj);
  const burning = chars(0x2764, 0xfe0f, 0x200d, 0x1f525);
  const keycap = chars(0x31, 0xfe0f, 0x20e3);
  const toned = chars(0x1f44d, 0x1f3fd);
  const tonedWorker = chars(0x1f469, 0x1f3fd, 0x200d, 0x1f4bb);
  for (const text of [family, burning, keycap, toned, tonedWorker, `a${blank}b`, 'a\tb\nc\r\nd']) {
    expect(textFault(text, 100), JSON.stringify(text)).toBeNull();
    expect(sayFault({ ...say, text }), JSON.stringify(text)).toBeNull();
  }
});

it("a card's line and reason hold nothing barred, no line break and no emoji joiner either", () => {
  for (const cp of [0x09, 0x0a, 0x0d, 0x85, 0xad, 0x200b, 0x200d, 0x2028, 0xfe0f, 0xfeff]) {
    const text = `ab${chars(cp)}cd`;
    expect(cardFault({ ...card, settles: ['fine', text] }), `line ${hex(cp)}`).toBe('text');
    expect(cardFault({ ...card, reason: text }), `reason ${hex(cp)}`).toBe('text');
  }
  for (const cp of [0x09, 0x0a, 0x0d, 0x200d, 0xfe0f]) expect(cardFault({ ...card, words: `ab${chars(cp)}cd` }), `words ${hex(cp)}`).toBeNull();
  expect(cardFault({ ...card, reason: `so ${chars(0x1f600)}`, settles: [`this ${chars(0x1f600)}`] })).toBeNull();
});

it('a list with a hole is shape', () => {
  expect(againFault({ ...again, messages: new Array(1) })).toBe('shape');
  expect(cardFault({ ...card, settles: new Array(3) })).toBe('shape');
});

it("textFault's verdict on every code point is hasBarred's, alone and after a letter", () => {
  const differing: string[] = [];
  const passes = new Set(['\t', '\n', '\r', chars(0xfe0f), chars(0x200d)]);
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    const ch = String.fromCodePoint(cp);
    const barred = hasBarred(ch);
    // Alone, it must be a character a person sees; after one, anything not barred may stand, and the five that pass.
    const alone = ch.trim() !== '' && cp !== 0x2800 && !barred;
    const after = !barred || passes.has(ch);
    if ((textFault(ch, 2) === null) !== alone || (textFault(`a${ch}`, 3) === null) !== after) differing.push(hex(cp));
  }
  expect(differing.slice(0, 5)).toEqual([]);
});

it('a card that replaces itself is shape', () => {
  expect(cardFault({ ...card, replaces: { card: card.id } })).toBe('shape');
});

it('timeFault refuses what it cannot tell, and no value of at makes it throw', () => {
  const session = { from: '2026-01-10T10:00:00.000Z', until: '2026-01-10T18:00:00.000Z' };
  const noon = Date.parse('2026-01-10T12:00:00.000Z');
  const at = '2026-01-10T12:00:00.000Z';
  const hostile = { toString: () => { throw new Error('read'); } };
  const bad: unknown[] = ['2026-01-10T12:00:00Z', '2026-01-10T12:00:00.000+00:00', 'Sat, 10 Jan 2026 12:00:00 GMT', undefined, null, noon, [at], Symbol('at'), hostile];
  for (const [i, value] of bad.entries()) expect(timeFault(value as string, session, noon, 1000), `case ${i}`).toBe('session');
  expect(timeFault(at, session, NaN, 1000)).toBe('ahead');
  expect(timeFault(at, session, noon, NaN)).toBe('old');
});

it("ITEM_ID_RE is the display format's, and does not match ~lead", () => {
  expect(ITEM_ID_RE.source).toBe(ID_RE.source);
  expect(ITEM_ID_RE.flags).toBe(ID_RE.flags);
  expect(RUNNING_CHAT).toBe('~lead');
  expect(ITEM_ID_RE.test(RUNNING_CHAT)).toBe(false);
});
