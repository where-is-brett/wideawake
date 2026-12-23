// What may leave the Mac of a reply, piece by piece: no address, number or key, however the pieces are cut.
// Three steps: what is certain so far (screener), what is to be left out of it (leftOut), what may leave (screened).

import { hasBarred } from '../../format/contract.js';
import { blockMarks, joined, keySpans } from '../../format/key-shapes.ts';
import type { Span } from '../../format/key-shapes.ts';
import { DATE_RE, EMAIL_RE, PHONE_RE } from '../../format/screen.ts';

const OUT = '[left out]';

// What screenText looks for, here for every place it stands.
const EMAIL = new RegExp(EMAIL_RE.source, 'g');
const DATE = new RegExp(DATE_RE.source, 'g');
const PHONE = new RegExp(PHONE_RE.source, 'g');
const DASHES = `${String.fromCharCode(0x2010)}-${String.fromCharCode(0x2015)}`;
/** What a number can be written with. */
const PHONE_CHAR = new RegExp(`[\\d\\s\\-${DASHES}()+]`);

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

/** A text to look in, and where each of its units stands in the text it was made from (null: in the same place). */
interface Form { text: string; at: { from: number[]; to: number[] } | null; keysOnly: boolean }

const back = (f: Form, [a, b]: Span): Span => (f.at ? [f.at.from[a], f.at.to[b - 1]] : [a, b]);

/** A form made of parts, each standing for one stretch of the text. */
function builder(): { put(part: string, from: number, to: number): void; form(keysOnly: boolean): Form } {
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
    form: (keysOnly) => ({ text, at: { from, to }, keysOnly }),
  };
}

function unmarked(text: string): Form {
  const out = builder();
  for (let i = 0; i < text.length; i++) if (!isMark(text[i])) out.put(text[i], i, i + 1);
  return out.form(false);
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
  return out.form(false);
}

/** The text as written and in its normal form, each also with the two marks looked through. */
function forms(text: string): Form[] {
  const bases: Form[] = [{ text, at: null, keysOnly: false }];
  if (text.includes(PICTURE) || text.includes(JOINER)) bases.push(unmarked(text));
  // An address or a number is what screenText finds, which looks at the normal form only.
  return bases.flatMap((b) => (b.text.normalize('NFKC') === b.text ? [b] : [{ ...b, keysOnly: true }, normal(b)]));
}

/** The first and last lines of key blocks, in any form. */
function marks(looked: Form[]): { begins: Span[]; ends: Span[] } {
  const begins: Span[] = [];
  const ends: Span[] = [];
  for (const form of looked) {
    let at = 0;
    for (const line of form.text.split('\n')) {
      const found = blockMarks(line);
      for (const [a, b] of found.begins) begins.push(back(form, [at + a, at + b]));
      for (const [a, b] of found.ends) ends.push(back(form, [at + a, at + b]));
      at += line.length + 1;
    }
  }
  return { begins: begins.sort((a, b) => a[1] - b[1]), ends: ends.sort((a, b) => a[0] - b[0]) };
}

/** Whether a key block is open after this line. */
function openAfter(line: string, open: boolean): boolean {
  const { begins, ends } = marks(forms(line));
  const last = begins.at(-1);
  return last ? !ends.some(([start]) => start >= last[1]) : open && ends.length === 0;
}

/** An address that begins inside another shows at the second look, against the words put in place of the first. */
const addresses = (text: string): Span[] => [...text.matchAll(EMAIL)].map((m) => [m.index, m.index + m[0].length]);

/** The numbers, looked for as screenText does: each date first made one space. */
function numbers(text: string): Span[] {
  const plain = builder();
  let done = 0;
  const upTo = (end: number): void => {
    for (; done < end; done++) plain.put(text[done], done, done + 1);
  };
  for (const date of text.matchAll(DATE)) {
    upTo(date.index);
    done += date[0].length;
    plain.put(' ', date.index, done);
  }
  upTo(text.length);
  const form = plain.form(false);
  return [...form.text.matchAll(PHONE)].map((m) => back(form, [m.index, m.index + m[0].length]));
}

/** What is to be left out of a text. */
function leftOut(text: string): Span[] {
  const looked = forms(text);
  const spans: Span[] = [];
  for (const form of looked) {
    let at = 0;
    for (const line of form.text.split('\n')) {
      for (const [a, b] of keySpans(line)) spans.push(back(form, [at + a, at + b]));
      at += line.length + 1;
    }
    if (form.keysOnly) continue;
    for (const span of [...addresses(form.text), ...numbers(form.text)]) spans.push(back(form, span));
  }
  const { begins, ends } = marks(looked);
  for (const [start, after] of begins) spans.push([start, ends.find(([from]) => from >= after)?.[1] ?? text.length]);
  return joined(spans);
}

/** The text with the spans replaced. */
function replaced(text: string, spans: Span[]): Form {
  const out = builder();
  let done = 0;
  const upTo = (end: number): void => {
    for (; done < end; done++) out.put(text[done], done, done + 1);
  };
  for (const [a, b] of spans) {
    upTo(a);
    out.put(OUT, a, b);
    done = b;
  }
  upTo(text.length);
  return out.form(false);
}

const length = (spans: Span[]): number => spans.reduce((sum, [a, b]) => sum + b - a, 0);

/** What may leave of a text that is certain. */
function screened(text: string): string {
  let spans = leftOut(text);
  if (spans.length === 0) return text;
  for (;;) {
    // Looked through once more: what was taken out can have stood between a key and its start.
    const result = replaced(text, spans);
    const more = joined([...spans, ...leftOut(result.text).map((s) => back(result, s))]);
    if (length(more) === length(spans)) return result.text;
    spans = more;
  }
}

/**
 * The screen a reply goes through. What `add` and `end` give, joined, is the screening of the whole reply, however it
 * was cut; what has left is never taken back, so all that could still change is held.
 *
 * A place is certain after white space, unless it is inside a key block, on a line with five hyphens, or inside what
 * can still be a number.
 */
export function screener(): { add(text: string): string; end(): string } {
  let half = ''; // the first half of a pair, waiting for the second
  let held = ''; // what stays of the reply, not yet certain
  let before = ''; // the last character kept
  let certain = 0; // how much of `held` is certain
  let line = 0; // where the line being written starts in `held`
  let spaced = false; // the last character was white space
  let digits = false; // a digit stands in the run of a number's characters that ends here
  let hyphens = 0; // how many stand together here
  let marker = false; // five stood together on this line
  let open = false; // a key block is open

  function take(ch: string): void {
    if (!kept(ch, before)) return;
    before = ch;
    if (isMark(ch)) {
      held += ch;
      return;
    }
    const own = ch.normalize('NFKC');
    // What follows the white space is now known to be no part of a number.
    if (spaced && !open && !marker && !PHONE_CHAR.test(own.charAt(0))) certain = held.length;
    held += ch;
    for (const c of own) {
      if (!PHONE_CHAR.test(c)) digits = false;
      else if (/\d/.test(c)) digits = true;
      hyphens = c === '-' ? hyphens + 1 : 0;
      if (hyphens === 5) marker = true;
    }
    if (ch === '\n') {
      if (marker) open = openAfter(held.slice(line), open);
      marker = false;
      line = held.length;
    }
    spaced = /\s/.test(ch);
    if (spaced && !digits && !open && !marker) certain = held.length;
  }

  return {
    add(text) {
      let now = half + text;
      half = /[\ud800-\udbff]$/.test(now) ? now.slice(-1) : '';
      now = now.slice(0, now.length - half.length);
      for (const ch of now) take(ch);
      if (certain === 0) return '';
      const out = screened(held.slice(0, certain));
      held = held.slice(certain);
      line = Math.max(0, line - certain);
      certain = 0;
      return out;
    },
    end() {
      const out = screened(held);
      held = half = '';
      certain = line = 0;
      return out;
    },
  };
}
