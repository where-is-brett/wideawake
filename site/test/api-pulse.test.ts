import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeySource } from '../src/access.ts';
import { counted } from '../src/counted-d1.ts';
import { bump } from '../src/pulse.ts';
import { makeHandler } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import type { D1Like } from '../src/store.ts';
import { newReverifyCache } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { HOST, P, idOf, makeChains, put } from './answer-chains.ts';
import { answersD1 } from './answers-d1.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { signedInit } from './lock-sign.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';

const PULSE_SQL = readFileSync(join(import.meta.dirname, '..', 'schema-pulse.sql'), 'utf8');
const ORIGIN = `https://${HOST}`;
const START = '2026-12-03T10:05:00.000Z';
const iss = `https://${TEAM}`;
const EXP_S = 60_000_000_000;
const COURIER = { 'Wideawake-Courier': '2' };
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
}

/** The Worker over an in-memory store with the pulse table, a counted database and a sleep that moves the fake clock. */
async function world(o: { pulse?: boolean; readerExp?: number } = {}) {
  const tm = await team();
  const t = answersD1();
  if (o.pulse !== false) t.raw.exec(PULSE_SQL);
  const faults: Faults = { fail: null };
  const faulty: D1Like = {
    prepare(sql: string) {
      const inner = t.db.prepare(sql);
      return {
        bind(...v: unknown[]) {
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
  const macToken = await tm.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: EXP_S });
  const readerToken = (who: 'owner' | 'sam'): Promise<string> => tm.sign({ iss, aud: [AUD_SITE], sub: `${who}-sub`, email: `${who}@example.test`, exp: o.readerExp ?? EXP_S });
  /** From the moment `mode` is set, key lookups fail: they throw, or answer nothing (a cache that ran out and a fetch that failed). */
  const keyFault: { mode: 'throw' | 'null' | null } = { mode: null };
  const keys: KeySource = {
    keys: async (_t, kid) => {
      if (keyFault.mode === 'throw') throw new Error('fetch failed');
      if (keyFault.mode === 'null') return null;
      return tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null;
    },
  };

  const sleeps: number[] = [];
  const hooks: { onSleep: ((n: number) => Promise<void> | void) | null } = { onSleep: null };
  let n = 1000;
  const handler = makeHandler({
    store: d1Store(db),
    keys,
    now: () => Date.now(),
    newId: () => idOf(++n),
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    db,
    unlockedForTests: true,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      if (hooks.onSleep !== null) await hooks.onSleep(sleeps.length);
      vi.advanceTimersByTime(ms);
    },
    queries: c.used,
  } as never);
  const env: Record<string, unknown> = { ...baseEnv };

  const pulse = async (query: string, who: 'owner' | 'sam' | 'none' | 'mac' = 'owner'): Promise<Response> => {
    const h = new Headers();
    if (who === 'mac') h.set('Cf-Access-Jwt-Assertion', macToken);
    else if (who !== 'none') h.set('Cf-Access-Jwt-Assertion', await readerToken(who));
    return handler(new Request(`${ORIGIN}/api/pulse${query}`, { method: 'GET', headers: h }), env);
  };
  const state = async (who: 'owner' | 'sam' | 'none' | 'mac' = 'owner'): Promise<Response> => {
    const h = new Headers();
    if (who === 'mac') h.set('Cf-Access-Jwt-Assertion', macToken);
    else if (who !== 'none') h.set('Cf-Access-Jwt-Assertion', await readerToken(who));
    return handler(new Request(`${ORIGIN}/api/state`, { method: 'GET', headers: h }), env);
  };
  const waiting = (headers: Record<string, string> = {}): Promise<Response> => {
    const h = new Headers({ 'Cf-Access-Jwt-Assertion': macToken, ...headers });
    return handler(new Request(`${ORIGIN}/mac/waiting`, { method: 'GET', headers: h }), env);
  };
  const seqNow = (which: 'mac_seq' | 'page_seq'): number => {
    const r = t.raw.prepare(`SELECT ${which} AS v FROM pulse WHERE project = ?`).get(P) as { v: number } | undefined;
    return r === undefined ? 0 : r.v;
  };
  return { pulse, state, waiting, seqNow, faults, keyFault, hooks, sleeps, used: c.used, db, raw: t.raw };
}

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

describe('who may ask', () => {
  it('a caller who is not a reader is refused exactly as /api/state refuses one', async () => {
    const w = await world();
    for (const who of ['none', 'mac'] as const) {
      const state = await w.state(who);
      const pulse = await w.pulse('?since=0&hold=30', who);
      expect(state.status).toBe(403);
      expect([who, pulse.status, await pulse.text(), pulse.headers.get('Content-Type')]).toEqual([who, state.status, await state.text(), state.headers.get('Content-Type')]);
    }
    expect(w.sleeps).toEqual([]);
    expect(w.used()).toBe(0);
  });

  it('a reader whose token expires during the hold is refused at the end of it', async () => {
    const w = await world({ readerExp: Date.parse(START) / 1000 + 5 });
    const { res, ms } = await timed(() => w.pulse('?since=0&hold=10'));
    expect(res.status).toBe(403);
    expect(ms).toBeGreaterThanOrEqual(8000);
  });

  for (const mode of ['throw', 'null'] as const) {
    it(`a valid reader whose key lookup ${mode === 'throw' ? 'throws' : 'returns nothing'} during the hold still gets the held answer`, async () => {
      const w = await world();
      w.hooks.onSleep = (k) => {
        if (k === 1) w.keyFault.mode = mode;
      };
      const { res, ms } = await timed(() => w.pulse('?since=0&hold=10'));
      expect([mode, res.status, await res.text()]).toEqual([mode, 200, '{"seq":0}']);
      expect(ms).toBeGreaterThanOrEqual(8000);
    });
  }

  it('a reader who is not the owner is admitted too', async () => {
    const w = await world();
    const res = await w.pulse('?since=7&hold=30', 'sam');
    expect([res.status, await res.text()]).toEqual([200, '{"seq":0}']);
  });
});

describe('the answer', () => {
  it('a missing since, or a different one, answers at once with the page seq and nothing else', async () => {
    const w = await world();
    await bump(w.db, P, 'page');
    await bump(w.db, P, 'page');
    const none = await timed(() => w.pulse('?hold=30'));
    expect([none.res.status, await none.res.text(), none.ms]).toEqual([200, '{"seq":2}', 0]);
    const other = await timed(() => w.pulse('?since=1&hold=30'));
    expect([other.res.status, await other.res.text(), other.ms]).toEqual([200, '{"seq":2}', 0]);
    expect(w.sleeps).toEqual([]);
  });

  it('the body is exactly {"seq":n}, whatever else the page has', async () => {
    const w = await world();
    await bump(w.db, P, 'both');
    const res = await w.pulse('?since=0&hold=1');
    expect(await res.text()).toBe('{"seq":1}');
  });

  it('it reads the page counter, not the Mac\'s', async () => {
    const w = await world();
    await bump(w.db, P, 'mac');
    await bump(w.db, P, 'mac');
    await bump(w.db, P, 'mac');
    const res = await w.pulse('?since=3&hold=10');
    expect(await res.text()).toBe('{"seq":0}');
  });
});

describe('the hold', () => {
  it('the same since holds, and a page bump from a parallel writer ends it within one check', async () => {
    const w = await world();
    w.hooks.onSleep = async (k) => {
      if (k === 1) await bump(w.db, P, 'page');
    };
    const { res, ms } = await timed(() => w.pulse('?since=0&hold=30'));
    expect([res.status, await res.text()]).toEqual([200, '{"seq":1}']);
    expect(w.sleeps).toEqual([CHECK_MS]);
    expect(ms).toBeLessThanOrEqual(CHECK_MS);
  });

  it('a Mac bump never wakes it', async () => {
    const w = await world();
    w.hooks.onSleep = async (k) => {
      if (k === 1) await bump(w.db, P, 'mac');
    };
    const { res, ms } = await timed(() => w.pulse('?since=0&hold=10'));
    expect(await res.text()).toBe('{"seq":0}');
    expect(ms).toBeGreaterThanOrEqual(8000);
    expect(ms).toBeLessThanOrEqual(10_000);
  });

  it('hold=999 is held 45 s, no more', async () => {
    const w = await world();
    const { res, ms } = await timed(() => w.pulse('?since=0&hold=999'));
    expect([res.status, await res.text()]).toEqual([200, '{"seq":0}']);
    expect(ms).toBeGreaterThanOrEqual(HOLD_CAP_MS - 2 * CHECK_MS);
    expect(ms).toBeLessThanOrEqual(HOLD_CAP_MS);
  });

  it('hold=10 is held about 10 s', async () => {
    const w = await world();
    const { ms } = await timed(() => w.pulse('?since=0&hold=10'));
    expect(ms).toBeGreaterThanOrEqual(10_000 - 2 * CHECK_MS);
    expect(ms).toBeLessThanOrEqual(10_000);
  });

  it('never passes 25 queries over a full 45 s hold', async () => {
    const w = await world();
    let most = 0;
    w.hooks.onSleep = () => {
      most = Math.max(most, w.used());
    };
    const { res, ms } = await timed(() => w.pulse('?since=0&hold=45'));
    expect(res.status).toBe(200);
    expect(ms).toBeGreaterThanOrEqual(HOLD_CAP_MS - 2 * CHECK_MS);
    expect(most).toBeLessThanOrEqual(25);
    expect(w.used()).toBeGreaterThan(10);
    expect(w.used()).toBeLessThanOrEqual(25);
  });

  it('with the counter pre-charged to 15 the hold stops on the budget, answers with the seq, and stays at or under 25', async () => {
    const w = await world();
    while (w.used() < 15) await w.db.prepare('SELECT 1 AS x').bind().first();
    const { res, ms } = await timed(() => w.pulse('?since=0&hold=45'));
    expect([res.status, await res.text()]).toEqual([200, '{"seq":0}']);
    expect(ms).toBeLessThan(HOLD_CAP_MS - 10 * CHECK_MS);
    expect(w.used()).toBeLessThanOrEqual(25);
  });
});

describe('a malformed query is a 400 at once', () => {
  it('a since that is not digits', async () => {
    for (const bad of ['abc', '-1', '1.5', '1e3', '', '1,2', '1%202']) {
      const w = await world();
      const { res, ms } = await timed(() => w.pulse(`?since=${bad}&hold=30`));
      expect([bad, res.status, ms]).toEqual([bad, 400, 0]);
      expect(w.sleeps).toEqual([]);
    }
  });

  it('a missing hold, with or without a since', async () => {
    for (const q of ['', '?since=0', '?since=1']) {
      const w = await world();
      const { res, ms } = await timed(() => w.pulse(q));
      expect([q, res.status, ms]).toEqual([q, 400, 0]);
      expect(w.sleeps).toEqual([]);
    }
  });

  it('hold=1000 is clamped to 45 s too, and held as long as 999', async () => {
    const w = await world();
    const { res, ms } = await timed(() => w.pulse('?since=0&hold=1000'));
    expect([res.status, await res.text()]).toEqual([200, '{"seq":0}']);
    expect(ms).toBeGreaterThanOrEqual(HOLD_CAP_MS - 2 * CHECK_MS);
    expect(ms).toBeLessThanOrEqual(HOLD_CAP_MS);
    const v = await world();
    const same = await timed(() => v.pulse('?since=0&hold=999'));
    expect(same.ms).toBe(ms);
  });

  it('a hold that is not a whole number of 1 or more', async () => {
    for (const bad of ['abc', '-5', '0', '1.5', '1e3', '', '10,20']) {
      const w = await world();
      const { res, ms } = await timed(() => w.pulse(`?since=0&hold=${bad}`));
      expect([bad, res.status, ms]).toEqual([bad, 400, 0]);
      expect(w.sleeps).toEqual([]);
    }
  });
});

describe('a D1 error', () => {
  it('a missing pulse table answers {"seq":0} at once with 200', async () => {
    const w = await world({ pulse: false });
    const { res, ms } = await timed(() => w.pulse('?since=0&hold=30'));
    expect([res.status, await res.text(), ms]).toEqual([200, '{"seq":0}', 0]);
    expect(w.sleeps).toEqual([]);
  });

  it('any other error answers 503 at once, so a broken store does not look like a change', async () => {
    const w = await world();
    w.faults.fail = /\bpulse\b/;
    const { res, ms } = await timed(() => w.pulse('?since=0&hold=30'));
    expect([res.status, ms]).toEqual([503, 0]);
    expect(w.sleeps).toEqual([]);
  });

  it('a table dropped in the middle of a hold ends it with 200 {"seq":0}', async () => {
    const w = await world();
    w.hooks.onSleep = (k) => {
      if (k === 2) w.raw.exec('DROP TABLE pulse');
    };
    const res = await w.pulse('?since=0&hold=30');
    expect([res.status, await res.text()]).toEqual([200, '{"seq":0}']);
    expect(w.sleeps.length).toBeLessThanOrEqual(3);
  });

  it('an error in the middle of a hold ends it with 503', async () => {
    const w = await world();
    w.hooks.onSleep = (k) => {
      if (k === 2) w.faults.fail = /\bpulse\b/;
    };
    const res = await w.pulse('?since=0&hold=30');
    expect(res.status).toBe(503);
    expect(w.sleeps.length).toBeLessThanOrEqual(3);
  });
});

/** The Worker with the session lock on (no test seam), one started session, and a sleep that moves the fake clock. */
async function lockedWorld(o: { until?: string; checkOff?: 'unset' | 'on-session' | 'off-session' } = {}) {
  const tm = await team();
  const chains = await makeChains();
  const t = answersD1();
  t.raw.exec(PULSE_SQL);
  const checkOff = o.checkOff ?? 'unset';
  let made: Awaited<ReturnType<typeof chains.onSession>>;
  if (checkOff === 'off-session') {
    // An off session: the dearest check, for it also reads the switch it names.
    const device = await madeUpKey();
    const sw = await chains.offSwitch(idOf(5), device, { from: '2026-12-03T09:00:00Z' });
    put(t.raw, 'switches', sw);
    made = await chains.offSession(idOf(1), sw, device);
  } else {
    made = await chains.onSession(idOf(1), o.until === undefined ? {} : { until: o.until });
  }
  const { row, sessionKey } = made;
  put(t.raw, 'sessions', row);
  const c = counted(t.db);
  const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const sleeps: number[] = [];
  const hooks: { onSleep: ((n: number) => Promise<void> | void) | null } = { onSleep: null };
  let n = 1000;
  const handler = makeHandler({
    store: d1Store(c.db),
    keys,
    now: () => Date.now(),
    newId: () => idOf(++n),
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    db: c.db,
    answering: { db: c.db, cache: newReverifyCache(), sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw, newId: () => idOf(++n) },
    sleep: async (ms: number) => {
      sleeps.push(ms);
      if (hooks.onSleep !== null) await hooks.onSleep(sleeps.length);
      vi.advanceTimersByTime(ms);
    },
    queries: c.used,
  } as never);
  const env: Record<string, unknown> = { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: chains.answerKeyText(), ...(checkOff === 'unset' ? {} : { CHECK_OFF: 'on' }) };
  const readerToken = (): Promise<string> => tm.sign({ iss, aud: [AUD_SITE], sub: 'owner-sub', email: 'owner@example.test', exp: EXP_S });
  /** `headers` given: those exact headers are sent again (a repeat of an earlier request). */
  const get = async (path: string, signed: boolean, headers?: Headers): Promise<Response> => {
    let h = headers;
    if (h === undefined) {
      const init = signed ? await signedInit(sessionKey, row.id, 'GET', path) : { method: 'GET' };
      h = new Headers(init.headers);
      h.set('Cf-Access-Jwt-Assertion', await readerToken());
    }
    return handler(new Request(`${ORIGIN}${path}`, { method: 'GET', headers: h }), env);
  };
  /** A signed GET's headers, made now, to be sent with `get` more than once. */
  const signedHeaders = async (path: string): Promise<Headers> => {
    const h = new Headers((await signedInit(sessionKey, row.id, 'GET', path)).headers);
    h.set('Cf-Access-Jwt-Assertion', await readerToken());
    return h;
  };
  return { get, signedHeaders, hooks, sleeps, used: c.used, raw: t.raw, sessionId: row.id };
}

describe('the pulse sits behind the session lock', () => {
  it('without a valid signed request it is refused exactly as /api/state is, and nothing is held', async () => {
    const w = await lockedWorld();
    const state = await w.get('/api/state', false);
    const pulse = await w.get('/api/pulse?since=0&hold=30', false);
    expect(state.status).toBe(401);
    expect([pulse.status, await pulse.text(), pulse.headers.get('Content-Type')]).toEqual([state.status, await state.text(), state.headers.get('Content-Type')]);
    expect(w.sleeps).toEqual([]);
  });

  it('a session ended during the hold ends it with 401, not {seq}', async () => {
    const w = await lockedWorld();
    w.hooks.onSleep = (k) => {
      if (k === 1) w.raw.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run('2026-12-03T10:05:01.000Z', w.sessionId);
    };
    const path = '/api/pulse?since=0&hold=10';
    const headers = await w.signedHeaders(path);
    const res = await w.get(path, true, headers);
    const text = await res.text();
    expect([res.status, text.includes('"seq"')]).toEqual([401, false]);
    // The refusal is the one the gate gives a fresh request with the same header.
    const fresh = await w.get(path, true, headers);
    expect([res.status, text, res.headers.get('Content-Type')]).toEqual([fresh.status, await fresh.text(), fresh.headers.get('Content-Type')]);
    expect(JSON.parse(text)).toEqual({ refused: 'locked', reason: 'ended' });
  });

  it('a session that reaches its end during the hold ends it with 401, not {seq}', async () => {
    const w = await lockedWorld({ until: '2026-12-03T10:05:05Z' });
    const path = '/api/pulse?since=0&hold=10';
    const headers = await w.signedHeaders(path);
    const res = await w.get(path, true, headers);
    const text = await res.text();
    expect([res.status, text.includes('"seq"')]).toEqual([401, false]);
    const fresh = await w.get(path, true, headers);
    expect([res.status, text, res.headers.get('Content-Type')]).toEqual([fresh.status, await fresh.text(), fresh.headers.get('Content-Type')]);
    expect(JSON.parse(text)).toEqual({ refused: 'locked', reason: 'expired' });
  });

  for (const checkOff of ['unset', 'on-session', 'off-session'] as const) {
    it(`a full 45 s hold with the lock on spends at most 25 queries, the gate's and the end check's included (${checkOff})`, async () => {
      const w = await lockedWorld({ checkOff });
      const { res, ms } = await timed(() => w.get('/api/pulse?since=0&hold=45', true));
      expect([checkOff, res.status, await res.text()]).toEqual([checkOff, 200, '{"seq":0}']);
      expect(ms).toBeGreaterThanOrEqual(10_000);
      expect(w.used(), checkOff).toBeLessThanOrEqual(25);
    });
  }

  it('a session still open when the hold ends gets {seq}', async () => {
    const w = await lockedWorld();
    const res = await w.get('/api/pulse?since=0&hold=10', true);
    expect([res.status, await res.text()]).toEqual([200, '{"seq":0}']);
    expect(w.sleeps.length).toBeGreaterThan(0);
  });
});

describe('/api/state shows the Mac', () => {
  it('mac is null before the Mac has been seen, for every reader', async () => {
    const w = await world();
    for (const who of ['owner', 'sam'] as const) {
      const body = (await (await w.state(who)).json()) as Record<string, unknown>;
      expect([who, body.mac]).toEqual([who, null]);
    }
  });

  it('after a held /mac/waiting with Wideawake-Wake: off it is the moment and the state, for every reader', async () => {
    const w = await world();
    const held = await w.waiting({ ...COURIER, 'Wideawake-Hold': '4', 'Wideawake-Since': '0', 'Wideawake-Wake': 'off' });
    expect(held.status).toBe(200);
    for (const who of ['owner', 'sam'] as const) {
      const body = (await (await w.state(who)).json()) as Record<string, unknown>;
      expect(body.mac).toEqual({ seenAt: START, wake: 'off' });
    }
  });

  it('the seen moment is the one the Mac was last heard, not when the page asked', async () => {
    const w = await world();
    await w.waiting({ ...COURIER, 'Wideawake-Wake': 'on' });
    vi.setSystemTime(Date.parse(START) + 90_000);
    await w.waiting({ ...COURIER, 'Wideawake-Wake': 'missing' });
    vi.setSystemTime(Date.parse(START) + 120_000);
    const body = (await (await w.state('owner')).json()) as Record<string, unknown>;
    expect(body.mac).toEqual({ seenAt: '2026-12-03T10:06:30.000Z', wake: 'missing' });
  });

  it('with no pulse table mac is null and the state still answers', async () => {
    const w = await world({ pulse: false });
    const res = await w.state('owner');
    expect(res.status).toBe(200);
    expect(((await res.json()) as Record<string, unknown>).mac).toBeNull();
  });
});
