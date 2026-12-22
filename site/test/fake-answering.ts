// Test helper only: made-up answering calls for the card's engine, with a log of each call.
import { madeUpKey } from '../../format/test-p256.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Item } from '../../format/display.ts';
import { offers } from '../public/app/model.js';
import { fakeCredentials } from './fake-authenticator.ts';

export const ANSWERING_ON = {
  mode: 'on',
  switchFrom: null,
  offOffered: false,
  trustedKey: { fingerprint: 'abcdefghijklmnopqrst', from: '2026-12-01' },
};

export function answeringState(over: Record<string, unknown> = {}): any {
  return {
    me: { label: 'Me', owner: true },
    chat: false,
    display: exampleDisplayV2,
    receivedAt: '2026-12-02T11:30:00Z',
    holds: [] as string[],
    previousVisit: null,
    chats: {},
    liveAnswers: [],
    answering: ANSWERING_ON,
    registration: false,
    rpId: 'dash.example.test',
    ...over,
  };
}

export function preparedFor(item: Item, tag = 'h') {
  return { offers: Object.fromEntries(offers(item).map((o) => [o.key, { hash: `${tag}-${o.key}` }])) };
}

/** A queue entry that leaves the call pending until the test settles it. */
export const HOLD = Symbol('hold');
const REJECT = Symbol('reject');
const THROW = Symbol('throw');
/** A queue entry that makes the call reject. */
export const rejects = (message = 'down') => ({ [REJECT]: message });
/** A queue entry that makes the call throw at once (start only). */
export const throwsAtOnce = (message = 'broke') => ({ [THROW]: message });

type Entry = unknown;
export type Current = { session: string; mode: 'on' | 'off'; until: string };
export type FakeOpts = {
  current?: Current | null;
  prepareAnswers?: Entry[];
  prepares?: Entry[];
  starts?: Entry[];
  signs?: Entry[];
  gives?: Entry[];
  lineFor?: (item: string) => unknown;
  lineForRefusal?: (item: string, error: string) => unknown;
};

const isTagged = (e: unknown, sym: symbol): e is Record<symbol, string> => typeof e === 'object' && e !== null && sym in e;

export async function fakeDeps(o: FakeOpts = {}) {
  const key = await madeUpKey();
  const credentials = fakeCredentials({ hostname: 'dash.example.test', origin: 'https://dash.example.test', key });
  const log: string[] = [];
  const askArgs: unknown[][] = [];
  let current: Current | null | (() => Current | null) = o.current ?? null;
  const spent = new Set<object>();
  const counts: Record<string, number> = { prepareAnswer: 0, prepare: 0, start: 0, sign: 0, give: 0 };
  const pending: Record<string, ((v: unknown) => void)[]> = { prepareAnswer: [], prepare: [] };
  const itemOf = (display: any, id: string): Item => display.items.find((i: Item) => i.id === id);

  const next = (name: string, queue: Entry[] | undefined, fallback: (n: number) => unknown, hold?: (n: number, resolve: (v: unknown) => void) => void): Promise<unknown> => {
    const n = counts[name]!++;
    const entry = queue?.[n];
    if (entry === HOLD) return new Promise((resolve) => hold!(n, resolve));
    if (isTagged(entry, REJECT)) return Promise.reject(new Error(entry[REJECT]));
    return Promise.resolve(entry === undefined ? fallback(n) : entry);
  };

  const prepareAnswer = (item: string, display: any, post: unknown, sha256: unknown) => {
    log.push('prepareAnswer');
    askArgs.push([item, display, post, sha256]);
    const tagOf = (n: number) => (n === 0 ? 'h' : 'h' + (n + 1));
    return next('prepareAnswer', o.prepareAnswers, (n) => preparedFor(itemOf(display, item), tagOf(n)), (n, resolve) => {
      pending.prepareAnswer!.push((v) => resolve(v === undefined ? preparedFor(itemOf(display, item), tagOf(n)) : v));
    });
  };
  const prepare = (_post: unknown) => {
    log.push('prepare');
    const tagOf = (n: number) => ({ tag: 'p' + (n + 1) });
    return next('prepare', o.prepares, tagOf, (n, resolve) => {
      pending.prepare!.push((v) => resolve(v === undefined ? tagOf(n) : v));
    });
  };
  const start = (prepared: any, cred: any) => {
    log.push('start:' + prepared?.tag);
    const got = cred.get({ publicKey: { challenge: new Uint8Array(32) } });
    const n = counts.start!++;
    const entry = o.starts?.[n];
    if (isTagged(entry, THROW)) throw new Error(entry[THROW]);
    return (async () => {
      try {
        await got;
      } catch {
        return { error: 'dismissed' };
      }
      if (isTagged(entry, REJECT)) throw new Error(entry[REJECT]);
      if (spent.has(prepared)) return { error: 'used' };
      spent.add(prepared);
      if (entry !== undefined && typeof entry === 'object' && entry !== null && 'error' in entry) return entry;
      current = { session: 's-' + prepared.tag, mode: 'on', until: '2026-12-02T23:30:00Z' };
      return {};
    })();
  };
  const sign = (hash: string) => {
    log.push('sign:' + hash);
    return next('sign', o.signs, () => 'sig-' + hash);
  };
  const give = (signed: any) => {
    log.push('give:' + signed.key);
    return next('give', o.gives, () => ({ ok: true }));
  };
  const visitKey = {
    prepare,
    start,
    sign,
    drop(reason: string) {
      log.push('drop:' + reason);
      current = null;
    },
    current: () => (typeof current === 'function' ? current() : current),
  };
  const deps: any = {
    prepareAnswer,
    visitKey,
    preparedMaxMs: 600_000,
    post: () => undefined,
    sha256: () => undefined,
    credentials,
    give,
  };
  if (o.lineFor !== undefined) deps.lineFor = o.lineFor;
  if (o.lineForRefusal !== undefined) deps.lineForRefusal = o.lineForRefusal;

  return {
    deps,
    log,
    askArgs,
    calls: credentials.calls,
    /** Resolves the oldest pending call of that name with the next default tag, or with `value` when given. */
    settle(name: 'prepare' | 'prepareAnswer', value?: unknown) {
      const fn = pending[name]!.shift();
      if (!fn) throw new Error('nothing pending: ' + name);
      fn(value);
    },
    setCurrent(c: Current | null | (() => Current | null)) {
      current = c;
    },
    setLineFor(fn: ((item: string) => unknown) | undefined) {
      if (fn === undefined) delete deps.lineFor;
      else deps.lineFor = fn;
    },
  };
}

export function setVisibility(v: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}
