// What the chats of a project used, by the project's day. Numbers only.
import { lstatSync, rmSync } from 'node:fs';

import { DAY_RE } from '../../format/display.ts';
import { dayIn } from '../ledger/collect.ts';
import { writeAtomic } from '../spool.ts';
import { readSetting } from './setting.ts';
import type { After } from './token.ts';

/** The file is written this long after the first count that is not yet in it, and at the close. */
export const WRITE_MS = 10_000;
export const DAYS_KEPT = 60;
/** Far above what `DAYS_KEPT` days take. */
const FILE_MAX = 64 * 1024;

/** Of one message of the model. */
export interface Tokens { written: number; read: number; fresh: number; out: number }
type Day = Tokens & { messages: number };

export interface UsedParts {
  file: string;
  timeZone: string;
  now(): number;
  after: After;
  log(line: string): void;
}

export interface Used {
  add(tokens: Tokens): void;
  /** Writes what is not yet written and leaves no timer. Nothing is counted after it. */
  close(): void;
}

const KEYS = ['messages', 'written', 'read', 'fresh', 'out'] as const;
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasOnly = (v: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(v).length === keys.length && keys.every((key) => Object.hasOwn(v, key));

/** The days of a file's text; null where it is not of the one form. */
function daysOf(text: string): Map<string, Day> | null {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(file) || !hasOnly(file, ['format', 'days']) || file['format'] !== 1 || !isObject(file['days'])) return null;
  const days = new Map<string, Day>();
  for (const [name, day] of Object.entries(file['days'])) {
    if (!DAY_RE.test(name) || !isObject(day) || !hasOnly(day, KEYS) || !KEYS.every((key) => isCount(day[key]))) return null;
    days.set(name, day as unknown as Day);
  }
  return days;
}

export function usedRecord(p: UsedParts): Used {
  /** Read at the first count. */
  let days: Map<string, Day> | null = null;
  let dirty = false;
  let closed = false;
  let said = false;
  let takeBack: (() => void) | null = null;

  function held(): Map<string, Day> {
    const read = readSetting(p.file, FILE_MAX);
    if (read.t === 'missing') return new Map();
    const found = read.t === 'text' ? daysOf(read.text) : null;
    if (found === null) p.log('the count of what was used could not be read: it is begun anew');
    return found ?? new Map();
  }

  function write(): void {
    takeBack?.();
    takeBack = null;
    if (!dirty) return;
    try {
      // The link itself goes, never what it leads to.
      if (lstatSync(p.file, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(p.file);
      writeAtomic(p.file, `${JSON.stringify({ format: 1, days: Object.fromEntries(days!) })}\n`);
      dirty = false;
    } catch {
      if (!said) p.log('the count of what was used cannot be written');
      said = true;
    }
  }

  return {
    add(tokens) {
      if (closed) return;
      days ??= held();
      const name = dayIn(new Date(p.now()), p.timeZone);
      const day = { ...(days.get(name) ?? { messages: 0, written: 0, read: 0, fresh: 0, out: 0 }) };
      for (const key of KEYS) {
        const more = key === 'messages' ? 1 : tokens[key];
        if (isCount(more)) day[key] = Math.min(day[key] + more, Number.MAX_SAFE_INTEGER);
      }
      days.set(name, day);
      for (const oldest of [...days.keys()].sort().slice(0, Math.max(days.size - DAYS_KEPT, 0))) days.delete(oldest);
      dirty = true;
      takeBack ??= p.after(WRITE_MS, write);
    },
    close() {
      if (closed) return;
      closed = true;
      write();
    },
  };
}
