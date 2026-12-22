// The tie between the page's held ask size (HELD_ASK_MAX) and the Worker's signature budget (SIGNATURES_PER_CALL):
// on a cold isolate, in the worst case, an ask of HELD_ASK_MAX ids always fits one call, and one more id does not.
import { afterEach, describe, expect, it, vi } from 'vitest';

// The page's modules listen on `window` as they load; this file runs in Node, where the Worker's own requests need Node's classes.
vi.hoisted(() => {
  const none = { addEventListener: () => {}, removeEventListener: () => {} };
  Object.assign(globalThis, { window: none, document: none });
});

import { madeUpKey } from '../../format/test-p256.ts';
import * as answersStore from '../src/answers-store.ts';
import * as passkey from '../src/passkey.ts';
import { SIGNATURES_PER_CALL } from '../src/answers-store.ts';
import { HELD_ASK_MAX, checkHeld, resetHoldState, useHold } from '../public/app/answer.js';
import { heldList, heldPut, useIdbFactory } from '../public/app/device-key.js';
import { answersWorld } from './answers-world.ts';
import { idOf, put } from './answer-chains.ts';
import { fakeIdb } from './fake-idb.ts';
import { MODES, fakeVisitKey } from './fake-hold.ts';
import { signedInit } from './lock-sign.ts';

const NOW = Date.parse('2026-12-03T10:05:00Z');
const BASE_AT = Date.parse('2026-12-03T10:00:00.000Z');
const HELD = '/api/answers/held';
const MIN = 60_000;
/** Each row's switch is older than the world's own, so the mode is asked of the world's switch, which the lock's session check has cached. */
const OLDER_SWITCH_FROM = '2026-12-03T08:00:00Z';

type World = Awaited<ReturnType<typeof answersWorld>>;

afterEach(() => {
  vi.restoreAllMocks();
  resetHoldState();
  useHold(null);
  useIdbFactory(null);
});

/** The reverify caches the Worker made, so a test can empty them: a cold isolate. */
function isolates(): { cold: () => void } {
  const real = answersStore.newReverifyCache;
  const made: Map<string, boolean>[] = [];
  vi.spyOn(answersStore, 'newReverifyCache').mockImplementation(() => {
    const c = real();
    made.push(c);
    return c;
  });
  return {
    cold: () => {
      // The spy must have caught the Worker's cache, or `cold` would clear nothing and every ask would run warm.
      expect(made.length, 'the reverify cache was caught').toBeGreaterThan(0);
      made.forEach((c) => c.clear());
    },
  };
}

/**
 * The worst-case rows, off: `n` honest old-shape answers, each in a session of its own under a switch of its own, so every
 * row's chain is 3 signatures. Returns the ids, newest first.
 */
async function seedWorst(w: World, n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const device = await madeUpKey();
    const sw = await w.chains.offSwitch(idOf(7000 + i), device, { from: OLDER_SWITCH_FROM });
    put(w.raw, 'switches', sw);
    const { row, sessionKey } = await w.chains.offSession(idOf(8000 + i), sw, device);
    put(w.raw, 'sessions', row);
    const at = new Date(BASE_AT + (i + 1) * 1000).toISOString();
    const a = await w.chains.answer(idOf(300 + i), row, sessionKey, { item: 'v2-tap', text: `answer ${i}` }, { at });
    put(w.raw, 'answers', a);
    ids.push(a.id);
  }
  return ids.reverse();
}

/** One held ask, signed by the world's session, through the lock, on an isolate with nothing cached. */
async function askCold(w: World, iso: { cold: () => void }, ids: string[]): Promise<{ status: number; held: string[] | null }> {
  iso.cold();
  const body = JSON.stringify({ ids });
  const res = await w.send('owner', HELD, await signedInit(w.sessionKey, w.session.id, 'POST', HELD, body, NOW));
  const text = await res.text();
  return { status: res.status, held: res.status === 200 ? (JSON.parse(text) as { held: string[] }).held : null };
}

describe('HELD_ASK_MAX and SIGNATURES_PER_CALL are tied', () => {
  it('off, worst-case rows, a cold isolate for every ask: an ask of exactly HELD_ASK_MAX ids always answers 200 with all of them', async () => {
    const iso = isolates();
    const w = await answersWorld('off', { locked: true });
    const newestFirst = await seedWorst(w, HELD_ASK_MAX * 2);
    // Every window of HELD_ASK_MAX ids in the order the page asks them, each on a cold isolate.
    for (let from = 0; from + HELD_ASK_MAX <= newestFirst.length; from++) {
      const ids = newestFirst.slice(from, from + HELD_ASK_MAX);
      const r = await askCold(w, iso, ids);
      expect(r.status, `ids ${from} to ${from + HELD_ASK_MAX}`).toBe(200);
      expect(r.held, `ids ${from} to ${from + HELD_ASK_MAX}`).toEqual(ids);
    }
  });

  it("the lock's worst, 4 signatures (its off session's 2, a different latest off switch's 1, the request's 1): an ask of exactly HELD_ASK_MAX worst-case ids still answers 200 cold, and one more is busy", async () => {
    const iso = isolates();
    // Every signature check is a take of the request's budget; the verifiers are counted, installed before the world captures them.
    const raw = vi.spyOn(passkey, 'webcryptoVerifyRaw');
    const der = vi.spyOn(passkey, 'webcryptoVerifyDer');
    const verifies = (): number => raw.mock.calls.length + der.mock.calls.length;
    const w = await answersWorld('off', { locked: true });
    // A newer off switch, signed before the session began, under a device key of its own: the current mode is asked of it, not of the session's own switch.
    const sw = await w.chains.offSwitch(idOf(6000), await madeUpKey(), { from: '2026-12-03T09:30:00Z' });
    put(w.raw, 'switches', sw);
    const newestFirst = await seedWorst(w, HELD_ASK_MAX + 1);
    expect(SIGNATURES_PER_CALL).toBe(4 + HELD_ASK_MAX * 3);
    const spent = async (ids: string[]): Promise<number> => {
      raw.mockClear();
      der.mockClear();
      expect((await askCold(w, iso, ids)).status).toBe(200);
      return verifies();
    };
    const ids = newestFirst.slice(0, HELD_ASK_MAX);
    // The call takes exactly the whole budget; each worst-case row costs 3, so the lock's own takes are the rest.
    const one = await spent(ids.slice(0, 1));
    const all = await spent(ids);
    expect(all).toBe(SIGNATURES_PER_CALL);
    expect(all - one).toBe(3 * (HELD_ASK_MAX - 1));
    expect(one - 3).toBe(4);
    const r = await askCold(w, iso, ids);
    expect(r.status).toBe(200);
    expect(r.held).toEqual(ids);
    expect((await askCold(w, iso, newestFirst)).status).toBe(503);
  });

  it('and one id more does not fit: busy, so the pair of constants cannot drift apart unseen', async () => {
    const iso = isolates();
    const w = await answersWorld('off', { locked: true });
    const newestFirst = await seedWorst(w, HELD_ASK_MAX + 1);
    const r = await askCold(w, iso, newestFirst.slice(0, HELD_ASK_MAX + 1));
    expect(r.status).toBe(503);
    expect(SIGNATURES_PER_CALL).toBeGreaterThan(0);
  });

  it("20 ids resolve in one pass of the page's chunk loop, a cold isolate on every ask", async () => {
    const iso = isolates();
    const w = await answersWorld('off', { locked: true });
    const COUNT = 20;
    const newestFirst = await seedWorst(w, COUNT);
    const idb = fakeIdb();
    useIdbFactory(idb.factory);
    resetHoldState();
    const statuses: number[] = [];
    const fetcher = async (url: string, init?: { body?: unknown }): Promise<unknown> => {
      expect(url).toBe(HELD);
      const ids = (JSON.parse(String(init?.body)) as { ids: string[] }).ids;
      expect(ids.length).toBeLessThanOrEqual(HELD_ASK_MAX);
      const r = await askCold(w, iso, ids);
      statuses.push(r.status);
      return { ok: r.status === 200, status: r.status, type: 'basic', json: async () => ({ held: r.held }) };
    };
    useHold({ fetcher, visitKey: fakeVisitKey(MODES[0]!), answeringChanged: () => {} });
    // Old-shape records, each older than the hold and the grace, each for an item of its own.
    for (let i = 0; i < COUNT; i++) {
      await heldPut({ id: newestFirst[i] as string, item: `item-${i + 1}`, choice: 'proposed', text: `answer ${i}`, at: Date.now() - (10 + i) * MIN, state: 'sending' });
    }
    await checkHeld();
    // One pass: every chunk answered 200 and every record was named, so each was settled and deleted (none kept for W31).
    expect(statuses).toEqual(Array.from({ length: Math.ceil(COUNT / HELD_ASK_MAX) }, () => 200));
    expect(await heldList()).toHaveLength(0);
  });
});
