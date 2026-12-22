// The signature budget's guards: a link verified past what was reserved is refused (never false, never cached), the fresh
// passkey checks of the switch and session routes count in it, and the paths that read a cut as false run first.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_ID_RE, base64urlEncode, certJson, switchJson, waitJson } from '../../format/contract.js';
import { madeUpKey, signRaw } from '../../format/test-p256.ts';
import { base64urlDecode } from '../../format/contract.js';
import * as passkey from '../src/passkey.ts';
import * as answersStore from '../src/answers-store.ts';
import { SIGNATURES_PER_CALL, d1AnswerStore, newReverifyCache, reverifier, signatureBudget, yoursCut } from '../src/answers-store.ts';
import type { SignatureBudget, Trust } from '../src/answers-store.ts';
import { answersWorld } from './answers-world.ts';
import { HOST, P, idOf, put } from './answer-chains.ts';
import { assertionOver } from './fake-switch.ts';
import { signedInit } from './lock-sign.ts';

const NOW = Date.parse('2026-12-03T10:05:00Z');
const BASE_AT = Date.parse('2026-12-03T10:00:00.000Z');
/** The most the lock can spend before any path of a request: the request's own check, the session's, and an off session's switch. */
const LOCK_WORST = 3;

type World = Awaited<ReturnType<typeof answersWorld>>;

const realDer = passkey.webcryptoVerifyDer;
const realRaw = passkey.webcryptoVerifyRaw;

afterEach(() => vi.restoreAllMocks());

function countVerifies(): { total: () => number } {
  const raw = vi.spyOn(passkey, 'webcryptoVerifyRaw');
  const der = vi.spyOn(passkey, 'webcryptoVerifyDer');
  return { total: () => raw.mock.calls.length + der.mock.calls.length };
}

/** A store and a reverifier over the world's database, under its trusted key. */
function storeOf(w: World, cache: answersStore.ReverifyCache, budget?: SignatureBudget) {
  const k = JSON.parse(w.chains.answerKeyText())[0] as { fingerprint: string; spki: string };
  const spki = base64urlDecode(k.spki) as Uint8Array;
  const trust: Trust = { spki, fingerprint: k.fingerprint, hostname: HOST, project: P };
  const c = { sha256: passkey.webcryptoSha256, verifyDer: passkey.webcryptoVerifyDer, verifyRaw: passkey.webcryptoVerifyRaw };
  return d1AnswerStore(w.db, reverifier(w.db, trust, cache, c, budget));
}

describe('a link verified past what was reserved is refused', () => {
  it('the session link evicted between the reserve and the verify: the row is past (not false, not cached), and the verifies stay within the budget', async () => {
    const count = countVerifies();
    const w = await answersWorld('on');
    const cache = newReverifyCache();
    const older = await w.chains.answer(idOf(300), w.session, w.sessionKey, { item: 'v2-tap', text: 'older' }, { at: new Date(BASE_AT + 1000).toISOString() });
    put(w.raw, 'answers', older);
    // Warm the cache: the older answer and the session are verified with no budget.
    expect((await storeOf(w, cache).yours(P, 50)).map((r) => r.id)).toEqual([older.id]);
    const newer = await w.chains.answer(idOf(301), w.session, w.sessionKey, { item: 'v2-tap', text: 'newer' }, { at: new Date(BASE_AT + 2000).toISOString() });
    put(w.raw, 'answers', newer);

    // A budget of 1: the newer answer's own check. The session link is cached, so 1 is reserved; then the cache loses it.
    const real = signatureBudget(1);
    const evicting: SignatureBudget = {
      take(n) {
        const ok = real.take(n);
        if (ok && n > 0) cache.clear();
        return ok;
      },
      left: () => real.left(),
    };
    const before = count.total();
    const store = storeOf(w, cache, evicting);
    const rows = await store.yours(P, 50);
    expect(count.total() - before, 'verifies made against a budget of 1').toBeLessThanOrEqual(1);
    expect(rows.map((r) => r.id)).toEqual([]);
    expect(await yoursCut(store, P, 50)).toBe(true);

    // Never cached false: the next call, with room, lists both rows.
    const next = await storeOf(w, cache, signatureBudget()).yours(P, 50);
    expect(next.map((r) => r.id)).toEqual([newer.id, older.id]);
  });
});

describe('the fresh passkey checks count in the request budget', () => {
  /** A real budget of `max`, given to the next request; the takes of the request are returned. */
  function giveBudget(max: number): { left: () => number } {
    const real = answersStore.signatureBudget;
    let made: SignatureBudget | null = null;
    vi.spyOn(answersStore, 'signatureBudget').mockImplementation(() => (made = real(max)));
    return { left: () => (made === null ? -1 : made.left()) };
  }

  async function switchUse(w: World) {
    const deviceKey = base64urlEncode((await madeUpKey()).raw65);
    const begun = await w.call('owner', 'POST', '/api/answering/switch/begin', { to: 'off', deviceKey });
    expect(begun.status).toBe(201);
    const kept = (await begun.json()) as { switch: string; from: string };
    expect(kept.switch).toMatch(ANSWER_ID_RE);
    const a = await assertionOver(w.chains, switchJson({ switch: kept.switch, project: P, to: 'off', deviceKey, from: kept.from }));
    return { id: kept.switch, body: { switch: kept.switch, ...a } };
  }

  const usedAt = (w: World, id: string): string | null => (w.raw.prepare('SELECT used_at FROM switches WHERE id = ?').get(id) as { used_at: string | null }).used_at;

  it('switch use: an empty budget answers 503 busy and uses nothing; a budget of 1 passes and spends it', async () => {
    const w = await answersWorld('on', { env: { CHECK_OFF: 'on' } });
    const { id, body } = await switchUse(w);
    const empty = giveBudget(0);
    const busy = await w.call('owner', 'POST', '/api/answering/switch', body);
    expect(busy.status).toBe(503);
    expect(await busy.text()).toBe('{"error":"busy"}');
    expect(usedAt(w, id)).toBeNull();
    expect(empty.left()).toBe(0);
    vi.restoreAllMocks();
    const one = giveBudget(1);
    const ok = await w.call('owner', 'POST', '/api/answering/switch', body);
    expect(ok.status).toBe(204);
    expect(one.left()).toBe(0);
    expect(usedAt(w, id)).not.toBeNull();
  });

  it('wait use: an empty budget answers 503 busy, makes no verify and uses nothing; a budget of 1 passes and spends it', async () => {
    const w = await answersWorld('on');
    const begun = await w.call('owner', 'POST', '/api/answering/wait/begin', { seconds: 10, from: 60 });
    expect(begun.status).toBe(200);
    const got = (await begun.json()) as { wait: string; from: string };
    const a = await assertionOver(w.chains, waitJson({ wait: got.wait, project: P, seconds: 10, from: got.from }));
    const body = { wait: got.wait, ...a };
    const count = countVerifies();
    const empty = giveBudget(0);
    const busy = await w.call('owner', 'POST', '/api/answering/wait', body);
    expect(busy.status).toBe(503);
    expect(await busy.text()).toBe('{"error":"busy"}');
    expect(count.total()).toBe(0);
    expect(empty.left()).toBe(0);
    vi.restoreAllMocks();
    const one = giveBudget(1);
    const ok = await w.call('owner', 'POST', '/api/answering/wait', body);
    expect(ok.status).toBe(204);
    expect(one.left()).toBe(0);
  });

  it("a signed, locked wait use makes no verify outside the budget except Access's", async () => {
    const w = await answersWorld('on', { locked: true });
    const post = async (path: string, body: object) => {
      const text = JSON.stringify(body);
      return w.send('owner', path, await signedInit(w.sessionKey, w.session.id, 'POST', path, text, NOW));
    };
    const begun = await post('/api/answering/wait/begin', { seconds: 10, from: 60 });
    expect(begun.status).toBe(200);
    const got = (await begun.json()) as { wait: string; from: string };
    const a = await assertionOver(w.chains, waitJson({ wait: got.wait, project: P, seconds: 10, from: got.from }));
    const algorithms: string[] = [];
    const realVerify = crypto.subtle.verify.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'verify').mockImplementation((...args: Parameters<SubtleCrypto['verify']>) => {
      const alg = args[0];
      algorithms.push(typeof alg === 'string' ? alg : alg.name);
      return realVerify(...args);
    });
    const budget = giveBudget(SIGNATURES_PER_CALL);
    const path = '/api/answering/wait';
    const used = await w.send('owner', path, { ...(await signedInit(w.sessionKey, w.session.id, 'POST', path, JSON.stringify({ wait: got.wait, ...a }), NOW)) });
    expect(used.status).toBe(204);
    const ours = algorithms.filter((alg) => alg !== 'RSASSA-PKCS1-v1_5').length;
    expect(algorithms.length - ours).toBe(1);
    expect(ours).toBe(SIGNATURES_PER_CALL - budget.left());
  });

  it('session start (on): an empty budget answers 503 busy and starts nothing; a budget of 1 passes and spends it', async () => {
    const w = await answersWorld('on');
    const begun = await w.call('owner', 'POST', '/api/answering/begin', {});
    expect(begun.status).toBe(201);
    const { session, from, until } = (await begun.json()) as { session: string; from: string; until: string };
    const publicKey = base64urlEncode((await madeUpKey()).raw65);
    const a = await assertionOver(w.chains, certJson({ session, project: P, mode: 'on', publicKey, from, until }));
    const body = { session, publicKey, ...a };
    const startedAt = (): string | null => (w.raw.prepare('SELECT started_at FROM sessions WHERE id = ?').get(session) as { started_at: string | null }).started_at;
    const empty = giveBudget(0);
    const busy = await w.call('owner', 'POST', '/api/answering/start', body);
    expect(busy.status).toBe(503);
    expect(await busy.text()).toBe('{"error":"busy"}');
    expect(startedAt()).toBeNull();
    expect(empty.left()).toBe(0);
    vi.restoreAllMocks();
    const one = giveBudget(1);
    const ok = await w.call('owner', 'POST', '/api/answering/start', body);
    expect(ok.status).toBe(204);
    expect(one.left()).toBe(0);
    expect(startedAt()).not.toBeNull();
  });
});

describe('a switch is remembered only for an off session', () => {
  it("an on session that names a switch in round 1 does not hide that switch from an off session in round 2", async () => {
    const w = await answersWorld('off');
    if (w.sw === null || w.device === null) throw new Error('an off world has a switch');
    const cache = newReverifyCache();
    // The newest 8 sessions are on ones, the first of them carrying the off session's switch: they fill round 1, which reads no off session.
    for (let i = 0; i < 8; i++) {
      const { row, sessionKey } = await w.chains.onSession(idOf(5100 + i), {}, i === 0 ? { switch: w.sw.id } : {});
      put(w.raw, 'sessions', row);
      put(w.raw, 'answers', await w.chains.answer(idOf(310 + i), row, sessionKey, { item: 'v2-tap', text: `on ${i}` }, { at: new Date(BASE_AT + (20 - i) * 1000).toISOString() }));
    }
    const off = await w.chains.offSession(idOf(5200), w.sw, w.device);
    put(w.raw, 'sessions', off.row);
    const kept = await w.chains.answer(idOf(330), off.row, off.sessionKey, { item: 'v2-tap', text: 'off' }, { at: new Date(BASE_AT + 1000).toISOString() });
    put(w.raw, 'answers', kept);
    // Warm the cache with no budget, so the measured call spends nothing and its rounds are 8 sessions each.
    const warm = (await storeOf(w, cache).yours(P, 50)).map((r) => r.id);
    expect(warm).toContain(kept.id);
    const shown = (await storeOf(w, cache, signatureBudget(8)).yours(P, 50)).map((r) => r.id);
    expect(shown).toContain(kept.id);
  });
});

describe('the paths that read a cut budget as false run with what they need still left', () => {
  /** Each take and each verify of the request, in the order they happen. */
  const events: string[] = [];
  /**
   * Every take of the request's budget, in order, with what was left before it and whether it was given. The budget is
   * spent down by `prior` first, the most the code ahead of the path can have spent.
   */
  function takesOf(prior: number): { n: number; left: number; ok: boolean }[] {
    const real = answersStore.signatureBudget;
    const takes: { n: number; left: number; ok: boolean }[] = [];
    vi.spyOn(answersStore, 'signatureBudget').mockImplementation((max?: number) => {
      const b = real(max);
      if (prior > 0) expect(b.take(prior)).toBe(true);
      return {
        take(n) {
          const left = b.left();
          const ok = b.take(n);
          if (n > 0) {
            takes.push({ n, left, ok });
            events.push('take');
          }
          return ok;
        },
        left: () => b.left(),
      };
    });
    return takes;
  }
  /** The path's takes all fit, with its whole need left before the first. */
  function expectFits(takes: { n: number; left: number; ok: boolean }[], need: number, prior: number): void {
    expect(takes.length).toBeGreaterThan(0);
    expect(takes.every((t) => t.ok), JSON.stringify(takes)).toBe(true);
    expect(takes.reduce((s, t) => s + t.n, 0), JSON.stringify(takes)).toBe(need);
    expect(takes[0]?.left, JSON.stringify(takes)).toBe(SIGNATURES_PER_CALL - prior);
    expect(SIGNATURES_PER_CALL - prior).toBeGreaterThanOrEqual(need);
  }

  it('currentMode (off, a cold switch): asked first, after the most the lock can spend, with its 1 left', async () => {
    const w = await answersWorld('off');
    const takes = takesOf(LOCK_WORST);
    const res = await w.call('owner', 'GET', '/api/state');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { answering: { mode: string } }).answering.mode).toBe('off');
    expectFits(takes, 1, LOCK_WORST);
  });

  it('sessionVerdict (the lock, off, cold): the first spend of the request, 2 for the session chain then 1 for the request', async () => {
    const w = await answersWorld('off', { locked: true });
    const init = await signedInit(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW);
    const takes = takesOf(0);
    const res = await w.send('owner', '/api/state', init);
    expect(res.status).toBe(200);
    expect(takes.slice(0, 2).map((t) => ({ n: t.n, left: t.left, ok: t.ok }))).toEqual([
      { n: 2, left: SIGNATURES_PER_CALL, ok: true },
      { n: 1, left: SIGNATURES_PER_CALL - 2, ok: true },
    ]);
    expect(takes.every((t) => t.ok)).toBe(true);
  });

  it('postAnswer (off, a cold answer, session and switch): after the most the lock can spend, with its whole chain left', async () => {
    const w = await answersWorld('off');
    const id = idOf(800);
    w.issue(id, 'v2-tap');
    const body = await w.signed(id, 'v2-tap', 'proposed', 'No, email only.');
    const takes = takesOf(LOCK_WORST);
    const res = await w.call('owner', 'POST', '/api/answers', body);
    expect(res.status).toBe(201);
    expectFits(takes, 3, LOCK_WORST);
  });

  it('session start (on): an open route, the lock spends nothing before it; its fresh passkey check has 1 left', async () => {
    const w = await answersWorld('on');
    const begun = await w.call('owner', 'POST', '/api/answering/begin', {});
    const { session, from, until } = (await begun.json()) as { session: string; from: string; until: string };
    const publicKey = base64urlEncode((await madeUpKey()).raw65);
    const a = await assertionOver(w.chains, certJson({ session, project: P, mode: 'on', publicKey, from, until }));
    const takes = takesOf(0);
    const res = await w.call('owner', 'POST', '/api/answering/start', { session, publicKey, ...a });
    expect(res.status).toBe(204);
    expectFits(takes, 1, 0);
  });

  it('session start (off): an open route; the mode read (a cold switch, 1) and the candidate chain (1) each have what they need left', async () => {
    const real = answersStore.newReverifyCache;
    const caches: Map<string, boolean>[] = [];
    events.length = 0;
    // The switch is a passkey (DER) check; the session's own is a device-key (raw) check.
    vi.spyOn(passkey, 'webcryptoVerifyDer').mockImplementation(async (...a) => (events.push('der'), realDer(...a)));
    vi.spyOn(passkey, 'webcryptoVerifyRaw').mockImplementation(async (...a) => (events.push('raw'), realRaw(...a)));
    vi.spyOn(answersStore, 'newReverifyCache').mockImplementation(() => {
      const c = real();
      caches.push(c);
      return c;
    });
    const w = await answersWorld('off');
    const begun = await w.call('owner', 'POST', '/api/answering/begin', {});
    expect(begun.status).toBe(201);
    const { session, from } = (await begun.json()) as { session: string; from: string };
    const publicKey = base64urlEncode((await madeUpKey()).raw65);
    const cert = certJson({ session, project: P, mode: 'off', publicKey, from, until: '-' });
    const deviceSignature = base64urlEncode(await signRaw(w.device!, new TextEncoder().encode(cert)));
    // The begin warmed the switch; a cold isolate asks for the start.
    expect(caches.length).toBeGreaterThan(0);
    caches.forEach((c) => c.clear());
    events.length = 0;
    const takes = takesOf(0);
    const res = await w.call('owner', 'POST', '/api/answering/start', { session, publicKey, deviceKey: base64urlEncode(w.device!.raw65), deviceSignature });
    expect(res.status).toBe(204);
    // currentMode verifies the switch (1); the candidate chain then needs its own signature only (the switch is cached): 1.
    expect(takes.map((t) => t.n)).toEqual([1, 1]);
    expectFits(takes, 2, 0);
    // The order: the mode's switch check (take, then the passkey verify) runs before the candidate chain (take, then the device-key verify).
    expect(events).toEqual(['take', 'der', 'take', 'raw']);
  });
});
