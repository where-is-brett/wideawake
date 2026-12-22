import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { SWITCH_PENDING_MS, WAIT_SECONDS } from '../../format/contract.js';
import scheduledWorker from '../src/index.ts';
import * as answersStore from '../src/answers-store.ts';
import { BEGUN_WINDOW_MS, FORGET_MARGIN_MS, SESSION_PENDING_MS } from '../src/answers-store.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, TEAM } from './tokens.ts';
import { answersD1 } from './answers-d1.ts';
import { HOST, P, idOf, makeChains } from './answer-chains.ts';
import { BEGIN_PATH, switchWorld } from './fake-switch.ts';
import { sessionWorld } from './session-world.ts';

const NOW = Date.parse('2026-12-09T10:05:07.456Z');
const WINDOW_MS = 600_000;
const SESSION_BEGIN = '/api/answering/begin';
const iso = (ms: number): string => new Date(ms).toISOString();
const whole = (ms: number): string => iso(ms).replace(/\.\d{3}Z$/, 'Z');

afterEach(() => {
  vi.useRealTimers();
});

/** An unstarted session row begun at `begunAt`; `started` and `ended` fill the other two times. */
function putSession(raw: DatabaseSync, n: number, begunAt: string, started: string | null = null, ended: string | null = null): void {
  raw
    .prepare('INSERT INTO sessions (id, project, mode, from_at, until_at, begun_at, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(idOf(n), P, 'on', '2026-12-09T09:00:00Z', '2026-12-09T21:00:00Z', begunAt, started, ended);
}

/** A switch row whose from time is `from`; `used` fills its used time. */
function putSwitch(raw: DatabaseSync, n: number, from: string, used: string | null = null, toMode = 'on'): void {
  raw.prepare('INSERT INTO switches (id, project, to_mode, device_key, from_at, used_at) VALUES (?, ?, ?, ?, ?, ?)').run(idOf(n), P, toMode, null, from, used);
}

const ids = (raw: DatabaseSync, table: 'sessions' | 'switches'): string[] =>
  (raw.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as { id: string }[]).map((r) => r.id);

/** Runs the cron at NOW over a made-up store the way a timer would. */
async function cronWorld(): Promise<{ raw: DatabaseSync; env: Record<string, unknown> }> {
  const t = answersD1();
  const chains = await makeChains();
  const env = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD_SITE: AUD_SITE,
    READERS: 'owner=owner@example.test',
    MAC_ROUTES: 'on',
    ACCESS_AUD_MAC: AUD_MAC,
    MAC_KEY_ID: KEY_ID,
    PROJECT: P,
    SITE_HOST: HOST,
    ANSWERS: 'on',
    ANSWER_KEY: chains.answerKeyText(),
    DB: t.db,
  };
  return { raw: t.raw, env };
}

async function tick(env: Record<string, unknown>): Promise<void> {
  const done: Promise<unknown>[] = [];
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  try {
    await scheduledWorker.scheduled({}, env as never, { waitUntil: (p: Promise<unknown>) => { done.push(p); } } as never);
    await Promise.all(done);
  } finally {
    vi.useRealTimers();
  }
}

describe('the count and the delete share one window', () => {
  it('the begin window is the pending window of a session and of a switch, and a whole number of seconds', () => {
    expect(BEGUN_WINDOW_MS).toBe(SESSION_PENDING_MS);
    expect(BEGUN_WINDOW_MS).toBe(SWITCH_PENDING_MS);
    expect(BEGUN_WINDOW_MS % 1000).toBe(0);
  });

  it('the cron keeps a row for a margin past the window: a whole number of seconds, more than 0', () => {
    expect(FORGET_MARGIN_MS).toBeGreaterThan(0);
    expect(FORGET_MARGIN_MS % 1000).toBe(0);
  });
});

describe('begin is limited to 20 unstarted rows in 10 minutes', () => {
  it('begin answers 429 {error:"too-many"} at the 21st unstarted row in 10 minutes, and 201 again once one starts', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    const w = await sessionWorld();
    for (let i = 0; i < 19; i += 1) putSession(w.raw, 500 + i, iso(NOW - 60_000));
    const twentieth = await w.call('owner', 'POST', SESSION_BEGIN, {});
    expect(twentieth.status).toBe(201);
    const refused = await w.call('owner', 'POST', SESSION_BEGIN, {});
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: 'too-many' });
    expect(ids(w.raw, 'sessions')).toHaveLength(20);
    w.raw.prepare('UPDATE sessions SET started_at = ? WHERE id = ?').run(iso(NOW), idOf(500));
    expect((await w.call('owner', 'POST', SESSION_BEGIN, {})).status).toBe(201);
  });

  it('switch/begin answers 429 at the 21st unused switch in 10 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    const w = await switchWorld();
    for (let i = 0; i < 19; i += 1) putSwitch(w.raw, 500 + i, whole(NOW - 60_000));
    expect((await w.call('owner', 'POST', BEGIN_PATH, { to: 'on' })).status).toBe(201);
    const refused = await w.call('owner', 'POST', BEGIN_PATH, { to: 'on' });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: 'too-many' });
    expect(ids(w.raw, 'switches')).toHaveLength(20);
    w.raw.prepare('UPDATE switches SET used_at = ? WHERE id = ?').run(whole(NOW), idOf(500));
    expect((await w.call('owner', 'POST', BEGIN_PATH, { to: 'on' })).status).toBe(201);
  });

  it('rows begun 10 minutes and 1 ms ago do not count', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    const s = await sessionWorld();
    for (let i = 0; i < 20; i += 1) putSession(s.raw, 500 + i, iso(NOW - WINDOW_MS - 1));
    expect((await s.call('owner', 'POST', SESSION_BEGIN, {})).status).toBe(201);
    const edge = await sessionWorld();
    for (let i = 0; i < 20; i += 1) putSession(edge.raw, 500 + i, iso(NOW - WINDOW_MS));
    expect((await edge.call('owner', 'POST', SESSION_BEGIN, {})).status).toBe(429);

    const w = await switchWorld();
    for (let i = 0; i < 20; i += 1) putSwitch(w.raw, 500 + i, whole(NOW - WINDOW_MS - 1000));
    expect((await w.call('owner', 'POST', BEGIN_PATH, { to: 'on' })).status).toBe(201);
    const wEdge = await switchWorld();
    for (let i = 0; i < 20; i += 1) putSwitch(wEdge.raw, 500 + i, whole(NOW - WINDOW_MS));
    expect((await wEdge.call('owner', 'POST', BEGIN_PATH, { to: 'on' })).status).toBe(429);
  });
});

describe('the undo-wait rows are left alone', () => {
  it('the wait-mode list is the wait choices, each as wait-<seconds>', () => {
    const list = (answersStore as unknown as { WAIT_MODES_SQL?: string }).WAIT_MODES_SQL;
    expect(list).toBe(`(${WAIT_SECONDS.map((s) => `'wait-${s}'`).join(',')})`);
  });

  it('the cron keeps an old used wait row and an old used real switch beside the pending ones', async () => {
    const { raw, env } = await cronWorld();
    const old = whole(NOW - 3_600_000);
    const usedAt = whole(NOW - 3_000_000);
    putSwitch(raw, 1, old, usedAt, 'wait-10');
    putSwitch(raw, 2, old, usedAt);
    putSwitch(raw, 3, old, null, 'wait-30');
    putSwitch(raw, 4, old);
    await tick(env);
    expect(ids(raw, 'switches')).toEqual([idOf(1), idOf(2), idOf(3)]);
  });

  for (const s of WAIT_SECONDS) {
    it(`a pending wait-${s} row is not counted: with ${20} of them and 5 real switches in the window, switch/begin answers 201`, async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOW });
      const w = await switchWorld();
      for (let i = 0; i < 20; i += 1) putSwitch(w.raw, 500 + i, whole(NOW - 60_000), null, `wait-${s}`);
      for (let i = 0; i < 5; i += 1) putSwitch(w.raw, 600 + i, whole(NOW - 60_000));
      expect((await w.call('owner', 'POST', BEGIN_PATH, { to: 'on' })).status).toBe(201);
    });

    it(`the cron keeps a stale pending wait-${s} row and still deletes a stale real switch`, async () => {
      const { raw, env } = await cronWorld();
      putSwitch(raw, 1, whole(NOW - 3_600_000), null, `wait-${s}`);
      putSwitch(raw, 2, whole(NOW - 3_600_000));
      await tick(env);
      expect(ids(raw, 'switches')).toEqual([idOf(1)]);
    });
  }
});

describe('the cron forgets begun rows past their windows', () => {
  const CUT_MS = WINDOW_MS + FORGET_MARGIN_MS;

  it('the cron deletes an unstarted session begun 11 min + 1 ms ago, and keeps ones begun 10 min, 10 min + 30 s and 11 min ago, a started one, and an unstarted one ended by a switch only if past the margin', async () => {
    const { raw, env } = await cronWorld();
    putSession(raw, 1, iso(NOW - CUT_MS - 1));
    putSession(raw, 2, iso(NOW - CUT_MS));
    putSession(raw, 3, iso(NOW - 3_600_000), iso(NOW - 3_000_000));
    putSession(raw, 4, iso(NOW - 3_600_000), null, iso(NOW - 3_000_000));
    putSession(raw, 5, iso(NOW - 60_000), null, iso(NOW - 30_000));
    putSession(raw, 6, iso(NOW - WINDOW_MS));
    putSession(raw, 7, iso(NOW - WINDOW_MS - 30_000));
    await tick(env);
    expect(ids(raw, 'sessions')).toEqual([idOf(2), idOf(3), idOf(5), idOf(6), idOf(7)]);
  });

  it('the cron deletes an unused switch whose from is 11 min + 1 s old, and keeps a used one and ones 10 min, 10 min + 30 s and 11 min old', async () => {
    const { raw, env } = await cronWorld();
    putSwitch(raw, 1, whole(NOW - CUT_MS - 1000));
    putSwitch(raw, 2, whole(NOW - CUT_MS));
    putSwitch(raw, 3, whole(NOW - 3_600_000), whole(NOW - 3_000_000));
    putSwitch(raw, 4, whole(NOW - WINDOW_MS));
    putSwitch(raw, 5, whole(NOW - WINDOW_MS - 30_000));
    await tick(env);
    expect(ids(raw, 'switches')).toEqual([idOf(2), idOf(3), idOf(4), idOf(5)]);
  });
});
