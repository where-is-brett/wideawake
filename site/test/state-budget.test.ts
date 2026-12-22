// One signature budget a request: the most signature checks a call to the dashboard's Worker may make, the lock's own included.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { base64urlDecode } from '../../format/contract.js';
import * as passkey from '../src/passkey.ts';
import { SIGNATURES_PER_CALL, d1AnswerStore, newReverifyCache, reverifier, signatureBudget } from '../src/answers-store.ts';
import type { Trust } from '../src/answers-store.ts';
import { lockGate } from '../src/lock.ts';
import { readSettingsChecked } from '../src/settings.ts';
import { answersWorld } from './answers-world.ts';
import { HOST, P, idOf, put } from './answer-chains.ts';
import { signedInit } from './lock-sign.ts';
import { AUD_SITE, TEAM } from './tokens.ts';

const NOW = Date.parse('2026-12-03T10:05:00Z');
const BASE_AT = Date.parse('2026-12-03T10:00:00.000Z');

type World = Awaited<ReturnType<typeof answersWorld>>;

/** Counts the calls of both signature checks the world uses: raw (session keys, device keys) and DER (passkeys). Spied before a world is built. */
function countVerifies(): { raw: () => number; der: () => number; reset: () => void } {
  const raw = vi.spyOn(passkey, 'webcryptoVerifyRaw');
  const der = vi.spyOn(passkey, 'webcryptoVerifyDer');
  return {
    raw: () => raw.mock.calls.length,
    der: () => der.mock.calls.length,
    reset: () => {
      raw.mockClear();
      der.mockClear();
    },
  };
}

/**
 * Keeps `n` honest answers, each in a session of its own (of the world's mode, off ones under the world's used switch),
 * each with its own text and a time one second after the one before. Returns the ids, oldest first.
 */
async function seedDistinct(w: World, n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const { row, sessionKey } = w.sw === null || w.device === null
      ? await w.chains.onSession(idOf(5000 + i))
      : await w.chains.offSession(idOf(5000 + i), w.sw, w.device);
    put(w.raw, 'sessions', row);
    const at = new Date(BASE_AT + (i + 1) * 1000).toISOString();
    const a = await w.chains.answer(idOf(300 + i), row, sessionKey, { item: 'v2-tap', text: `answer ${i}` }, { at });
    put(w.raw, 'answers', a);
    ids.push(a.id);
  }
  return ids;
}

type StateBody = { yourAnswers: { id: string }[]; yourAnswersCut: boolean };

/** GET /api/state, signed by the world's session key, read as the page reads it. */
async function stateOf(w: World): Promise<StateBody> {
  const res = await w.send('owner', '/api/state', await signedInit(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW));
  expect(res.status).toBe(200);
  return (await res.json()) as StateBody;
}

async function macAnswers(w: World): Promise<{ answers: { id: string }[] }> {
  const res = await w.call('mac', 'GET', '/mac/answers');
  expect(res.status).toBe(200);
  return (await res.json()) as { answers: { id: string }[] };
}

async function postReceipts(w: World, receipts: { id: string; state: string; commit: null; reason: null }[]): Promise<void> {
  expect((await w.call('mac', 'POST', '/mac/answer-receipts', { receipts })).status).toBe(200);
}

function receiptCount(w: World, ids: string[]): number {
  const row = w.raw.prepare('SELECT COUNT(*) AS n FROM answer_receipts WHERE answer IN (SELECT value FROM json_each(?))').get(JSON.stringify(ids)) as { n: number };
  return row.n;
}

async function macWaitingAnswers(w: World): Promise<number> {
  const res = await w.send('mac', '/mac/waiting', { headers: { 'Wideawake-Courier': '2' } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { answers: number }).answers;
}

/** Wraps the world's `prepare` to keep the binds of the statements that read sessions or switches by a list of ids. */
function captureReads(w: World): { sessions: unknown[][]; switches: unknown[][]; switchSql: string[] } {
  const out = { sessions: [] as unknown[][], switches: [] as unknown[][], switchSql: [] as string[] };
  const real = w.db.prepare.bind(w.db);
  w.db.prepare = (sql: string) => {
    const inner = real(sql);
    return {
      ...inner,
      bind(...v: unknown[]) {
        if (/^SELECT \* FROM sessions WHERE project = \? AND id IN/.test(sql)) out.sessions.push(v);
        if (/^SELECT \* FROM switches WHERE project = \? AND id IN/.test(sql)) {
          out.switches.push(v);
          out.switchSql.push(sql);
        }
        return inner.bind(...v);
      },
    };
  };
  return out;
}

const idsOf = (p: unknown[]): number => (JSON.parse(p.at(-1) as string) as string[]).length;

afterEach(() => vi.restoreAllMocks());

describe('one signature budget a request', () => {
  it("a cold locked /api/state makes at most SIGNATURES_PER_CALL verifies, the lock's included (on, 20 answers in 20 sessions)", async () => {
    const count = countVerifies();
    const w = await answersWorld('on', { locked: true });
    await seedDistinct(w, 20);
    const init = await signedInit(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW);
    count.reset();
    const res = await w.send('owner', '/api/state', init);
    expect(res.status).toBe(200);
    const body = (await res.json()) as StateBody;
    expect(count.raw() + count.der()).toBeLessThanOrEqual(SIGNATURES_PER_CALL);
    expect({ raw: count.raw(), der: count.der(), shown: body.yourAnswers.length, cut: body.yourAnswersCut }).toEqual({ raw: 8, der: 8, shown: 7, cut: true });
  });

  it('the same, off: the lock spends 3 (device key, switch, request); 6 answers fit', async () => {
    const count = countVerifies();
    const w = await answersWorld('off', { locked: true });
    await seedDistinct(w, 20);
    const init = await signedInit(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW);
    count.reset();
    const res = await w.send('owner', '/api/state', init);
    expect(res.status).toBe(200);
    const body = (await res.json()) as StateBody;
    expect(count.raw() + count.der()).toBeLessThanOrEqual(SIGNATURES_PER_CALL);
    expect({ raw: count.raw(), der: count.der(), shown: body.yourAnswers.length, cut: body.yourAnswersCut }).toEqual({ raw: 14, der: 1, shown: 6, cut: true });
  });

  it('a row cut by the budget is not cached false: the next call verifies the next 7, newest first, with no row lost between', async () => {
    const w = await answersWorld('on', { locked: true });
    const oldestFirst = await seedDistinct(w, 20);
    const newestFirst = oldestFirst.slice().reverse();
    const first = await stateOf(w);
    expect(first.yourAnswers.map((y) => y.id)).toEqual(newestFirst.slice(0, 7));
    const second = await stateOf(w);
    expect(second.yourAnswers.map((y) => y.id)).toEqual(newestFirst.slice(0, 14));
    expect(second.yourAnswersCut).toBe(true);
  });

  it('a row left over the budget is never listed and never counted as delivered', async () => {
    const w = await answersWorld('on', { locked: true });
    const oldestFirst = await seedDistinct(w, 20);
    const newestFirst = oldestFirst.slice().reverse();
    const state = await stateOf(w);
    expect(state.yourAnswers.map((y) => y.id)).toEqual(newestFirst.slice(0, 7));
    expect(state.yourAnswersCut).toBe(true);
    // The Mac's request has a budget of its own: 8 new rows. The 7 newest the page's call verified are in the shared cache, but the
    // Mac is given the oldest contiguous run only: never a row newer than one cut from the run.
    const mac = await macAnswers(w);
    expect(mac.answers.map((a) => a.id)).toEqual(oldestFirst.slice(0, 8));
    await postReceipts(w, mac.answers.map((a) => ({ id: a.id, state: 'picked-up', commit: null, reason: null })));
    expect(receiptCount(w, oldestFirst.slice(8))).toBe(0);
    expect(await macWaitingAnswers(w)).toBe(12);
  });

  it('a cold Mac-only call (no page call before it) is given exactly the oldest 8, and 12 stay waiting', async () => {
    const w = await answersWorld('on', { locked: true });
    const oldestFirst = await seedDistinct(w, 20);
    const mac = await macAnswers(w);
    expect(mac.answers.map((a) => a.id)).toEqual(oldestFirst.slice(0, 8));
    await postReceipts(w, mac.answers.map((a) => ({ id: a.id, state: 'picked-up', commit: null, reason: null })));
    expect(receiptCount(w, oldestFirst.slice(8))).toBe(0);
    expect(await macWaitingAnswers(w)).toBe(12);
  });

  it('the request verify is counted: with a budget of 2 and the session chain cached, the gate passes and 1 is left', async () => {
    const w = await answersWorld('on', { locked: true });
    const env = {
      ANSWERS: 'on',
      ANSWER_KEY: w.chains.answerKeyText(),
      SITE_HOST: HOST,
      PROJECT: P,
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD_SITE: AUD_SITE,
      READERS: 'owner=owner@example.test',
    };
    const s = await readSettingsChecked(env, passkey.webcryptoSha256);
    expect(s.answers).not.toBeNull();
    const k = JSON.parse(w.chains.answerKeyText())[0] as { fingerprint: string; spki: string };
    const spki = base64urlDecode(k.spki);
    expect(spki).not.toBeNull();
    const trust: Trust = { spki: spki as Uint8Array, fingerprint: k.fingerprint, hostname: HOST, project: P };
    const c = { sha256: passkey.webcryptoSha256, verifyDer: passkey.webcryptoVerifyDer, verifyRaw: passkey.webcryptoVerifyRaw };
    const cache = newReverifyCache();
    const caller = { kind: 'reader' as const, reader: { label: 'owner', address: 'owner@example.test', owner: true } };
    const url = new URL(`https://${HOST}/api/state`);
    const answering = (budget?: ReturnType<typeof signatureBudget>) => {
      const verify = reverifier(w.db, trust, cache, c, budget);
      return { store: d1AnswerStore(w.db, verify), keys: verify, modeStore: () => d1AnswerStore(w.db, reverifier(w.db, trust, cache, c, budget)) };
    };
    const call = async (budget?: ReturnType<typeof signatureBudget>) => {
      const req = new Request(url, await signedInit(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW));
      return lockGate(req, url, caller, s, answering(budget), { now: () => NOW, verifyRaw: c.verifyRaw, sha256: c.sha256, ...(budget === undefined ? {} : { budget }) });
    };
    // Warm the cache: the session chain is verified here, with no budget.
    expect(await call()).toBeNull();
    const budget = signatureBudget(2);
    expect(await call(budget)).toBeNull();
    expect(budget.left()).toBe(1);
  });

  it('no statement joins switches to sessions (off, 20 in 20, cold)', async () => {
    const w = await answersWorld('off', { locked: true });
    await seedDistinct(w, 20);
    const init = await signedInit(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW);
    const res = await w.send('owner', '/api/state', init);
    expect(res.status).toBe(200);
    expect(w.log.filter((sql) => /JOIN sessions s ON s\.project = w\.project/.test(sql))).toEqual([]);
  });

  it('sessions are read once a round, only for rows that can fit: on, locked, cold reads 14 ids in 1 statement', async () => {
    const w = await answersWorld('on', { locked: true });
    await seedDistinct(w, 20);
    const reads = captureReads(w);
    await stateOf(w);
    expect(reads.sessions.map(idsOf)).toEqual([14]);
  });

  it('off, locked, cold: 13 ids in 1 statement, and one switches read naming only off sessions', async () => {
    const w = await answersWorld('off', { locked: true });
    await seedDistinct(w, 20);
    const reads = captureReads(w);
    await stateOf(w);
    expect(reads.sessions.map(idsOf)).toEqual([13]);
    expect(reads.switches).toHaveLength(1);
  });

  it('off, locked, cold, on and off sessions mixed: rounds of 13 then 7 ids, and every switches read gives only the off sessions\' switch', async () => {
    const w = await answersWorld('off', { locked: true });
    if (w.sw === null || w.device === null) throw new Error('an off world has a switch');
    // A mixed world: the odd sessions are on ones, each naming a real switch of its own that no off session names.
    const strays: string[] = [];
    for (let i = 0; i < 20; i++) {
      let made;
      if (i % 2 === 0) {
        made = await w.chains.offSession(idOf(5000 + i), w.sw, w.device);
      } else {
        const stray = await w.chains.offSwitch(idOf(6000 + i), w.device, { from: '2026-12-03T09:00:00Z' });
        put(w.raw, 'switches', stray);
        strays.push(stray.id);
        made = await w.chains.onSession(idOf(5000 + i), {}, { switch: stray.id });
      }
      put(w.raw, 'sessions', made.row);
      const at = new Date(BASE_AT + (i + 1) * 1000).toISOString();
      put(w.raw, 'answers', await w.chains.answer(idOf(300 + i), made.row, made.sessionKey, { item: 'v2-tap', text: `answer ${i}` }, { at }));
    }
    const reads = captureReads(w);
    await stateOf(w);
    // On sessions cost fewer signatures than off ones, so the 13 of the first round do not use the budget up: 7 more fit, in a second round.
    expect(reads.sessions.map(idsOf)).toEqual([13, 7]);
    expect(reads.switches).toHaveLength(reads.sessions.length);
    // Each switch statement, run as bound, gives the off sessions' switch at most, and none of the on sessions' strays.
    const given = reads.switches.map((binds, i) => (w.raw.prepare(reads.switchSql[i]!).all(...(binds as string[])) as { id: string }[]).map((r) => r.id));
    expect(given[0]).toEqual([w.sw.id]);
    const offSwitch = w.sw.id;
    for (const ids of given) expect(ids.every((id) => id === offSwitch)).toBe(true);
    expect(strays.some((id) => given.flat().includes(id))).toBe(false);
  });

  it('a warm list of 50 in 50 sessions (locked, every chain cached) is read in rounds of 15, 15, 15, 5 and shown whole', async () => {
    const w = await answersWorld('on', { locked: true });
    await seedDistinct(w, 50);
    for (let i = 0; i < 12; i++) await stateOf(w);
    const reads = captureReads(w);
    const body = await stateOf(w);
    expect(reads.sessions.map(idsOf)).toEqual([15, 15, 15, 5]);
    expect(body.yourAnswers).toHaveLength(50);
    expect(body.yourAnswersCut).toBe(false);
  });

  it("a signed, locked, cold 'on' state call makes SIGNATURES_PER_CALL + 1 verifies, exactly one of them Access's RSASSA-PKCS1-v1_5", async () => {
    const algorithms: string[] = [];
    const realVerify = crypto.subtle.verify.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'verify').mockImplementation((...args: Parameters<SubtleCrypto['verify']>) => {
      const a = args[0];
      algorithms.push(typeof a === 'string' ? a : a.name);
      return realVerify(...args);
    });
    const w = await answersWorld('on', { locked: true });
    await seedDistinct(w, 20);
    const init = await signedInit(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW);
    algorithms.length = 0;
    const res = await w.send('owner', '/api/state', init);
    expect(res.status).toBe(200);
    expect(algorithms).toHaveLength(SIGNATURES_PER_CALL + 1);
    expect(algorithms.filter((a) => a === 'RSASSA-PKCS1-v1_5')).toHaveLength(1);
  });

  it('a budget takes all or nothing, and refuses an n that is not a whole number of 0 or more', () => {
    const b = signatureBudget(3);
    expect(b.take(2)).toBe(true);
    expect(b.left()).toBe(1);
    expect(b.take(2)).toBe(false);
    expect(b.left()).toBe(1);
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(b.take(bad)).toBe(false);
    expect(b.left()).toBe(1);
    expect(b.take(0)).toBe(true);
    expect(b.take(1)).toBe(true);
    expect(b.left()).toBe(0);
    expect(signatureBudget().left()).toBe(SIGNATURES_PER_CALL);
    expect(SIGNATURES_PER_CALL).toBe(16);
  });
});
