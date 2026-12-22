// POST /api/answers/held under the signature budget: an ask the budget cut says busy, never a partial answer.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as passkey from '../src/passkey.ts';
import { SIGNATURES_PER_CALL } from '../src/answers-store.ts';
import { MODES, answersWorld } from './answers-world.ts';
import { idOf, put } from './answer-chains.ts';
import { signedInit } from './lock-sign.ts';

const NOW = Date.parse('2026-12-03T10:05:00Z');
const BASE_AT = Date.parse('2026-12-03T10:00:00.000Z');
const HELD = '/api/answers/held';
const ASKED = 20;
/** The most asks a cold ask of 20 ids may need at the smallest budget (8 rows a call), and one more. */
const MAX_ASKS = Math.ceil(ASKED / 8) + 1;

type World = Awaited<ReturnType<typeof answersWorld>>;

/** `n` honest answers, each in a session of its own, each a second after the one before. Returns the ids, newest first. */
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
  return ids.reverse();
}

afterEach(() => vi.restoreAllMocks());

describe.each(MODES)('POST /api/answers/held, a cold ask of 20 ids, %s', (mode) => {
  it('is busy while the budget cuts it, never a partial list; repeated asks converge to the full answer within the bound', async () => {
    const w = await answersWorld(mode);
    const ids = await seedDistinct(w, ASKED);
    const seen: { status: number; text: string }[] = [];
    for (let ask = 0; ask < MAX_ASKS; ask++) {
      const res = await w.call('owner', 'POST', HELD, { ids });
      const text = await res.text();
      seen.push({ status: res.status, text });
      if (res.status === 200) break;
    }
    // The first ask cannot verify all 20 chains: busy, with the body the route already uses for a failed read.
    expect(seen[0]).toEqual({ status: 503, text: '{"error":"busy"}' });
    // Every ask is either busy or the whole answer: no 200 with some of the ids.
    for (const s of seen) {
      if (s.status === 200) expect((JSON.parse(s.text) as { held: string[] }).held).toEqual(ids);
      else expect(s).toEqual({ status: 503, text: '{"error":"busy"}' });
    }
    // The work done before a 503 is kept: the asks converge within the bound.
    expect(seen[seen.length - 1]?.status, `statuses ${seen.map((s) => s.status).join(', ')}`).toBe(200);
    expect(seen.length).toBeLessThanOrEqual(MAX_ASKS);
    expect(seen.length).toBeGreaterThan(1);
  });
});

describe('POST /api/answers/held through the lock', () => {
  it("a signed held call that ends in a 503 makes at most SIGNATURES_PER_CALL verifies: the gate's request verify counts", async () => {
    const raw = vi.spyOn(passkey, 'webcryptoVerifyRaw');
    const der = vi.spyOn(passkey, 'webcryptoVerifyDer');
    const w = await answersWorld('on', { locked: true });
    const ids = await seedDistinct(w, ASKED);
    const body = JSON.stringify({ ids });
    const init = await signedInit(w.sessionKey, w.session.id, 'POST', HELD, body, NOW);
    raw.mockClear();
    der.mockClear();
    const res = await w.send('owner', HELD, init);
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"error":"busy"}');
    const total = raw.mock.calls.length + der.mock.calls.length;
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(SIGNATURES_PER_CALL);
  });
});
