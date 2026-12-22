import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { AnswerRow } from '../src/answers-store.ts';
import type { KeySource } from '../src/access.ts';
import { counted } from '../src/counted-d1.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { bump, macSeen } from '../src/pulse.ts';
import { makeHandler } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import type { D1Like } from '../src/store.ts';
import { HOST, P, idOf, makeChains, put } from './answer-chains.ts';
import { answersD1 } from './answers-d1.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';

const PULSE_SQL = readFileSync(join(import.meta.dirname, '..', 'schema-pulse.sql'), 'utf8');
const BUMP_MAC = 'INSERT INTO pulse (project, mac_seq, page_seq) VALUES (?, 1, 0) ON CONFLICT(project) DO UPDATE SET mac_seq = mac_seq + 1';
const ORIGIN = `https://${HOST}`;
const START = '2026-12-03T10:05:00.000Z';
const iss = `https://${TEAM}`;
const EXP_S = 60_000_000_000;
const COURIER = { 'Wideawake-Courier': '2' };
const TODAY = '{"messages":0,"answers":0,"pendingKey":0}';
const HOLD_CAP_MS = 45_000;
const CHECK_MS = 2000;

const baseEnv: Record<string, unknown> = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  READERS: 'owner=owner@example.test;sam=sam@example.test',
  MAC_ROUTES: 'on',
  ACCESS_AUD_MAC: AUD_MAC,
  MAC_KEY_ID: KEY_ID,
  CHAT: 'on',
  PROJECT: P,
  SITE_HOST: HOST,
};

let teamOnce: ReturnType<typeof makeTeam> | null = null;
const team = () => (teamOnce ??= makeTeam());

interface Faults {
  /** Statements matching this fail when run. */
  fail: RegExp | null;
  /** Once, the first statement matching `re` first runs `fn`. */
  before: { re: RegExp; fn: () => void } | null;
}

/** The Worker over an in-memory store with the pulse table, a counted database and a sleep that moves the fake clock. */
async function world(o: { pulse?: boolean } = {}) {
  const tm = await team();
  const chains = await makeChains();
  const t = answersD1();
  if (o.pulse !== false) t.raw.exec(PULSE_SQL);
  const faults: Faults = { fail: null, before: null };
  const faulty: D1Like = {
    prepare(sql: string) {
      const inner = t.db.prepare(sql);
      return {
        bind(...v: unknown[]) {
          const b = faults.before;
          if (b !== null && b.re.test(sql)) {
            faults.before = null;
            b.fn();
          }
          const bound = inner.bind(...v);
          if (faults.fail !== null && faults.fail.test(sql)) {
            const boom = async (): Promise<never> => {
              throw new Error('d1 failed');
            };
            return { run: boom, all: boom, first: boom } as never;
          }
          return bound;
        },
      } as never;
    },
    batch: (s: unknown[]) => t.db.batch(s as never),
  } as D1Like;
  const c = counted(faulty);
  const db = c.db;
  const token = await tm.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: EXP_S });
  const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const base = d1Store(db);
  const at = new Date().toISOString();
  const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplayV2), at);
  if (!prepared.ok) throw new Error(prepared.error);
  await base.replaceDisplay(prepared, at);

  const sleeps: number[] = [];
  const hooks: { onSleep: ((n: number) => Promise<void> | void) | null } = { onSleep: null };
  let n = 1000;
  const handler = makeHandler({
    store: base,
    keys,
    now: () => Date.now(),
    newId: () => idOf(++n),
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    db,
    answering: { db, cache: newReverifyCache(), sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw, newId: () => idOf(++n) },
    sleep: async (ms: number) => {
      sleeps.push(ms);
      if (hooks.onSleep !== null) await hooks.onSleep(sleeps.length);
      vi.advanceTimersByTime(ms);
    },
    queries: c.used,
  } as never);
  const env: Record<string, unknown> = { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: chains.answerKeyText() };

  const { row: session, sessionKey } = await chains.onSession(idOf(1));
  put(t.raw, 'sessions', session);

  const waiting = (headers: Record<string, string> = {}): Promise<Response> => {
    const h = new Headers({ 'Cf-Access-Jwt-Assertion': token, ...headers });
    return handler(new Request(`${ORIGIN}/mac/waiting`, { method: 'GET', headers: h }), env);
  };
  /** An answer kept at `at`, under the world's session. */
  const keep = async (id: string, atText: string): Promise<AnswerRow> => {
    const a = await chains.answer(id, session, sessionKey, {}, { at: atText });
    put(t.raw, 'answers', a);
    return a;
  };
  const seqNow = (): number => {
    const r = t.raw.prepare('SELECT mac_seq FROM pulse WHERE project = ?').get(P) as { mac_seq: number } | undefined;
    return r === undefined ? 0 : r.mac_seq;
  };
  /** The project's current wait, as undo-setting makes it: a used `switches` row with a wait `to_mode`. */
  const setWait = (id: string, toMode: 'wait-0' | 'wait-10' | 'wait-30' | 'wait-60', usedAt: string): void => {
    t.raw
      .prepare('INSERT INTO switches (id, project, to_mode, device_key, from_at, used_at) VALUES (?, ?, ?, NULL, ?, ?)')
      .run(id, P, toMode, usedAt, usedAt);
  };
  const answers = d1AnswerStore(db, reverifier(db, chains.trust, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw }));
  return { waiting, keep, setWait, answers, seqNow, faults, hooks, sleeps, used: c.used, db, raw: t.raw, chains, session };
}
type World = Awaited<ReturnType<typeof world>>;

const json = async (r: Response): Promise<Record<string, unknown>> => (await r.json()) as Record<string, unknown>;
/** Fake milliseconds the call took. */
async function timed(fn: () => Promise<Response>): Promise<{ res: Response; ms: number }> {
  const t0 = Date.now();
  const res = await fn();
  return { res, ms: Date.now() - t0 };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(START));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('without Wideawake-Hold the answer is today\'s', () => {
  it('Wideawake-Courier 2 gives the three counts, byte for byte, and never sleeps or reads seq', async () => {
    const w = await world();
    const res = await w.waiting(COURIER);
    expect([res.status, await res.text()]).toEqual([200, TODAY]);
    expect(w.sleeps).toEqual([]);
  });

  it('no header gives the bare messages count', async () => {
    const w = await world();
    const res = await w.waiting();
    expect([res.status, await res.text()]).toEqual([200, '{"messages":0}']);
    expect(w.sleeps).toEqual([]);
  });

  it('a Since without a Hold is ignored: today\'s body, no seq', async () => {
    const w = await world();
    const res = await w.waiting({ ...COURIER, 'Wideawake-Since': '0' });
    expect(await res.text()).toBe(TODAY);
    expect(w.sleeps).toEqual([]);
  });
});

describe('Wideawake-Wake marks the Mac seen', () => {
  it('a request carrying Wideawake-Wake records the moment and the state, with or without a hold', async () => {
    const w = await world();
    expect(await macSeen(w.db, P)).toBeNull();
    await w.waiting({ ...COURIER, 'Wideawake-Wake': 'on' });
    expect(await macSeen(w.db, P)).toEqual({ seenAt: START, wake: 'on' });
    vi.setSystemTime(Date.parse(START) + 5000);
    await w.waiting({ ...COURIER, 'Wideawake-Hold': '10', 'Wideawake-Since': '99', 'Wideawake-Wake': 'missing' });
    expect(await macSeen(w.db, P)).toEqual({ seenAt: '2026-12-03T10:05:05.000Z', wake: 'missing' });
  });

  it('a state it does not know is recorded as unknown, and a request without Wideawake-Wake records nothing', async () => {
    const w = await world();
    await w.waiting({ ...COURIER, 'Wideawake-Wake': 'sideways' });
    expect((await macSeen(w.db, P))?.wake).toBe('unknown');
    const v = await world();
    await v.waiting(COURIER);
    expect(await macSeen(v.db, P)).toBeNull();
  });
});

describe('the hold', () => {
  it('Wideawake-Since missing, or different: at once, with seq', async () => {
    const w = await world();
    await bump(w.db, P, 'mac');
    await bump(w.db, P, 'mac');
    const none = await w.waiting({ ...COURIER, 'Wideawake-Hold': '30' });
    expect(await json(none)).toEqual({ messages: 0, answers: 0, pendingKey: 0, seq: 2 });
    const other = await w.waiting({ ...COURIER, 'Wideawake-Hold': '30', 'Wideawake-Since': '1' });
    expect(await json(other)).toEqual({ messages: 0, answers: 0, pendingKey: 0, seq: 2 });
    expect(w.sleeps).toEqual([]);
  });

  it('the same Since holds, and a mac bump from a parallel writer ends it within one check', async () => {
    const w = await world();
    w.hooks.onSleep = async (k) => {
      if (k === 1) await bump(w.db, P, 'mac');
    };
    const { res, ms } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '30', 'Wideawake-Since': '0' }));
    expect(await json(res)).toEqual({ messages: 0, answers: 0, pendingKey: 0, seq: 1 });
    expect(w.sleeps).toEqual([CHECK_MS]);
    expect(ms).toBeLessThanOrEqual(CHECK_MS);
  });

  it('a page bump does not end a mac hold', async () => {
    const w = await world();
    w.hooks.onSleep = async (k) => {
      if (k === 1) await bump(w.db, P, 'page');
    };
    const { res, ms } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '10', 'Wideawake-Since': '0' }));
    expect((await json(res)).seq).toBe(0);
    expect(ms).toBeGreaterThanOrEqual(8000);
  });

  it('Wideawake-Hold 999 is held 45 s, no more', async () => {
    const w = await world();
    const { res, ms } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '999', 'Wideawake-Since': '0' }));
    expect(await json(res)).toEqual({ messages: 0, answers: 0, pendingKey: 0, seq: 0 });
    expect(ms).toBeGreaterThanOrEqual(HOLD_CAP_MS - 2 * CHECK_MS);
    expect(ms).toBeLessThanOrEqual(HOLD_CAP_MS);
  });

  it('Wideawake-Hold 1000 is clamped to 45 s too, and held as long as 999', async () => {
    const w = await world();
    const { res, ms } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '1000', 'Wideawake-Since': '0' }));
    expect(await json(res)).toEqual({ messages: 0, answers: 0, pendingKey: 0, seq: 0 });
    // 23 checks, one per 2 s from the start, end the hold at 44 s.
    expect(ms).toBe(44_000);
    const v = await world();
    const same = await timed(() => v.waiting({ ...COURIER, 'Wideawake-Hold': '999', 'Wideawake-Since': '0' }));
    expect(same.ms).toBe(ms);
  });

  it('a negative, non-digit or joined Wideawake-Hold is not a hold', async () => {
    for (const bad of ['-5', '1e3', '10 20', '10,20', '', '0']) {
      const w = await world();
      const { res, ms } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': bad, 'Wideawake-Since': '0' }));
      expect([bad, await res.text(), ms]).toEqual([bad, TODAY, 0]);
    }
  });

  it('Wideawake-Hold 10 is held about 10 s', async () => {
    const w = await world();
    const { ms } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '10', 'Wideawake-Since': '0' }));
    expect(ms).toBeGreaterThanOrEqual(10_000 - 2 * CHECK_MS);
    expect(ms).toBeLessThanOrEqual(10_000);
  });

  it('seq is read before the counts: a bump between the two reads leaves the old seq, and the next request answers at once', async () => {
    const w = await world();
    w.faults.before = { re: /FROM answers a/, fn: () => w.raw.prepare(BUMP_MAC).run(P) };
    const first = await w.waiting({ ...COURIER, 'Wideawake-Hold': '30' });
    expect((await json(first)).seq).toBe(0);
    expect(w.seqNow()).toBe(1);
    const second = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '30', 'Wideawake-Since': '0' }));
    expect((await json(second.res)).seq).toBe(1);
    expect(second.ms).toBe(0);
    expect(w.sleeps).toEqual([]);
  });
});

describe('the query budget', () => {
  it('never passes 40 over a full 45 s hold', async () => {
    const w = await world();
    let most = 0;
    w.hooks.onSleep = () => {
      most = Math.max(most, w.used());
    };
    const { res, ms } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '45', 'Wideawake-Since': '0' }));
    expect(res.status).toBe(200);
    expect(ms).toBeGreaterThanOrEqual(HOLD_CAP_MS - 2 * CHECK_MS);
    expect(w.sleeps.length).toBeGreaterThanOrEqual(20);
    expect(most).toBeLessThanOrEqual(40);
    expect(w.used()).toBeGreaterThan(20);
    expect(w.used()).toBeLessThanOrEqual(40);
  });

  it('with the counter pre-charged to 20 the hold stops on the budget, answers with seq, and stays at or under 40', async () => {
    const w = await world();
    while (w.used() < 20) await w.db.prepare('SELECT 1 AS x').bind().first();
    expect(w.used()).toBe(20);
    const { res, ms } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '45', 'Wideawake-Since': '0' }));
    expect(await json(res)).toEqual({ messages: 0, answers: 0, pendingKey: 0, seq: 0 });
    expect(ms).toBeLessThan(HOLD_CAP_MS - 10 * CHECK_MS);
    expect(w.used()).toBeLessThanOrEqual(40);
  });
});

describe('a D1 error answers at once, today\'s body, no seq', () => {
  it('the pulse table dropped', async () => {
    const w = await world({ pulse: false });
    const { res, ms } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '30', 'Wideawake-Since': '0', 'Wideawake-Wake': 'on' }));
    expect([res.status, await res.text(), ms]).toEqual([200, TODAY, 0]);
    expect(w.sleeps).toEqual([]);
  });

  it('every pulse statement failing', async () => {
    const w = await world();
    w.faults.fail = /\bpulse\b/;
    const { res, ms } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '30', 'Wideawake-Since': '0' }));
    expect([res.status, await res.text(), ms]).toEqual([200, TODAY, 0]);
    expect(w.sleeps).toEqual([]);
  });

  it('an error in the middle of a hold ends it with today\'s body and no seq', async () => {
    const w = await world();
    w.hooks.onSleep = (k) => {
      if (k === 2) w.raw.exec('DROP TABLE pulse');
    };
    const res = await w.waiting({ ...COURIER, 'Wideawake-Hold': '30', 'Wideawake-Since': '0' });
    expect([res.status, await res.text()]).toEqual([200, TODAY]);
    expect(w.sleeps.length).toBeLessThanOrEqual(3);
  });
});

describe('readiness by time', () => {
  /** An answer kept at T with the wait at 60 s: a hold that starts inside the wait ends when the wait does. */
  it('wait 60 s: the hold ends at the answer\'s ready moment plus a second, with the answer counted', async () => {
    const w = await world();
    const T = Date.parse(START);
    await w.keep(idOf(2), new Date(T).toISOString());
    vi.setSystemTime(T + 20_000);
    const first = await w.waiting(COURIER);
    expect((await json(first)).answers).toBe(0);
    const { res } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '45', 'Wideawake-Since': '0' }));
    const body = await json(res);
    expect(body.answers).toBe(1);
    expect(body.seq).toBe(0);
    expect(Date.now() - T).toBeGreaterThanOrEqual(60_000);
    expect(Date.now() - T).toBeLessThanOrEqual(62_000);
  });

  // The ready moment is T + 60 s; the hold ends at it plus a second, in the same request, whatever the start.
  for (const startMs of [21_500, 23_000, 20_250]) {
    it(`wait 60 s: a hold started at T + ${startMs / 1000} s ends at T + 61 s with the answer counted`, async () => {
      const w = await world();
      const T = Date.parse(START);
      await w.keep(idOf(2), new Date(T).toISOString());
      vi.setSystemTime(T + startMs);
      const { res } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '45', 'Wideawake-Since': '0' }));
      const body = await json(res);
      expect(body.answers).toBe(1);
      expect(body.seq).toBe(0);
      expect(Date.now() - T).toBeGreaterThanOrEqual(60_500);
      expect(Date.now() - T).toBeLessThanOrEqual(61_500);
    });
  }

  it('wait 10 s: a hold started at T + 2 s ends at T + 10 s, plus or minus a second, with the answer counted', async () => {
    const w = await world();
    const T = Date.parse(START);
    w.setWait(idOf(40), 'wait-30', new Date(T - 120_000).toISOString());
    w.setWait(idOf(41), 'wait-10', new Date(T - 60_000).toISOString());
    await w.keep(idOf(2), new Date(T).toISOString());
    expect(await w.answers.readyState(P)).toEqual({ n: 0, nextAt: new Date(T + 10_000).toISOString() });
    vi.setSystemTime(T + 2000);
    expect(await w.answers.readyState(P)).toEqual({ n: 0, nextAt: new Date(T + 10_000).toISOString() });
    const { res } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '45', 'Wideawake-Since': '0' }));
    const body = await json(res);
    expect(body.answers).toBe(1);
    expect(Date.now() - T).toBeGreaterThanOrEqual(9000);
    expect(Date.now() - T).toBeLessThanOrEqual(11_000);
  });

  it('wait 0 s: an answer kept at T is ready at once, and a hold started at T answers at once with it counted', async () => {
    const w = await world();
    const T = Date.parse(START);
    w.setWait(idOf(40), 'wait-10', new Date(T - 120_000).toISOString());
    w.setWait(idOf(41), 'wait-0', new Date(T - 60_000).toISOString());
    await w.keep(idOf(2), new Date(T).toISOString());
    expect(await w.answers.readyState(P)).toEqual({ n: 1, nextAt: null });
    // A hold with no Wideawake-Since is a first ask and is answered at once; a hold on a seq that has not moved waits for a change, whatever the wait.
    const { res, ms } = await timed(() => w.waiting({ ...COURIER, 'Wideawake-Hold': '45' }));
    const body = await json(res);
    expect(body.answers).toBe(1);
    expect(ms).toBe(0);
    expect(w.sleeps).toEqual([]);
  });
});

describe('readyState and countReady', () => {
  async function store() {
    const ch = await makeChains();
    const t = answersD1();
    const s = d1AnswerStore(t.db, reverifier(t.db, ch.trust, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw }));
    const { row, sessionKey } = await ch.onSession(idOf(1));
    put(t.raw, 'sessions', row);
    const add = async (id: string, at: string): Promise<void> => put(t.raw, 'answers', await ch.answer(id, row, sessionKey, {}, { at }));
    return { s, add, raw: t.raw };
  }

  it('counts the ready answers and gives the moment the earliest unready one is ready', async () => {
    const w = await store();
    await w.add(idOf(2), '2026-12-03T10:00:00.000Z');
    await w.add(idOf(3), '2026-12-03T10:04:30.000Z');
    await w.add(idOf(4), '2026-12-03T10:04:50.000Z');
    expect(await w.s.readyState(P)).toEqual({ n: 1, nextAt: '2026-12-03T10:05:30.000Z' });
    expect(await w.s.countReady(P)).toBe(1);
  });

  it('no unready answer gives no moment, and another project gives nothing', async () => {
    const w = await store();
    await w.add(idOf(2), '2026-12-03T10:00:00.000Z');
    expect(await w.s.readyState(P)).toEqual({ n: 1, nextAt: null });
    expect(await w.s.readyState('other-project')).toEqual({ n: 0, nextAt: null });
  });

  it('countReady is readyState\'s n, as the number it always was', async () => {
    const w = await store();
    expect(await w.s.countReady(P)).toBe(0);
    await w.add(idOf(2), '2026-12-03T10:00:00.000Z');
    await w.add(idOf(3), '2026-12-03T10:01:00.000Z');
    expect(await w.s.countReady(P)).toBe((await w.s.readyState(P)).n);
    expect(await w.s.countReady(P)).toBe(2);
  });
});
