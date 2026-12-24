// The Mac's own record for the chat: which messages it has acted on, which replies it sent and which
// cards it offered. The site is not trusted to say any of it. Ids, hashes and fixed words only.
import { createHash } from 'node:crypto';
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { ANSWER_ID_RE } from '../../format/contract.js';
import { readUpTo, syncDir } from '../spool.ts';
import { Fixed } from './fixed.ts';
import type { Offer } from './offer.ts';

/** A file above this counts as one that cannot be read. At 200 replies a day it is years until a record is as long. */
export const RECORD_MAX = 64 * 1024 * 1024;

export type Entry =
  | { t: 'done'; id: string; again: string | null; how: 'answered' | 'stopped' }
  | { t: 'reply'; id: string; hash: string; day: string }
  | { t: 'offer'; card: string; hash: string }
  /** A reply that a copy was told to write and that was not stored: stopped, out of time, or its copy died. */
  | { t: 'cut'; day: string }
  | { t: 'cold'; day: string }
  | { t: 'warm'; day: string };

interface Reply { id: string; chat: string; answers: string[]; text: string }

export interface OwnRecord {
  isNew(message: string, again: string | null): boolean;
  knowsReply(r: Reply): boolean;
  offered(card: string, hash: string): boolean;
  /** The day's replies, stored or not. */
  repliesOn(day: string): number;
  /** The day's cold starts: its `cold` lines less its `warm` ones. */
  coldOn(day: string): number;
  begun: number;
  add(...e: Entry[]): void;
  close(): void;
}

// The system's lock on opening, which Node has no name for. It ends with the program.
const O_EXLOCK = 0x20;
const FLAGS = constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK | O_EXLOCK;

type Check = (v: unknown) => boolean;
const isId: Check = (v) => typeof v === 'string' && ANSWER_ID_RE.test(v);
const isHash: Check = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const isDay: Check = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isTime: Check = (v) => Number.isSafeInteger(v) && (v as number) > 0;

// `begun` is the first line of a file and no entry.
type Line = Entry | { t: 'begun'; at: number };
const SHAPES: Record<Line['t'], Record<string, Check>> = {
  done: { id: isId, again: (v) => v === null || isId(v), how: (v) => v === 'answered' || v === 'stopped' },
  reply: { id: isId, hash: isHash, day: isDay },
  offer: { card: isId, hash: isHash },
  cut: { day: isDay },
  cold: { day: isDay },
  warm: { day: isDay },
  begun: { at: isTime },
};

function isLine(v: unknown): v is Line {
  if (typeof v !== 'object' || v === null) return false;
  const { t, ...rest } = v as Record<string, unknown>;
  if (t !== 'done' && t !== 'reply' && t !== 'offer' && t !== 'cut' && t !== 'cold' && t !== 'warm' && t !== 'begun') return false;
  const shape = Object.entries(SHAPES[t]);
  return Object.keys(rest).length === shape.length && shape.every(([key, ok]) => ok(rest[key]));
}
const isEntry = (v: unknown): v is Entry => isLine(v) && v.t !== 'begun';

const text = (line: Line): string => `${JSON.stringify(line)}\n`;

export function replyHash(r: Reply): string {
  return createHash('sha256').update(JSON.stringify(['live-reply', r.id, r.chat, r.answers, r.text])).digest('hex');
}

/** What a card was offered with, its fields in one fixed order, so that the order they came in does not count. */
export function offerHash({ id, chat, card }: { id: string; chat: string; card: Offer }): string {
  const held = 'item' in card
    ? ['item', card.item]
    : ['words', card.words, card.settles, card.reason, card.replaces === null ? null : 'card' in card.replaces ? ['card', card.replaces.card] : ['item', card.replaces.item]];
  return createHash('sha256').update(JSON.stringify(['live-offer', id, chat, ...held])).digest('hex');
}

// The size of the held file, if the path still names it and nothing else does.
function sizeHeld(fd: number, file: string): number {
  const named = lstatSync(file);
  const held = fstatSync(fd);
  if (named.dev !== held.dev || named.ino !== held.ino || !held.isFile() || held.nlink !== 1) throw new Error('not the held file');
  return held.size;
}

export function openRecord(file: string, now: number): OwnRecord {
  const ended = new Set<string>();
  const answered = new Set<string>();
  const endedUnder = new Set<string>();
  const replies = new Set<string>();
  const days = new Map<string, number>();
  const offers = new Set<string>();
  const colds = new Map<string, number>();

  const take = (e: Entry): void => {
    if (e.t === 'done') {
      ended.add(e.id);
      if (e.how === 'answered') answered.add(e.id);
      if (e.again !== null) endedUnder.add(`${e.id} ${e.again}`);
    } else if (e.t === 'reply' || e.t === 'cut') {
      if (e.t === 'reply') replies.add(`${e.id} ${e.hash}`);
      days.set(e.day, (days.get(e.day) ?? 0) + 1);
    } else if (e.t === 'offer') {
      offers.add(`${e.card} ${e.hash}`);
    } else {
      colds.set(e.day, (colds.get(e.day) ?? 0) + (e.t === 'cold' ? 1 : -1));
    }
  };

  let opened: number;
  try {
    opened = openSync(file, FLAGS, 0o600);
  } catch {
    throw new Fixed('record cannot be held');
  }
  let fd: number | null = opened;
  // Before anything is changed: a file with another name is left as it is.
  try {
    sizeHeld(opened, file);
  } catch {
    closeSync(opened);
    throw new Fixed('record cannot be held');
  }

  let size: number;
  let begun: number | undefined;
  try {
    fchmodSync(opened, 0o600);
    // Every time: a program may have died between making the file and this.
    syncDir(dirname(file));
    const bytes = readUpTo(opened, RECORD_MAX);
    if (bytes === null) throw new Error('too long');
    size = bytes.lastIndexOf('\n') + 1;
    for (const written of bytes.toString('utf8', 0, size).split('\n').slice(0, -1)) {
      const line: unknown = JSON.parse(written);
      if (!isLine(line)) throw new Error('not a line');
      // The first line says when the record was begun, and no other does.
      if ((line.t === 'begun') !== (begun === undefined)) throw new Error('begun out of place');
      if (line.t === 'begun') begun = line.at;
      else take(line);
    }
    // A line without its break was never finished. Cut only once all before it was read.
    if (size < bytes.length) ftruncateSync(opened, size);
    // Every time: a program may have died between a write and its sync, and what was read is believed.
    fsyncSync(opened);
  } catch {
    closeSync(opened);
    throw new Fixed('record cannot be read');
  }

  // Set when the file may no longer be what this program left: nothing more is written.
  let spoiled = false;

  // All the lines in one write, on the disk when it returns.
  const write = (lines: Line[]): void => {
    if (fd === null || spoiled) throw new Fixed('record takes no more');
    try {
      if (sizeHeld(fd, file) !== size) throw new Error('another size');
    } catch {
      spoiled = true;
      throw new Fixed('record was changed by another hand');
    }
    const bytes = Buffer.from(lines.map(text).join(''));
    try {
      if (writeSync(fd, bytes) !== bytes.length) throw new Error('short');
      fsyncSync(fd);
    } catch {
      try {
        ftruncateSync(fd, size);
        fsyncSync(fd);
      } catch {
        spoiled = true;
      }
      throw new Fixed('record cannot be written');
    }
    size += bytes.length;
  };

  // A new file, or one that held no finished line.
  if (begun === undefined) {
    try {
      if (!isTime(now)) throw new Error('not a time');
      write([{ t: 'begun', at: now }]);
    } catch {
      closeSync(opened);
      throw new Fixed('record cannot be written');
    }
    begun = now;
  }

  return {
    begun,
    isNew: (message, again) => !answered.has(message) && (again === null ? !ended.has(message) : !endedUnder.has(`${message} ${again}`)),
    knowsReply: (r) => replies.has(`${r.id} ${replyHash(r)}`),
    offered: (card, hash) => offers.has(`${card} ${hash}`),
    repliesOn: (day) => days.get(day) ?? 0,
    coldOn: (day) => colds.get(day) ?? 0,
    add(...entries) {
      if (entries.length === 0 || !entries.every(isEntry)) throw new Error('not an entry');
      write(entries);
      entries.forEach(take);
    },
    close() {
      if (fd === null) return;
      closeSync(fd);
      fd = null;
    },
  };
}
