// What a reply of the chat may hold: addresses and numbers are looked for as strictly as screenText does, then a find is
// excused only where the whole of it lies in one of the agreed forms. No form uses a word beyond white space, since a
// reply is screened while it is being written.

import { EMAIL_RE, PHONE_RE } from './screen.ts';

export type Kind = 'address' | 'number';

interface Find { kind: Kind; span: [number, number] }

// The reading: what is looked at in place of the text, so that a number or an address written to be missed is read.

const DIGIT = /^\p{Nd}$/u;
const MARK = /^\p{M}$/u;
/**
 * A sign that shows nothing or a blank: the joiner, the one that shows the sign before it as a picture, every format
 * character (class Cf), the blank of braille, the note head with nothing, the object and replacement signs, and every
 * code point that is no character or not yet given one (class Cn). Read as if not there.
 */
export const UNSEEN = /[\ufe0f\u2800\ufffc\ufffd\u{1d159}\p{Cf}\p{Cn}]/u;
/**
 * The signs read as another, by their code points. As a dash: the minus sign, the prolonged sound mark, the low minus and
 * the hyphen bullet. As a dot: the ideographic full stop in both widths, the middle dot and the bullet.
 */
const READ_AS = new Map([
  [0x2212, '-'],
  [0x30fc, '-'],
  [0x2d7, '-'],
  [0x2043, '-'],
  [0x3002, '.'],
  [0xff61, '.'],
  [0xb7, '.'],
  [0x2022, '.'],
]);
const values = new Map<number, string>();

/** A decimal digit of any script as its ASCII digit. Unicode gives each script's digits in whole runs of ten, from zero. */
function digitAt(point: number): string {
  let value = values.get(point);
  if (value === undefined) {
    let first = point;
    while (DIGIT.test(String.fromCodePoint(first - 1))) first--;
    value = String((point - first) % 10);
    values.set(point, value);
  }
  return value;
}

interface Reading {
  text: string;
  /** Where a stretch of the reading stands in the text as given. */
  given(start: number, end: number): [number, number];
}

/**
 * Every decimal digit as its ASCII digit, the other signs as they are read, no marks behind a digit and, unless they are
 * to stand, none of the unseen signs.
 */
function read(given: string, unseenStand = false): Reading {
  if (!/[^\x00-\x7f]/.test(given)) return { text: given, given: (start, end) => [start, end] };
  let text = '';
  const from: number[] = [];
  const to: number[] = [];
  let digit = false; // the last character read was a digit
  let at = 0;
  for (const ch of given) {
    const end = at + ch.length;
    const unseen = !unseenStand && UNSEEN.test(ch);
    if (unseen || (digit && MARK.test(ch))) {
      // Left out, and counted to what stands before it: a find that ends there takes it along.
      if (to.length > 0) to[to.length - 1] = end;
    } else {
      const point = ch.codePointAt(0) as number;
      const own = DIGIT.test(ch) ? digitAt(point) : (READ_AS.get(point) ?? ch);
      digit = DIGIT.test(own);
      text += own;
      // Unit for unit where the character stands as it is; one unit for the whole of it where it is read as another.
      for (let i = 0; i < own.length; i++) {
        from.push(at + i);
        to.push(own === ch ? at + i + 1 : end);
      }
    }
    at = end;
  }
  return { text, given: (start, end) => [from[start], to[end - 1]] };
}

// Addresses.

/**
 * After the at sign: a version of two or three numbers, or one that ends in `.x`, perhaps behind `^` or `~`, perhaps
 * `-beta.1` or `-rc1`; then perhaps a path, then punctuation or marks only. In the path only the last part has a dot, and
 * then it ends as a file of a package does: `x.test` could be the host of an address.
 */
const VERSION =
  /^@[\^~]?v?\d+(?:(?:\.\d+){1,2}|(?:\.\d+)?\.x)(?:-[a-z]+\d*(?:\.\d+)?)?(?:(?:\/[\w~-]+)*\/(?:[\w~.-]*\.(?:js|mjs|cjs|ts|css|json|html|wasm|svg)(?:\.map)?|[\w~-]*[A-Za-z0-9~-]))?[)\]}>'"`,;:.!?*_]*$/;
/** After the at sign: a name of letters, digits, `_`, `~` and `-` only, then a slash. */
const SLASH_FIRST = /^@[\w~-]*\//;
/** `git@`, a host, a colon or slash, and a path with a slash; before it only what opens a bracket, a quotation or a mark. */
const GIT = /^[(<\[{'"`*_]*git@[a-z0-9.-]+\.[a-z]+[:\/][^\s@]*\/[^\s@]*$/;

const EMAIL = new RegExp(EMAIL_RE.source, 'g');

function addresses(text: string): Find[] {
  const out: Find[] = [];
  EMAIL.lastIndex = 0;
  for (let m = EMAIL.exec(text); m; m = EMAIL.exec(text)) {
    const found = m[0];
    const at = found.indexOf('@');
    const after = found.slice(at);
    if (VERSION.test(after) || SLASH_FIRST.test(after) || GIT.test(found)) {
      // Another address can begin inside an excused one: looked for again from behind its at sign.
      EMAIL.lastIndex = m.index + at + 1;
    } else out.push({ kind: 'address', span: [m.index, m.index + found.length] });
  }
  return out;
}

// Numbers.

const DAY = '(?:0[1-9]|[12]\\d|3[01])';
const MONTH = '(?:0[1-9]|1[0-2])';
const YEAR = '20[0-4]\\d';
const HEX = '[0-9a-f]';
const WORD = '[0-9A-Za-z]';

/** A date of the calendar from 1900 to 2099, written together. */
const LEAP = '(?:(?:19|20)(?:0[48]|[2468][048]|[13579][26])|2000)';
const CALENDAR = `(?:(?:19|20)\\d\\d(?:(?:0[13-9]|1[0-2])(?:0[1-9]|[12]\\d|30)|(?:0[13578]|1[02])31|02(?:0[1-9]|1\\d|2[0-8]))|${LEAP}0229)`;
/** The name of a migration begins with the date and the time it was made, written together, then `_` and a letter. */
export const MADE = new RegExp(`(?<!\\d)${CALENDAR}(?:[01]\\d|2[0-3])[0-5]\\d[0-5]\\d(?=_[A-Za-z])`, 'g');

/**
 * `noPlus`: a find that begins with a plus is a number under a country code, whatever its digits look like.
 * `point`: where the match holds a full stop that must be one as written, not another sign read as it.
 */
const FORMS: { re: RegExp; noPlus?: true; point?: number }[] = [
  // lines of a file
  { re: /(?<=[A-Za-z0-9_]\.[a-z]{1,5}:)[1-9]\d{0,5}-[1-9]\d{0,5}(?![\d-])/g },
  // a day first
  { re: new RegExp(`(?<!\\d)${DAY}([- ])${MONTH}(?:\\1)${YEAR}(?!\\d)`, 'g'), noPlus: true },
  // the same written together
  { re: new RegExp(`(?<!\\d)${YEAR}${MONTH}${DAY}(?!\\d)`, 'g'), noPlus: true },
  // years
  { re: new RegExp(`(?<!\\d)${YEAR}(?:[- ]${YEAR})+(?!\\d)`, 'g'), noPlus: true },
  // the name of a migration
  { re: MADE, noPlus: true },
  // a stamp of a date and a time, as a file's name has it; of the years a date written together takes
  { re: new RegExp(`(?<![\\p{L}\\p{N}])(?=${YEAR})${CALENDAR}[-_T](?:[01]\\d|2[0-3])[0-5]\\d(?:[0-5]\\d)?Z?(?![\\p{L}\\p{N}])`, 'gu'), noPlus: true },
  // milliseconds since 1970
  { re: /(?<!\d)1[5-9]\d{11}(?!\d)/g, noPlus: true },
  // a decimal below 1
  { re: /(?<![\d.])0\.\d+/g, point: 1 },
  // a UUID with a letter in it
  { re: new RegExp(`(?<!${WORD})(?=[0-9-]{0,35}[a-f])${HEX}{8}(?:-${HEX}{4}){3}-${HEX}{12}(?!${WORD})`, 'g') },
  // a hash of 64 or 40 with a letter in it
  { re: new RegExp(`(?<!${WORD})(?=\\d{0,63}[a-f])(?:${HEX}{64}|${HEX}{40})(?!${WORD})`, 'g') },
  // an integrity line
  { re: /(?<![0-9A-Za-z])sha(?:256-[A-Za-z0-9+\/]{43}=|384-[A-Za-z0-9+\/]{64}|512-[A-Za-z0-9+\/]{86}==)(?![A-Za-z0-9+\/=])/g },
];

/** What stands between two groups of a number: a space, a dot, a dash or a slash. */
const BETWEEN = '[\\s.\\/\\-\\u2010-\\u2015]';
/** The three forms in groups, with any of those between. */
const GROUPS = [`\\d{3}${BETWEEN}\\d{3}${BETWEEN}\\d{4}`, `0\\d{3}${BETWEEN}\\d{3}${BETWEEN}\\d{3}`, `0\\d(?:${BETWEEN}\\d\\d){4}`];
/** A sign a number can be written with beside its digits: between two groups, round one, or before all. */
const SIGN = new RegExp(`^(?:${BETWEEN}|[()+])$`);

/**
 * What a character is to a number: a digit of any script, a sign it can be written with, a mark that the reading can look
 * through, or nothing (null), which ends it. For a caller that must wait while a number can still go on.
 */
export function inNumber(ch: string): 'digit' | 'sign' | 'mark' | null {
  if (DIGIT.test(ch)) return 'digit';
  if (SIGN.test(READ_AS.get(ch.codePointAt(0) as number) ?? ch)) return 'sign';
  return MARK.test(ch) || UNSEEN.test(ch) ? 'mark' : null;
}

/** The first of the three forms with its first group in brackets. */
const BRACKETED = `\\(\\d{3}\\)(?:\\s?[.\\/\\-\\u2010-\\u2015]\\s?|\\s)?\\d{3}${BETWEEN}\\d{4}`;
/**
 * Behind a digit and a dot, two groups of three and no third dot are the end of an address of a machine, a version or an
 * amount, with a figure behind it.
 */
const NO_TAIL = '(?!(?<=\\d\\.)\\d{3}\\.\\d{3}[^.])';
const DOTTED = new RegExp(`(?:(?<!\\d)${NO_TAIL}(?:${GROUPS.join('|')})|${BRACKETED})(?!\\d)`, 'g');

/**
 * A country code and digits in groups, with one space, dot, dash or slash between two of them, the slash perhaps with a
 * space on one side or both, brackets allowed round a group: a number, from 8 digits on. More than 15 are caught too, so
 * that what is written behind a number does not let it through. The code is written with a plus, perhaps in brackets, or
 * from 00.
 */
const SPACED_SLASH = '\\s\\/\\s?|\\/\\s';
const CHAIN = `(?:[\\s.\\/\\-\\u2010-\\u2015]?\\(\\d+\\)|(?:${SPACED_SLASH}|[\\s.\\/\\-\\u2010-\\u2015])\\d+|(?<=\\))\\d+)*`;
// In brackets the code may be written in groups.
const PLUS = new RegExp(`(?:\\(\\+\\d{1,3}(?:[\\s-]\\d+)*\\)|\\+(?:\\(\\d+\\)|\\d+))${CHAIN}`, 'g');
// Not behind a digit and a dot, a comma or a colon, where 00 ends an amount or is the minutes of a time. With a third
// zero it is a counter, and no code.
const FROM_00 = new RegExp(
  `(?<!\\d)(?<!\\d[.,:])(?:\\(00[\\s-]?\\d{1,3}\\)|00(?!0)(?:[\\s\\-\\u2010-\\u2015]?\\(\\d+\\)|[\\s.\\/\\-\\u2010-\\u2015]?\\d+))${CHAIN}`,
  'g',
);
const CODE_DIGITS = 8;
const ZERO_CODE_DIGITS = 10;

/**
 * A number from a zero, the area perhaps in brackets, then groups of two digits or more, from 9 digits on. It is for
 * the dot and the slash, which screenText does not read through.
 */
const FROM_ZERO = new RegExp(`(?<!\\d)(?<!\\d[.\\/:])\\(?0\\d{1,4}\\)?(?:(?:${SPACED_SLASH}|${BETWEEN}|(?<=\\)))\\d{2,})+`, 'g');
const ZERO_DIGITS = 9;

/**
 * A date of a real month and day and a year from 1900 to 2099: the year first; the day first with dots or slashes; the
 * month first with slashes.
 */
const DATE = /(?<!\d)(?:19|20)\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?!\d)/g;
const DATE_YEAR_LAST =
  /(?<!\d)(?:(?:0[1-9]|[12]\d|3[01])([.\/])(?:0[1-9]|1[0-2])\1|(?:0[1-9]|1[0-2])\/(?:0[1-9]|[12]\d|3[01])\/)(?:19|20)\d\d(?!\d)/g;
const PHONE = new RegExp(PHONE_RE.source, 'g');

/** Whether a stretch holds so many digits. Counted one by one and only as far as needed. */
function digitsFrom(stretch: string, least: number): boolean {
  let digits = 0;
  for (let i = 0; i < stretch.length && digits < least; i++) if (stretch[i] >= '0' && stretch[i] <= '9') digits++;
  return digits >= least;
}

/** A time of the clock with a colon, with its seconds or without; no digit beside it. */
const TIME = /(?<!\d)(?<!\d:)(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?!\d|:\d)/g;
const A_YEAR = /^(?:19|20)\d\d$/;
const isFigure = (ch: string | undefined): boolean => ch !== undefined && ch >= '0' && ch <= '9';

/**
 * Whether the group of figures next to a time, on one side of it, leaves it alone: there is none, or it is a year or a
 * part of another time. Beside other figures the time could be a piece of a number, as in `20 7946 09:58`.
 */
function leavesAlone(text: string, from: number, step: 1 | -1): boolean {
  let at = from;
  while (SIGN.test(text[at] ?? '')) at += step;
  let end = at;
  while (isFigure(text[end])) end += step;
  // A part of another time has one figure or two.
  if (end === at || (text[end] === ':' && Math.abs(end - at) <= 2)) return true;
  return A_YEAR.test(step === 1 ? text.slice(at, end) : text.slice(end + 1, at + 1));
}
const byItself = (text: string, time: RegExpMatchArray & { index: number }): boolean =>
  leavesAlone(text, time.index - 1, -1) && leavesAlone(text, time.index + time[0].length, 1);

/** The text with each of the matches made one space, and where its units stood. */
function without(text: string, matches: Iterable<RegExpMatchArray>): { plain: string; from: number[] } {
  let plain = '';
  const from: number[] = [];
  let done = 0;
  const upTo = (end: number): void => {
    for (; done < end; done++) {
      plain += text[done];
      from.push(done);
    }
  };
  for (const match of matches) {
    const found = match as RegExpMatchArray & { index: number };
    upTo(found.index);
    plain += ' ';
    from.push(found.index);
    done = found.index + found[0].length;
  }
  upTo(text.length);
  return { plain, from };
}

/** Whether a stretch lies whole inside one of the forms. Asked in the order of the text, so each form is passed once. */
function inside(spans: [number, number][]): (start: number, end: number) => boolean {
  spans.sort((a, b) => a[0] - b[0]);
  let next = 0;
  let reach = 0; // the furthest end of the forms that have begun
  return (start, end) => {
    for (; next < spans.length && spans[next][0] <= start; next++) reach = Math.max(reach, spans[next][1]);
    return end <= reach;
  };
}

/** `asWritten` says whether the sign at a place of `text` was written as it is read. */
function numbers(text: string, asWritten: (at: number) => boolean): Find[] {
  const { plain, from } = without(text, text.matchAll(DATE));
  const all: [number, number][] = [];
  const unsigned: [number, number][] = []; // the forms that a plus does not forbid
  for (const { re, noPlus, point } of FORMS) {
    for (const m of plain.matchAll(re)) {
      if (point !== undefined && !asWritten(from[m.index + point])) continue;
      const span: [number, number] = [m.index, m.index + m[0].length];
      all.push(span);
      if (!noPlus) unsigned.push(span);
    }
  }
  // By where they stand, so that a place found in two ways is given once.
  const out = new Map<string, Find>();
  const put = (start: number, end: number): void => void out.set(`${start}:${end}`, { kind: 'number', span: [start, end] });
  // A clock time is no part of a number either. This first look is made with the times that stand for themselves taken
  // out, and, where there are others, once more with all of them out, so that a number written round a time is found.
  // The looks further down keep the times: what they find with them stays found.
  const times = [...plain.matchAll(TIME)];
  const own = times.filter((t) => byItself(plain, t));
  for (const taken of own.length < times.length ? [own, times] : [own]) {
    const cut = without(plain, taken);
    const excused = inside(all);
    const excusedAfterPlus = inside(unsigned);
    for (const m of cut.plain.matchAll(PHONE)) {
      const last = cut.from[m.index + m[0].length - 1];
      // From the first digit to the last: a bracket or a plus before them is no part of a form.
      const first = cut.from[m.index + m[0].search(/\d/)];
      if (!(m[0].startsWith('+') ? excusedAfterPlus : excused)(first, last + 1)) put(from[cut.from[m.index]], from[last] + 1);
    }
  }
  const excusedChain = inside(unsigned);
  for (const m of plain.matchAll(PLUS)) {
    const end = m.index + m[0].length;
    if (digitsFrom(m[0], CODE_DIGITS) && !excusedChain(m.index + m[0].search(/\d/), end)) put(from[m.index], from[end - 1] + 1);
  }
  // Asked with the dates taken out, so that a date stays a date and no part of a number.
  for (const m of plain.matchAll(DOTTED)) put(from[m.index], from[m.index + m[0].length - 1] + 1);
  // The two looks that begin with a zero are asked with the dates that end in the year taken out too.
  const bare = without(plain, plain.matchAll(DATE_YEAR_LAST));
  const place = (at: number): number => from[bare.from[at]];
  const excusedFrom00 = inside(unsigned);
  for (const m of bare.plain.matchAll(FROM_00)) {
    const last = m.index + m[0].length - 1;
    if (digitsFrom(m[0], ZERO_CODE_DIGITS) && !excusedFrom00(bare.from[m.index], bare.from[last] + 1)) put(place(m.index), place(last) + 1);
  }
  const excusedFromZero = inside(all);
  for (const m of bare.plain.matchAll(FROM_ZERO)) {
    const last = m.index + m[0].length - 1;
    const first = m.index + (m[0].startsWith('(') ? 1 : 0);
    // With spaces and dashes only, 9 digits are a number of screenText's already, so no dot or slash is asked for.
    if (!digitsFrom(m[0], ZERO_DIGITS)) continue;
    if (!excusedFromZero(bare.from[first], bare.from[last] + 1)) put(place(m.index), place(last) + 1);
  }
  return [...out.values()];
}

/**
 * Every place of an address or a number, in the text as given (its normal form is the caller's), the excused ones taken
 * out, in the order they begin. Where finds overlap, one is given that holds them, an address if one of them is. What is
 * looked for, and what excuses it, is asked of the reading of the text.
 */
export function findsOf(text: string): { kind: Kind; span: [number, number] }[] {
  const reading = read(text);
  const at = (of: Reading) => ({ kind, span }: Find): Find => ({ kind, span: of.given(...span) });
  const finds = [
    ...addresses(reading.text).map(at(reading)),
    ...numbers(reading.text, (place) => text[reading.given(place, place + 1)[0]] === reading.text[place]).map(at(reading)),
  ];
  // Without the unseen signs an address can stop being one, or read as an excused one: what stands with them is found too.
  if (UNSEEN.test(text)) {
    const standing = read(text, true);
    finds.push(...addresses(standing.text).map(at(standing)));
  }
  const one: Find[] = [];
  for (const { kind, span } of finds.sort((a, b) => a.span[0] - b.span[0])) {
    const last = one.at(-1);
    if (last && span[0] < last.span[1]) {
      last.span[1] = Math.max(last.span[1], span[1]);
      if (kind === 'address') last.kind = kind;
    } else one.push({ kind, span: [...span] });
  }
  return one;
}

/** The signs that the normal form makes a full stop: made another sign first, which is read as one and written as none. */
const OTHER_STOPS = /[\u2024\ufe52\uff0e]/g;

/** A text as it is before its normal form is taken, one unit for one. */
export const stopped = (raw: string): string => raw.replace(OTHER_STOPS, '\u3002');

export function screenReply(raw: string): 'email' | 'phone' | null {
  const finds = findsOf(stopped(raw).normalize('NFKC'));
  if (finds.some((f) => f.kind === 'address')) return 'email';
  return finds.length > 0 ? 'phone' : null;
}
