import { vi } from 'vitest';
import { keySpans } from '../../format/key-shapes.ts';
import { textFault } from '../../format/live-message.js';
import { TEXTS, UUID } from '../../format/screen-reply-texts.ts';
import { screenReply } from '../../format/screen-reply.ts';
import { screenText } from '../../format/screen.ts';
import { keysByShape, screener } from './screened.ts';

// Every address, number and key here is made up. Key-like values are put together from parts, and every
// character that cannot be seen, or is not ASCII, is made from its code point.
const cp = (...points: number[]): string => String.fromCodePoint(...points);
const ZWSP = cp(0x200b);
const SHY = cp(0xad);
const WJ = cp(0x2060);
const LSEP = cp(0x2028);
const NEL = cp(0x85);
const VT = cp(0x0b);
const BIDI = cp(0x202e);
const NUL = cp(0);
const ZWJ = cp(0x200d);
const PIC = cp(0xfe0f);
const ACUTE = cp(0x301);
const HIGH = String.fromCharCode(0xd83d);
const LOW = String.fromCharCode(0xde00);
/** The full-width form of an ASCII text. */
const wide = (s: string): string => [...s].map((c) => (c === ' ' ? cp(0x3000) : cp(c.charCodeAt(0) + 0xfee0))).join('');
/** A path from its parts, so that a scan of this file for keys finds none. */
const path = (...parts: string[]): string => parts.join('/');

const NUM = '[number left out]';
const ADDR = '[address left out]';
const KEY = '[key left out]';
const D = '-'.repeat(5);
const mail = 'ana@quill.test';
const phone = '+44 20 7946 0958';
const sk = 'sk-' + 'Zq9x'.repeat(9);
const liveKey = 'sk_live_' + 'Zq9x'.repeat(3);
const hub = 'gh' + 'p_' + 'Zq9x'.repeat(8);
const pat = 'github' + '_pat_' + 'Zq9x'.repeat(6);
const slack = 'xo' + 'xb-' + 'Zq9x'.repeat(3);
const aws = 'AK' + 'IA' + 'ZQ9X'.repeat(4);
const goog = 'AI' + 'za' + 'Zq9xW'.repeat(7);
const lab = 'gl' + 'pat-' + 'Zq9x'.repeat(5);
const long = 'Zq9x'.repeat(9) + '==';
const begin = D + 'BEGIN PRIVATE KEY' + D;
const end = D + 'END PRIVATE KEY' + D;

/** The pieces as they leave: what each `add` gave, and what `end` gave. */
function pieces(parts: string[], own?: readonly string[]): string[] {
  const s = screener(own ?? []);
  const given = parts.map((p) => s.add(p));
  given.push(s.end());
  return given;
}
const through = (parts: string[], own?: readonly string[]): string => pieces(parts, own).join('');
const whole = (text: string, own?: readonly string[]): string => through([text], own);
const units = (text: string): string[] => text.split('');

/** The first cut, if any, at which something left that is not a prefix of the whole, or the join differs. */
function wrongCut(parts: string[], want: string, own?: readonly string[]): string[] | null {
  let out = '';
  for (const piece of pieces(parts, own)) {
    out += piece;
    if (!want.startsWith(out)) return parts;
  }
  return out === want ? null : parts;
}

/** Every cut into two and into three parts, and one unit at a time. */
function everyCut(text: string, want: string, own?: readonly string[]): string[] | null {
  for (let i = 0; i <= text.length; i++) {
    const two = wrongCut([text.slice(0, i), text.slice(i)], want, own);
    if (two) return two;
    for (let j = i; j <= text.length; j++) {
      const three = wrongCut([text.slice(0, i), text.slice(i, j), text.slice(j)], want, own);
      if (three) return three;
    }
  }
  return wrongCut(units(text), want, own);
}

/** The text comes out as `want`, however it is cut. */
function screens(text: string, want: string, own?: readonly string[]): void {
  expect(whole(text, own)).toBe(want);
  expect(everyCut(text, want, own)).toBeNull();
}
const stays = (text: string, own?: readonly string[]): void => screens(text, text, own);

// The Mac's own key for the site, made up: an id with a form of its own, and a secret that looks like any hash of 64.
const HEX = ['0f1e2d3c', '4b5a6978', '8796a5b4', 'c3d2e1f0'];
const OWN_ID = HEX.join('') + '.access';
const OWN_SECRET = HEX.toReversed().join('') + HEX.join('');
const OWN = [OWN_ID, OWN_SECRET];

describe("the Mac's own key", () => {
  it('has the shape of one', () => {
    expect([OWN_ID.length, OWN_SECRET.length]).toEqual([39, 64]);
  });

  /** A value in the places it can stand, and what is to leave of each. */
  const places = (value: string): [string, string, string][] => [
    ['whole', value, KEY],
    ['between words', `k ${value} y`, `k ${KEY} y`],
    ['at the end of a line', `k ${value}\nnext`, `k ${KEY}\nnext`],
    ['in brackets', `(${value}) y`, `(${KEY}) y`],
    ['behind a letter', `q${value} y`, `q${KEY} y`],
    ['before a letter', `k ${value}q y`, `k ${KEY}q y`],
    ['a space that shows nothing inside it', `k ${value.slice(0, 20)}${ZWSP}${value.slice(20)} y`, `k ${KEY} y`],
    ['a soft hyphen inside it', `k ${value.slice(0, 7)}${SHY}${value.slice(7)} y`, `k ${KEY} y`],
    ['a joiner inside it', `k ${value.slice(0, 33)}${ZWJ}${value.slice(33)} y`, `k ${KEY} y`],
    ['in full width', `k ${wide(value)} y`, `k ${KEY} y`],
  ];

  describe('the id, by its form alone', () => {
    it.each([...places(OWN_ID), ['in capitals', `k ${OWN_ID.toUpperCase()} y`, `k ${KEY} y`] as [string, string, string]])('%s', (_, text, want) => screens(text, want));
  });

  describe('the id, given as its own', () => {
    it.each(places(OWN_ID))('%s', (_, text, want) => screens(text, want, OWN));
  });

  describe('the secret, given as its own', () => {
    it.each(places(OWN_SECRET))('%s', (_, text, want) => screens(text, want, OWN));
  });

  it('lets a hash of 64 pass where none is given, the secret too', () => {
    stays(`k ${OWN_SECRET} y`);
    stays(`k ${OWN_SECRET} y`, []);
  });

  it('lets another hash of 64 pass beside the given one', () => {
    const other = '13579bdf2468ace0'.repeat(4);
    stays(`k ${other} y`, OWN);
  });

  describe("an own id's ending, a dot and a plain word, which gives nothing away by itself", () => {
    const head = '5a1c9e37'.repeat(3) + '4b5a697e';
    const id = `${head}.access`;
    it.each(['node.access', 'see file.access now', 'site.ACCESS', 'e.access'])('lets it pass in prose and code: %s', (text) => stays(text, [id]));

    // an id that the form of the site's own does not find
    const other = 'quill-7f3a9c2e1b.access';
    it('lets it pass beside an id of another form', () => stays('file.access, table.access', ['lantern-7f3a9c2e.access']));
    it.each([
      ['the whole id', id, KEY],
      ['its first part', head, KEY],
      ['eight characters of the first part', head.slice(-8), KEY],
    ])('takes %s', (_, value, want) => screens(`k ${value} y`, `k ${want} y`, [id]));
    it('takes an id of another form whole, and eight characters of its first part', () => {
      screens(`k ${other} y`, `k ${KEY} y`, [other]);
      // eight letters and digits: a sign among them does not count
      screens(`k ${other.slice(0, 9)} y`, `k ${KEY} y`, [other]);
    });
    it('takes a value whose first part is shorter than eight only whole', () => {
      screens('k ab12.access y', `k ${KEY} y`, ['ab12.access']);
      stays('k ab12 and file.access y', ['ab12.access']);
    });
  });

  it('changes nothing for an empty value', () => {
    stays('some words, 12 of them', ['']);
  });
});

describe('each shape, cut at every place into two and three parts', () => {
  const rows: [string, string, string][] = [
    ['an address', `write to ${mail}, now`, `write to ${ADDR} now`],
    ['an address at the end', `write to ${mail}`, `write to ${ADDR}`],
    ['an address in brackets', `(mail:${mail}) ok`, `${ADDR} ok`],
    ['two addresses run together', `to a@b.${mail} ok`, `to ${ADDR} ok`],
    ['a number', `call ${phone} today`, `call ${NUM} today`],
    ['a number at the end', 'call 5551 2345', `call ${NUM}`],
    ['a number in brackets and dashes', `no (020) 7946-0958 x`, `no ${NUM} x`],
    ['a number over two lines', 'at 5551\n2345 ok', `at ${NUM} ok`],
    ['a number after a date', 'on 2031-03-15 5551 2345 ok', `on 2031-03-15 ${NUM} ok`],
    ['a number with a date inside', 'no 12345 2031-03-15 678 ok', `no ${NUM} ok`],
    ['a number against an address', 'x 5551 2345@quill.test y', `x ${ADDR} y`],
    ['a secret key', `key: ${sk}.`, `key: ${KEY}.`],
    ['a payment key', `k ${liveKey} z`, `k ${KEY} z`],
    ['a code host token', `k ${hub} z`, `k ${KEY} z`],
    ['a code host fine-grained token', `k ${pat} z`, `k ${KEY} z`],
    ['a chat token', `k ${slack} z`, `k ${KEY} z`],
    ['a cloud key id', `k ${aws} z`, `k ${KEY} z`],
    ['a maps key', `k ${goog} z`, `k ${KEY} z`],
    ['another code host token', `k ${lab} z`, `k ${KEY} z`],
    ['a long run', `k=${long};`, `k=${KEY};`],
    ['a key id that begins inside another', `k ${aws.slice(0, 8)}${aws} z`, `k ${KEY} z`],
    ['a key on a line of its own', `a\r\n${sk}\r\nb`, `a\r\n${KEY}\r\nb`],
    ['a short block on one line', `x ${begin} abc ${end} y`, `x ${KEY} y`],
  ];
  test.each(rows)('%s', (_, text, want) => screens(text, want));
});

describe('a key block', () => {
  const body = [
    'Proc-Type: 4,ENCRYPTED',
    '',
    'Zq9x'.repeat(16),
    'Zq9x'.repeat(16),
    'kkkk'.repeat(16),
    'KKKK'.repeat(16),
    'seven words of a made up body line',
    'Zq==',
  ];
  const block = [begin, ...body, end].join('\n');
  const cases: [string, string, string][] = [
    ['whole', `before\n${block}`, `before\n${KEY}`],
    ['with text behind it', `before\n${block}\nafter it, words\n`, `before\n${KEY}\nafter it, words\n`],
    ['without its last line', `before\n${[begin, ...body].join('\n')}`, `before\n${KEY}`],
    ['two of them', `${block}\nand\n${block}\nend`, `${KEY}\nand\n${KEY}\nend`],
  ];
  test.each(cases)('%s, cut in two at every place and unit by unit', (_, text, want) => {
    expect(text.split('\n').length).toBeGreaterThanOrEqual(10);
    expect(whole(text)).toBe(want);
    let wrong: string[] | null = null;
    for (let i = 0; i <= text.length && !wrong; i++) wrong = wrongCut([text.slice(0, i), text.slice(i)], want);
    expect(wrong).toBeNull();
    expect(wrongCut(units(text), want)).toBeNull();
  });

  test('a short one, cut in three at every place', () => {
    screens(`a\n${begin}\nZq9x\nkk\n${end}\nb`, `a\n${KEY}\nb`);
    screens(`a\n${begin}\nZq9x\nkk`, `a\n${KEY}`);
  });

  test('nothing of an open block leaves while it is being written', () => {
    const s = screener([]);
    let out = s.add('before\n' + begin + '\n');
    for (let i = 0; i < 50; i++) out += s.add('a made up line ' + i + '\n');
    expect(out).toMatch(/^before\n(\[key left out\])?$/);
  });

  test('its first line in pieces that only meet once a barred character is gone', () => {
    screens(`${D}BE${ZWSP}GIN PRIVATE KEY${D}\nbody words\n${end} ok`, `${KEY} ok`);
  });

  test('the first END line closes it, whatever its label', () => {
    const other = D + 'END CERTIFICATE' + D;
    screens(`a\n${begin}\nbody\n${other}\nafter\n${end}\n`, `a\n${KEY}\nafter\n${end}\n`);
  });

  test('hyphens that are no block stay', () => {
    stays(`a ${D} rule of words ${D} b\n${D}\nBEGIN again ${D}\n`);
    stays(`${D}BEGIN PUBLIC KEY${D}\nwords\n`);
    stays(`only ${end} here\n`);
  });
});

describe('the normal form', () => {
  const rows: [string, string, string][] = [
    ['full-width digits and signs', `n ${wide(phone)} x`, `n ${NUM} x`],
    ['a full-width address', `to ${wide(mail)} x`, `to ${ADDR} x`],
    ['one full-width sign in an address', `to ana${cp(0xff20)}quill${cp(0xff0e)}test x`, `to ${ADDR} x`],
    ['one character that is three dots', `to ana@quill${cp(0x2026)}x y`, `to ${ADDR} y`],
    ['characters that are a digit in brackets', `n ${[0, 1, 2, 3, 4, 5, 6, 7].map((i) => cp(0x2474 + i)).join('')} x`, `n ${NUM} x`],
  ];
  test.each(rows)('%s', (_, text, want) => screens(text, want));

  // A key is looked for in the text as written and in its normal form: each form alone misses some.
  const short = 'sk-' + 'q'.repeat(19);
  test.each<[string, string, string]>([
    ['a full-width key', `k ${wide(sk)} x`, `k ${KEY} x`],
    ['a full-width letter before a key, which hides it in the normal form', `k ${wide('x')}${short}q y`, `k ${wide('x')}${KEY} y`],
    ['an accent on the last letter of a key, which hides it in the normal form', `k ${short}e${ACUTE} y`, `k ${KEY}${ACUTE} y`],
    // Taking the number out leaves the key standing on its own, so what is left is looked through once more.
    ['a key that shows only once the number against it is gone', `k 5551 2345${short}q y`, `k ${KEY} y`],
  ])('%s', (_, text, want) => screens(text, want));

  // What is left out must not depend on what else has arrived, or on whether a form had to be made at all.
  test('an accent behind what is left out stays, also when a later character is not in the normal form', () => {
    screens(`k ${aws}${ACUTE} ${cp(0x3000)}`, `k ${KEY}${ACUTE} ${cp(0x3000)}`);
  });

  test('wide white space that has left is not taken back by what begins behind it', () => {
    screens(`a${cp(0x3000)}${ACUTE}@quill.test x`, `a${cp(0x3000)}${ADDR} x`);
  });

  test('what is not left out stays as it was written, not in the normal form', () => {
    stays(`cafe${ACUTE} ${cp(0xfb01)}n ${cp(0x2460)} ${wide('ok 12')} ${cp(0x2026)} e${ACUTE}`);
  });
});

describe('barred characters', () => {
  const rows: [string, string, string][] = [
    ['taken out of words', `a${ZWSP}b${BIDI}c${NUL} d${LSEP}e`, 'abc de'],
    ['inside a number', `n 555${ZWSP}1${SHY}2345 x`, `n ${NUM} x`],
    ['a line separator inside a number', `n 5551${LSEP}2345 x`, `n ${NUM} x`],
    ['control characters inside a number', `n 55${NEL}51${VT}2345 x`, `n ${NUM} x`],
    ['inside an address', `to ana@qu${WJ}ill.te${ZWSP}st x`, `to ${ADDR} x`],
    ['inside a key', `k s${SHY}k-${ZWSP}${sk.slice(3)} x`, `k ${KEY} x`],
    ['a lone half of a pair', `a${HIGH}b ${LOW}c`, 'ab c'],
    ['two halves with a barred character between them', `a ${HIGH}${ZWSP}${LOW} b`, 'a  b'],
    ['a whole pair', `a ${HIGH}${LOW} b`, `a ${HIGH}${LOW} b`],
    ['tabs and line breaks', 'a\tb\r\nc\n', 'a\tb\r\nc\n'],
  ];
  test.each(rows)('%s', (_, text, want) => screens(text, want));

  // With letters directly before `sk-` it is no key's shape. A character nobody sees between them does not make it so.
  test('a character nobody can see between letters and a key start does not hide the key; directly written it stays', () => {
    const rest = 'sk-' + 'q'.repeat(20);
    stays(`k ab${rest} y`);
    screens(`k ab${ZWSP}${rest} y`, `k ab${KEY} y`);
  });

  test('a joined emoji cut anywhere stays whole', () => {
    const family = cp(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);
    const flag = cp(0x1f3f3, 0xfe0f, 0x200d, 0x1f308);
    stays(`hi ${family} and ${flag}${cp(0x2764, 0xfe0f)} ok`);
    stays(`1${PIC}${cp(0x20e3)} 2${PIC}${cp(0x20e3)} x${PIC}`);
  });

  test('a picture mark or a joiner out of its place is taken out', () => {
    screens(`${PIC}a ${ZWJ}b ${PIC}c x${PIC}${PIC}y`, `a b c x${PIC}y`);
    screens(`a${ZWSP}${PIC} b ${ZWSP}${ZWJ}c`, `a${PIC} b c`);
  });

  // screenText reads either mark as a break, and textFault lets both stand, so a number or a key split by one would
  // leave as it is. They are looked through, and go with what is left out.
  test('a number or a key split by a picture mark or a joiner is left out', () => {
    screens(`n 5551${ZWJ}2345 x`, `n ${NUM} x`);
    screens(`n 555${PIC}1 23${ZWJ} 45 x`, `n ${NUM} x`);
    screens(`k ${sk.slice(0, 9)}${PIC}${sk.slice(9)} x`, `k ${KEY} x`);
    screens(`${D}BE${ZWJ}GIN PRIVATE KEY${D}\nbody words\n${end} ok`, `${KEY} ok`);
  });

  test('an address that only the mark makes whole is left out too', () => {
    screens(`to a@${ZWJ}.test x`, `to ${ADDR} x`);
  });
});

describe('what stays', () => {
  test.each([
    ['a date', 'Due 2031-03-15, then 2031-04-01.\n'],
    ['dates side by side', 'from 2031-03-15 2031-04-01 on'],
    ['a date at the end', 'due 2031-03-15'],
    ['a list of short numbers', 'take 1, 2, 3, 40, 50, 600 and 10-12, 14-18 (3)'],
    ['a numbered list', '1. one\n2. two\n3. three\n'],
    ['seven digits', 'n 555 0142'],
    ['a sign that is no address', 'ask @lead or a@b now'],
    ['runs that are no key', `${'q'.repeat(40)} MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE ${'sha' + '256-' + 'Zq9x'.repeat(10)}`],
  ])('%s comes out whole', (_, text) => stays(text));

  test.each([
    ['as written', `a ${NUM} b ${KEY} c ${ADDR}`],
    ['between digits', `5551 ${NUM} 2345`],
    ['between the halves of an address', `ana@${ADDR}.test`],
  ])('the words left in brackets, %s, stay', (_, text) => stays(text));

  test('the words left in brackets beside other text make no new match', () => {
    for (const [text, want] of [
      [`a@b.${ADDR} c`, `${ADDR} left out] c`],
      [`${phone}@quill.test`, ADDR],
      [`${sk}@quill.test`, KEY],
      [`x@${sk} y`, `x@${KEY} y`],
      [`${sk}.${phone} y`, `${KEY}.${NUM} y`],
      [`${begin}\nb\n${end}@quill.test y`, `${KEY} y`],
    ]) {
      expect(whole(text)).toBe(want);
      expect(screenText(whole(text))).toBeNull();
    }
  });
});

describe('when words leave, and what end gives', () => {
  test('a run without white space waits for its end', () => {
    const s = screener([]);
    expect(s.add('alpha beta')).toBe('alpha ');
    expect(s.add('gam')).toBe('');
    expect(s.add('ma delta ')).toBe('betagamma delta ');
    expect(s.end()).toBe('');
  });

  test('digits, spaces, hyphens and brackets wait, a date too', () => {
    const s = screener([]);
    expect(s.add('due 2031-03-15 ')).toBe('due ');
    expect(s.add('(2) - ')).toBe('');
    expect(s.add('then ')).toBe('2031-03-15 (2) - then ');
  });

  test('five hyphens and what follows wait for the end of the line', () => {
    const s = screener([]);
    expect(s.add(`a ${D} some words here `)).toBe('a ');
    expect(s.add('and more ')).toBe('');
    expect(s.add('\nnext ')).toBe(`${D} some words here and more \nnext `);
  });

  test('a script without spaces shows its words a line at a time', () => {
    const s = screener([]);
    const word = cp(0x65e5, 0x672c, 0x8a9e);
    expect(s.add(word.repeat(30))).toBe('');
    expect(s.add('\n')).toBe(word.repeat(30) + '\n');
  });

  test('half a pair waits', () => {
    const s = screener([]);
    expect(s.add('a ' + HIGH)).toBe('a ');
    expect(s.add(LOW + ' b ')).toBe(HIGH + LOW + ' b ');
  });

  test('end gives the rest, screened', () => {
    const rest = (text: string): [string, string] => {
      const s = screener([]);
      return [s.add(text), s.end()];
    };
    expect(rest('see you')).toEqual(['see ', 'you']);
    expect(rest('call 5551 2345')).toEqual(['call ', NUM]);
    expect(rest(`to ${mail}`)).toEqual(['to ', ADDR]);
    expect(rest('a ' + HIGH)).toEqual(['a ', '']);
    expect(rest(`a ${D}`)).toEqual(['a ', D]);
    expect(rest('')).toEqual(['', '']);
  });
});

/** The digits of an ASCII text in the script whose zero is given. */
const inScript = (zero: number, text: string): string => text.replace(/[0-9]/g, (d) => cp(zero + Number(d)));
const marked = (text: string, mark = ACUTE): string => text.replace(/\p{Nd}/gu, (d) => d + mark);
const spaced = '202 555 0143';
const together = '2025550143';
/** One number with this between its groups. */
const by = (between: string): string => ['202', '555', '0143'].join(between);
const MINUS = cp(0x2212);
const STOP = cp(0x3002);
const HALF_STOP = cp(0xff61);

describe('a number or an address written to be missed, cut at every place into two and three parts', () => {
  const numbers: [string, string][] = [
    ['dots', by('.')],
    ['slashes', by('/')],
    ['slashes, from a zero', '0491/570/156'],
    ['slashes, in pairs', '04/00/00/00/00'],
    ['slashes after a country code', '+1 202/555/0143'],
    ['slashes after a country code and its space', '+61 491/570/156'],
    ['slashes in pairs after a country code', '+33/4/00/00/00/00'],
    ['minus signs', by(MINUS)],
    ['a next-line control', by(cp(0x85))],
    ['a space that shows nothing', by(ZWSP)],
    ['joiners', by(ZWJ)],
    ['picture signs', [...together].join(PIC)],
    ['word joiners', by(WJ)],
    ['soft hyphens', by(SHY)],
    ['accents', marked(together)],
    ['accents and spaces', marked(spaced)],
    ['Arabic-Indic digits', inScript(0x660, together)],
    ['Arabic-Indic digits and spaces', inScript(0x660, spaced)],
    ['Persian digits', inScript(0x6f0, together)],
    ['Persian digits and spaces', inScript(0x6f0, spaced)],
    ['Devanagari digits', inScript(0x966, together)],
    ['Devanagari digits and spaces', inScript(0x966, spaced)],
    ['mathematical digits', inScript(0x1d7ce, together)],
    ['digits of two units and spaces', inScript(0x104a0, spaced)],
    ['two scripts and spaces', `${inScript(0x660, '202')} 555 ${inScript(0x966, '0143')}`],
    ['minus signs and marks and spaces', marked(`202 ${MINUS} 555 ${MINUS} 0143`)],
    ['a plus and dots', '+44 20.7946.0958'],
    ['a plus and a bracket', '+61 (0)491.570.156'],
    ['a plus and slashes', '+44/20/7946/0958'],
    ['a plus, Arabic-Indic digits and dots', inScript(0x660, '+44 20.7946.0958')],
    ['a slash and a dot', '202/555.0143'],
    ['a dot and a dash', '202.555-0143'],
    ['a slash and a space', '0491/570 156'],
    ['a date that is none, before four digits', '0491-57-01-56'],
    ['the same with its area', '02-5550-01-43'],
    ['the same with its area in brackets', '(02) 5550-01-43'],
    ['the same after a code', '+47 0550-01-43'],
    ['the same after a code and an area', '+1 202 5550-01-43'],
    ['a code, a number and a date', '+44 20.7946.0958-23-12-2026'],
    ['a code in brackets and pairs', '(+33) 4.00.00.00.00'],
    ['a code in brackets and dots', '(+44) 20.7946.0958'],
    ['a code in brackets and threes', '(+61) 491.570.156'],
    ['a code from 00 and pairs', '0033 4.00.00.00.00'],
    ['a code from 00 and dots', '0044 20.7946.0958'],
    ['a code from 00 and threes', '0061 491.570.156'],
    ['a code from 00 and slashes', '0049/30/0550143'],
    ['a slash with spaces', '+49 30 / 0550143'],
    ['an area in brackets and a slash with spaces', '+49 (30) / 0550143'],
    ['from a zero, a slash', '030/0550143'],
    ['from a zero, a slash with spaces', '030 / 0550143'],
    ['from a zero, four digits and a slash', '0221/4710143'],
    ['from a zero, a slash and spaces', '0491/57 01 56'],
    ['from a zero, dots', '02.5550.0143'],
    ['from a zero, two slashes', '02/5550/0143'],
    ['from a zero, three and dots', '020.7946.0958'],
    ['from a zero, five and threes', '07700.900.123'],
    ['from a zero, five and six', '07700.900123'],
    ['from a zero, four parts', '089.999.98.043'],
    ['brackets, a space and a dot', '(202) 555.0143'],
    ['brackets and a dot', '(202)555.0143'],
    ['brackets and two dots', '(202).555.0143'],
    ['brackets and a dash with spaces', '(202) - 555-0143'],
    ...[0x30fc, 0x2d7, 0x2043, 0xb7, 0x2022].map((p): [string, string] => [`the sign U+${p.toString(16)}`, by(cp(p))]),
  ];
  it.each(numbers)('%s', (_, number) => screens(`see ${number} now`, `see ${NUM} now`));

  // What stands before the find stays.
  it.each([
    ['a path', '/', '100/200/3000'],
    ['a decimal with another stop', `0${STOP}`, '412345678'],
    ['a decimal with a full-width stop', `0${cp(0xff0e)}`, '412345678'],
  ])('%s', (_, before, number) => screens(`see ${before}${number} now`, `see ${before}${NUM} now`));

  const addresses: [string, string][] = [
    ['plain', 'robin@example.invalid'],
    ['the ideographic full stop', `robin@example${STOP}invalid`],
    ['its half width', `robin@example${HALF_STOP}invalid`],
    ['a small at sign', `robin${cp(0xfe6b)}example.invalid`],
    ['joiners', `robin${ZWJ}@${ZWJ}example${ZWJ}.${ZWJ}invalid`],
    ['picture signs', `robin${PIC}@example${PIC}.invalid`],
    ['in a link with its text', 'ana@<http://example.test|example.test>'],
    ['before a web address', 'ana@http://example.test'],
    ['in a link of markup', 'ana@](http://example.test)'],
    ['in tags', 'ana@<b>example</b>.test'],
  ];
  it.each(addresses)('an address: %s', (_, address) => screens(`see ${address} now`, `see ${ADDR} now`));

  it('leaves nothing of an address written in tag characters', () => {
    const tags = [...'robin@example.invalid'].map((c) => cp(0xe0000 + c.charCodeAt(0))).join('');
    screens(`Fine.${tags} now`, 'Fine. now');
  });

  it('leaves out the first line of a key block and a key known by its start', () => {
    screens(`see ${D}BEGIN PRIVATE KEY${D}`, `see ${KEY}`);
    screens(`see ${'sk-' + 'ant-api03-' + 'A'.repeat(40)} now`, `see ${KEY} now`);
  });

  it.each([
    ['a date', '2026-12-23'],
    ['a version', 'Version 10.20.30 is out'],
    ['counts', '12/40 done, 3/5 left'],
    ['dates with slashes', '12/23/2026 or 2026/12/23'],
    ['a date written together', 'on 20261223 it'],
    ['a day first', 'on 23 12 2026 it'],
    ['years', 'in 2024 2025 2026 and'],
    ['a date in other digits', `on ${inScript(0x660, '23 12 2026')} it`],
    ['a minus', `${MINUS}12 and 5${MINUS}3`],
    ['a mark on one digit', `a 1${ACUTE} b`],
    ['amounts', 'of +1.234.567,89 and 400.000.000 and C++ 4.176.0'],
    ['a sign at the end of a sentence', `done${STOP} then`],
    ['a decimal', 'at 0.123456789 now'],
  ])('lets pass: %s', (_, text) => stays(text));
});

describe('named words that meet', () => {
  it.each<[string, string, string]>([
    ['a number, then a key', `n 202 555 0143 ${sk} y`, `n ${NUM} ${KEY} y`],
    ['a key, then a number', `n ${sk} 202 555 0143 y`, `n ${KEY} ${NUM} y`],
    ['an address, then a number', `n ${mail} 202 555 0143 y`, `n ${ADDR} ${NUM} y`],
    ['a key against a number', `n 202 555 0143${sk} y`, `n ${KEY} y`],
    ['a key inside an address', `n x@${sk}.test y`, `n ${KEY} y`],
    // the secret ends in a digit, so the number begins inside it
    ['the given key, then a number that begins in it', `n ${OWN_SECRET} 202 555 0143 y`, `n ${KEY} y`],
    ['the given key, a word, then a number', `n ${OWN_SECRET} at 202 555 0143 y`, `n ${KEY} at ${NUM} y`],
    ['a number, then the given key', `n 202 555 0143 ${OWN_SECRET} y`, `n ${NUM} ${KEY} y`],
  ])('%s', (_, text, want) => {
    screens(text, want, OWN);
    // Looked through a second time, what left holds nothing new.
    expect(whole(want, OWN)).toBe(want);
  });
});

describe('the paths of words', () => {
  it.each([
    path('', 'Users', 'someone', 'Projects', 'lantern2', 'mac', 'live', 'screened'),
    path('site', 'src', 'components', 'Card2', 'ChatPanelHeader'),
    path('docs', 'superpowers', 'plans', '2026-12-23-Lantern-program'),
    path('piece', ['panel-checks', 'Round2', 'of-the-reader-list'].join('-')),
    // a pass phrase with a slash in it, which passes and is known
    path('Correct', 'horse-battery-staple-orange2'),
  ])('passes: %s', (text) => stays(`see ${text} now`));

  it.each([
    ['a secret with slashes in it', path('qR7tZxW2pLkM', 'vB9nQ4sHdJ', 'Yc3Fg8aTe1Uo5i')],
    ['a short path and thirty mixed characters', path('path', 'qR7tZxW2pLkMvB9nQ4sHdJYc3Fg8aT')],
    ['an unbroken run', 'Zq9x'.repeat(9)],
    ['plain words joined with dashes, no slash', ['Correct', 'horse2', 'battery-staple-orange-window'].join('-')],
    ['two parts', path('Aaaaaaaaaaaaaaaaaaaaaaaaaaaa2', 'Bbbbbbbbbb')],
    ['four digits at the end of a part', path('piece', 'Chat1234', 'checks', 'of', 'the', 'reader', 'list')],
    ['one capital alone', path('piece', 'B', 'checks', 'of', 'the', 'reader', 'list2')],
    ['digits inside a part', path('piece', 'ch4ts', 'checks', 'of', 'the', 'Reader', 'list')],
    ['a plus in it', `${path('site', 'src', 'components', 'Card2', 'ChatPanelHeader')}+list`],
  ])('is caught: %s', (_, text) => screens(`see ${text} now`, `see ${KEY} now`));

  it.each([
    ['a cloud key id cut up by slashes', path('Docs2', 'AK', 'IA', 'BLUEGREEN', 'RIVERSTONE')],
    ['a code host token cut up by slashes', path('notes2', 'gh', 'p_Northern', 'Lighthouse', 'Keepers', 'Morning')],
  ])('is caught: %s', (_, text) => {
    expect(whole(`see ${text} now`)).toBe(`see ${KEY} now`);
    expect(everyCut(`see ${text} now`, `see ${KEY} now`)).toBeNull();
  });

  it('is caught whole where a key known by its start stands in a path', () => {
    screens(`see ${path('site', 'src', 'Card2', sk)} now`, `see ${KEY} now`);
  });
});

describe('a character nobody sees in front of a known key start', () => {
  // With the hidden character gone the letters, the start and the digits are one long run, so the letters go too.
  it.each([
    ['a space that shows nothing', ZWSP],
    ['a soft hyphen', SHY],
    ['a word joiner', WJ],
    ['a joiner', ZWJ],
  ])('does not hide it: %s', (_, unseen) => screens(`k ab${unseen}${sk} y`, `k ${KEY} y`));

  it('does not hide it: before a payment key', () => screens(`k ab${ZWSP}${liveKey} y`, `k ab${KEY} y`));

  // No digit, so no long run: only the known start finds it, and the letters stay. So does a joiner behind a letter.
  const plain = 'sk-' + 'q'.repeat(24);
  it.each([
    ['a space that shows nothing', ZWSP, ''],
    ['a joiner', ZWJ, ZWJ],
  ])('does not hide one without a digit: %s', (_, unseen, stays) => screens(`k ab${unseen}${plain} y`, `k ab${stays}${KEY} y`));
});

describe('what waits still ends', () => {
  /** The most that stands held after any unit, fed one at a time, and what left before the end. */
  function held(text: string): { most: number; out: string } {
    const s = screener([]);
    let out = '';
    let most = 0;
    for (let i = 0; i < text.length; i++) {
      out += s.add(text[i]);
      most = Math.max(most, i + 1 - out.length);
    }
    return { most, out };
  }

  it('holds no more of a long reply with numbers that pass than of the same with plain digits, and little', () => {
    const plain = 'we met on 2026-12-23 and then 3 of them, in 2024-2026, left; 12/40 done. '.repeat(40);
    // The same words and places, the digits of another script, and marks and minus signs that stand to no digit.
    const other = plain.replace(/[0-9]/g, (d) => cp(0x660 + Number(d)));
    const excused = 'on 20261223 we saw 0.123456789 and 23-12-2026, then words and words went on. '.repeat(40);
    for (const text of [plain, other, excused]) {
      const { most, out } = held(text);
      expect(text.startsWith(out)).toBe(true);
      expect(most).toBeLessThan(40);
    }
    expect(held(other).most).toBeLessThanOrEqual(held(plain).most);
  });
});

describe('the harmless texts', () => {
  it.each(TEXTS.map((t) => [t.text, t.becomes] as const))('%s: %s', (text, becomes) => {
    const out = whole(text);
    if (becomes === 'whole') expect(out).toBe(text);
    else expect(out).toContain(becomes === 'key' ? KEY : NUM);
    let wrong = wrongCut(units(text), out);
    for (let i = 0; i <= text.length && !wrong; i++) wrong = wrongCut([text.slice(0, i), text.slice(i)], out);
    expect(wrong).toBeNull();
  });
});

describe('over random cuts of made-up texts', () => {
  const PATH = ['site', 'src', 'components', 'Card2', 'ChatPanelHeader'].join('/');
  const fragments = [
    'the', 'reply', 'ok.', ' ', ' ', ' ', ' ', '\n', '\n', '\t', '\r\n', ', ', '.', '@', '-', D, '(', ')', '+', '1', '23', '4567',
    '2031-03-15', mail, 'a@b.', phone, '5551 2345', wide('5551'), wide('@'), cp(0x2026), sk, hub, aws, long, begin, end, 'BEGIN ', NUM,
    ZWSP, SHY, LSEP, NUL, ZWJ, PIC, ACUTE, HIGH, LOW, cp(0x1f468), cp(0x3000), cp(0xa8), cp(0x65e5),
    // excused forms, a path of words, digits of another script, the minus sign and the Mac's own key
    '23-12-2026', '1766499600000', PATH, cp(0x662), cp(0x660, 0x664, 0x660, 0x660), cp(0x2212),
    OWN_ID, OWN_SECRET,
  ];
  /** The keys a line still holds: its shapes, without the paths the screen lets pass by its own rule. */
  const keysLeft = (line: string): [number, number][] => keysByShape(line);

  it('finds a key that stands as a part of a path of words', () => {
    expect(keysLeft(PATH)).toEqual([]);
    for (const key of [sk, hub, aws, long.slice(0, 36)]) expect(keysLeft(path(PATH, key, 'PanelHeader')), key).not.toEqual([]);
  });

  // What no screening may let through, whatever stands around it.
  const secrets = ['quill.test', '7946 0958', sk.slice(3), hub.slice(4), aws.slice(4), long.slice(0, 36)];
  let seed = 20261223;
  const next = (n: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };

  test('20,000 cuttings: nothing to find in what left, and the parts are the whole', () => {
    const bad: { why: string; parts: string[] }[] = [];
    let cuttings = 0;
    let leftOut = 0;
    let shown = 0;
    for (let t = 0; t < 500 && bad.length < 3; t++) {
      let text = '';
      for (let k = next(24) + 1; k > 0; k--) text += fragments[next(fragments.length)];
      const want = whole(text, OWN);
      shown += want.length;
      if (want.includes(' left out]')) leftOut++;
      if (screenReply(want) !== null) bad.push({ why: 'screenReply', parts: [text] });
      // A text with nothing a person can see is refused for its emptiness, which is the caller's matter.
      if (want.trim() !== '' && textFault(want, Infinity) !== null) bad.push({ why: 'textFault', parts: [text] });
      // A path of words has the shape of a key and is let through: the screen's own rule says which those are.
      if (want.split('\n').some((line) => keysLeft(line).length > 0)) bad.push({ why: 'key', parts: [text] });
      if ([...secrets, ...OWN].some((s) => want.includes(s))) bad.push({ why: 'secret', parts: [text] });
      for (let c = 0; c < 40; c++) {
        const parts: string[] = [];
        const step = [1, 3, 9, 40][next(4)];
        for (let at = 0; at < text.length;) {
          const size = next(step + 1);
          parts.push(text.slice(at, at + size));
          at += size;
        }
        cuttings++;
        if (wrongCut(parts, want, OWN)) {
          bad.push({ why: 'cut', parts });
          break;
        }
      }
    }
    expect(bad.slice(0, 3)).toEqual([]);
    expect(cuttings).toBe(20_000);
    expect(leftOut).toBeGreaterThan(100);
    expect(shown).toBeGreaterThan(5_000);
  });
});

describe('the work does not grow with the square of the length', () => {
  /** The units handed to every expression and to `normalize` while `run` runs. */
  function work(run: () => void): number {
    let units = 0;
    const exec = RegExp.prototype.exec;
    const normalize = String.prototype.normalize;
    const spies = [
      vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (this: RegExp, text: string) {
        units += Math.max(1, String(text).length - (this.global || this.sticky ? this.lastIndex : 0));
        return exec.call(this, text);
      }),
      vi.spyOn(String.prototype, 'normalize').mockImplementation(function (this: string, form?: string) {
        units += this.length;
        return normalize.call(this, form);
      }),
    ];
    try {
      run();
    } finally {
      for (const s of spies) s.mockRestore();
    }
    return units;
  }

  const N = 16_000;
  const fill = (part: string): string => part.repeat(Math.ceil(N / part.length)).slice(0, N);
  // A square would be some 128 million units; two hundred for each unit of the reply is 3.2 million.
  test.each<[string, string, (out: string) => boolean]>([
    ['a reply of ordinary words', fill('some words, 12 of them. '), (out) => out.length === N],
    ['one run of letters', fill('q'), (out) => out.length === N],
    ['one run of address signs', fill('a@'), (out) => out.length === N],
    ['one run of digits and spaces', fill('1 '), (out) => out.startsWith(NUM)],
    ['hyphens without a line end', D + fill(' word').slice(5), (out) => out.length === N],
    ['an open key block', begin + fill('\nwords').slice(begin.length), (out) => out === KEY],
    // the forms of the chat's looser screen
    ['digits of another script and spaces', fill(`${cp(0x661)} `), (out) => out.startsWith(NUM)],
    ['digits with marks and spaces', fill(`1${ACUTE} `), (out) => out.startsWith(NUM)],
    ['digits and minus signs', fill(`1${cp(0x2212)}`), (out) => out.startsWith(NUM)],
    // one find of the whole length: the count below takes what is left of the text for each find
    ['dots and spaces between groups', `+${fill('12.12 ').slice(1)}`, (out) => out.startsWith(NUM)],
    ['a plus and groups with slashes', `+${fill('12/').slice(1)}`, (out) => out.startsWith(NUM)],
    ['words with numbers that pass', fill('on 20261223 and 0.123456789 of 2024-2026, '), (out) => out.length === N],
    ['paths of words', fill(`${path('site', 'src', 'components', 'Card2', 'ChatPanelHeader')} `), (out) => out.length === N],
    // the fill can end in the first half of a pair, which does not leave
    ['emoji of two joined', fill(`ok ${cp(0x1f469)}${ZWJ}${cp(0x1f4bb)} `), (out) => out.length >= N - 1],
  ])('%s, one unit at a time', (_, text, right) => {
    let out = '';
    const handed = work(() => {
      const s = screener([]);
      for (let i = 0; i < text.length; i++) out += s.add(text[i]);
      out += s.end();
    });
    expect(right(out)).toBe(true);
    expect(handed).toBeLessThan(200 * N);
  });

  // Many separate finds in one reply, judged by the clock: the count above takes what is left of the text for each find.
  it('many separate numbers, one unit at a time', () => {
    const text = fill('202.555 0143 ');
    let best = Infinity;
    let out = '';
    for (let round = 0; round < 3 && best >= 2000; round++) {
      const from = performance.now();
      const s = screener([]);
      out = '';
      for (let i = 0; i < text.length; i++) out += s.add(text[i]);
      out += s.end();
      best = Math.min(best, performance.now() - from);
    }
    expect(out.startsWith(NUM)).toBe(true);
    expect(best).toBeLessThan(2000);
  });
});

/** Whether eight characters of the value that stand together there stand together in the text, read without breaks. */
function holds(text: string, value: string): boolean {
  const read = text.toLowerCase().normalize('NFKC');
  for (let i = 0; i + 8 <= value.length; i++) if (read.includes(value.slice(i, i + 8))) return true;
  return false;
}
/** A value in groups of a length, with a space between two. */
const grouped = (value: string, n: number): string => value.match(new RegExp(`.{1,${n}}`, 'g'))!.join(' ');

describe('the own values in other shapes', () => {
  const half = [OWN_SECRET.slice(0, 32), OWN_SECRET.slice(32)];
  const broken = (between: string): string => half.join(between);
  it.each([
    ['in capitals', OWN_SECRET.toUpperCase()],
    ['the id in capitals, past its own form', OWN_ID.toUpperCase().replace('.ACCESS', '.Acc')],
    ['in full width', wide(OWN_SECRET.toUpperCase())],
    ['all but the last', OWN_SECRET.slice(0, 63)],
    ['the first 60 and an ellipsis', OWN_SECRET.slice(0, 60) + cp(0x2026)],
    ['broken by a space', broken(' ')],
    ['broken by a line end', broken('\n')],
    ['broken by a backslash and a line end', broken('\\\n')],
    ['broken by a dash', broken('-')],
    ['broken by a colon', broken(':')],
    ['broken by stars', broken('**')],
    ['broken by the words of the screen', broken('[key left out]')],
    ['with an accent in it', broken(ACUTE)],
    ['with a blank that shows nothing in it', broken(cp(0x2800))],
    ['in groups of 16', grouped(OWN_SECRET, 16)],
    ['in groups of 8', grouped(OWN_SECRET, 8)],
  ])('leaves nothing: %s', (_, shape) => {
    const text = `k ${shape} y`;
    const want = whole(text, OWN);
    expect(want).toContain(KEY);
    expect(holds(want.replaceAll(cp(0x2800), ''), OWN_SECRET)).toBe(false);
    expect(holds(want, OWN_ID.slice(0, 32))).toBe(false);
    expect(everyCut(text, want, OWN)).toBeNull();
  });

  it('finds nothing of it in groups of 4, which is known', () => {
    const text = `k ${grouped(OWN_SECRET, 4)} y`;
    const without = whole(text);
    expect(without).not.toContain(KEY);
    screens(text, without, OWN);
  });

  it('takes a value shorter than eight whole, whatever its capitals', () => screens('k QzX9 and qzx9 y', `k ${KEY} and ${KEY} y`, ['qzX9']));

  it('costs no more for a long text of hashes than for one without values given', () => {
    const text = `${'13579bdf2468ace0'.repeat(4)}:`.repeat(308).slice(0, 20_000);
    const spent = (own: readonly string[]): number => {
      let best = Infinity;
      for (let i = 0; i < 3; i++) {
        const from = process.cpuUsage();
        whole(text, own);
        const used = process.cpuUsage(from);
        best = Math.min(best, (used.user + used.system) / 1000);
      }
      return best;
    };
    expect(spent(OWN)).toBeLessThan(2 * spent([]) + 50);
  });
});

/** Mulberry32: the same numbers for the same seed, so that a failure can be repeated. */
function seeded(seed: number): (n: number) => number {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

describe('a joiner or a picture sign before and inside a known start', () => {
  const key = 'sk-' + 'q7x2'.repeat(9);
  it.each([
    ['a joiner before', `ab${ZWJ}${key}`],
    ['a picture sign before', `ab${PIC}${key}`],
    ['a joiner before and one inside', `ab${ZWJ}s${ZWJ}${key.slice(1)}`],
    ['a picture sign before and one inside', `ab${PIC}sk${PIC}${key.slice(2)}`],
    ['a joiner inside, after a space', `s${ZWJ}${key.slice(1)}`],
    ['a picture sign inside, after a space', `sk-${PIC}${key.slice(3)}`],
  ])('leaves no start: %s', (_, value) => {
    const want = whole(`k ${value} y`);
    expect(want).toContain(KEY);
    expect(want).not.toContain('q7x2');
    expect(everyCut(`k ${value} y`, want)).toBeNull();
  });

  it('leaves no start with one to three marks anywhere round it, in 2,000 texts', () => {
    const next = seeded(2031);
    const left: string[] = [];
    for (let n = 0; n < 2000; n++) {
      // Letters directly before the start, and then one of the marks is between them and it.
      const letters = next(2) ? 'ab' : '';
      let value = key;
      for (let k = next(3); k > 0; k--) {
        const at = 1 + next(8);
        value = value.slice(0, at) + (next(2) ? ZWJ : PIC) + value.slice(at);
      }
      value = letters + (next(2) ? ZWJ : PIC) + value;
      const out = whole(`k ${value} y`);
      if (out.replaceAll(ZWJ, '').replaceAll(PIC, '').includes('q7x2')) left.push(JSON.stringify(value));
    }
    expect(left.slice(0, 3)).toEqual([]);
  });
});

describe('a known start at the first place held, behind a character nobody sees that has left the count', () => {
  const tail = '_TAILTAIL';
  it.each([
    ['a cloud key id', aws + 'TAILTAIL'],
    ['a maps key', goog + 'TAILTAIL'],
    ['a payment key', liveKey + tail],
    ['a code host token', hub + tail],
  ])('is taken whole: %s', (_, value) => screens(`a ${ZWSP}${value} y`, `a ${KEY} y`));

  it('20,000 cuttings of texts with many hidden characters before starts', () => {
    const next = seeded(90210);
    const fragments = ['a', 'ab', ' ', ' ', '\n', ZWSP, ZWSP, ZWSP, SHY, ZWJ, PIC, cp(0x2800), aws, goog, liveKey, hub, 'sk-' + 'q'.repeat(24), 'TAIL', '_', '1', '5550 '];
    const bad: string[][] = [];
    for (let t = 0; t < 500 && bad.length < 3; t++) {
      let text = '';
      for (let k = next(14) + 1; k > 0; k--) text += fragments[next(fragments.length)];
      const want = whole(text);
      for (let c = 0; c < 40; c++) {
        const parts: string[] = [];
        const step = [1, 3, 9, 40][next(4)];
        for (let at = 0; at < text.length;) {
          const size = next(step + 1);
          parts.push(text.slice(at, at + size));
          at += size;
        }
        if (wrongCut(parts, want)) {
          bad.push(parts);
          break;
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('a long reply with nothing to cut it at takes time as its length', () => {
  const spent = (text: string): number => {
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const from = process.cpuUsage();
      whole(text);
      const used = process.cpuUsage(from);
      best = Math.min(best, (used.user + used.system) / 1000);
    }
    return best;
  };
  it.each([
    ['numbers that are each excused only by what stands before', (n: number) => `a ${'5550-1430.ts:'.repeat(Math.ceil(n / 13)).slice(0, n)}`],
    ['one letter and marks of two classes', (n: number) => `a${(ACUTE + cp(0x316)).repeat(n / 2)}`],
  ])('%s', (_, make) => {
    const half = spent(make(12_000));
    const full = spent(make(24_000));
    expect(full).toBeLessThan(500);
    expect(full).toBeLessThan(3 * half + 60);
  });

  // A known start is asked for in the few characters at each such place, not in all that follows it.
  it('many places behind a sign in one run', () => {
    const text = `a${`q${cp(0xfffd)}`.repeat(24_000)}`;
    expect(spent(text)).toBeLessThan(900);
  });

  // What was taken out is remembered only for what is still held.
  it('many removed characters, one unit at a time', () => {
    const text = `ab${ZWSP} `.repeat(6000);
    const from = process.cpuUsage();
    const s = screener([]);
    for (let i = 0; i < text.length; i++) s.add(text[i]);
    s.end();
    const used = process.cpuUsage(from);
    expect((used.user + used.system) / 1000).toBeLessThan(900);
  });

  it('keeps no more than thirty marks on one letter', () => {
    screens(`a${ACUTE.repeat(31)} y`, `a${ACUTE.repeat(30)} y`);
    screens(`a${(ACUTE + ZWJ).repeat(31)} y`, `a${(ACUTE + ZWJ).repeat(30)} y`);
    stays(`a${ACUTE.repeat(30)}b${ACUTE.repeat(30)} y`);
  });

  // Each of these is excused by what stands before it, so each look bares the next.
  it('looks again as often as four such numbers need', () => {
    screens(`see ${'5550-1430.ts:'.repeat(4)} now`, `see ${`${NUM}.ts:`.repeat(4)} now`);
  });

  it('takes a stretch whole where it would have to be looked through more than a few times', () => {
    const chain = '5550-1430.ts:'.repeat(12);
    screens(`see ${chain} now`, `see ${NUM} now`);
  });
});

describe('everyday paths', () => {
  const commit = '9d4e1b7a0c6f2853ae91' + 'b4d7c05e8f2a13647980';
  it.each([
    path('', 'Users', 'someone', 'Projects', 'lantern', '.claude', 'worktrees', 'some-name-73e5c1', 'CLAUDE.md'),
    path('github.com', 'owner', 'repo', 'blob', commit, 'src', 'Panel.tsx'),
    path('Users', 'someone', 'sessions', UUID, 'notes'),
    path('site', 'src', 'encoders', 'Base64Encoder', 'index'),
    path('site', 'src', 'clients', 'S3Client', 'readUtf8', 'x64', 'arm64'),
    path('docs', 'i18n', 'a11y', 'Sha256Sum', 'OAuth2', 'q4', 'readInt32'),
  ])('passes: %s', (text) => stays(`see ${text} now`));

  it.each([
    ['one word beside an id', path('Qq', 'blob', '9d4e1b7a0c6f', '73e5c1', 'b4d7c05e8f2a', '2853ae91')],
    ['hex of five', path('site', 'source', 'Panel', '4e8ab', 'a9c3e1b7d2f4')],
    ['an id with a capital in it', path('site', 'source', 'Panel', '9D4e1b7a0c6f', 'list')],
    ['a word with a digit that is not listed', path('site', 'source', 'Panel', 'Base65Encoder', 'list')],
  ])('is caught: %s', (_, text) => screens(`see ${text} now`, `see ${KEY} now`));
});

describe('signs that show nothing or a blank', () => {
  const BLANK = cp(0x2800);
  const signs: [string, string][] = [
    ['a blank of braille', BLANK],
    ['an Egyptian joiner', cp(0x13430)],
    ['an Arabic number sign', cp(0x600)],
    ['a number sign above', cp(0x110bd)],
    ['a note head with nothing', cp(0x1d159)],
  ];
  const rest = 'k-' + 'q'.repeat(24);

  it.each(signs)('is looked through in a number: %s', (_, sign) => screens(`see ${['202', '555', '0143'].join(sign)} now`, `see ${NUM} now`));
  it.each(signs)('is looked through in an address: %s', (_, sign) => screens(`see robin@exa${sign}mple.invalid now`, `see ${ADDR} now`));
  it.each(signs)('is looked through in a key: %s', (_, sign) => screens(`see s${sign}${rest} now`, `see ${KEY} now`));
  it.each(signs)('does not hide a start behind it: %s', (_, sign) => screens(`see ab${sign}s${rest} now`, `see ab${sign}${KEY} now`));

  it('keeps an emoji of joined signs and words that use such signs whole', () => {
    stays(`${cp(0x1f469)}${ZWJ}${cp(0x1f4bb)} and ${cp(0x600)}${cp(0x633, 0x646, 0x629)} and ${cp(0x13000)}${cp(0x13430)}${cp(0x13001)} y`);
    stays(`a${BLANK}b${BLANK}c`);
  });

  it('takes a mark behind a blank of braille out', () => screens(`a ${BLANK}${PIC}b y`, `a ${BLANK}b y`));

  it('finds the first line of a block with a blank between its hyphens', () => {
    screens(`see ${D.slice(0, 2)}${BLANK}${D.slice(2)}BEGIN PRIVATE KEY${D}\nwords words\n`, `see ${KEY}`);
  });
});

describe('a key block named in prose', () => {
  it.each([['a backtick', '`'], ['a double quote', '"'], ['a single quote', "'"], ['a closing quote', cp(0x201d)]])(
    'opens no block where %s follows its first line at once',
    (_, mark) => screens(`The file starts with ${mark}${begin}${mark}, so\nread it\nand go on.`, `The file starts with ${mark}${KEY}${mark}, so\nread it\nand go on.`),
  );

  it('takes a block in a code fence whole', () => screens(`see\n\`\`\`\n${begin}\nwords\n${end}\n\`\`\`\nand`, `see\n\`\`\`\n${KEY}\n\`\`\`\nand`));

  it('takes one whole whose first line is followed by a written line end in quotes', () => {
    screens(`"${begin}\\nwords"\nmore words`, `"${KEY}`);
  });

  it('lets text behind a closed block leave at once', () => {
    const s = screener([]);
    expect(s.add(`${begin}\nwords\n${end}\nand then `)).toBe(`${KEY}\nand then `);
  });

  it('finds a first line written in full width', () => screens(`see ${wide(begin)}\nwords\n`, `see ${KEY}`));
});

// A key pasted as code cannot be told from prose that names its first line, so from any first line on, in whatever way it
// is written, every short run counts as a key that is no plain word, name or id.
describe('short runs behind a first line', () => {
  const of = (part: string, length: number): string => part.repeat(length).slice(0, length);
  // made-up body lines of 64, 31, 25 and 14 signs
  const body = [of('Kd8r', 64), of('Mw3t', 31), of('Np5v', 25), of('Rj6h', 14)];
  const block = [begin, ...body, end];
  const quoted = (line: string): string => `"${line}",`;
  const rows = body.map(quoted).join('\n');
  const named = `"${begin}"`;

  /** No eight signs of the body leave, however the text is cut in two or given one unit at a time. */
  function held(text: string): void {
    const out = whole(text);
    expect(body.filter((line) => out.includes(line.slice(0, 8)))).toEqual([]);
    let wrong = wrongCut(units(text), out);
    for (let i = 0; i <= text.length && !wrong; i++) wrong = wrongCut([text.slice(0, i), text.slice(i)], out);
    expect(wrong).toBeNull();
  }

  const wrapped: [string, (lines: string[]) => string][] = [
    ['quotes and commas', (all) => all.map(quoted).join('\n')],
    ['a call for each', (all) => all.map((l) => `add("${l}");`).join('\n')],
    ['a name before each', (all) => all.map((l, i) => `"row${i}": "${l}",`).join('\n')],
    ['a shell line for each', (all) => all.map((l) => `echo "${l}" >> file`).join('\n')],
    ['written line ends and a comment', (all) => all.map((l, i) => (i === 0 ? quoted(l) : `"${l}\\r\\n" + // part`)).join('\n')],
    ['words between them', (all) => all.map((l) => `\`${l}\``).join(' and then ')],
  ];
  it.each(wrapped)('leaves nothing of the body, with a last line and without: %s', (_, to) => {
    held(to(block));
    held(to(block.slice(0, -1)));
  });

  it.each<[string, string]>([
    ['an earlier mention, then the key', `It starts with ${named}.\nconst key = [${named},\n${rows}\n];`],
    ['an earlier mention, then prose, then the key', `It starts with ${named}.\n\nHere it is as code:\nconst key = [${named},\n${rows}\n];`],
    ['prose before the first row', `It starts with ${named}.\nThen the body follows:\n${body.join('\n')}`],
    ['two keys', `a: [${named},\n${rows}\n"${end}"],\nb: [${named},\n${rows}\n"${end}"]`],
    ['a closed block between', `see ${named}.\n${block.join('\n')}\nand\n${rows}`],
    ['a first line in full width', `"${wide(begin)}",\n${rows}`],
    ['both lines in a table', `| ${begin} | ${end} |\n${rows}`],
    ['both lines in prose', `It starts with ${begin} and ends with ${end}.\n${rows}`],
    ['a whole block, then the key as code', `${block.join('\n')}\nor as code:\n${rows}`],
  ])('leaves nothing of the body: %s', (_, text) => held(text));

  it.each<[string, string]>([
    ['of another kind', `"${D}BEGIN SECRET BLOCK${D}"`],
    ['joined from two pieces', `"${D}BEGIN " + "PRIVATE KEY${D}"`],
    ['with its kind put in', `\`${D}BEGIN \${kind} PRIVATE KEY${D}\``],
    ['with tabs', `"${begin.replaceAll(' ', '\t')}"`],
    ['with underscores, in small letters', `"${begin.replaceAll(' ', '_').toLowerCase()}"`],
    ['with a mark on a letter', `"${begin.replace('G', `G${ACUTE}`)}"`],
    ['with a letter that carries an accent', `"${begin.replace('E', cp(0xc9))}"`],
    ['with underscores, in full width', `"${wide(begin.replaceAll(' ', '_'))}"`],
    ['with underscores and blanks of braille', `"${[...begin.replaceAll(' ', '_')].join(cp(0x2800))}"`],
  ])('leaves nothing of the body behind a first line %s', (_, first) => held(`key = [${first},\n${rows}\n];`));

  it.each<[string, string]>([
    ['of a public key', `${D}BEGIN PUBLIC KEY${D}`],
    ['with its words in another order', `${D} KEY, PRIVATE, BEGIN`],
    ['with no hyphens before it', 'BEGIN_PRIVATE_KEY'],
    ['with no key in it', `${D}BEGIN PRIVATE, part${D}`],
    ['with no word that it begins', `${D} PRIVATE KEY${D}`],
  ])('is not there behind a line %s', (_, line) => screens(`"${line}",\nRj6hRj6h`, `"${line}",\nRj6hRj6h`));

  it('takes only the run, in every form a line is looked at', () => {
    const short = body[3];
    for (const run of [short, wide(short), [...short].join(ZWSP), `${short.slice(0, 5)}${ACUTE}${short.slice(5)}`]) {
      const text = `${named},\nadd("${run}"); // so`;
      const want = `"${KEY}",\nadd("${KEY}"); // so`;
      expect(whole(text)).toBe(want);
      expect(wrongCut(units(text), want)).toBeNull();
    }
    expect(whole(`${named},\n"Rj6hRj6"`)).toBe(`"${KEY}",\n"Rj6hRj6"`);
    expect(whole(`${named},\n"Rj6hRj6h"`)).toBe(`"${KEY}",\n"${KEY}"`);
  });

  // The number shows only once the key before it is gone, and the run behind it would take its second half first.
  it('leaves nothing of a number whose end is part of a run', () => {
    const text = `${named}, ${'Zq9x'.repeat(9)}${ZWSP}desk.ts:1200-1400${ZWSP}apple`;
    const want = whole(text);
    expect(want).not.toContain('1200');
    expect(wrongCut(units(text), want)).toBeNull();
  });

  it('holds from a first line that is itself cut', () => screens(`a ${named}, "Rj6hRj6hRj"\nb Rj6hRj6h`, `a "${KEY}", "${KEY}"\nb ${KEY}`));

  it('begins at the first line, and not in the reply after', () => {
    const s = screener([]);
    expect(s.add(`Rj6hRj6h and ${named}, Rj6hRj6h `) + s.end()).toBe(`Rj6hRj6h and "${KEY}", ${KEY} `);
    expect(s.add('Rj6hRj6h ') + s.end()).toBe('Rj6hRj6h ');
  });

  it.each<[string, string]>([
    ['prose', `The line ${named}, opens it.\nDone.\nUnderstanding the next step takes a well-known INTRODUCTION.`],
    ['names in quotes', `marks = [\n${named},\n"utf8", "sha256", "id_ed25519", "Base64Encoder", "readUtf8Text",\n];`],
    ['ids and versions', `Since ${named}, in 9d4e1b7a, 9d4e1b7a0c6f2 and ${UUID}:\n1.2.3\n2.0.0-rc1\nvitest@5.0.0`],
    ['paths', `see ${named}, in ${path('site', 'src', 'components', 'Card2', 'ChatPanelHeader.tsx')} and mac/live/screened.ts:120-140`],
    ['shell commands', `grep -l ${named} *\nNODE_ENV=production openssl pkcs8 -topk8 --format=PEM -in a.pem\nchmod 600 b.pem`],
    ['code that looks for the line', `if (text.includes(${named})) {\n  const lineNumber=startOffset+1;\n  return place===foundAt;\n}`],
    ['a change to a file', `+  ${named},\n+function readHeader() {\n+import something\n==========`],
  ])('keeps %s', (_, text) => screens(text, text.replace(begin, KEY)));

  it('keeps a table of first lines', () => {
    const table = `| Header | Kind |\n|---|---|\n| \`${begin}\` | PKCS8 |\n| \`${begin.replace('PRIVATE', 'RSA PRIVATE')}\` | PKCS1 |\n\nBoth are text.`;
    const out = whole(table);
    expect(out).toBe(`| Header | Kind |\n|---|---|\n| \`${KEY}\` | PKCS8 |\n| \`${KEY}\` | PKCS1 |\n\nBoth are text.`);
    expect(wrongCut(units(table), out)).toBeNull();
  });

  it('what a long ordinary answer loses: names with digits or a lone capital in them, and stamps', () => {
    const answer = (lost: (word: string) => string): string => [
      'It is a private key in PKCS8. You can make a new one like this:',
      '',
      '```sh',
      `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:${lost('prime256v1')} -out server.key`,
      'ssh-keygen -t ed25519 -f id_ed25519 -C "laptop"',
      'chmod 600 server.key',
      '```',
      '',
      `Older ones name secp256k1 or ${lost('curve25519')} instead, and OpenSSL 3.0.13 reads all of them.`,
      `In the editor, ${lost('Cmd+Shift+P')} finds the command for it, and Cmd+Shift only the menu.`,
      '',
      '1. `createPrivateKey` in node:crypto takes the text, and `getPublicKey` gives the other half.',
      `2. \`${lost('isAPrivateKey')}\` in ${path('packages', 'server', 'src', 'routes', 'v1', 'UserController.ts')} checks the first line.`,
      '3. Commit 9d4e1b7a changed it on 2026-12-23 at 10:15, and 12 of 340 tests cover it.',
      '',
      '| Setting | Value |',
      '|---|---|',
      '| `KEY_ENCODING` | `base64url` |',
      `| \`backup\` | \`${lost('20261223T101532Z')}\` |`,
      `| \`bundle\` | \`dist/assets/index-${lost('BxY3kQ9z')}.js\` |`,
      '',
      'If the server says "unsupported", convert it first; nothing else has to be configured or restarted.',
    ].join('\n');
    const text = `A file that begins with \`${begin}\`, is no certificate. ${answer((word) => word)}`;
    const want = `A file that begins with \`${KEY}\`, is no certificate. ${answer(() => KEY)}`;
    expect(whole(text)).toBe(want);
    expect(wrongCut(units(text), want)).toBeNull();
  });

  it('gives the paragraph behind word by word', () => {
    const s = screener([]);
    s.add(`see ${named}, so\n`);
    expect(['Then ', 'read ', 'it '].map((word) => s.add(word))).toEqual(['Then ', 'read ', 'it ']);
  });

  it.each([
    ['one run', `${named},\n${'Rj6h'.repeat(6000)}`],
    ['a run of many parts', `${named},\n${'Rj6/'.repeat(6000)}`],
    ['a run of many words', `${named},\n${'AaBb'.repeat(6000)}1a`],
    ['a line of many beginnings', `${D}BEGIN_PRIVATE_`.repeat(1300)],
  ])('takes no time that grows with the square of its length: %s', (_, text) => {
    const from = process.cpuUsage();
    whole(text);
    const used = process.cpuUsage(from);
    expect((used.user + used.system) / 1000).toBeLessThan(900);
  });

  it('300 random keys: a line leaves whole where it reads as words, or not at all, however it is cut', () => {
    const next = seeded(20261224);
    const signs = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const run = (length: number): string => Array.from({ length }, () => signs[next(signs.length)]).join('');
    const pick = <T>(all: T[]): T => all[next(all.length)];
    const bad: string[] = [];
    let short = 0;
    let left = 0;
    for (let t = 0; t < 300 && bad.length < 3; t++) {
      const made = [64, 31, 25, 14, 14, 14, 14].map(run);
      const to = pick(wrapped)[1];
      const text = `${pick(['', `It starts with ${named}.\nThen:\n`, 'const k = [\n'])}${to([begin, ...made, ...(next(2) ? [end] : [])])}${pick(['', '\n];', '\nand then read on'])}`;
      const want = whole(text);
      const step = pick([1, 3, 9, 40]);
      const parts: string[] = [];
      for (let at = 0; at < text.length;) {
        const size = next(step + 1);
        parts.push(text.slice(at, at + size));
        at += size;
      }
      const leaves = (line: string): boolean => Array.from({ length: line.length - 7 }, (_, i) => line.slice(i, i + 8)).some((piece) => want.includes(piece));
      const out = made.filter(leaves);
      short += 4;
      left += out.filter((line) => line.length === 14).length;
      if (out.some((line) => !want.includes(line)) || wrongCut(parts, want)) bad.push(text);
    }
    expect(bad).toEqual([]);
    expect(left / short).toBeLessThan(0.05);
  });
});

describe('the parts of a path of words, at their edges', () => {
  const among = (part: string): string => path('site', 'source', part, 'Panel2', 'listing', 'of', 'entries');
  it.each([
    ['one small letter', 'v'],
    ['a word all in capitals, first', 'README'],
    ['words all in capitals, later', 'viewHTMLAndURL'],
    ['three digits at the end', 'Chat123'],
    ['31 characters', 'Abcdefghij'.repeat(3) + 'k'],
  ])('passes: %s', (_, part) => stays(`see ${among(part)} now`));

  // Words of two letters only, so that no part can count as a piece of an id. Eight digits are still a number by
  // themselves: it leaves alone, and the path round it stays. Nine are no part of a path, and the run goes whole.
  const short = (part: string): string => path('Qq', 'Rr', 'Ss', part, 'Tt', 'Uu', 'Vv', 'Ww', 'Xx', 'Yy', 'Zz', 'Qq2');
  it('takes only the number where a part is eight digits', () => screens(`see ${short('12345678')} now`, `see ${short(NUM)} now`));
  it('takes the run whole where a part is nine digits', () => screens(`see ${short('123456789')} now`, `see ${KEY} now`));

  it.each([
    ['four digits at the end', 'Chat1234'],
    ['32 characters', 'Abcdefghij'.repeat(3) + 'kl'],
  ])('is caught: %s', (_, part) => expect(whole(`see ${among(part)} now`)).toContain(' left out]'));

  it('splits at an underscore as at a dash', () => stays(`see ${path('site', 'source_files', 'Panel2', 'the_list_of_entries')} now`));

  it('is none with a known start written plainly in it', () => {
    // with its slash taken out the letters before it would hide this start
    screens(`see ${among('sk' + '-' + 'q'.repeat(24))} now`, `see ${KEY} now`);
  });
});

describe('the own values, whatever stands between their characters', () => {
  const between = (value: string, size: number, sign: string): string => value.match(new RegExp(`.{1,${size}}`, 'g'))!.join(sign);
  it.each([
    ['a mark on each', between(OWN_SECRET, 1, ACUTE)],
    ['colons between pairs', between(OWN_SECRET, 2, ':')],
    ['dots between pairs', between(OWN_SECRET, 2, '.')],
    ['dashes between groups of seven', between(OWN_SECRET, 7, '-')],
    ['dashes between groups of four', between(OWN_SECRET, 4, '-')],
    ['slashes between groups of four', between(OWN_SECRET, 4, '/')],
    ['stars between each', between(OWN_SECRET, 1, '*')],
    ['letters that carry an accent', OWN_SECRET.replace(/a/g, cp(0xe1))],
    ['the id with a mark on each', between(OWN_ID, 1, ACUTE)],
  ])('leaves nothing: %s', (_, shape) => {
    const text = `k ${shape} y`;
    const want = whole(text, OWN);
    expect(want.startsWith(`k ${KEY}`)).toBe(true);
    expect(want.normalize('NFD').replace(/[^0-9a-z ]/g, '')).not.toMatch(/[0-9a-f]{8}/);
    expect(everyCut(text, want, OWN)).toBeNull();
  });

  it('lets groups of fewer than eight with white space between them pass, which is known', () => {
    const text = `k ${OWN_SECRET.match(/.{2}/g)!.map((pair) => `0x${pair},`).join(' ')} y`;
    const want = whole(text);
    expect(want).not.toContain(KEY);
    // too long to cut at every place into three
    expect(whole(text, OWN)).toBe(want);
    expect(wrongCut(units(text), want, OWN)).toBeNull();
  });

  it('takes a short value with a sign in it, and a value given in full width', () => {
    screens('k qz-X.9 y', `k ${KEY} y`, ['qzX9']);
    screens(`k ${OWN_SECRET} y`, `k ${KEY} y`, [wide(OWN_SECRET)]);
  });
});

describe('a mark inside a known start or in the body of a key', () => {
  const body = 'q7x2'.repeat(9);
  it.each([
    ['in the start', `s${ACUTE}k-${body}`],
    ['in a start of capitals', `AK${ACUTE}IA${'ZQ9X'.repeat(4)}`],
    ['early in the body', `sk-q7${ACUTE}x2${'q7x2'.repeat(5)}`],
    ['on each of the body', `sk-${[...body].join(ACUTE)}`],
  ])('is looked through: %s', (_, value) => {
    const want = whole(`k ${value} y`);
    expect(want.startsWith(`k ${KEY}`)).toBe(true);
    expect(want).not.toContain('7x2');
    expect(everyCut(`k ${value} y`, want)).toBeNull();
  });
});

describe('more signs that show nothing', () => {
  const signs: [string, number][] = [
    ['the object sign', 0xfffc],
    ['the replacement sign', 0xfffd],
    ['no character, in the plane of Arabic forms', 0xfdd0],
    ['no character, at the end of the first plane', 0xfffe],
    ['no character, at the end of the second', 0x1ffff],
    ['a code point not yet given', 0x378],
  ];
  it.each(signs)('is looked through in a number, an address, a key and an own value: %s', (_, point) => {
    const sign = cp(point);
    screens(`see ${['202', '555', '0143'].join(sign)} now`, `see ${NUM} now`);
    screens(`see robin@exa${sign}mple.invalid now`, `see ${ADDR} now`);
    screens(`see s${sign}k-${'q'.repeat(24)} now`, `see ${KEY} now`);
    screens(`see ${OWN_SECRET.slice(0, 4)}${sign}${OWN_SECRET.slice(4, 12)} now`, `see ${KEY} now`, OWN);
  });

  it.each([['a number sign of two units', 0x110bd], ['a note head with nothing', 0x1d159]])(
    'hides no start where it stands before it and inside it: %s',
    (_, point) => {
      const sign = cp(point);
      screens(`k ab${sign}s${sign}k-${'q'.repeat(24)} y`, `k ab${sign}${KEY} y`);
    },
  );
});

describe("a key's first line with a sign of punctuation straight behind it", () => {
  it.each([')', ',', '*', '/', '.', ';', ':', cp(0x2019), cp(0xbb)])('opens no block: %s', (sign) => {
    screens(`A line ${begin}${sign} and more.\nAll good.`, `A line ${KEY}${sign} and more.\nAll good.`);
  });

  it('takes a block of one line and goes on behind it', () => {
    screens(`see ${begin} qqqq ${end} and more\nand on`, `see ${KEY} and more\nand on`);
  });
});

describe('a web address against a path of files', () => {
  const hex40 = '9d4e1b7a0c6f2853ae91' + 'b4d7c05e8f2a13647980';
  const uuid = UUID;
  const behind = `com/Hooks/deploy/listing`;
  it.each([
    ['40 hex behind https', `https://api.example.${behind}/${hex40}`],
    ['64 hex behind http', `http://api.example.${behind}/${'9d4e1b7a0c6f2853'.repeat(4)}`],
    ['a UUID behind https, in brackets', `(https://api.example.${behind}/${uuid})`],
  ])('takes a long id behind a web address: %s', (_, text) => expect(whole(`see ${text} now`)).toContain(KEY));

  it.each([
    `api.example.${behind}/${hex40}`,
    `site/Hooks/deploy/listing/${uuid}`,
    path('https:', '', 'example.com', 'Hooks', 'deploy', 'listing', '9d4e1b7a0c6f', 'Panel2'),
  ])('passes: %s', (text) => stays(`see ${text} now`));

  it('passes a path with 64 hex and one with a part of 12, not one with a part of 13', () => {
    stays(`see site/source/Panel2/${'9d4e1b7a0c6f2853'.repeat(4)} now`);
    stays(`see ${path('site', 'source', 'Panel2', 'listing', '9d4e1b7a0c6f')} now`);
    screens(`see ${path('site', 'source', 'Panel2', 'listing', '9d4e1b7a0c6f2')} now`, `see ${KEY} now`);
  });
});

describe('names with a digit or a capital inside', () => {
  const names: [string, string][] = [
    ['base64', 'Base64'], ['utf8', 'Utf8'], ['sha1', 'Sha1'], ['sha256', 'Sha256'], ['sha512', 'Sha512'], ['md5', 'Md5'],
    ['aes256', 'Aes256'], ['ed25519', 'Ed25519'], ['p256', 'P256'], ['oauth2', 'OAuth2'], ['http2', 'Http2'], ['int32', 'Int32'],
    ['uint8', 'Uint8'], ['s3', 'S3'], ['i18n', 'I18n'], ['a11y', 'A11y'], ['k8s', 'K8s'], ['e2e', 'E2e'], ['x64', 'X64'],
    ['arm64', 'Arm64'], ['q1', 'Q1'], ['q2', 'Q2'], ['q3', 'Q3'], ['q4', 'Q4'], ['ios', 'iOS'], ['iphone', 'iPhone'], ['3d', '3D'],
  ];
  it.each(names)('pass in a path: %s and %s', (small, capital) => {
    stays(`see site/source/panels/${small}/Card2/PanelHeader now`);
    stays(`see site/source/panels/${capital}/Card2/${capital}Reader now`);
  });

  const table = '20261223101530_AddPanelTable';
  it.each([
    `supabase/migrations/${table}`,
    'supabase/migrations/20261223101530_add_panel.sql',
    `migration ${table} ran`,
  ])('passes the name of a migration: %s', (text) => stays(text));

  it.each([
    ['a month that is none', '20261323101530_AddPanelTable'],
    ['an hour that is none', '20261223241530_AddPanelTable'],
    ['a year before 1900', '18991223101530_AddPanelTable'],
    ['fifteen digits', '202612231015301_AddPanelTable'],
    ['no name behind it', '20261223101530'],
    ['digits behind the line', '20261223101530_1234'],
  ])('takes the digits of %s', (_, text) => expect(whole(`see ${text} now`)).toContain(NUM));
});

describe('which word stands for a stretch that goes whole', () => {
  it('is that of a key where one is in it', () => {
    // too long to cut at every place into three
    const text = `see ${'5550-1430.ts:'.repeat(12)}${sk} now`;
    expect(whole(text)).toBe(`see ${KEY} now`);
    expect(wrongCut(units(text), `see ${KEY} now`)).toBeNull();
  });
});

describe('the first and last lines of a block, wherever they stand', () => {
  it('lets no last line close a block that begins behind it', () => {
    screens(`a ${end} b ${begin}\nwords and words`, `a ${end} b ${KEY}`);
  });

  it('keeps a block open whose first line comes after some other lines', () => {
    screens(`some words\nmore ${begin}\nbody body\n`, `some words\nmore ${KEY}`);
  });

  it('ends a block at its first last line, however that one is written', () => {
    screens(`${begin} q ${wide(end)} and ${end} more`, `${KEY} and ${end} more`);
  });

  // Behind a blank the second first line reads as named in prose once the blank is looked through, and not before.
  it('takes the latest first line of a line, in whatever form it is found', () => {
    screens(`see ${begin} q ${end} ${begin}${cp(0x2800)}/\nbody body`, `see ${KEY} ${KEY}`);
  });
});

describe('a mark never closes a part', () => {
  it('goes with the number it stands on', () => screens(`see ${wide('2025550143')}${ACUTE} now`, `see ${NUM} now`));
  // A mark that cut its part off would be left standing behind the words for a key written in full width.
  it('goes with the key it stands on', () => screens(`see ${wide(sk)}${ACUTE} now`, `see ${KEY} now`));
});

describe('white space ends a part of the normal form', () => {
  // A wide space, which the normal form changes, with a mark on it: as one part, a find that begins at the mark would
  // take the space with it. The digit before the space keeps the two sides in one stretch.
  it('leaves a space out of a find that begins at the mark on it', () => screens(`see 1${cp(0x3000)}${ACUTE}@quill.test now`, `see 1${cp(0x3000)}${ADDR} now`));
});

describe('a version folder is a word of a path', () => {
  it.each([
    path('packages', 'server', 'src', 'routes', 'v1', 'UserController.ts'),
    path('https:', '', 'api.host.example', 'v2', 'Projects', 'list', 'all-of-them'),
    path('.github', 'workflows', 'deploy-to-Staging-v2.yml'),
    path('site', 'source', 'v123', 'Panel2', 'listing', 'of', 'entries'),
  ])('passes: %s', (text) => stays(`see ${text} now`));

  it.each([
    ['four digits', path('site', 'source', 'v1234', 'Panel2', 'listing', 'of', 'entries')],
    ['another letter', path('site', 'source', 'w12', 'Panel2', 'listing', 'of', 'entries')],
  ])('is caught with %s', (_, text) => expect(whole(`see ${text} now`)).toContain(' left out]'));
});

describe('clock times, stamps and package addresses, as they leave', () => {
  it.each([
    'Dec 24 2026 10:15',
    'at 2026-12-23 23:59:59',
    'backup-20261223-101532.tar.gz',
    'https://cdn.host.example/npm/chart.js@4.4.0/dist/chart.umd.min.js',
    'node_modules/.pnpm/vitest@5.0.0/node_modules/vitest',
    'react@^19.2.0',
    'wrangler@4.x',
  ])('stays, and the site takes it: %s', (text) => {
    stays(`see ${text} now`);
    expect(screenReply(`see ${text} now`)).toBeNull();
  });

  it.each(['5550 10:15 0143', '10:15 5550 0143', '20 7946 09:58'])('takes a number with a time: %s', (text) => {
    const left = whole(`see ${text} now`);
    expect(left).toContain(NUM);
    screens(`see ${text} now`, left);
    expect(screenReply(left)).toBeNull();
  });

  it('takes from 4,000 random texts nothing the site would refuse', () => {
    const fragments = [' ', ' ', ' ', '\n', ', ', '10:15', '23:59:59', ':', '2026 ', '24 ', '5550 ', '0143', '20261223', '-1015', '_101532', 'T', 'Z', '@4.x', '@1.2.3', '/x.js', 'a', '.', '-', '00 (44) ', '+'];
    let seed = 24;
    const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const bad: string[] = [];
    for (let t = 0; t < 4000 && bad.length < 5; t++) {
      let text = '';
      for (let k = next(10) + 1; k > 0; k--) text += fragments[next(fragments.length)];
      const left = whole(text);
      const cut = next(text.length + 1);
      if (screenReply(left) !== null || wrongCut([text.slice(0, cut), text.slice(cut)], left)) bad.push(text);
    }
    expect(bad).toEqual([]);
  }, 600_000);
});

// The site screens a reply once more, and refuses the whole of it for one find.
describe('what the Mac lets out, the site takes', () => {
  const uuid = UUID;
  const hex40 = '9d4e1b7a0c6f2853ae91' + 'b4d7c05e8f2a13647980';
  const migration = '20261223101530_AddPanelTable';

  const passing = [
    'desk.ts:1200-1400', '23-12-2026', '23 12 2026', '20261223', '2024-2026', '1766499600000', '0.412345678', uuid, hex40,
    `sha256-${'Ab+/12345678cD'.repeat(8).slice(0, 43)}=`, '2026-12-23', '12/23/2026', '23/12/2026', 'vitest@5.0.0',
    'git@host.example:owner/repo.git', '@scope/name', migration, `supabase/migrations/${migration}`,
    `site/Hooks/deploy/listing/${uuid}`, `github.com/owner/repo/blob/${hex40}/src/Panel.tsx`,
    path('site', 'source', 'panels', 'sha512', 'Card2', 'PanelHeader'), 'mac/live/desk.ts', '', ...TEXTS.map((t) => t.text),
  ];
  const damaged = [
    path('docs', ['A-Guide-to-the-Panel', '2', 'of-the-chat'].join('-'), 'index'), path('docs', 'plans', '2026-12-24T10-15-30-Report'), path('site', 'src', 'pages', '404Page', 'PanelHeader', 'index'),
    path('src', 'main', 'java', 'com', 'example', 'Log4jConfig'), path('https:', '', 'github.com', 'owner', 'repo', 'actions', 'runs', '12345678901', 'job', '34567890123'),
    path('https:', '', 'stackoverflow.com', 'questions', '12345678', 'How-to-do-the-thing'), path('dist', 'assets', 'PanelHeader-BxY3kQ9z.js'),
    '1920x1080 2560x1440', 'Q3 2026: 1200 2400 3600', 'Dec 24 2026 10:15', 'ISO 27001 9001', 'EUR 12 500 000',
    '(1234) (5678)', 'viewBox="0 0 1200 1600"', 'grid 12 16 24 32 40 48', '1000\t2000\t3000', 'a,b\n1000,2000\n3000,4000',
    '123456789', phone, mail, sk, '20261323101530_a', '20261223101530_1234', `+${migration}`,
  ];
  const all = [...passing, ...damaged];

  /** The text as it leaves, whole and cut several ways, with those the site refuses. */
  function refused(text: string, next: (n: number) => number): string[] {
    const out = new Set([whole(text, OWN), through(units(text), OWN)]);
    for (let c = 0; c < 3; c++) {
      const parts: string[] = [];
      for (let at = 0; at < text.length;) {
        const size = next(12);
        parts.push(text.slice(at, at + size));
        at += size;
      }
      out.add(through(parts, OWN));
    }
    return [...out].filter((o) => screenReply(o) !== null);
  }

  it('each text of those that pass and those that are damaged', () => {
    const next = seeded(20261224);
    const bad: [string, string[]][] = [];
    for (const text of all) {
      const out = refused(`see ${text} now`, next);
      if (out.length > 0) bad.push([text, out]);
    }
    expect(bad).toEqual([]);
  });

  it('each two of them joined', () => {
    const next = seeded(5);
    const bad = new Set<string>();
    for (const a of all) {
      for (const b of all) {
        for (const between of ['', ' ', '-', '_', '.', '/']) {
          const text = a + between + b;
          if (screenReply(whole(text, OWN)) !== null) bad.add(text);
          else if (next(50) === 0 && refused(text, next).length > 0) bad.add(text);
        }
      }
    }
    expect([...bad].slice(0, 8)).toEqual([]);
  }, 600_000);

  // The normal form makes these a full stop; to the site none of them is one as written.
  it.each([
    ['a full-width stop as a decimal point', `0${cp(0xff0e)}412345678`],
    ['a small stop as a decimal point', `0${cp(0xfe52)}412345678`],
    ['a leader dot as a decimal point', `0${cp(0x2024)}412345678`],
    ['one behind a plus', `+0${cp(0xfe52)}20261223`],
    ['one behind an unseen sign', `0${ZWSP}${cp(0xff0e)}412345678`],
  ])('takes a number with %s', (_, text) => {
    screens(`see ${text} now`, whole(`see ${text} now`));
    expect(whole(`see ${text} now`)).toContain(NUM);
    expect(screenReply(whole(`see ${text} now`))).toBeNull();
  });

  it('4,000 random texts', () => {
    const fragments = [
      ' ', ' ', ' ', '\n', '\t', 'a', 'A', 'see', '1', '0', '23', '4567', '0400 ', '00', '2026', '1223', '101530', '20261223101530',
      '_', '_add', '-', '.', '/', ':', ',', '(', ')', '+', '+61 ', '@', '"', '`', 'x.ts:', 'desk.ts:1200-1400', '23-12-2026',
      '2026-12-23', '12/23/2026', '1766499600000', '0.', uuid, hex40, 'a@v1.2', 'git@host.example:o/r', 'react@18.2.0', mail,
      migration, begin, end, sk, wide('5551'), wide('_'), cp(0x200b), ZWJ, PIC, ACUTE, ZWSP, SHY, cp(0x2212), cp(0x3002),
      cp(0xff0e), cp(0x2024), cp(0xfffd), cp(0x662), cp(0xb7), cp(0x3000), cp(0xa0), cp(0xb9), cp(0xbd), cp(0x2460), cp(0x2077),
    ];
    const next = seeded(77);
    const bad: [string, string[]][] = [];
    for (let t = 0; t < 4000 && bad.length < 8; t++) {
      let text = '';
      for (let k = next(10) + 1; k > 0; k--) text += fragments[next(fragments.length)];
      const out = refused(text, next);
      if (out.length > 0) bad.push([text, out]);
    }
    expect(bad).toEqual([]);
  }, 600_000);
});
