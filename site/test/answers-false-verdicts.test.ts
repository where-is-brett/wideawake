// A chain found false is cached false, like a true one, under the same whole-row key: a false row costs the budget
// once per isolate, so a live mark past the budget heals on the next call. A throw is never cached. The batch read
// fails closed on an element with no results, and reads nothing more once closed.
import { describe, expect, it, vi } from 'vitest';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';

// A transient engine fault: while `fault.left` is above 0, the Worker's verifyDer throws, once per count.
const fault = vi.hoisted(() => ({ left: 0 }));
vi.mock('../src/passkey.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/passkey.ts')>();
  return {
    ...real,
    webcryptoVerifyDer: async (...a: Parameters<typeof real.webcryptoVerifyDer>) => {
      if (fault.left > 0) {
        fault.left--;
        throw new Error('transient engine fault');
      }
      return real.webcryptoVerifyDer(...a);
    },
  };
});
import { REVERIFY_CACHE_MAX, cachePut, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { AnswerRow, ChainCrypto } from '../src/answers-store.ts';
import { answersD1 } from './answers-d1.ts';
import { flipByte, idOf, makeChains, put } from './answer-chains.ts';
import { MODES, answersWorld } from './answers-world.ts';

type World = Awaited<ReturnType<typeof answersWorld>>;
type StateBody = { liveAnswers: { item: string; at: string }[]; yourAnswers: { id: string; item: string }[]; yourAnswersCut: unknown };

const HONEST = ['q-h1', 'q-h2', 'q-h3', 'q-h4', 'q-h5'];

async function state(w: World): Promise<StateBody> {
  const r = await w.call('owner', 'GET', '/api/state');
  expect(r.status).toBe(200);
  return JSON.parse(await r.text()) as StateBody;
}
const marks = (b: StateBody): string[] => b.liveAnswers.map((l) => l.item).sort();

/** The most calls a heal may take: 20 false rows at 8 rows a call (the signature budget of 16, 2 a row), and one more. */
const HEAL_BOUND = Math.ceil(20 / 8) + 1;
/** On any call, Your answers holds only honest rows, newest first, as far as they are verified: no false row, nothing unverified. */
function shownOk(b: StateBody, label: string): void {
  const items = b.yourAnswers.map((y) => y.item);
  expect(items, label).toEqual(HONEST.slice().reverse().slice(0, items.length));
}
const healed = (b: StateBody): boolean => JSON.stringify(marks(b)) === JSON.stringify(HONEST) && b.yourAnswersCut === false;
/** Calls /api/state, from `b` (the call just made), until healed or the bound is reached; every call is checked by `shownOk`. */
async function healUp(w: World, b: StateBody): Promise<StateBody> {
  let last = b;
  for (let call = 2; call <= HEAL_BOUND && !healed(last); call++) {
    last = await state(w);
    shownOk(last, 'call ' + call);
  }
  return last;
}
/** The heal's end state: the marks are the honest five, Your answers holds them, newest first, and is not cut. */
function expectHealed(b: StateBody, label: string): void {
  expect(healed(b), `not healed within ${HEAL_BOUND} calls: ${label}`).toBe(true);
  expect(marks(b), label).toEqual(HONEST);
  expect(b.yourAnswers.map((y) => y.item), label).toEqual(HONEST.slice().reverse());
  expect(b.yourAnswersCut, label).toBe(false);
}

/** One answer to `item` at `at`, in a session of its own (`n` picks the ids); false when its text is changed after signing. */
async function row(w: World, n: number, item: string, at: string, honest: boolean): Promise<void> {
  const made = w.session.mode === 'on' ? await w.chains.onSession(idOf(100 + n)) : await w.chains.offSession(idOf(100 + n), w.sw!, w.device!);
  put(w.raw, 'sessions', made.row);
  const a = await w.chains.answer(idOf(300 + n), made.row, made.sessionKey, { item }, { at });
  put(w.raw, 'answers', honest ? a : { ...a, text: 'changed' });
}
const second = (base: string, s: number): string => new Date(Date.parse(base) + s * 1000).toISOString();

/** Five honest answers to q-h1 to q-h5, just after 10:00. */
async function honestRows(w: World): Promise<void> {
  for (let i = 1; i <= 5; i++) await row(w, i, `q-h${i}`, second('2026-12-03T10:00:00.000Z', i + 1), true);
}
/** One false row to q-x, older than every other row, and 20 false rows above it, dated in the future or in the past. */
async function falseRows(w: World, dated: 'future' | 'past'): Promise<void> {
  await row(w, 0, 'q-x', '2026-12-03T10:00:01.000Z', false);
  const base = dated === 'future' ? '2027-01-01T00:00:00.000Z' : '2026-12-03T10:01:00.000Z';
  for (let i = 6; i < 26; i++) await row(w, i, `q-p${i}`, second(base, i), false);
}

describe.each(MODES)('a false verdict is cached, %s', { timeout: 300_000 }, (mode) => {
  for (const dated of ['future', 'past'] as const) {
    it(`cold, 20 false rows dated in the ${dated} above an older false row: the mark on q-x is kept for one call, then heals, and Your answers fills`, async () => {
      const w = await answersWorld(mode);
      await honestRows(w);
      await falseRows(w, dated);
      const first = await state(w);
      expect(marks(first)).toContain('q-x');
      shownOk(first, 'call 1');
      const b = await healUp(w, first);
      expectHealed(b, 'healed');
      // And it stays healed.
      for (let call = 0; call < 2; call++) expectHealed(await state(w), 'after ' + (call + 1) + ' more');
    });

    it(`warm, 20 false rows dated in the ${dated} planted after the honest rows were verified: the mark on q-x heals on the next call`, async () => {
      const w = await answersWorld(mode);
      await honestRows(w);
      const before = await state(w);
      expect(before.yourAnswers).toHaveLength(5);
      await falseRows(w, dated);
      const first = await state(w);
      expect(marks(first)).toContain('q-x');
      shownOk(first, 'call 1');
      const b = await healUp(w, first);
      expectHealed(b, 'healed');
      for (let call = 0; call < 2; call++) expectHealed(await state(w), 'after ' + (call + 1) + ' more');
    });
  }
});

describe('the cache bound holds with false verdicts in it', () => {
  it('false verdicts count toward REVERIFY_CACHE_MAX and are dropped oldest first, like true ones', () => {
    const cache = newReverifyCache();
    cachePut(cache, 'true-first');
    for (let i = 0; i < REVERIFY_CACHE_MAX; i++) cachePut(cache, 'false' + i, false);
    expect(cache.size).toBe(REVERIFY_CACHE_MAX);
    expect(cache.has('true-first')).toBe(false);
    expect(cache.get('false0')).toBe(false);
    cachePut(cache, 'false' + REVERIFY_CACHE_MAX, false);
    expect(cache.size).toBe(REVERIFY_CACHE_MAX);
    expect(cache.has('false0')).toBe(false);
    expect(cache.get('false' + REVERIFY_CACHE_MAX)).toBe(false);
    cachePut(cache, 'true-last');
    expect(cache.size).toBe(REVERIFY_CACHE_MAX);
    expect(cache.get('true-last')).toBe(true);
  });
});

describe('the reverifier caches a false chain, never a throw', () => {
  async function world() {
    const ch = await makeChains();
    const t = answersD1();
    const { row: s, sessionKey } = await ch.onSession(idOf(1));
    put(t.raw, 'sessions', s);
    const a = await ch.answer(idOf(2), s, sessionKey);
    return { ch, ...t, a };
  }
  function counting(o: { throwOn?: string } = {}) {
    const n = { der: 0, raw: 0 };
    const c: ChainCrypto = {
      sha256: async (b) => {
        if (o.throwOn !== undefined && new TextDecoder().decode(b).startsWith(o.throwOn)) throw new Error('digest failed');
        return webcryptoSha256(b);
      },
      verifyDer: async (k, d, m) => (n.der++, webcryptoVerifyDer(k, d, m)),
      verifyRaw: async (k, s, m) => (n.raw++, webcryptoVerifyRaw(k, s, m)),
    };
    return { c, n };
  }

  it('a false chain is checked once: the next reverifier on the same cache answers false with no signature checked', async () => {
    const w = await world();
    const bad: AnswerRow = { ...w.a, text: 'changed' };
    const cache = newReverifyCache();
    expect(await reverifier(w.db, w.ch.trust, cache, counting().c).chain(bad)).toBe(false);
    const { c, n } = counting();
    expect(await reverifier(w.db, w.ch.trust, cache, c).chain(bad)).toBe(false);
    expect(n).toEqual({ der: 0, raw: 0 });
  });

  /** An on session whose stored signature is broken, and an answer signed under its genuine key. */
  async function badSessionWorld() {
    const ch = await makeChains();
    const t = answersD1();
    const { row: s, sessionKey } = await ch.onSession(idOf(1));
    const bad = { ...s, signature: flipByte(s.signature as string) };
    put(t.raw, 'sessions', bad);
    const a = await ch.answer(idOf(2), s, sessionKey);
    return { ch, ...t, bad, a };
  }

  it('a link found false inside a chain is never cached true: the session checked on its own afterwards is still false', async () => {
    const w = await badSessionWorld();
    const cache = newReverifyCache();
    expect(await reverifier(w.db, w.ch.trust, cache, counting().c).chain(w.a)).toBe(false);
    expect([...cache.values()]).not.toContain(true);
    expect(await reverifier(w.db, w.ch.trust, cache, counting().c).chain(w.bad)).toBe(false);
  });

  it('a session found false at the top is not cached; the answer under it checks the session again and is false', async () => {
    const w = await badSessionWorld();
    const cache = newReverifyCache();
    expect(await reverifier(w.db, w.ch.trust, cache, counting().c).chain(w.bad)).toBe(false);
    const { c, n } = counting();
    expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(false);
    expect(n.der).toBe(1);
  });

  it('an answer row found false is cached false, even when its session is what failed: the next reverifier answers false with no signature checked', async () => {
    const w = await badSessionWorld();
    const cache = newReverifyCache();
    expect(await reverifier(w.db, w.ch.trust, cache, counting().c).chain(w.a)).toBe(false);
    expect(cache.size).toBe(1);
    expect([...cache.values()]).toEqual([false]);
    const { c, n } = counting();
    expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(false);
    expect(n).toEqual({ der: 0, raw: 0 });
  });

  it('a chain whose verify threw is not cached: the next reverifier with working crypto finds it true', async () => {
    const w = await world();
    const cache = newReverifyCache();
    // The answer's own hash is the digest of a JSON array that starts with its id.
    expect(await reverifier(w.db, w.ch.trust, cache, counting({ throwOn: JSON.stringify([w.a.id]).slice(0, -1) }).c).chain(w.a)).toBe(false);
    expect(await reverifier(w.db, w.ch.trust, cache, counting().c).chain(w.a)).toBe(true);
  });
});

type ModeBody = StateBody & { answering: { mode: string } | null };

async function heldOf(w: World, ids: string[]): Promise<string[]> {
  const r = await w.call('owner', 'POST', '/api/answers/held', { ids });
  expect(r.status).toBe(200);
  return (JSON.parse(await r.text()) as { held: string[] }).held.slice().sort();
}

describe('a transient engine fault on a switch or session checked at the top is never cached', { timeout: 300_000 }, () => {
  it("off: the first state of an isolate faults on the switch; on the next call the mode is off, the off sessions verify, and held holds their answers (so the page draws no W31)", async () => {
    const w = await answersWorld('off');
    await row(w, 1, 'q-h1', second('2026-12-03T10:00:00.000Z', 2), true);
    await row(w, 2, 'q-h2', second('2026-12-03T10:00:00.000Z', 3), true);
    fault.left = 1;
    await state(w);
    expect(fault.left).toBe(0);
    const b = (await state(w)) as ModeBody;
    expect(b.answering?.mode).toBe('off');
    expect(b.yourAnswers.map((y) => y.item)).toEqual(['q-h2', 'q-h1']);
    expect(await heldOf(w, [idOf(301), idOf(302)])).toEqual([idOf(301), idOf(302)]);
  });

  it('on: an answer taken while the session check at the top faults; on the next call the session verifies, and held holds the answer under it', async () => {
    const w = await answersWorld('on');
    put(w.raw, 'answers', await w.chains.answer(idOf(301), w.session, w.sessionKey, { item: 'q-h1' }, { at: second('2026-12-03T10:00:00.000Z', 2) }));
    w.issue(idOf(200), 'v2-tap');
    const body = await w.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.');
    fault.left = 1;
    expect((await w.call('owner', 'POST', '/api/answers', body)).status).not.toBe(201);
    expect(fault.left).toBe(0);
    const b = await state(w);
    expect(b.yourAnswers.map((y) => y.item)).toEqual(['q-h1']);
    expect(await heldOf(w, [idOf(301)])).toEqual([idOf(301)]);
  });
});

describe.each(MODES)('after a hostname change every old answer fails at the certificate, %s', { timeout: 300_000 }, (mode) => {
  it('25 answers whose sessions fail: the first call keeps the marks past the budget, the second heals them, because the false answer rows are cached and spend no budget', async () => {
    const w = await answersWorld(mode);
    for (let i = 0; i < 25; i++) await row(w, i, `q-p${i}`, second('2026-12-03T10:00:00.000Z', i + 1), true);
    const moved = { SITE_HOST: 'moved.example.test' };
    const call = async (): Promise<StateBody> => {
      const r = await w.call('owner', 'GET', '/api/state', undefined, moved);
      expect(r.status).toBe(200);
      return JSON.parse(await r.text()) as StateBody;
    };
    const first = await call();
    expect(first.yourAnswers).toEqual([]);
    expect(first.liveAnswers.length).toBeGreaterThan(0);
    // Each call checks more of the 25 rows (a false row is cached false and then costs nothing): on, 8 rows a call (2 each).
    // Off, a false switch is never cached, so every row pays for its switch again: 3 each, 5 rows a call.
    const bound = mode === 'on' ? Math.ceil(25 / 8) : Math.ceil(25 / 5);
    let b = first;
    for (let n = 2; n <= bound && b.liveAnswers.length > 0; n++) {
      b = await call();
      expect(b.yourAnswers, 'call ' + n).toEqual([]);
    }
    expect(b.liveAnswers.length === 0 && b.yourAnswersCut === false, `not healed within ${bound} calls`).toBe(true);
    for (let n = 0; n < 2; n++) {
      b = await call();
      expect(b.liveAnswers, 'after ' + (n + 1) + ' more').toEqual([]);
      expect(b.yourAnswers, 'after ' + (n + 1) + ' more').toEqual([]);
      expect(b.yourAnswersCut, 'after ' + (n + 1) + ' more').toBe(false);
    }
  });
});

/** Counts the world's db.batch() calls; while `fail` is set, 'once' throws once, and 'empty' gives elements with no results. */
function batches(w: World): { fail: false | 'once' | 'empty'; count: number } {
  const on: { fail: false | 'once' | 'empty'; count: number } = { fail: false, count: 0 };
  const db = w.db as { batch: World['db']['batch'] };
  const real = db.batch.bind(db);
  db.batch = ((s: never) => {
    on.count++;
    if (on.fail === 'empty') return Promise.resolve(real(s)).then((out) => (out as unknown[]).map(() => ({})));
    if (on.fail === 'once') {
      on.fail = false;
      return Promise.reject(new Error('D1_ERROR: batch failed'));
    }
    return real(s);
  }) as World['db']['batch'];
  return on;
}

describe.each(MODES)('the batch read, %s', { timeout: 300_000 }, (mode) => {
  const tap = (w: World, id: string) => w.signed(id, 'v2-tap', 'proposed', 'No, email only.');

  it('held answers 503 busy when the batch gives elements with no results, never "not held"; the next ask answers', async () => {
    const w = await answersWorld(mode);
    w.issue(idOf(200), 'v2-tap');
    expect((await w.call('owner', 'POST', '/api/answers', await tap(w, idOf(200)))).status).toBe(201);
    const b = batches(w);
    b.fail = 'empty';
    const r = await w.call('owner', 'POST', '/api/answers/held', { ids: [idOf(200)] });
    expect(r.status).toBe(503);
    expect(await r.text()).toBe('{"error":"busy"}');
    b.fail = false;
    const again = await w.call('owner', 'POST', '/api/answers/held', { ids: [idOf(200)] });
    expect(again.status).toBe(200);
    expect(JSON.parse(await again.text())).toEqual({ held: [idOf(200)] });
  });

  it('once the batch read has failed, nothing is batched again for the chains: a second answer to an answered item makes two batches, and is not taken', async () => {
    const w = await answersWorld(mode);
    const made = mode === 'on' ? await w.chains.onSession(idOf(150)) : await w.chains.offSession(idOf(150), w.sw!, w.device!);
    put(w.raw, 'sessions', made.row);
    put(w.raw, 'answers', await w.chains.answer(idOf(350), made.row, made.sessionKey, { item: 'v2-tap' }, { at: '2026-12-03T10:01:00.000Z' }));
    w.issue(idOf(201), 'v2-tap');
    const body = await tap(w, idOf(201));
    const b = batches(w);
    b.fail = 'once';
    const r = await w.call('owner', 'POST', '/api/answers', body);
    expect(r.status).not.toBe(201);
    expect(b.count).toBe(2);
  });
});
