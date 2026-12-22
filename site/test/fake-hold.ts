// Test helper only: made-up ids, signed answers, a fetch and a visit key for the held answers.
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Item } from '../../format/display.ts';
import { cardKind, offers } from '../public/app/model.js';
import { answeringState } from './fake-answering.ts';

export const ID = (n: number) => 'A'.repeat(20) + String(n).padStart(6, '0');
export const SIG = 'A'.repeat(86);
export const REV = 'a'.repeat(64);
export const BUILT = 'b'.repeat(40);
export const DAY = '2026-12-03';

export type Mode = { mode: 'on' | 'off'; tap: string; confirm: string; until: string };
export const MODES: Mode[] = [
  { mode: 'on', tap: 'tap', confirm: 'confirmed', until: '2026-12-02T23:30:00Z' },
  { mode: 'off', tap: 'tap-off', confirm: 'confirmed-off', until: '-' },
];

export const itemById = (id: string): Item => exampleDisplayV2.items.find((i) => i.id === id) as Item;

/** Exactly the shape of 8a's prepared answer, with every offer's hash made up. */
export function fullPreparedFor(item: Item, m: Mode, n: number) {
  const kind = cardKind(item as any, answeringState() as any) === 'tap' ? m.tap : m.confirm;
  const made: Record<string, Readonly<{ hash: string; choice: string; text: string }>> = {};
  for (const o of offers(item as any)) made[o.key] = Object.freeze({ hash: 'h' + n + '-' + o.key, choice: o.choice, text: o.text });
  return Object.freeze({
    id: ID(n),
    project: 'example-project',
    item: item.id,
    kind,
    day: DAY,
    rev: REV,
    builtFrom: BUILT,
    offers: Object.freeze(made),
  });
}

export function signedFor(item: Item, key: string, m: Mode, n: number) {
  return { item: item.id, key, session: ID(900), signature: SIG, answer: fullPreparedFor(item, m, n) as any };
}

export const HOLD = 'hold' as const;
type Reply = { status: number; body?: unknown; type?: string };
export type FetchEntry = Reply | 'reject' | typeof HOLD;
export type FetchCall = { url: string; init: any; body: any };

export function fakeFetch(o: { trace?: string[] } = {}) {
  const calls: FetchCall[] = [];
  const answers: FetchEntry[] = [];
  const held: FetchEntry[] = [];
  const withdraw: FetchEntry[] = [];
  /** Calls left pending, by their index in `calls`. */
  const pending = new Map<number, () => void>();
  const respond = (r: Reply) => ({
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    type: r.type ?? 'basic',
    json: async () => r.body,
  });
  const fetcher = (url: string, init?: any): Promise<any> => {
    o.trace?.push('fetch:' + url);
    let body: any = null;
    try {
      body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    } catch {
      body = null;
    }
    const index = calls.length;
    calls.push({ url, init, body });
    const queue = url === '/api/answers/held' ? held : url === '/api/answers/withdraw' ? withdraw : answers;
    const entry = queue[calls.filter((c) => c.url === url).length - 1];
    const fallback: Reply =
      url === '/api/answers/held'
        ? { status: 200, body: { held: [] } }
        : url === '/api/answers/withdraw'
          ? { status: 200, body: { state: 'withdrawn' } }
          : { status: 201, body: { id: body?.answer?.id } };
    return new Promise((resolve, reject) => {
      const settle = (e: FetchEntry | undefined) => {
        if (e === 'reject') reject(new Error('down'));
        else resolve(respond((e as Reply | undefined) ?? fallback));
      };
      if (entry === HOLD) pending.set(index, () => settle(undefined));
      else settle(entry);
    });
  };
  return {
    fetcher,
    calls,
    answers,
    held,
    withdraw,
    /** Settles the call at index i, left pending by `'hold'`, with its default reply. */
    release(i: number) {
      pending.get(i)?.();
      pending.delete(i);
    },
  };
}

export function fakeVisitKey(m: Mode) {
  let dropped = false;
  const drops: string[] = [];
  return {
    current: () => (dropped ? null : { session: ID(900), mode: m.mode, until: m.until }),
    drop: (reason: string) => {
      dropped = true;
      drops.push(reason);
    },
    drops,
  };
}
