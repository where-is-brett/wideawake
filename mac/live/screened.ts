// What may leave the Mac of a reply, piece by piece: no address, number or key, however the pieces are cut.
// Three steps: what is certain so far (screener), what is to be left out of it (leftOut), what may leave (screened).
// Addresses and numbers are those of the chat's screen (format/screen-reply.ts), keys those of format/key-shapes.ts.

import { hasBarred } from '../../format/contract.js';
import { blockMarks, keySpans } from '../../format/key-shapes.ts';
import type { Span } from '../../format/key-shapes.ts';
import { MADE, UNSEEN, findsOf, inNumber, stopped } from '../../format/screen-reply.ts';

/** What was found, by rank: where two overlap, the higher names both. */
const NUMBER = 0;
const ADDRESS = 1;
const KEY = 2;
const WORDS = ['[number left out]', '[address left out]', '[key left out]'];

interface Found { span: Span; kind: number }

// The two marks textFault lets stand, after a visible character only.
const PICTURE = String.fromCharCode(0xfe0f);
const JOINER = String.fromCharCode(0x200d);
const NO_DOTS = String.fromCharCode(0x2800);
const BREAKS = ['\t', '\n', '\r'];
const isMark = (ch: string): boolean => ch === PICTURE || ch === JOINER;
const visible = (ch: string): boolean => ch.trim() !== '' && ch !== NO_DOTS && !hasBarred(ch);

/** Whether the character stays, `before` being the one kept before it. */
function kept(ch: string, before: string): boolean {
  if (ch === PICTURE) return visible(before);
  if (ch === JOINER) return visible(before) || before === PICTURE;
  return BREAKS.includes(ch) || !hasBarred(ch);
}

/** The most marks that stay on one letter, the bound Unicode itself sets for safe normalising: more cost a square of their number. */
const MARKS = 30;
const ALL_MARKS = /^\p{M}+$/u;

/** A text to look in, and where each of its units stands in the text it was made from (null: in the same place). */
interface Form { text: string; at: { from: number[]; to: number[] } | null }

const back = (f: Form, [a, b]: Span): Span => (f.at ? [f.at.from[a], f.at.to[b - 1]] : [a, b]);

/** A form made of parts, each standing for one stretch of the text. */
function builder(): { put(part: string, from: number, to: number): void; form(): Form } {
  let text = '';
  const from: number[] = [];
  const to: number[] = [];
  return {
    put(part, start, end) {
      text += part;
      for (let i = 0; i < part.length; i++) {
        from.push(start);
        to.push(end);
      }
    },
    form: () => ({ text, at: { from, to } }),
  };
}

/** The text without the signs that show nothing or a blank. */
function seenThrough(text: string): Form {
  const out = builder();
  let at = 0;
  for (const ch of text) {
    if (!UNSEEN.test(ch)) out.put(ch, at, at + ch.length);
    at += ch.length;
  }
  return out.form();
}

/** The normal form, part by part: a part ends where what follows can no longer join it. */
function normal(base: Form): Form {
  const out = builder();
  let part = '';
  let start = 0;
  let at = 0;
  // A part the normal form leaves as it was stands unit for unit: a match then ends where it would without the form,
  // so what is left out does not depend on what else has arrived.
  const close = (): void => {
    const own = part.normalize('NFKC');
    if (own !== part) out.put(own, ...back(base, [start, at]));
    else for (let i = 0; i < part.length; i++) out.put(part[i], ...back(base, [start + i, start + i + 1]));
  };
  for (const ch of base.text) {
    const own = ch.normalize('NFKC');
    // Nothing joins white space, and no part may hold a place that is certain.
    if (part && (/\s/.test(part.charAt(part.length - 1)) || (!/^\p{M}/u.test(own) && (part + ch).normalize('NFKC') === part.normalize('NFKC') + own))) {
      close();
      part = '';
    }
    if (!part) start = at;
    part += ch;
    at += ch.length;
  }
  close();
  return out.form();
}

/** The text as written and in its normal form, each also with the unseen signs looked through. */
function forms(text: string): Form[] {
  const bases: Form[] = [{ text, at: null }];
  if (UNSEEN.test(text)) bases.push(seenThrough(text));
  return bases.flatMap((b) => (b.text.normalize('NFKC') === b.text ? [b] : [b, normal(b)]));
}

/**
 * A first line with a quotation closed or a sign of punctuation at once behind it is named in prose, and opens no block.
 */
const NAMED = /^["'`\u2019\u201d\u00bb),*\/.;:]/;

/** The first and last lines of key blocks, in any form. */
function marks(looked: Form[]): { begins: Span[]; ends: Span[] } {
  const begins: Span[] = [];
  const ends: Span[] = [];
  for (const form of looked) {
    let at = 0;
    for (const line of form.text.split('\n')) {
      const found = blockMarks(line);
      for (const [a, b] of found.begins) if (!NAMED.test(line.slice(b, b + 1))) begins.push(back(form, [at + a, at + b]));
      for (const [a, b] of found.ends) ends.push(back(form, [at + a, at + b]));
      at += line.length + 1;
    }
  }
  return { begins: begins.sort((a, b) => a[1] - b[1]), ends: ends.sort((a, b) => a[0] - b[0]) };
}

/**
 * Whether a stretch holds a first line of a key, named or not, or its words in their order with anything between, as code
 * writes it. A key pasted as code cannot be told from prose: from there to the end of the reply short runs count as keys.
 */
function hasFirstLine(text: string): boolean {
  const letters = unmarked(seenThrough(text).text.normalize('NFKD')).text.toUpperCase();
  if (blockMarks(letters).begins.length > 0) return true;
  let at = 0;
  return ['-----', 'BEGIN', 'PRIVATE', 'KEY'].every((word) => {
    const found = letters.indexOf(word, at);
    at = found + word.length;
    return found >= 0;
  });
}

/** Whether a key block is open after this line. */
function openAfter(line: string, open: boolean): boolean {
  const { begins, ends } = marks(forms(line));
  const last = begins.at(-1);
  return last ? !ends.some(([start]) => start >= last[1]) : open && ends.length === 0;
}

// Keys.

/** The id of the site's own key, which has a form of its own. */
const SITE_ID = /[0-9a-f]{32}\.access/gi;

/** So many characters of one of the Mac's own values that stand together give it away; a shorter value only whole. */
const STRETCH = 8;
/** A dot and a plain word at the end of a value: it stands in ordinary prose and code, so it gives nothing away. */
const ENDING = /\.[a-z]+$/i;
const small = (text: string): string => text.replace(/[A-Z]/g, (c) => c.toLowerCase());

/**
 * The letters and digits of a text, small and without what they carry, and for each the place in the text it came from.
 * All else is looked through: marks, dashes, colons, dots, slashes and any other sign.
 */
function bare(text: string): { read: string; from: number[]; to: number[] } {
  let read = '';
  const from: number[] = [];
  const to: number[] = [];
  let at = 0;
  for (const ch of text) {
    for (const c of small(ch < '\x80' ? ch : ch.normalize('NFKD'))) {
      if (!/[a-z0-9]/.test(c)) continue;
      read += c;
      from.push(at);
      to.push(at + ch.length);
    }
    at += ch.length;
  }
  return { read, from, to };
}

/**
 * Where a line holds a piece of one of the values, whatever its capitals and whatever stands between its letters and
 * digits, each run between white space by itself: one pass, however many the stretches.
 */
function ownLook(values: readonly string[]): (line: string) => Span[] {
  const stretches = new Set<string>();
  const wholes: string[] = [];
  for (const value of values) {
    const head = bare(value.replace(ENDING, '')).read;
    const all = bare(value).read;
    if (all && (all.length < STRETCH || head !== all)) wholes.push(all);
    for (let i = 0; i + STRETCH <= head.length; i++) stretches.add(head.slice(i, i + STRETCH));
  }
  return (line) => {
    const out: Span[] = [];
    if (stretches.size === 0 && wholes.length === 0) return out;
    for (const run of line.matchAll(/\S+/g)) {
      const { read, from, to } = bare(run[0]);
      const put = (i: number, length: number): void => void out.push([run.index + from[i], run.index + to[i + length - 1]]);
      for (let i = 0; i + STRETCH <= read.length && stretches.size > 0; i++) {
        if (stretches.has(read.slice(i, i + STRETCH))) put(i, STRETCH);
      }
      for (const value of wholes) {
        for (let i = read.indexOf(value); i >= 0; i = read.indexOf(value, i + 1)) put(i, value.length);
      }
    }
    return out;
  };
}

/**
 * Where a key's known start stands. A long run is one only with a digit in it (key-shapes.ts), and every known start
 * takes a letter where it takes a digit: with the digits made letters, only the known starts are found.
 */
const knownStarts = (text: string): Span[] => keySpans(text.replace(/[0-9]/g, 'A'));

/**
 * A part of a path of words: up to eight digits, one or two small letters, or words of two letters or more, written as
 * `PanelHeader2`, with up to three digits at the end. Each word can be read in one way only, so the time does not grow
 * with the ways of cutting a part.
 */
const PART = /^(?:\d{1,8}|[a-z]{1,2}|v\d{1,3}|(?:[a-z]{2,}|[A-Z][a-z]+|[A-Z]{2,}(?=$|\d|[A-Z][a-z]))(?:[A-Z][a-z]+|[A-Z]{2,}(?=$|\d|[A-Z][a-z]))*\d{0,3})$/;
/**
 * Names with a digit or a capital inside, alone or joined to words: read as a word for the look at a part.
 */
const NAMES = /base64|utf8|sha256|sha512|sha1|md5|aes256|ed25519|p256|oauth2|http2|int32|uint8|i18n|a11y|k8s|e2e|x64|arm64|s3|q[1-4]|iphone|ios|3d/gi;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** A piece of a commit id or of another id. */
const HEX_PART = /^(?:[0-9a-f]{4}|[0-9a-f]{6,12}|[0-9a-f]{40}|[0-9a-f]{64})$/;

const isWords = (part: string): boolean => part.length < 32 && (PART.test(part) || PART.test(part.replace(NAMES, 'Xx')));

/**
 * A long run that is a path of words is no key: a slash, three parts or more, each of words, and no known start. A part
 * may be a piece of an id where two others at least are words of three letters or more; in a web address (`web`) no
 * long one, and no UUID.
 */
function pathOfWords(run: string, web: boolean): boolean {
  if (!run.includes('/') || (web && UUID.test(run))) return false;
  // a part with `+` or `=` in it is no word
  const parts = run.replace(MADE, '1').split(/[\/_-]/).filter(Boolean);
  if (parts.length < 3) return false;
  let words = 0;
  let ids = 0;
  for (const part of parts) {
    if (isWords(part)) words += /[A-Za-z]{3}/.test(part) ? 1 : 0;
    else if (HEX_PART.test(part) && !(web && part.length >= 32)) ids++;
    else return false;
  }
  return (ids === 0 || words >= 2) && knownStarts(run).length === 0 && knownStarts(run.replaceAll('/', '')).length === 0;
}

/** Long enough to show any known start. */
const START = 40;
const KEY_CHARS = /[A-Za-z0-9_-]*/y;

/** A known start behind a character nobody sees: what stands before that character does not count against it. */
function behindUnseen(line: string, unseen: (at: number) => boolean): Span[] {
  const out: Span[] = [];
  for (let at = 0; at < line.length; at++) {
    if (!unseen(at) || !knownStarts(line.slice(at, at + START)).some(([a]) => a === 0)) continue;
    KEY_CHARS.lastIndex = at;
    out.push([at, at + KEY_CHARS.exec(line)![0].length]);
  }
  return out;
}

/** Whether the character before the place is one of the unseen signs; one of two units counts as one. */
function afterSign(text: string, at: number): boolean {
  const last = text.charCodeAt(at - 1);
  // No such sign is ASCII, and this is asked at every place.
  if (at === 0 || last < 0x80) return false;
  return UNSEEN.test(last >= 0xdc00 && last <= 0xdfff ? text.slice(at - 2, at) : text.charAt(at - 1));
}

// What is to be left out.

/** The finds in order, those that overlap or touch made one. */
function together(found: Found[]): Found[] {
  const out: Found[] = [];
  for (const { span: [start, end], kind } of [...found].sort((a, b) => a.span[0] - b.span[0])) {
    const last = out.at(-1);
    if (last && start <= last.span[1]) {
      last.span[1] = Math.max(last.span[1], end);
      last.kind = Math.max(last.kind, kind);
    } else out.push({ span: [start, end], kind });
  }
  return out;
}

/** A line without its marks, and where each of its units stood. */
function unmarked(line: string): { text: string; at: number[] } {
  let text = '';
  const at: number[] = [];
  let i = 0;
  for (const ch of line) {
    if (!/\p{M}/u.test(ch)) {
      text += ch;
      for (let k = 0; k < ch.length; k++) at.push(i + k);
    }
    i += ch.length;
  }
  return { text, at };
}

/** The keys a line holds by their shape: what key-shapes.ts finds, without the paths of words. */
export function keysByShape(line: string): Span[] {
  const webs = [...line.matchAll(/https?:\/\/\S*/gi)].map((m) => [m.index, m.index + m[0].length]);
  return keySpans(line).filter(([a, b]) => !pathOfWords(line.slice(a, b), webs.some(([s, e]) => a >= s && a < e)));
}

/** The runs of eight letters of a key or more that are no words, names, numbers or ids, with `/`, `+` or `=` between. */
function shortRuns(line: string): Span[] {
  const plain = (run: string): boolean => run.split(/[\/+=]/).every((part) => isWords(part) || /^[0-9a-f]*$/.test(part));
  return [...line.matchAll(/[A-Za-z0-9+\/=]{8,}/g)].filter(([run]) => !plain(run)).map((m) => [m.index, m.index + m[0].length]);
}

/** The keys of a line that are known by their shape or their start, or as short runs once a first line has `begun` one. */
function shaped(line: string, behind: (at: number) => boolean, begun: boolean): Span[] {
  const keys = keysByShape(line);
  keys.push(...behindUnseen(line, behind));
  if (begun) keys.push(...shortRuns(line));
  return keys;
}

/**
 * `unseen` says of a place whether a character nobody sees was taken out before it; `own` looks for the Mac's values;
 * `begun` says whether a first line of a key has stood in the reply so far.
 */
interface Sought { unseen: (at: number) => boolean; own: (line: string) => Span[]; begun: boolean }

/**
 * The normal forms as the site takes them, where that differs: it reads the full stops of other sorts as no full stop as
 * written. Asked for addresses and numbers only.
 */
const asSite = (text: string, looked: Form[]): Form[] =>
  stopped(text) === text ? [] : looked.filter((f) => stopped(f.text) !== f.text).map((f) => normal({ text: stopped(f.text), at: f.at }));

/** What is to be left out of a text. */
function leftOut(text: string, { unseen, own, begun }: Sought): Found[] {
  const looked = forms(text);
  const found: Found[] = [];
  const put = (form: Form, span: Span, kind: number): void => void found.push({ span: back(form, span), kind });
  const behind = (at: number): boolean => unseen(at) || afterSign(text, at);
  for (const form of looked) {
    let at = 0;
    for (const line of form.text.split('\n')) {
      const from = at;
      const behindAt = (i: number): boolean => behind(form.at ? form.at.from[from + i] : from + i);
      const keys = shaped(line, behindAt, begun);
      // Once more without the marks, which can stand inside a known start or in the body of a key.
      if (/\p{M}/u.test(line)) {
        const plain = unmarked(line);
        for (const [a, b] of shaped(plain.text, (i) => behindAt(plain.at[i]), begun)) keys.push([plain.at[a], plain.at[b - 1] + 1]);
      }
      keys.push(...own(line));
      for (const m of line.matchAll(SITE_ID)) keys.push([m.index, m.index + m[0].length]);
      for (const [a, b] of keys) put(form, [from + a, from + b], KEY);
      at += line.length + 1;
    }
  }
  for (const form of [...looked, ...asSite(text, looked)]) {
    for (const { kind, span } of findsOf(form.text)) put(form, span, kind === 'address' ? ADDRESS : NUMBER);
  }
  const { begins, ends } = marks(looked);
  for (const [start, after] of begins) found.push({ span: [start, ends.find(([from]) => from >= after)?.[1] ?? text.length], kind: KEY });
  return together(found);
}

/** The text with each find replaced by the words for its kind. */
function replaced(text: string, found: Found[]): Form {
  const out = builder();
  let done = 0;
  const upTo = (end: number): void => {
    for (; done < end; done++) out.put(text[done], done, done + 1);
  };
  for (const { span: [a, b], kind } of found) {
    upTo(a);
    out.put(WORDS[kind], a, b);
    done = b;
  }
  upTo(text.length);
  return out.form();
}

/** The most looks at one stretch after the first. Taking a find out can bare the next, one look for each. */
const LOOKS = 4;

/** All that is to be left out of one stretch, with what was found before. */
function settled(text: string, before: Found[], sought: Sought): Found[] {
  let found = together([...before, ...leftOut(text, sought)]);
  if (found.length === 0) return found;
  for (let look = 0; look < LOOKS; look++) {
    // Looked through once more: what was taken out can have stood between a key and its start.
    const result = replaced(text, found);
    const again = leftOut(result.text, { ...sought, unseen: (i) => sought.unseen(result.at!.from[i]) });
    const more = together([...found, ...again.map((f) => ({ kind: f.kind, span: back(result, f.span) }))]);
    if (JSON.stringify(more) === JSON.stringify(found)) return found;
    found = more;
  }
  // Still changing: the stretch goes whole, named by the highest kind in it, its white space at the end kept.
  return [{ span: [0, text.trimEnd().length], kind: found.reduce((kind, f) => Math.max(kind, f.kind), NUMBER) }];
}

/** What may leave of one stretch between two certain places. */
function screened(text: string, sought: Sought): string {
  let found = settled(text, [], { ...sought, begun: false });
  // Short runs come after all else: gone first, one could take half of a number and let the other half leave.
  if (sought.begun) found = settled(text, found, sought);
  return found.length === 0 ? text : replaced(text, found).text;
}

/**
 * The screen a reply goes through. What `add` and `end` give, joined, is the screening of the whole reply, however it
 * was cut; what has left is never taken back, so all that could still change is held. `own` are the Mac's own key
 * values: no eight characters of one that stand together leave (an ending of a dot and a plain word aside), and they are
 * kept in memory only.
 *
 * A place is certain after white space, unless it is inside a key block, on a line with five hyphens, or inside what
 * can still be a number. What lies between two certain places is screened by itself.
 */
export function screener(own: readonly string[]): { add(text: string): string; end(): string } {
  const look = ownLook(own);
  let half = ''; // the first half of a pair, waiting for the second
  let held = ''; // what stays of the reply, not yet certain
  let gone = new Set<number>(); // the places of `held` where a character nobody sees was taken out
  let before = ''; // the last character kept
  let certain: number[] = []; // the certain places of `held`, in order
  let line = 0; // where the line being written starts in `held`
  let spaced = false; // the last character was white space
  let digits = false; // a digit stands in the run of a number's characters that ends here
  let hyphens = 0; // how many stand together here
  let marker = false; // five stood together on this line
  let open = false; // a key block is open
  let begun = false; // a first line of a key stood in what has left
  let onLetter = 0; // how many marks stand on the last letter

  const sure = (): void => {
    certain.push(held.length);
  };

  function take(ch: string): void {
    if (!kept(ch, before)) {
      gone.add(held.length);
      return;
    }
    const plain = ch.normalize('NFKC');
    if (ALL_MARKS.test(plain) && !isMark(ch)) {
      if (onLetter >= MARKS) return;
      onLetter++;
    } else if (!UNSEEN.test(ch)) onLetter = 0;
    before = ch;
    if (isMark(ch)) {
      held += ch;
      return;
    }
    // What follows the white space is now known to be no part of a number.
    if (spaced && !open && !marker && inNumber(String.fromCodePoint(plain.codePointAt(0)!)) === null) sure();
    held += ch;
    for (const c of plain) {
      const part = inNumber(c);
      if (part === null) digits = false;
      else if (part === 'digit') digits = true;
      // A sign that shows nothing stands between two hyphens of a first line without parting them.
      if (!UNSEEN.test(c)) hyphens = c === '-' ? hyphens + 1 : 0;
      if (hyphens === 5) marker = true;
    }
    if (ch === '\n') {
      if (marker) open = openAfter(held.slice(line), open);
      marker = false;
      line = held.length;
    }
    spaced = /\s/.test(ch);
    if (spaced && !digits && !open && !marker) sure();
  }

  /** What is held up to each of the places, each stretch screened by itself; what was given is held no longer. */
  function leave(places: number[]): string {
    let out = '';
    let done = 0;
    for (const end of places) {
      const start = done;
      const stretch = held.slice(start, end);
      begun ||= hasFirstLine(stretch);
      out += screened(stretch, { unseen: (i) => gone.has(start + i), own: look, begun });
      done = end;
    }
    held = held.slice(done);
    gone = new Set([...gone].filter((at) => at >= done).map((at) => at - done));
    line = Math.max(0, line - done);
    certain = [];
    return out;
  }

  return {
    add(text) {
      let now = half + text;
      half = /[\ud800-\udbff]$/.test(now) ? now.slice(-1) : '';
      now = now.slice(0, now.length - half.length);
      for (const ch of now) take(ch);
      return certain.length === 0 ? '' : leave(certain);
    },
    end() {
      sure();
      const out = leave(certain);
      held = half = '';
      gone = new Set();
      line = 0;
      begun = false;
      return out;
    },
  };
}
