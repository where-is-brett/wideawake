// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor, type Mode } from './fake-hold.ts';
import { setVisibility } from './fake-answering.ts';
import { useIdbFactory } from '../public/app/device-key.js';
import { UNDO_MS, UNTIL_NEAR_MS, heldEntriesForTests, holdAnswer, lineFor, resetHoldState, sendHeld, undo, useHold } from '../public/app/answer.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';
import { offers } from '../public/app/model.js';

const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';

let trace: string[];
let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let vk: ReturnType<typeof fakeVisitKey>;
let changed: ReturnType<typeof vi.fn>;
const settle = () => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function deps() {
  return { fetcher: net.fetcher, visitKey: vk, answeringChanged: changed };
}

function setup(m: Mode) {
  trace = [];
  idb = fakeIdb({ trace });
  net = fakeFetch({ trace });
  vk = fakeVisitKey(m);
  changed = vi.fn();
  resetHoldState();
  useIdbFactory(idb.factory);
  useHold(deps());
}

// happy-dom's PageTransitionEvent takes no `persisted` in its init, so an Event with an own `persisted` stands in.
const pageEvent = (type: string, persisted: boolean) => {
  const ev = new Event(type);
  Object.defineProperty(ev, 'persisted', { value: persisted });
  return ev;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  resetHoldState();
  useIdbFactory(null);
  useHold(null);
  setVisibility('visible');
  vi.useRealTimers();
});

describe.each(MODES)('leaving the page, $mode', (m) => {
  beforeEach(() => setup(m));
  const hold = (n = 1, item = ITEM) => {
    const it = itemById(item);
    const key = (offers(it as any) as any[])[0].key as string;
    return holdAnswer(signedFor(it, key, m, n));
  };

  it('the record is committed before the send begins', async () => {
    setVisibility('hidden');
    await hold();
    await advance(5_000);
    await settle();
    // A hidden page claims nothing: the record is written, and only that.
    // The store's writes and the fetches, in order (its reads, which a show or a hold makes, are left out).
    const writes = () => trace.filter((t) => !t.startsWith('idb:get'));
    expect(writes()).toEqual(['idb:put:complete']);
    expect(net.calls).toHaveLength(0);
    // Shown again inside the minute, it sends at once: the claim is committed, then the one fetch, then the record
    // goes to held at the site.
    setVisibility('visible');
    await settle();
    expect(net.calls).toHaveLength(1);
    expect(writes()).toEqual(['idb:put:complete', 'idb:put:complete', 'fetch:/api/answers', 'idb:put:complete']);
    expect(heldEntriesForTests()[0]!.state).toBe('atSite');
    // At the minute's end the site's hold is over: the record is deleted, and nothing more is sent.
    await advance(UNDO_MS - 5_000);
    expect(net.calls).toHaveLength(1);
    expect(writes()).toEqual(['idb:put:complete', 'idb:put:complete', 'fetch:/api/answers', 'idb:put:complete', 'idb:delete:complete']);
    expect(heldEntriesForTests()[0]!.state).toBe('sent');
  });

  it('hidden and pagehide send nothing, and the answer stays held', async () => {
    setVisibility('hidden');
    await hold();
    await advance(5_000);
    expect(net.calls).toHaveLength(0);
    window.dispatchEvent(pageEvent('pagehide', false));
    await settle();
    expect(net.calls).toHaveLength(0);
    expect(heldEntriesForTests()[0]!.state).toBe('held');
  });

  it.each([false, true])('pagehide alone sends nothing (persisted %s)', async (persisted) => {
    // A hidden page claims nothing (Confirm sends at once only while the page is shown).
    setVisibility('hidden');
    await hold();
    await advance(5_000);
    window.dispatchEvent(pageEvent('pagehide', persisted));
    await settle();
    expect(net.calls).toHaveLength(0);
    expect(heldEntriesForTests()[0]!.state).toBe('held');
  });

  it('an answer whose record is still being written is not sent when the write commits while the page is hidden; it is sent once shown and due', async () => {
    const release = idb.stallNext();
    const p = hold();
    await settle();
    setVisibility('hidden');
    await settle();
    expect(net.calls).toHaveLength(0);
    expect(await undo(ID(1))).toBe(false);
    release();
    await p;
    await settle();
    expect(net.calls).toHaveLength(0);
    setVisibility('visible');
    await advance(UNDO_MS);
    expect(net.calls).toHaveLength(1);
    expect(trace.indexOf('idb:put:complete')).toBeGreaterThanOrEqual(0);
    expect(trace.indexOf('fetch:/api/answers')).toBeGreaterThan(trace.indexOf('idb:put:complete'));
    expect(await undo(ID(1))).toBe(false);
  });

  it('two held answers: hidden and pagehide send neither, and each goes once when due', async () => {
    setVisibility('hidden');
    await hold(1, 'v2-tap');
    await hold(2, OTHER);
    await advance(5_000);
    expect(net.calls).toHaveLength(0);
    setVisibility('hidden');
    window.dispatchEvent(pageEvent('pagehide', false));
    await settle();
    expect(net.calls).toHaveLength(0);
    // Shown again, each is sent at once, once.
    setVisibility('visible');
    await settle();
    expect(net.calls.map((c) => c.body.answer.id).sort()).toEqual([ID(1), ID(2)]);
    await advance(UNDO_MS);
    expect(net.calls).toHaveLength(2);
  });

  it.each(['switch'] as const)('%s waits for every send, those already under way included', async (reason) => {
    net.answers[0] = HOLD;
    net.answers[1] = { status: 409, body: { error: 'used' } };
    // The held ask the 409 used is answered with is left pending too, so the second send is under way as well.
    net.held[0] = HOLD;
    await hold(1, 'v2-tap');
    await settle();
    expect(net.calls).toHaveLength(1);
    await hold(2, OTHER);
    await settle();
    let result: unknown = null;
    const p = sendHeld(reason).then((r) => {
      result = r;
    });
    await settle();
    // The two sends, and the held ask the 409 used is answered with: the third call (both made at Confirm).
    expect(net.calls).toHaveLength(3);
    expect(net.calls[2]!.url).toBe('/api/answers/held');
    expect(net.calls[2]!.body.ids).toEqual([ID(2)]);
    expect(result).toBeNull();
    net.release(0);
    net.release(2);
    await p;
    expect(result).toEqual([
      { id: ID(1), item: 'v2-tap', outcome: 'sent', error: null },
      { id: ID(2), item: OTHER, outcome: 'refused', error: 'unstored' },
    ]);
  });

  it('a failed send is reported', async () => {
    net.answers[0] = 'reject';
    await hold();
    expect(await sendHeld('switch')).toEqual([{ id: ID(1), item: ITEM, outcome: 'failed', error: null }]);
  });

  it('with the record write stalled, sendHeld settles by WRITE_TIMEOUT_MS and the answer is sent exactly once', async () => {
    const release = idb.stallNext();
    const p = hold();
    await settle();
    let result: unknown = null;
    void sendHeld('switch').then((r) => {
      result = r;
    });
    await advance(WRITE_TIMEOUT_MS - 1);
    expect(net.calls).toHaveLength(0);
    expect(result).toBeNull();
    await advance(1);
    await settle();
    expect(result).toEqual([{ id: ID(1), item: ITEM, outcome: 'sent', error: null }]);
    expect(await p).toEqual({ ok: true });
    expect(net.calls).toHaveLength(1);
    // The write commits late: the entry stays sent, with no timer and no second send.
    release();
    await settle();
    await advance(UNDO_MS + 5_000);
    expect(net.calls).toHaveLength(1);
    expect(heldEntriesForTests()[0]!.state).toBe('sent');
    expect(await undo(ID(1))).toBe(false);
  });

  it("with a refused send's store write stalled, sendHeld still settles by its bound, and the refusal keeps its record", async () => {
    let reply: (r: unknown) => void = () => {};
    const fetcher = (url: string, init: any) => {
      // Only the send is held back; the held ask the 409 used is answered with goes through.
      if (url === '/api/answers/held') return net.fetcher(url, init);
      void net.fetcher(url, init);
      return new Promise((resolve) => {
        reply = resolve;
      });
    };
    // The send goes at Confirm, so the held-back fetcher is in place before the hold.
    useHold({ ...deps(), fetcher });
    await hold();
    let result: unknown = null;
    void sendHeld('switch').then((r) => {
      result = r;
    });
    await settle();
    expect(net.calls).toHaveLength(1);
    const release = idb.stallNext();
    reply({ ok: false, status: 409, type: 'basic', json: async () => ({ error: 'used' }) });
    await settle();
    // The ask is made; the store write that records the refusal is stalled, and the wait for it is bounded.
    expect(net.calls[1]!.url).toBe('/api/answers/held');
    expect(net.calls).toHaveLength(2);
    await advance(WRITE_TIMEOUT_MS - 1);
    // Nothing is answered before the bound.
    expect(result).toBeNull();
    await advance(1);
    // The switch does not hang: it settles by its bound, the outcome unknown to it.
    expect(result).toEqual([{ id: ID(1), item: ITEM, outcome: 'failed', error: null }]);
    release();
    await settle();
    // A refusal is never deleted: its record stays until he dismisses it, with its reason and no body.
    expect(trace).not.toContain('idb:delete:complete');
    expect(idb.dump('held')).toEqual([expect.objectContaining({ id: ID(1), state: 'refused', body: null, reason: 'unstored' })]);
  });

  it('a record write that commits after its timeout is removed by the queued delete', async () => {
    const release = idb.stallNext();
    const p = hold();
    await advance(WRITE_TIMEOUT_MS);
    await settle();
    release();
    await settle();
    expect(await p).toEqual({ ok: true });
    expect(idb.dump('held')).toEqual([]);
  });

  it('a visible page sends at Confirm, once, and nothing more', async () => {
    await hold();
    setVisibility('visible');
    await settle();
    expect(net.calls).toHaveLength(1);
    await advance(5_000);
    expect(net.calls).toHaveLength(1);
    expect(heldEntriesForTests()[0]!.state).toBe('atSite');
  });

  it('the listeners are added once and removed', async () => {
    const removed = vi.spyOn(document, 'removeEventListener');
    useHold(deps());
    // Held on a hidden page, so nothing has been sent and each answer is still held.
    setVisibility('hidden');
    await hold();
    useHold(deps());
    expect(net.calls).toHaveLength(0);
    await settle();
    await hold(2, OTHER);
    useHold(null);
    // The listener, added once, is removed once.
    expect(removed.mock.calls.filter((c) => c[0] === 'visibilitychange')).toHaveLength(1);
    removed.mockRestore();
    setVisibility('hidden');
    window.dispatchEvent(pageEvent('pagehide', false));
    await settle();
    expect(net.calls).toHaveLength(0);
    // A listener left on would act when the page is shown again: with no deps there is nothing to send with.
    setVisibility('visible');
    await settle();
    expect(net.calls).toHaveLength(0);
    expect(heldEntriesForTests().find((e) => e.id === ID(1))?.state).toBe('held');
    expect(heldEntriesForTests().find((e) => e.id === ID(2))?.state).toBe('held');
  });

  it('after useHold(null) a held answer is not sent on hidden, and stays held', async () => {
    setVisibility('hidden');
    await hold();
    useHold(null);
    setVisibility('hidden');
    window.dispatchEvent(pageEvent('pagehide', false));
    await settle();
    expect(net.calls).toHaveLength(0);
    expect(heldEntriesForTests()[0]!.state).toBe('held');
    expect(lineFor(ITEM)!.confirm).toBe(false);
  });

  it('resetHoldState() removes the listeners', async () => {
    resetHoldState();
    setVisibility('hidden');
    await hold();
    await advance(5_000);
    window.dispatchEvent(pageEvent('pagehide', false));
    await settle();
    expect(net.calls).toHaveLength(0);
    expect(heldEntriesForTests()[0]!.state).toBe('held');
  });

  it('a visit key that throws or gives nonsense does not stop the send at Confirm: one send, and nothing thrown', async () => {
    for (const bad of [() => { throw new Error('x'); }, () => 5, () => ({ mode: 'on', until: 'soon' }), () => ({ mode: 'on', until: null })]) {
      setup(m);
      useHold({ ...deps(), visitKey: { current: bad, drop: () => {} } });
      await hold();
      await settle();
      expect(net.calls).toHaveLength(1);
      await advance(2_000);
      expect(net.calls).toHaveLength(1);
      expect(lineFor(ITEM)).not.toBeNull();
    }
  });
});

describe('until near', () => {
  const on = MODES[0]!;
  const off = MODES[1]!;

  it('UNTIL_NEAR_MS is a minute', () => {
    expect(UNTIL_NEAR_MS).toBe(60_000);
  });

  it('on: until near does not change the send: the answer goes at Confirm, once, and not again', async () => {
    const m = { ...on, until: new Date(T0.getTime() + 90_000).toISOString() };
    setup(m);
    await holdAnswer(signedFor(itemById(ITEM), (offers(itemById(ITEM) as any) as any[])[0].key, m, 1));
    await settle();
    expect(net.calls).toHaveLength(1);
    await advance(29_000);
    expect(net.calls).toHaveLength(1);
    await advance(2_000);
    expect(net.calls).toHaveLength(1);
    await advance(UNDO_MS - 31_000);
    expect(net.calls).toHaveLength(1);
    await advance(40_000);
    expect(net.calls).toHaveLength(1);
  });

  // The ISO case pins the mode check itself: '-' never parses, so it alone cannot reach it.
  it.each([
    ['-', '-'],
    ['an ISO time 30 s ahead', new Date(T0.getTime() + 30_000).toISOString()],
  ])('off: with the check off, until changes nothing: one send at Confirm, and nothing throws (until %s)', async (_name, until) => {
    const m = { ...off, until };
    setup(m);
    await holdAnswer(signedFor(itemById(ITEM), (offers(itemById(ITEM) as any) as any[])[0].key, m, 1));
    await settle();
    expect(net.calls).toHaveLength(1);
    await advance(59_999);
    expect(net.calls).toHaveLength(1);
  });
});
