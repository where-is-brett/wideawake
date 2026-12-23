import { vi } from 'vitest';
import { keySpans } from '../../format/key-shapes.ts';
import { textFault } from '../../format/live-message.js';
import { screenText } from '../../format/screen.ts';
import { screener } from './screened.ts';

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

const OUT = '[left out]';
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
function pieces(parts: string[]): string[] {
  const s = screener();
  const given = parts.map((p) => s.add(p));
  given.push(s.end());
  return given;
}
const through = (parts: string[]): string => pieces(parts).join('');
const whole = (text: string): string => through([text]);
const units = (text: string): string[] => text.split('');

/** The first cut, if any, at which something left that is not a prefix of the whole, or the join differs. */
function wrongCut(parts: string[], want: string): string[] | null {
  let out = '';
  for (const piece of pieces(parts)) {
    out += piece;
    if (!want.startsWith(out)) return parts;
  }
  return out === want ? null : parts;
}

/** Every cut into two and into three parts, and one unit at a time. */
function everyCut(text: string, want: string): string[] | null {
  for (let i = 0; i <= text.length; i++) {
    const two = wrongCut([text.slice(0, i), text.slice(i)], want);
    if (two) return two;
    for (let j = i; j <= text.length; j++) {
      const three = wrongCut([text.slice(0, i), text.slice(i, j), text.slice(j)], want);
      if (three) return three;
    }
  }
  return wrongCut(units(text), want);
}

/** The text comes out as `want`, however it is cut. */
function screens(text: string, want: string): void {
  expect(whole(text)).toBe(want);
  expect(everyCut(text, want)).toBeNull();
}
const stays = (text: string): void => screens(text, text);

describe('each shape, cut at every place into two and three parts', () => {
  const rows: [string, string, string][] = [
    ['an address', `write to ${mail}, now`, `write to ${OUT} now`],
    ['an address at the end', `write to ${mail}`, `write to ${OUT}`],
    ['an address in brackets', `(mail:${mail}) ok`, `${OUT} ok`],
    ['two addresses run together', `to a@b.${mail} ok`, `to ${OUT} ok`],
    ['a number', `call ${phone} today`, `call ${OUT} today`],
    ['a number at the end', 'call 5551 2345', `call ${OUT}`],
    ['a number in brackets and dashes', `no (020) 7946-0958 x`, `no ${OUT} x`],
    ['a number over two lines', 'at 5551\n2345 ok', `at ${OUT} ok`],
    ['a number after a date', 'on 2031-03-15 5551 2345 ok', `on 2031-03-15 ${OUT} ok`],
    ['a number with a date inside', 'no 12345 2031-03-15 678 ok', `no ${OUT} ok`],
    ['a number against an address', 'x 5551 2345@quill.test y', `x ${OUT} y`],
    ['a secret key', `key: ${sk}.`, `key: ${OUT}.`],
    ['a payment key', `k ${liveKey} z`, `k ${OUT} z`],
    ['a code host token', `k ${hub} z`, `k ${OUT} z`],
    ['a code host fine-grained token', `k ${pat} z`, `k ${OUT} z`],
    ['a chat token', `k ${slack} z`, `k ${OUT} z`],
    ['a cloud key id', `k ${aws} z`, `k ${OUT} z`],
    ['a maps key', `k ${goog} z`, `k ${OUT} z`],
    ['another code host token', `k ${lab} z`, `k ${OUT} z`],
    ['a long run', `k=${long};`, `k=${OUT};`],
    ['a key id that begins inside another', `k ${aws.slice(0, 8)}${aws} z`, `k ${OUT} z`],
    ['a key on a line of its own', `a\r\n${sk}\r\nb`, `a\r\n${OUT}\r\nb`],
    ['a short block on one line', `x ${begin} abc ${end} y`, `x ${OUT} y`],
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
    ['whole', `before\n${block}`, `before\n${OUT}`],
    ['with text behind it', `before\n${block}\nafter it, words\n`, `before\n${OUT}\nafter it, words\n`],
    ['without its last line', `before\n${[begin, ...body].join('\n')}`, `before\n${OUT}`],
    ['two of them', `${block}\nand\n${block}\nend`, `${OUT}\nand\n${OUT}\nend`],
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
    screens(`a\n${begin}\nZq9x\nkk\n${end}\nb`, `a\n${OUT}\nb`);
    screens(`a\n${begin}\nZq9x\nkk`, `a\n${OUT}`);
  });

  test('nothing of an open block leaves while it is being written', () => {
    const s = screener();
    let out = s.add('before\n' + begin + '\n');
    for (let i = 0; i < 50; i++) out += s.add('a made up line ' + i + '\n');
    expect(out).toMatch(/^before\n(\[left out\])?$/);
  });

  test('its first line in pieces that only meet once a barred character is gone', () => {
    screens(`${D}BE${ZWSP}GIN PRIVATE KEY${D}\nbody words\n${end} ok`, `${OUT} ok`);
  });

  test('the first END line closes it, whatever its label', () => {
    const other = D + 'END CERTIFICATE' + D;
    screens(`a\n${begin}\nbody\n${other}\nafter\n${end}\n`, `a\n${OUT}\nafter\n${end}\n`);
  });

  test('hyphens that are no block stay', () => {
    stays(`a ${D} rule of words ${D} b\n${D}\nBEGIN again ${D}\n`);
    stays(`${D}BEGIN PUBLIC KEY${D}\nwords\n`);
    stays(`only ${end} here\n`);
  });
});

describe('the normal form', () => {
  const rows: [string, string, string][] = [
    ['full-width digits and signs', `n ${wide(phone)} x`, `n ${OUT} x`],
    ['a full-width address', `to ${wide(mail)} x`, `to ${OUT} x`],
    ['one full-width sign in an address', `to ana${cp(0xff20)}quill${cp(0xff0e)}test x`, `to ${OUT} x`],
    ['one character that is three dots', `to ana@quill${cp(0x2026)}x y`, `to ${OUT} y`],
    ['characters that are a digit in brackets', `n ${[0, 1, 2, 3, 4, 5, 6, 7].map((i) => cp(0x2474 + i)).join('')} x`, `n ${OUT} x`],
  ];
  test.each(rows)('%s', (_, text, want) => screens(text, want));

  // A key is looked for in the text as written and in its normal form: each form alone misses some.
  const short = 'sk-' + 'q'.repeat(19);
  test.each<[string, string, string]>([
    ['a full-width key', `k ${wide(sk)} x`, `k ${OUT} x`],
    ['a full-width letter before a key, which hides it in the normal form', `k ${wide('x')}${short}q y`, `k ${wide('x')}${OUT} y`],
    ['an accent on the last letter of a key, which hides it in the normal form', `k ${short}e${ACUTE} y`, `k ${OUT}${ACUTE} y`],
    // Taking the number out leaves the key standing on its own, so what is left is looked through once more.
    ['a key that shows only once the number against it is gone', `k 5551 2345${short}q y`, `k ${OUT} y`],
  ])('%s', (_, text, want) => screens(text, want));

  // What is left out must not depend on what else has arrived, or on whether a form had to be made at all.
  test('an accent behind what is left out stays, also when a later character is not in the normal form', () => {
    screens(`k ${aws}${ACUTE} ${cp(0x3000)}`, `k ${OUT}${ACUTE} ${cp(0x3000)}`);
  });

  test('wide white space that has left is not taken back by what begins behind it', () => {
    screens(`a${cp(0x3000)}${ACUTE}@quill.test x`, `a${cp(0x3000)}${OUT} x`);
  });

  test('what is not left out stays as it was written, not in the normal form', () => {
    stays(`cafe${ACUTE} ${cp(0xfb01)}n ${cp(0x2460)} ${wide('ok 12')} ${cp(0x2026)} e${ACUTE}`);
  });
});

describe('barred characters', () => {
  const rows: [string, string, string][] = [
    ['taken out of words', `a${ZWSP}b${BIDI}c${NUL} d${LSEP}e`, 'abc de'],
    ['inside a number', `n 555${ZWSP}1${SHY}2345 x`, `n ${OUT} x`],
    ['a line separator inside a number', `n 5551${LSEP}2345 x`, `n ${OUT} x`],
    ['control characters inside a number', `n 55${NEL}51${VT}2345 x`, `n ${OUT} x`],
    ['inside an address', `to ana@qu${WJ}ill.te${ZWSP}st x`, `to ${OUT} x`],
    ['inside a key', `k s${SHY}k-${ZWSP}${sk.slice(3)} x`, `k ${OUT} x`],
    ['a lone half of a pair', `a${HIGH}b ${LOW}c`, 'ab c'],
    ['two halves with a barred character between them', `a ${HIGH}${ZWSP}${LOW} b`, 'a  b'],
    ['a whole pair', `a ${HIGH}${LOW} b`, `a ${HIGH}${LOW} b`],
    ['tabs and line breaks', 'a\tb\r\nc\n', 'a\tb\r\nc\n'],
  ];
  test.each(rows)('%s', (_, text, want) => screens(text, want));

  // `sk-` counts as the start of a key only where no letter, digit, `_` or `-` stands before it. That holds for the
  // text as it leaves, with unseen characters taken out.
  test('a character nobody can see between letters and a key start is taken out, and the rest leaves as written', () => {
    const rest = 'sk-' + 'q'.repeat(20);
    stays(`k ab${rest} y`);
    screens(`k ab${ZWSP}${rest} y`, `k ab${rest} y`);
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
    screens(`n 5551${ZWJ}2345 x`, `n ${OUT} x`);
    screens(`n 555${PIC}1 23${ZWJ} 45 x`, `n ${OUT} x`);
    screens(`k ${sk.slice(0, 9)}${PIC}${sk.slice(9)} x`, `k ${OUT} x`);
    screens(`${D}BE${ZWJ}GIN PRIVATE KEY${D}\nbody words\n${end} ok`, `${OUT} ok`);
  });

  test('an address that only the mark makes whole is left out too', () => {
    screens(`to a@${ZWJ}.test x`, `to ${OUT} x`);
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
    ['as written', `a ${OUT} b`],
    ['between digits', `5551 ${OUT} 2345`],
    ['between the halves of an address', `ana@${OUT}.test`],
  ])('the words left in brackets, %s, stay', (_, text) => stays(text));

  test('the words left in brackets beside other text make no new match', () => {
    for (const [text, want] of [
      [`a@b.${OUT} c`, `${OUT} out] c`],
      [`${phone}@quill.test`, OUT],
      [`${sk}@quill.test`, OUT],
      [`x@${sk} y`, `x@${OUT} y`],
      [`${sk}.${phone} y`, `${OUT}.${OUT} y`],
      [`${begin}\nb\n${end}@quill.test y`, `${OUT} y`],
    ]) {
      expect(whole(text)).toBe(want);
      expect(screenText(whole(text))).toBeNull();
    }
  });
});

describe('when words leave, and what end gives', () => {
  test('a run without white space waits for its end', () => {
    const s = screener();
    expect(s.add('alpha beta')).toBe('alpha ');
    expect(s.add('gam')).toBe('');
    expect(s.add('ma delta ')).toBe('betagamma delta ');
    expect(s.end()).toBe('');
  });

  test('digits, spaces, hyphens and brackets wait, a date too', () => {
    const s = screener();
    expect(s.add('due 2031-03-15 ')).toBe('due ');
    expect(s.add('(2) - ')).toBe('');
    expect(s.add('then ')).toBe('2031-03-15 (2) - then ');
  });

  test('five hyphens and what follows wait for the end of the line', () => {
    const s = screener();
    expect(s.add(`a ${D} some words here `)).toBe('a ');
    expect(s.add('and more ')).toBe('');
    expect(s.add('\nnext ')).toBe(`${D} some words here and more \nnext `);
  });

  test('a script without spaces shows its words a line at a time', () => {
    const s = screener();
    const word = cp(0x65e5, 0x672c, 0x8a9e);
    expect(s.add(word.repeat(30))).toBe('');
    expect(s.add('\n')).toBe(word.repeat(30) + '\n');
  });

  test('half a pair waits', () => {
    const s = screener();
    expect(s.add('a ' + HIGH)).toBe('a ');
    expect(s.add(LOW + ' b ')).toBe(HIGH + LOW + ' b ');
  });

  test('end gives the rest, screened', () => {
    const rest = (text: string): [string, string] => {
      const s = screener();
      return [s.add(text), s.end()];
    };
    expect(rest('see you')).toEqual(['see ', 'you']);
    expect(rest('call 5551 2345')).toEqual(['call ', OUT]);
    expect(rest(`to ${mail}`)).toEqual(['to ', OUT]);
    expect(rest('a ' + HIGH)).toEqual(['a ', '']);
    expect(rest(`a ${D}`)).toEqual(['a ', D]);
    expect(rest('')).toEqual(['', '']);
  });
});

describe('over random cuts of made-up texts', () => {
  const fragments = [
    'the', 'reply', 'ok.', ' ', ' ', ' ', ' ', '\n', '\n', '\t', '\r\n', ', ', '.', '@', '-', D, '(', ')', '+', '1', '23', '4567',
    '2031-03-15', mail, 'a@b.', phone, '5551 2345', wide('5551'), wide('@'), cp(0x2026), sk, hub, aws, long, begin, end, 'BEGIN ', OUT,
    ZWSP, SHY, LSEP, NUL, ZWJ, PIC, ACUTE, HIGH, LOW, cp(0x1f468), cp(0x3000), cp(0xa8), cp(0x65e5),
  ];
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
      const want = whole(text);
      shown += want.length;
      if (want.includes(OUT)) leftOut++;
      if (screenText(want) !== null) bad.push({ why: 'screenText', parts: [text] });
      // A text with nothing a person can see is refused for its emptiness, which is the caller's matter.
      if (want.trim() !== '' && textFault(want, Infinity) !== null) bad.push({ why: 'textFault', parts: [text] });
      if (want.split('\n').some((line) => keySpans(line).length > 0)) bad.push({ why: 'key', parts: [text] });
      if (secrets.some((s) => want.includes(s))) bad.push({ why: 'secret', parts: [text] });
      for (let c = 0; c < 40; c++) {
        const parts: string[] = [];
        const step = [1, 3, 9, 40][next(4)];
        for (let at = 0; at < text.length;) {
          const size = next(step + 1);
          parts.push(text.slice(at, at + size));
          at += size;
        }
        cuttings++;
        if (wrongCut(parts, want)) {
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
    ['one run of digits and spaces', fill('1 '), (out) => out.startsWith(OUT)],
    ['hyphens without a line end', D + fill(' word').slice(5), (out) => out.length === N],
    ['an open key block', begin + fill('\nwords').slice(begin.length), (out) => out === OUT],
  ])('%s, one unit at a time', (_, text, right) => {
    let out = '';
    const handed = work(() => {
      const s = screener();
      for (let i = 0; i < text.length; i++) out += s.add(text[i]);
      out += s.end();
    });
    expect(right(out)).toBe(true);
    expect(handed).toBeLessThan(200 * N);
  });
});
