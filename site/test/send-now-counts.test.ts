// The queries of each path the second tap touches, counted: before the table of releases was added, and now without and with it.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCK_HEADER } from '../../format/contract.js';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import type { KeySource } from '../src/access.ts';
import { newReverifyCache } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { makeHandler } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import { BUILT, DAY, HOST, P, idOf, makeChains, put } from './answer-chains.ts';
import { answersD1, d1Calls } from './answers-d1.ts';
import { lockHeader } from './lock-sign.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, TEAM, makeTeam } from './tokens.ts';

const PULSE_SQL = readFileSync(join(import.meta.dirname, '..', 'schema-pulse.sql'), 'utf8');
const ORIGIN = `https://${HOST}`;
const START = Date.parse('2026-12-03T10:05:00.000Z');
const EXP_S = 60_000_000_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

/** D1 calls (a batch is one), statements prepared, and a hash of the statements' texts. */
type Count = [number, number, string];

/** A fresh Worker and store with one stored answer signed `age` seconds ago, or none. Every count is of a first request. */
async function world(releases: boolean, age: number | null) {
  const tm = await makeTeam();
  const chains = await makeChains();
  const t = answersD1({ releases });
  t.raw.exec(PULSE_SQL);
  const iss = `https://${TEAM}`;
  const owner = await tm.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: EXP_S });
  const mac = await tm.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: EXP_S });
  const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const base = d1Store(t.db);
  const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplayV2), new Date().toISOString());
  if (!prepared.ok) throw new Error(prepared.error);
  await base.replaceDisplay(prepared, new Date().toISOString());

  /** What had been counted at each sleep of a held call. */
  const marks: Count[] = [];
  let from = 0;
  const counted = (): Count => [
    d1Calls(t.db) - from,
    t.log.length,
    createHash('sha256').update(t.log.join('\n')).digest('hex').slice(0, 12),
  ];
  let n = 1000;
  const handler = makeHandler({
    store: base,
    keys,
    now: () => Date.now(),
    newId: () => idOf(++n),
    assets: { fetch: async () => new Response('page') },
    db: t.db,
    answering: { db: t.db, cache: newReverifyCache(), sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw, newId: () => idOf(++n) },
    sleep: async (ms) => {
      marks.push(counted());
      vi.setSystemTime(Date.now() + ms);
    },
  });
  const env = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD_SITE: AUD_SITE,
    READERS: 'owner=owner@example.test',
    MAC_ROUTES: 'on',
    ACCESS_AUD_MAC: AUD_MAC,
    CHAT: 'on',
    ANSWERS: 'on',
    SEND_NOW: 'on',
    SITE_HOST: HOST,
    MAC_KEY_ID: KEY_ID,
    PROJECT: P,
    ANSWER_KEY: chains.answerKeyText(),
  };
  const { row: session, sessionKey } = await chains.onSession(idOf(1));
  put(t.raw, 'sessions', session);
  const id = idOf(10);
  if (age !== null) {
    const at = new Date(Date.now() - age * 1000).toISOString();
    const a = await chains.answer(id, session, sessionKey, { item: 'q-10' }, { at });
    put(t.raw, 'answers', a);
    put(t.raw, 'issued', { answer: a.id, project: P, item: a.item, day: DAY, builtFrom: BUILT, issuedAt: '2026-12-03T10:04:00.000Z', usedAt: at });
  }

  const call = async (who: 'owner' | 'mac', method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const h = new Headers({ 'Cf-Access-Jwt-Assertion': who === 'owner' ? owner : mac, ...extra });
    const init: RequestInit = { method, headers: h };
    let text: string | undefined;
    if (method !== 'GET') {
      h.set('Origin', ORIGIN);
      h.set('Content-Type', 'application/json');
      text = JSON.stringify(body);
      init.body = text;
    }
    if (who === 'owner') h.set(LOCK_HEADER, await lockHeader(sessionKey, session.id, method, path, text, Date.now()));
    t.log.length = 0;
    from = d1Calls(t.db);
    const res = await handler(new Request(ORIGIN + path, init), env);
    return { status: res.status, text: await res.text(), count: counted() };
  };
  return { call, marks, id, raw: t.raw };
}

async function one(releases: boolean, age: number | null, who: 'owner' | 'mac', method: string, path: string, body?: (id: string) => unknown) {
  const w = await world(releases, age);
  const r = await w.call(who, method, path, body?.(w.id));
  return { status: r.status, text: r.text, count: r.count };
}

/** A held `GET /mac/waiting` over one answer in its wait, asked to hold 10 seconds with nothing new: five looks. */
async function held(releases: boolean) {
  const w = await world(releases, 5);
  const r = await w.call('mac', 'GET', '/mac/waiting', undefined, { 'Wideawake-Courier': '2', 'Wideawake-Hold': '10', 'Wideawake-Since': '0' });
  expect([r.status, w.marks.length]).toEqual([200, 5]);
  const [first, ...rest] = w.marks as [Count, ...Count[]];
  const looks = rest.map((m, i) => [m[0] - w.marks[i]![0], m[1] - w.marks[i]![1]]);
  const last = w.marks.at(-1)!;
  return {
    start: [first[0], first[1]],
    look: looks,
    end: [r.count[0] - last[0], r.count[1] - last[1]],
    whole: r.count,
  };
}

async function paths(releases: boolean) {
  const young = 5;
  const over = 120;
  const state = await one(releases, over, 'owner', 'GET', '/api/state');
  const stateWaiting = await one(releases, young, 'owner', 'GET', '/api/state');
  const answers = await one(releases, over, 'mac', 'GET', '/mac/answers');
  const withdraw = await one(releases, young, 'owner', 'POST', '/api/answers/withdraw', (id) => ({ id }));
  expect([state.status, stateWaiting.status, answers.status, withdraw.status]).toEqual([200, 200, 200, 200]);
  expect(withdraw.text).toBe('{"state":"withdrawn"}');
  return { state: state.count, stateWaiting: stateWaiting.count, held: await held(releases), answers: answers.count, withdraw: withdraw.count };
}

const now = async (releases: boolean, age: number | null) => {
  const r = await one(releases, age, 'owner', 'POST', '/api/answers/now', (id) => ({ id }));
  return [r.status, r.text, r.count[0], r.count[1]];
};

/** Five looks of one call and one statement each. */
const LOOKS = [1, 1, 1, 1].map((n) => [n, n]);

/** Recorded by running these tests over the code before the table of releases was added. */
const BEFORE = {
  state: [15, 16, '70c3f5ce6b43'],
  stateWaiting: [15, 16, '70c3f5ce6b43'],
  held: { start: [4, 4], look: LOOKS, end: [7, 7], whole: [15, 15, '86af4b48d706'] },
  answers: [3, 4, '32b8b7381407'],
  withdraw: [9, 12, '9f0f033e5e49'],
};

describe('the queries of the paths the second tap touches', () => {
  it('over a store without the table, each is what it was before, statement for statement', async () => {
    expect(await paths(false)).toEqual(BEFORE);
  });

  it('with the table, only the state with an answer in its wait costs more: two calls, two statements', async () => {
    expect(await paths(true)).toEqual({
      state: BEFORE.state,
      stateWaiting: [17, 18, 'e9643da66187'],
      held: { ...BEFORE.held, whole: [15, 15, '44f70c9c9d4a'] },
      answers: [3, 4, 'cbca9b2dc68b'],
      withdraw: [9, 12, 'd2408bf814d8'],
    });
  });

  it('the new route: without the table it is busy; with it, a release and an id that can store nothing', async () => {
    expect(await now(false, 5)).toEqual([503, '{"error":"busy"}', 3, 3]);
    expect(await now(true, 5)).toEqual([200, '{"state":"released"}', 5, 7]);
    expect(await now(true, null)).toEqual([200, '{"state":"withdrawn"}', 5, 7]);
  });
});
