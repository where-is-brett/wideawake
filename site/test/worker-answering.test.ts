import { exampleDisplay } from '../../format/example-display.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { makeHandler } from '../src/routes.ts';
import scheduledWorker from '../src/index.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { AnswerRow } from '../src/answers-store.ts';
import { d1Store } from '../src/store.ts';
import type { KeySource } from '../src/access.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';
import { NEW_TABLES_RE, answersD1 } from './answers-d1.ts';
import { AT, BUILT, DAY, P, flipByte, idOf, makeChains, put } from './answer-chains.ts';
import type { Chains } from './answer-chains.ts';
import { signedInit } from './lock-sign.ts';

const NOW = 1_800_000_000_000;
const S = NOW / 1000;
const iss = `https://${TEAM}`;
const ORIGIN = 'https://dash.example.test';
const SPKI_A =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA';
const FP_A = 'cvmlefwxx7jt253vyrk5';
const FP_Z = 'cyj643p4n3uyufhmqg2b';
const KEY_A = JSON.stringify([{ fingerprint: FP_A, spki: SPKI_A, from: '2026-12-01', until: null }]);
const KEY_Z = JSON.stringify([{ fingerprint: FP_Z, spki: SPKI_A, from: '2026-12-01', until: null }]);

const baseEnv: Record<string, unknown> = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  READERS: 'owner=owner@example.test;sam=sam@example.test',
  MAC_ROUTES: 'on',
  ACCESS_AUD_MAC: AUD_MAC,
  MAC_KEY_ID: KEY_ID,
  CHAT: 'on',
  PROJECT: P,
};
const ON = { ...baseEnv, SITE_HOST: 'dash.example.test' };

type Who = 'owner' | 'sam' | 'mac';
interface State {
  me: unknown;
  display: unknown;
  holds: unknown;
  chats: unknown;
  registration: unknown;
  rpId: unknown;
  liveAnswers: { item: string; at: string }[];
  yourAnswers: unknown[];
  yourAnswersCut: unknown;
  answering: { mode: string; switchFrom: unknown; offOffered: unknown; trustedKey: unknown } | null;
}

let team: Awaited<ReturnType<typeof makeTeam>>;
let chains: Chains;
let tokens: Record<Who, string>;
beforeAll(async () => {
  team = await makeTeam();
  chains = await makeChains();
  tokens = {
    owner: await team.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: S + 600 }),
    sam: await team.sign({ iss, aud: [AUD_SITE], sub: 'u2', email: 'sam@example.test', exp: S + 600 }),
    mac: await team.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: S + 600 }),
  };
});

const crypto = () => ({ sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw });

/** Settings with the made-up passkey as the one answer key. */
const answersEnv = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...ON,
  ANSWERS: 'on',
  ANSWER_KEY: chains.answerKeyText(),
  ...extra,
});

async function world(env: Record<string, unknown> = ON, opts: { answers?: boolean; answering?: boolean; locked?: true } = {}) {
  const t = answersD1({ answers: opts.answers });
  const keys: KeySource = { keys: async (_t, kid) => team.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const cache = newReverifyCache();
  const base = d1Store(t.db);
  const at = new Date(NOW).toISOString();
  const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplay), at);
  if (!prepared.ok) throw new Error(prepared.error);
  await base.replaceDisplay(prepared, at);
  let n = 0;
  const handler = makeHandler({
    store: base,
    keys,
    now: () => NOW,
    newId: () => `id-${++n}`,
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    ...(opts.answering === false
      ? {}
      : { answering: { db: t.db, cache, ...crypto(), newId: () => 'unused' } }),
    ...(opts.locked === true ? {} : { unlockedForTests: true as const }),
  });
  const request = (who: Who, path: string, headers: Record<string, string> = {}, e: Record<string, unknown> = env) => {
    const h = new Headers(headers);
    h.set('Cf-Access-Jwt-Assertion', tokens[who]);
    t.log.length = 0;
    return handler(new Request(ORIGIN + path, { method: 'GET', headers: h }), e);
  };
  const text = async (who: Who, path: string, headers: Record<string, string> = {}, e = env) => (await request(who, path, headers, e)).text();
  const state = async (who: Who = 'owner', e = env): Promise<State> => (await request(who, '/api/state', {}, e)).json() as Promise<State>;
  const store = (verify = reverifier(t.db, chains.trust, cache, crypto())) => d1AnswerStore(t.db, verify);
  return { ...t, request, text, state, cache, base, store, handler };
}
type World = Awaited<ReturnType<typeof world>>;
const COURIER = { 'Wideawake-Courier': '2' };
const newTables = (w: World): string[] => w.log.filter((sql) => NEW_TABLES_RE.test(sql));

/** One genuine on session in the store, and n genuine answers under it, one per item q-1 to q-n, q-1 the oldest. */
async function kept(w: World, n: number, firstAt = 0) {
  const { row: s, sessionKey } = await chains.onSession(idOf(1));
  put(w.raw, 'sessions', s);
  const rows: AnswerRow[] = [];
  for (let i = 1; i <= n; i++) {
    const at = new Date(Date.parse(AT) + (firstAt + i) * 1000).toISOString();
    const a = await chains.answer(idOf(100 + i), s, sessionKey, { item: `q-${i}` }, { at });
    put(w.raw, 'answers', a);
    rows.push(a);
  }
  return { s, sessionKey, rows };
}

async function offSwitch(w: World) {
  const device = await madeUpKey();
  const sw = await chains.offSwitch(idOf(5), device);
  put(w.raw, 'switches', sw);
  return sw;
}

describe('the waiting reply', () => {
  it("without the header is Part A's", async () => {
    const w = await world(answersEnv());
    await kept(w, 2);
    expect(await w.text('mac', '/mac/waiting')).toBe('{"messages":0}');
    const r = await world({ ...ON, REGISTRATION: 'on', ANSWERS: 'on', ANSWER_KEY: chains.answerKeyText(), CHECK_OFF: 'on' });
    expect(await r.text('mac', '/mac/waiting')).toBe('{"messages":0}');
  });

  it('sends integers only', async () => {
    const off = await world(ON);
    expect(await off.text('mac', '/mac/waiting', COURIER)).toBe('{"messages":0,"answers":0,"pendingKey":0}');
    expect(newTables(off)).toEqual([]);

    const reg = await world({ ...ON, REGISTRATION: 'on' });
    await reg.store(d1AnswerStoreRefusing(reg)).putPendingKey(P, SPKI_A, FP_A, AT);
    const regText = await reg.text('mac', '/mac/waiting', COURIER);
    expect(regText).toBe('{"messages":0,"answers":0,"pendingKey":1}');
    const regBody = JSON.parse(regText) as { answers: unknown; pendingKey: unknown };
    expect(typeof regBody.pendingKey).toBe('number');
    expect(Number.isInteger(regBody.pendingKey)).toBe(true);
    expect(typeof regBody.answers).toBe('number');

    const ans = await world(answersEnv());
    await kept(ans, 2);
    const ansText = await ans.text('mac', '/mac/waiting', COURIER);
    expect(ansText).toBe('{"messages":0,"answers":2,"pendingKey":0}');
    const ansBody = JSON.parse(ansText) as { answers: unknown; pendingKey: unknown };
    expect(typeof ansBody.pendingKey).toBe('number');
    expect(Number.isInteger(ansBody.answers)).toBe(true);
  });

  it('REGISTRATION on with no pending key says 0, and a pending key is not read while REGISTRATION is off', async () => {
    const reg = await world({ ...ON, REGISTRATION: 'on' });
    expect(await reg.text('mac', '/mac/waiting', COURIER)).toBe('{"messages":0,"answers":0,"pendingKey":0}');
    const off = await world(ON);
    await off.store(d1AnswerStoreRefusing(off)).putPendingKey(P, SPKI_A, FP_A, AT);
    expect(await off.text('mac', '/mac/waiting', COURIER)).toBe('{"messages":0,"answers":0,"pendingKey":0}');
    const ans = await world(answersEnv());
    await ans.store(d1AnswerStoreRefusing(ans)).putPendingKey(P, SPKI_A, FP_A, AT);
    expect(await ans.text('mac', '/mac/waiting', COURIER)).toBe('{"messages":0,"answers":0,"pendingKey":0}');
  });

  it('reads only the table of the setting that is on', async () => {
    const reg = await world({ ...ON, REGISTRATION: 'on' });
    await reg.text('mac', '/mac/waiting', COURIER);
    expect(reg.log.some((sql) => /\b(answers|answer_receipts|sessions|switches|issued)\b/.test(sql))).toBe(false);
    expect(reg.log.some((sql) => /\bpending_key\b/.test(sql))).toBe(true);
    expect(reg.log.filter((sql) => /sqlite_master/.test(sql))).toHaveLength(1);
    const ans = await world(answersEnv());
    await ans.text('mac', '/mac/waiting', COURIER);
    expect(ans.log.some((sql) => /\bpending_key\b/.test(sql))).toBe(false);
    expect(ans.log.some((sql) => /\banswers\b/.test(sql))).toBe(true);
  });

  it('only Wideawake-Courier 2 gets the new reply', async () => {
    const w = await world(answersEnv());
    await kept(w, 2);
    const two = new Headers();
    two.append('Wideawake-Courier', '2');
    two.append('Wideawake-Courier', '2');
    expect(two.get('Wideawake-Courier')).toBe('2, 2');
    const tries: Record<string, string>[] = [{ 'Wideawake-Courier': '1' }, { 'Wideawake-Courier': '02' }, { 'Wideawake-Courier': '2, 2' }, { 'Wideawake-Courier': '' }, {}];
    for (const h of tries) expect([h, await w.text('mac', '/mac/waiting', h)]).toEqual([h, '{"messages":0}']);
    const real = new Request(ORIGIN + '/mac/waiting', { headers: { 'Cf-Access-Jwt-Assertion': tokens.mac } });
    for (const [k, v] of two.entries()) real.headers.append(k, v);
    expect(await (await w.handler(real, answersEnv())).text()).toBe('{"messages":0}');
    expect(await w.text('mac', '/mac/waiting', COURIER)).toBe('{"messages":0,"answers":2,"pendingKey":0}');
  });

  it('the waiting count is any integer', async () => {
    const w = await world(answersEnv());
    await kept(w, 25);
    expect(await w.text('mac', '/mac/waiting', COURIER)).toBe('{"messages":0,"answers":25,"pendingKey":0}');
  });
});

/** A reverifier that trusts nothing, for writes that verify nothing. */
const d1AnswerStoreRefusing = (w: World) => reverifier(w.db, null, newReverifyCache(), crypto());

describe('the state', () => {
  it("the mode is asked first; its check counts in the call's signature budget", async () => {
    const w = await world(answersEnv({ CHECK_OFF: 'on' }));
    await offSwitch(w);
    await kept(w, 25);
    const s = await w.state();
    expect(s.answering?.mode).toBe('off');
    // The mode is asked before any row of the answers is read.
    const modeAt = w.log.findIndex((sql) => /FROM switches WHERE project = \? AND used_at IS NOT NULL/.test(sql));
    const rowsAt = w.log.findIndex((sql) => sql.startsWith('SELECT a.* FROM answers a JOIN sessions s'));
    expect(modeAt).toBeGreaterThanOrEqual(0);
    expect(rowsAt).toBeGreaterThan(modeAt);
    // The mode's switch check takes 1 of the call's 16 signatures, and the session 1: 14 answers at 1 each are left.
    expect(s.yourAnswers).toHaveLength(14); expect(s.yourAnswersCut).toBe(true);
  });

  it('with REGISTRATION alone on, the state reads no new table', async () => {
    const w = await world({ ...ON, REGISTRATION: 'on' });
    const s = await w.state();
    expect(s.registration).toBe(true);
    expect(s.rpId).toBe('dash.example.test');
    expect(s.liveAnswers).toEqual([]);
    expect(s.answering).toBeNull();
    expect(newTables(w)).toEqual([]);
  });

  it('R11: W34 shows the fingerprint worked out from the key in use', async () => {
    const w = await world({ ...ON, ANSWERS: 'on', ANSWER_KEY: KEY_A });
    const s = await w.state();
    expect(s.answering).toEqual({ mode: 'on', switchFrom: null, switchAt: null, offOffered: false, trustedKey: { fingerprint: 'cvmlefwxx7jt253vyrk5', from: '2026-12-01' } });
    expect(s.registration).toBe(false);
    expect(s.rpId).toBe('dash.example.test');
  });

  it('W34 shows the fingerprint and from of whichever key is in use', async () => {
    const w = await world(answersEnv());
    const entry = (JSON.parse(chains.answerKeyText()) as { fingerprint: string; from: string }[])[0]!;
    expect(entry.fingerprint).not.toBe(FP_A);
    expect((await w.state()).answering?.trustedKey).toEqual({ fingerprint: entry.fingerprint, from: entry.from });
  });

  it('W34 shows the from of the key in use', async () => {
    const early = JSON.stringify([{ fingerprint: FP_A, spki: SPKI_A, from: '2026-11-30', until: null }]);
    const w = await world({ ...ON, ANSWERS: 'on', ANSWER_KEY: early });
    expect((await w.state()).answering?.trustedKey).toEqual({ fingerprint: FP_A, from: '2026-11-30' });
  });

  it('R11: a stored fingerprint that differs counts as no key', async () => {
    const w = await world({ ...ON, ANSWERS: 'on', ANSWER_KEY: KEY_Z, CHECK_OFF: 'on' });
    const s = await w.state();
    expect(s.answering).toBeNull();
    expect(s.rpId).toBeNull();
    expect(s.registration).toBe(false);
    expect(s.liveAnswers).toEqual([]);
    expect(newTables(w)).toEqual([]);
    expect(await w.text('mac', '/mac/waiting', COURIER, { ...ON, ANSWERS: 'on', ANSWER_KEY: KEY_Z })).toBe('{"messages":0,"answers":0,"pendingKey":0}');
    expect(newTables(w)).toEqual([]);
  });

  it('R10: liveAnswers carries no signature', async () => {
    const w = await world(answersEnv());
    const { s, rows } = await kept(w, 1);
    const res = await w.request('owner', '/api/state');
    const text = await res.text();
    const body = JSON.parse(text) as State;
    expect(body.liveAnswers).toEqual([{ item: 'q-1', at: rows[0]!.at }]);
    for (const secret of [rows[0]!.signature, s.publicKey, s.authenticatorData, s.clientDataJSON, s.signature]) {
      expect(typeof secret).toBe('string');
      expect(text.includes(secret as string)).toBe(false);
    }
    expect(Object.keys(body.liveAnswers[0]!)).toEqual(['item', 'at']);
  });

  it('liveAnswers is one for each item, the newest, newest item first', async () => {
    const w = await world(answersEnv());
    const { s, sessionKey, rows } = await kept(w, 2);
    const later = new Date(Date.parse(AT) + 60_000).toISOString();
    put(w.raw, 'answers', await chains.answer(idOf(300), s, sessionKey, { item: 'q-1' }, { at: later }));
    const body = await w.state();
    expect(body.liveAnswers).toEqual([
      { item: 'q-1', at: later },
      { item: 'q-2', at: rows[1]!.at },
    ]);
  });

  it("R7: a live answer past the newest 50 shows no live mark, and a second answer is still refused", async () => {
    const w = await world(answersEnv());
    const { s, sessionKey, rows } = await kept(w, 51);
    const newest = (n: number) => rows.slice(-n).map((r) => r.item).reverse();
    const items = async () => (await w.state()).liveAnswers.map((l) => l.item);
    expect(await items()).toEqual(newest(50));
    await items();
    expect(await items()).toEqual(newest(50));
    expect(await items()).not.toContain('q-1');
    const second = await chains.answer(idOf(900), s, sessionKey, { item: 'q-1' }, { at: new Date(Date.parse(AT) + 3_600_000).toISOString() });
    const store = w.store();
    await store.issue({ answer: second.id, project: P, item: 'q-1', day: DAY, builtFrom: BUILT, issuedAt: AT });
    expect(await store.keep(second)).toBe('live');
  });

  it("W30's data: a not-recorded answer is not live", async () => {
    const w = await world(answersEnv());
    const { rows } = await kept(w, 2);
    put(w.raw, 'answer_receipts', { answer: rows[0]!.id, project: P, state: 'not-recorded', commit: null, reason: 'barred', at: AT });
    put(w.raw, 'answer_receipts', { answer: rows[1]!.id, project: P, state: 'landed', commit: BUILT, reason: null, at: AT });
    expect((await w.state()).liveAnswers).toEqual([{ item: 'q-2', at: rows[1]!.at }]);
    w.raw.exec("DELETE FROM answer_receipts WHERE answer = '" + rows[1]!.id + "'");
    put(w.raw, 'answer_receipts', { answer: rows[1]!.id, project: P, state: 'not-recorded', commit: null, reason: 'barred', at: AT });
    expect((await w.state()).liveAnswers).toEqual([]);
  });

  it('CHECK_OFF missing means on, whatever switches holds', async () => {
    const w = await world(answersEnv());
    const sw = await offSwitch(w);
    const s = await w.state();
    expect(s.answering).toMatchObject({ mode: 'on', switchFrom: null, offOffered: false });
    expect(s.answering).not.toHaveProperty('undoWait');
    expect(w.log.some((sql) => /\bswitches\b/.test(sql))).toBe(true);
    expect(w.log.filter((sql) => /\bswitches\b/.test(sql)).every((sql) => sql.includes("to_mode IN ('wait-0','wait-10','wait-30','wait-60')") && !/'on'|'off'/.test(sql))).toBe(true);
    const on = await world(answersEnv({ CHECK_OFF: 'on' }));
    await offSwitch(on);
    const o = await on.state();
    expect(o.answering).toMatchObject({ mode: 'off', switchFrom: sw.from, offOffered: true });
  });

  it('a switch to off that fails counts as on, and says where it is from', async () => {
    const w = await world(answersEnv({ CHECK_OFF: 'on' }));
    const sw = await offSwitch(w);
    w.raw.prepare('UPDATE switches SET signature = ?').run(flipByte(sw.signature as string, 40));
    const s = await w.state();
    expect(s.answering).toMatchObject({ mode: 'on', switchFrom: sw.from, offOffered: true });
  });

  it('a second reader is refused the state, its answering fields with it', async () => {
    const w = await world(answersEnv({ CHECK_OFF: 'on' }), { locked: true });
    await kept(w, 2);
    const s = await w.request('sam', '/api/state');
    expect(s.status).toBe(403);
    expect(await s.json()).toEqual({ refused: 'owner-only' });
    expect(newTables(w)).toEqual([]);
    const r = await world({ ...ON, REGISTRATION: 'on' }, { locked: true });
    const rs = await r.request('sam', '/api/state');
    expect(rs.status).toBe(403);
    expect(await rs.json()).toEqual({ refused: 'owner-only' });
    expect(newTables(r)).toEqual([]);
  });

  it('settings off: no new table is read', async () => {
    const w = await world(ON);
    await w.state();
    expect(newTables(w)).toEqual([]);
    await w.text('mac', '/mac/waiting', COURIER);
    expect(newTables(w)).toEqual([]);
    const both = await world({ ...ON, REGISTRATION: 'on', ANSWERS: 'on', ANSWER_KEY: chains.answerKeyText() });
    await both.state();
    expect(newTables(both)).toEqual([]);
    await both.text('mac', '/mac/waiting', COURIER);
    expect(newTables(both)).toEqual([]);
  });

  it('a store with no answering tables keeps Part A whole', async () => {
    const w = await world(answersEnv({ CHECK_OFF: 'on' }), { answers: false });
    const res = await w.request('owner', '/api/state');
    expect(res.status).toBe(200);
    const s = (await res.json()) as State;
    expect(s.me).toEqual({ label: 'owner', owner: true });
    expect(s.display).toEqual(exampleDisplay);
    expect(s.holds).toEqual([]);
    expect(s.chats).toEqual({});
    expect(s.answering).toMatchObject({ mode: 'on', offOffered: true });
    expect(s.liveAnswers).toEqual([]);
    expect(await w.text('mac', '/mac/waiting', COURIER)).toBe('{"messages":0,"answers":0,"pendingKey":0}');
    const done: Promise<unknown>[] = [];
    await scheduledWorker.scheduled({}, { DB: w.db, ...answersEnv() } as never, { waitUntil: (p: Promise<unknown>) => { done.push(p); } } as never);
    await Promise.all(done);
  });

  it('without answering deps the Worker acts as if answering were off', async () => {
    const w = await world(answersEnv({ CHECK_OFF: 'on' }), { answering: false });
    await kept(w, 2);
    const s = await w.state();
    expect(s.answering).toBeNull();
    expect(s.registration).toBe(false);
    expect(s.rpId).toBeNull();
    expect(s.liveAnswers).toEqual([]);
    expect(await w.text('mac', '/mac/waiting', COURIER)).toBe('{"messages":0,"answers":0,"pendingKey":0}');
    expect(newTables(w)).toEqual([]);
    const r = await world({ ...ON, REGISTRATION: 'on' }, { answering: false });
    const rs = await r.state();
    expect(rs.registration).toBe(false);
    expect(rs.rpId).toBeNull();
  });
});

describe('the timer', () => {
  const day = 24 * 3600 * 1000;
  const iso = (ms: number) => new Date(ms).toISOString();
  async function tick(w: World, env: Record<string, unknown>) {
    const done: Promise<unknown>[] = [];
    w.log.length = 0;
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    try {
      await scheduledWorker.scheduled({}, { DB: w.db, ...env } as never, { waitUntil: (p: Promise<unknown>) => { done.push(p); } } as never);
      await Promise.all(done);
    } finally {
      vi.useRealTimers();
    }
  }
  const issuedRow = (answer: string, ageDays: number) => ({ answer, project: P, item: 'q-1', day: DAY, builtFrom: BUILT, issuedAt: iso(NOW - ageDays * day) });
  const left = (w: World): string[] => (w.raw.prepare('SELECT answer FROM issued ORDER BY answer').all() as { answer: string }[]).map((r) => r.answer);

  it('forgets ids only while answering is on', async () => {
    const w = await world(answersEnv());
    put(w.raw, 'issued', issuedRow(idOf(1), 8));
    put(w.raw, 'issued', issuedRow(idOf(2), 6));
    await w.base.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'old' }, 'm-old', iso(NOW - 92 * day));
    await w.base.settle(P, 'q-1', iso(NOW - 91 * day));
    await tick(w, answersEnv());
    expect(left(w)).toEqual([idOf(2)]);
    expect((await w.base.chats(P))['q-1']).toBeUndefined();

    const off = await world(ON);
    put(off.raw, 'issued', issuedRow(idOf(1), 8));
    put(off.raw, 'issued', issuedRow(idOf(2), 6));
    await off.base.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'old' }, 'm-old', iso(NOW - 92 * day));
    await off.base.settle(P, 'q-1', iso(NOW - 91 * day));
    await tick(off, ON);
    expect(left(off)).toEqual([idOf(1), idOf(2)]);
    expect(newTables(off)).toEqual([]);
    expect((await off.base.chats(P))['q-1']).toBeUndefined();
  });

  it('keeps an id issued exactly seven days ago and forgets one a millisecond older', async () => {
    const w = await world(answersEnv());
    put(w.raw, 'issued', { ...issuedRow(idOf(1), 7), issuedAt: iso(NOW - 7 * day - 1) });
    put(w.raw, 'issued', { ...issuedRow(idOf(2), 7), issuedAt: iso(NOW - 7 * day) });
    await tick(w, answersEnv());
    expect(left(w)).toEqual([idOf(2)]);
  });

  it('forgets nothing with REGISTRATION alone on or a key that fails', async () => {
    for (const env of [{ ...ON, REGISTRATION: 'on' }, { ...ON, ANSWERS: 'on', ANSWER_KEY: KEY_Z }]) {
      const w = await world(env);
      put(w.raw, 'issued', issuedRow(idOf(1), 30));
      await tick(w, env);
      expect(left(w)).toEqual([idOf(1)]);
      expect(newTables(w)).toEqual([]);
    }
  });

  it('a failing first job does not stop the second', async () => {
    const w = await world(answersEnv());
    put(w.raw, 'issued', issuedRow(idOf(1), 30));
    const failing = { ...w.db, prepare: (sql: string) => { if (/\bchat\b|messages|settled/.test(sql)) throw new Error('down'); return w.db.prepare(sql); } };
    const done: Promise<unknown>[] = [];
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    try {
      await scheduledWorker.scheduled({}, { DB: failing, ...answersEnv() } as never, { waitUntil: (p: Promise<unknown>) => { done.push(p); } } as never);
      const settled = await Promise.allSettled(done);
      expect(settled[0]!.status).toBe('rejected');
    } finally {
      vi.useRealTimers();
    }
    expect(left(w)).toEqual([]);
  });
});

describe("the Worker's fetch", () => {
  it('wires answering: the verifiers, and one cache that lasts across requests', async () => {
    const w = await world(answersEnv());
    const { rows } = await kept(w, 40);
    // The lock's header comes from a second started session whose window covers the real clock; the 40 answers stay under the first.
    const certTime = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const { row: open, sessionKey: openKey } = await chains.onSession(idOf(2), { from: certTime(Date.now() - 60_000), until: certTime(Date.now() + 3_600_000) });
    put(w.raw, 'sessions', open);
    const env = { DB: w.db, ASSETS: { fetch: async () => new Response('page') }, ...answersEnv() } as never;
    const token = await team.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: Date.now() / 1000 + 600 });
    const stub = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      if (String(input).includes('/cdn-cgi/access/certs')) return Response.json(team.jwks);
      throw new Error('unexpected fetch');
    });
    try {
      const ask = async () => {
        const h = new Headers((await signedInit(openKey, open.id, 'GET', '/api/state')).headers);
        h.set('Cf-Access-Jwt-Assertion', token);
        const res = await scheduledWorker.fetch(new Request(ORIGIN + '/api/state', { headers: h }), env, {});
        expect(res.status).toBe(200);
        return ((await res.json()) as State).yourAnswers.map((a) => (a as { item: string }).item);
      };
      const newest = (n: number) => rows.slice(-n).map((r) => r.item).reverse();
      // A call's signature budget is 16: the lock takes 2 on the first call (the header's session 1, the request 1) and 1 after; the answers' session 1 once.
      // What the first call verified lasts in the cache, so each call goes further: 13, then 28, then all 40.
      expect(await ask()).toEqual(newest(13));
      expect(await ask()).toEqual(newest(28));
      expect(await ask()).toEqual(newest(40));
    } finally {
      stub.mockRestore();
    }
  });
});
