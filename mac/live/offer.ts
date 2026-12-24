// The card a copy may offer at the end of its reply, and the reply without it. What is shown while a reply is written
// and what is stored of it come from one reading of its lines, so they are the same text. The words on a card are the
// principal's whole message, never a part of it: the copy's words only find which.

import { BARRED } from '../../format/contract.js';
import { cardFault, RUNNING_CHAT } from '../../format/live-message.js';
import { screener } from './screened.ts';
import type { CardLine } from './told.ts';

// The desk gives it its id.
export type Offer = { item: string } | { words: string; settles: string[]; reason: string; replaces: null | { card: string } | { item: string } };

type Why = 'two-blocks' | 'not-at-end' | 'not-closed' | 'not-json' | 'shape' | 'text' | 'not-said' | 'not-waiting' | 'replaces' | 'screened';

/** What nobody can see: the barred characters and a lone surrogate, but not the tab, and the braille sign with no dots. */
const UNSEEN = new RegExp(
  `(?!\\t)[${[...BARRED, [0xd800, 0xdfff], [0x2800, 0x2800]].map(([a, b]) => `\\u{${a!.toString(16)}}-\\u{${b!.toString(16)}}`).join('')}]`,
  'gu',
);

/**
 * A first line without what nobody can see, which the screen takes out: so that does not make a block appear. The screen
 * can also take an address out of a line that is code in a line, and what is left may then look like a block's first
 * line; nothing hidden shows by it. This also drops the first half of a pair at the end of a line still being written.
 */
const seen = (line: string): string => line.replace(UNSEEN, '');

/** The signs of the fence, where the line starts a card's block; else null. */
function startOf(line: string): string | null {
  const text = seen(line);
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*card(?=\s|$)/i.exec(text);
  if (m === null) return null;
  const signs = m[1]!;
  // Backticks further along make it code in a line.
  return signs.startsWith('`') && text.includes('`', m[0].length) ? null : signs;
}

/** Whether a line still being written could yet start a block. */
function couldStart(line: string): boolean {
  const text = seen(line);
  return startOf(text) !== null || /^ {0,3}(?:`*|~*)$/.test(text) || /^ {0,3}(?:`{3,}|~{3,})[ \t]*(?:c(?:a(?:r)?)?)?$/i.test(text);
}

function closes(line: string, signs: string): boolean {
  const m = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
  return m !== null && m[1]![0] === signs[0] && m[1]!.length >= signs.length;
}

interface Block { signs: string; body: string[]; closed: boolean; at: number }

/** The text outside the blocks, and the blocks, each with where it stood in that text. */
function read(text: string, finished: boolean): { out: string[]; blocks: Block[] } {
  const parts = text.split(/(\r\n|\r|\n)/); // lines and, between them, their breaks
  const out: string[] = [];
  const blocks: Block[] = [];
  let open: Block | null = null;
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i]!;
    if (open !== null) {
      if (closes(line, open.signs)) {
        open.closed = true;
        open = null;
      } else open.body.push(line);
      continue;
    }
    if (!finished && i === parts.length - 1 && couldStart(line)) break;
    const signs = startOf(line);
    if (signs !== null) {
      open = { signs, body: [], closed: false, at: out.length };
      blocks.push(open);
    } else out.push(line, parts[i + 1] ?? '');
  }
  return { out, blocks };
}

/** White space at the end is held back, and so is left out at the end. */
export function shown(soFar: string, finished: boolean): string {
  return read(soFar, finished).out.join('').trimEnd();
}

// --- the message that has the copy's words

/** The apostrophes and single quotes; every other quotation mark is a double one. */
const SINGLE = new Set([0x27, 0x2bc, 0x2018, 0x2019, 0x201a, 0x201b, 0x2039, 0x203a, 0x300c, 0x300d, 0xfe41, 0xfe42, 0xff07, 0xff62, 0xff63].map((c) => String.fromCharCode(c)));

/** What may differ between the copy's words and the message: the kind of quote and dash, white space, case, and how an accent or an ellipsis is written. */
const fold = (text: string): string =>
  text
    .normalize('NFC')
    .replace(/[^]/g, (ch) => {
      if (SINGLE.has(ch)) return '\'';
      if (/\p{Quotation_Mark}/u.test(ch)) return '"';
      if (/\p{Dash}/u.test(ch)) return '-';
      return ch.toLowerCase();
    })
    .replaceAll('...', String.fromCharCode(0x2026))
    .replace(/\s+/g, ' ');

const OF_A_WORD = /^[\p{L}\p{N}\p{M}]/u;

/** Whether a letter or a digit, with its marks, stands on both sides of the place: then it is inside a word. */
function insideWord(text: string, at: number): boolean {
  // Taken as a whole character, a pair too: a pattern anchored at the end misses one.
  const before = Array.from(text.slice(Math.max(0, at - 2), at)).at(-1) ?? '';
  return OF_A_WORD.test(before) && OF_A_WORD.test(text.slice(at, at + 2));
}

/** Whether the words stand in the text, at a word's edge on both sides. */
function stands(sought: string, text: string): boolean {
  for (let at = text.indexOf(sought); at >= 0; at = text.indexOf(sought, at + 1)) {
    if (!insideWord(text, at) && !insideWord(text, at + sought.length)) return true;
  }
  return false;
}

/** The newest message that has the words, whole and as it was signed; null where none has. */
function placed(words: string, said: string[]): string | null {
  const sought = fold(words);
  return said.findLast((message) => stands(sought, fold(message))) ?? null;
}

// --- the card

const hasKeys = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** A card's line, where the copy broke it. */
const unbroken = (v: unknown): unknown => (typeof v === 'string' ? v.replace(/\r\n|[\r\n\t]/g, ' ') : v);

/** Whether the Mac's screen would leave something of the text out. */
function screens(text: string, own: readonly string[]): boolean {
  const s = screener(own);
  return s.add(text) + s.end() !== text;
}

type World = { waiting: string[]; said: string[]; cards: CardLine[]; own: readonly string[] };

/** The card a block holds, or why it holds none that counts. */
function cardOf(body: string, w: World): Offer | Why {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return 'not-json';
  }
  if (hasKeys(value, ['item'])) {
    const { item } = value;
    if (typeof item !== 'string') return 'shape';
    return w.waiting.includes(item) ? { item } : 'not-waiting';
  }
  const given = hasKeys(value, ['words', 'settles', 'reason']) ? { ...value, replaces: null } : value;
  if (!hasKeys(given, ['words', 'settles', 'reason', 'replaces'])) return 'shape';
  if (typeof given.words !== 'string') return 'shape';
  const wanted = given.words.trim();
  if (wanted === '') return 'text';
  const own = placed(wanted, w.said);
  if (own === null) return 'not-said';
  const offer = { words: own, settles: Array.isArray(given.settles) ? given.settles.map(unbroken) : given.settles, reason: unbroken(given.reason), replaces: given.replaces };
  // The card's rule asks for what the desk and the site add later: these stand in for it.
  const fault = cardFault({ ...offer, id: '0'.repeat(26), project: 'p', chat: RUNNING_CHAT, at: new Date(0).toISOString() });
  if (fault !== null) return fault;
  const card = offer as Extract<Offer, { words: string }>;
  const { replaces } = card;
  if (replaces !== null) {
    const told =
      'card' in replaces
        ? w.cards.some((c) => c.id === replaces.card && ['offered', 'sent', 'had'].includes(c.state))
        : w.waiting.includes(replaces.item);
    if (!told) return 'replaces';
  }
  if ([card.words, ...card.settles, card.reason].some((part) => screens(part, w.own))) return 'screened';
  return card;
}

export function offerOf(text: string, w: World): { text: string; card: Offer | null; why: string | null } {
  const { out, blocks } = read(text, true);
  const left = out.join('').trimEnd();
  const [block, another] = blocks;
  if (block === undefined) return { text: left, card: null, why: null };
  const found: Offer | Why =
    another !== undefined ? 'two-blocks'
    : !block.closed ? 'not-closed'
    : out.slice(block.at).join('').trim() !== '' ? 'not-at-end'
    : cardOf(block.body.join('\n'), w);
  return typeof found === 'string' ? { text: left, card: null, why: found } : { text: left, card: found, why: null };
}
