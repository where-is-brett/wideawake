// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type FetchEntry, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import {
  heldEntriesForTests, holdAnswer, lineFor, resetCardLines, resetHoldState, sendHeld, useHold,
} from '../public/app/answer.js';
import { CONFIRM, W11, W35, answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { w12 } from '../public/app/view-held.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';

const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const ASKED = '/api/answers/held';
const WAITING_TEXT = 'Waiting to send No, email only. Cancel';
const TEN_MIN = 600_000;
const FAIL: FetchEntry = { status: 500, body: {} };
const UNKNOWN_KINDS: [string, FetchEntry][] = [
  ['a 500', { status: 500, body: {} }],
  ['a 503', { status: 503, body: {} }],
  ['a 302 without opaque redirect', { status: 302, body: {} }],
  ['a rejection', 'reject'],
  ['no reply in WRITE_TIMEOUT_MS', HOLD],
];

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let vk: { current: () => unknown; drop: (reason: string) => void; drops: string[] };
let changed: ReturnType<typeof vi.fn>;
const settle = () => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Microtasks only: no timer runs. */
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

const sends = () => net.calls.filter((c) => c.url === '/api/answers');
const asks = () => net.calls.filter((c) => c.url === ASKED);
const askedIds = () => asks().map((c) => c.body.ids);
const urls = () => net.calls.map((c) => c.url);
const entry = (n = 1) => heldEntriesForTests().find((e) => e.id === ID(n))!;
const states = () => heldEntriesForTests().map((e) => e.state);
const dump = () => idb.dump('held') as any[];
/** True while the memory entry of ID(n) holds the signature. */
const hasSig = (n = 1) => JSON.stringify(heldEntriesForTests().filter((e) => e.id === ID(n))).includes(SIG);

function deps() {
  return { fetcher: net.fetcher, visitKey: vk, answeringChanged: changed };
}

function setup(m: Mode) {
  idb = fakeIdb();
  net = fakeFetch();
  vk = fakeVisitKey(m);
  changed = vi.fn();
  resetHoldState();
  useIdbFactory(idb.factory);
  useHold(deps());
}

/** A visit key whose `until` can be moved. */
function movableKey(mode: 'on' | 'off', until: string) {
  let dropped = false;
  const k = {
    until,
    drops: [] as string[],
    current: () => (dropped ? null : { session: ID(900), mode, until: k.until }),
    drop: (reason: string) => {
      dropped = true;
      k.drops.push(reason);
    },
  };
  return k;
}

/** The net's fetcher, with the chosen `/api/answers` calls (counted from 1) left out until `fail` rejects the oldest. */
function gated(...nths: number[]) {
  const fails: (() => void)[] = [];
  let n = 0;
  const fetcher = (url: string, init?: unknown): Promise<any> => {
    const reply = net.fetcher(url, init);
    if (url !== '/api/answers') return reply;
    n++;
    if (!nths.includes(n)) return reply;
    return new Promise((_resolve, reject) => fails.push(() => reject(new Error('down'))));
  };
  return { fetcher, fail: () => fails.shift()?.() };
}

/** The net's fetcher, with the nth `/api/answers` call (counted from 1) left out until `reply` answers it. */
function replyLater(nth: number) {
  let answer: (r: { status: number; body: unknown }) => void = () => {};
  let n = 0;
  const fetcher = (url: string, init?: unknown): Promise<any> => {
    const reply = net.fetcher(url, init);
    if (url !== '/api/answers' || ++n !== nth) return reply;
    return new Promise((resolve) => {
      answer = (r) => resolve({ ok: false, status: r.status, type: 'basic', json: async () => r.body });
    });
  };
  return { fetcher, reply: (r: { status: number; body: unknown }) => answer(r) };
}

// happy-dom's PageTransitionEvent takes no `persisted` in its init, so an Event with an own `persisted` stands in.
const pageEvent = (type: string, persisted: boolean) => {
  const ev = new Event(type);
  Object.defineProperty(ev, 'persisted', { value: persisted });
  return ev;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(MODES)('the retry, $mode', (m) => {
  beforeEach(() => setup(m));
  const hold = (n = 1, item = ITEM) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));
  /**
   * Confirm sends at once. The clock is then taken to the minute's end without running a timer, so a send that fails
   * settles with the minute over (the waiting line, not the pill) and every later gap falls where it did when the first
   * send was made at the minute's end.
   */
  const holdLate = async (n = 1, item = ITEM) => {
    const r = await hold(n, item);
    vi.setSystemTime(new Date(T0.getTime() + 60_000));
    await settle();
    return r;
  };

  describe('the line', () => {
    it.each(UNKNOWN_KINDS)('inside the minute each unknown kind draws the pill with Undo, not the waiting line: %s', async (_name, reply) => {
      net.answers[0] = reply;
      await hold();
      await settle();
      if (reply === HOLD) await advance(WRITE_TIMEOUT_MS);
      const line = lineFor(ITEM);
      expect(line?.line.textContent).toBe(w12(reply === HOLD ? 45 : 60));
      expect(line?.confirm).toBe(false);
      expect((line?.line as HTMLElement).querySelector('button')?.textContent).toBe('Undo');
      expect(dump()).toEqual([expect.objectContaining({ id: ID(1), state: 'waiting' })]);
    });

    const unknown = UNKNOWN_KINDS;
    it.each(unknown)('each unknown kind waits to send, with Cancel and no Confirm: %s', async (_name, reply) => {
      net.answers[0] = reply;
      await holdLate();
      if (reply === HOLD) await advance(WRITE_TIMEOUT_MS);
      const line = lineFor(ITEM);
      expect(line?.line.textContent).toBe(WAITING_TEXT);
      expect(line?.confirm).toBe(false);
      expect(dump()).toEqual([expect.objectContaining({ id: ID(1), state: 'waiting' })]);
    });

    it('the no-deps branch waits to send, and the claim and send come once the calls are back', async () => {
      // Held on a hidden page, so nothing has been sent when the calls go.
      setVisibility('hidden');
      await hold();
      useHold(null);
      await advance(60_000);
      expect(lineFor(ITEM)?.line.textContent).toBe(WAITING_TEXT);
      expect(net.calls).toHaveLength(0);
      // The calls are back: the waiting answer is claimed and sent once the page is shown.
      useHold(deps());
      setVisibility('visible');
      await advance(TEN_MIN);
      expect(sends()).toHaveLength(1);
    });
  });

  describe('the rounds', () => {
    it('tries at 3, 10 and 30 s after each try settles, then every 60 s, with no ask before a resend', async () => {
      for (let i = 0; i < 8; i++) net.answers[i] = 'reject';
      await holdLate();
      for (const gap of [3_000, 10_000, 30_000, 60_000]) {
        const before = net.calls.length;
        await advance(gap - 1);
        expect(net.calls.length).toBe(before);
        await advance(1);
        expect(net.calls.slice(before).map((c) => [c.url, c.url === ASKED ? c.body.ids : null])).toEqual([['/api/answers', null]]);
      }
      expect(asks()).toHaveLength(0);
      expect(sends()).toHaveLength(5);
    });

    it("each resend is the first send's body, byte for byte", async () => {
      for (let i = 0; i < 4; i++) net.answers[i] = FAIL;
      await holdLate();
      await advance(3_000);
      await advance(10_000);
      await advance(30_000);
      const all = sends();
      for (const c of all) {
        expect(c.init.body).toBe(all[0]!.init.body);
        expect(c.init).toEqual(all[0]!.init);
      }
    });

    it('no round signs or prepares', async () => {
      const f = await fakeDeps({ current: { session: ID(900), mode: m.mode, until: m.until } });
      const prepareAnswer = vi.fn(f.deps.prepareAnswer);
      const post = vi.fn(f.deps.post);
      vi.spyOn(navigator, 'credentials', 'get').mockReturnValue(f.deps.credentials);
      const get = vi.spyOn(f.deps.credentials, 'get');
      useAnswering({ ...f.deps, prepareAnswer, post, give: holdAnswer, lineFor });
      for (let i = 0; i < 4; i++) net.answers[i] = FAIL;
      await holdLate();
      await advance(3_000);
      await advance(10_000);
      await advance(30_000);
      expect(prepareAnswer).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
      expect(urls()).not.toContain('/api/answers/ids');
    });

    it('a retry told used, and named at the ask: sent, no further send, no line', async () => {
      net.answers[0] = FAIL;
      net.answers[1] = { status: 409, body: { error: 'used' } };
      await holdLate();
      net.held[0] = { status: 200, body: { held: [ID(1)] } };
      changed.mockClear();
      await advance(3_000);
      expect(askedIds()).toEqual([[ID(1)]]);
      expect(states()).toEqual(['sent']);
      expect(sends()).toHaveLength(2);
      expect(lineFor(ITEM)).toBeNull();
      expect(dump()).toEqual([]);
      // The try's claim draws the sending line, then Sent: two.
      expect(changed).toHaveBeenCalledTimes(2);
      await advance(TEN_MIN);
      expect(sends()).toHaveLength(2);
    });

    const UNSTORED = 'Not delivered: the site could not store it. Confirm again.';
    const CHANGED = 'Not delivered: the question changed. Answer it again.';
    type Out = [string, FetchEntry, FetchEntry | undefined, string, 'none' | 'W11' | 'W14' | 'CHANGED' | 'UNSTORED' | 'WAITING', 'kept' | 'deleted'];
    const outs: Out[] = [
      ['201', { status: 201, body: { id: ID(1) } }, undefined, 'sent', 'none', 'deleted'],
      ['409 used, then held names it', { status: 409, body: { error: 'used' } }, { status: 200, body: { held: [ID(1)] } }, 'sent', 'none', 'deleted'],
      ['409 used, then held does not name it', { status: 409, body: { error: 'used' } }, { status: 200, body: { held: [] } }, 'refused', 'UNSTORED', 'kept'],
      ['409 ended', { status: 409, body: { error: 'ended' } }, undefined, 'refused', 'W11', 'kept'],
      ['409 live', { status: 409, body: { error: 'live' } }, undefined, 'refused', 'W14', 'kept'],
      ['422 rev', { status: 422, body: { error: 'rev' } }, undefined, 'refused', 'CHANGED', 'kept'],
      ['a 500 again', FAIL, undefined, 'waiting', 'WAITING', 'kept'],
    ];
    describe("a retry's outcomes", () => {
      it.each(outs)('%s', async (name, reply, usedAsk, state, line, record) => {
        net.answers[0] = FAIL;
        net.answers[1] = reply;
        // The only ask there can be is the one after a 409 used.
        if (usedAsk !== undefined) net.held[0] = usedAsk;
        await holdLate();
        await advance(3_000);
        await settle();
        expect(states()).toEqual([state]);
        const got = lineFor(ITEM);
        if (line === 'none') expect(got).toBeNull();
        else if (line === 'W14') {
          expect(got?.confirm).toBe(false);
          expect(got?.line.textContent).toBe('Not delivered: this was already answered on another device Dismiss');
        } else if (line === 'WAITING') {
          expect(got?.confirm).toBe(false);
          expect(got?.line.textContent).toBe(WAITING_TEXT);
        } else {
          expect(got?.confirm).toBe(true);
          expect(got?.line.textContent).toBe(`${line === 'W11' ? W11 : line === 'UNSTORED' ? UNSTORED : CHANGED} Dismiss`);
        }
        expect(dump()).toEqual(record === 'kept' ? [expect.objectContaining({ id: ID(1), state })] : []);
        if (name === '409 ended') expect(vk.drops).toEqual(['ended']);
        // The next try is set: its timer, and the entry's minute-end timer (the clock was moved to the minute's end, not run,
        // so that one has not fired), and no other.
        if (name === 'a 500 again') expect(vi.getTimerCount()).toBe(2);
        // No outcome asks about anything but a 409 used.
        expect(asks()).toHaveLength(name.startsWith('409 used') ? 1 : 0);
      });
    });

    it('a failed retry draws the sending line, then the waiting line again: two redraws, the same words', async () => {
      net.answers[0] = FAIL;
      net.answers[1] = FAIL;
      await holdLate();
      const node = lineFor(ITEM)!.line;
      changed.mockClear();
      await advance(3_000);
      expect(lineFor(ITEM)!.line.textContent).toBe(WAITING_TEXT);
      // The same words, so the same line node.
      expect(lineFor(ITEM)!.line).toBe(node);
      expect(changed).toHaveBeenCalledTimes(2);
    });

    it('a hung retry is bounded by WRITE_TIMEOUT_MS, and no ask comes of it', async () => {
      net.answers[0] = FAIL;
      net.answers[1] = HOLD;
      await holdLate();
      await advance(3_000);
      expect(sends()).toHaveLength(2);
      await advance(WRITE_TIMEOUT_MS);
      expect(states()).toEqual(['waiting']);
      expect(asks()).toHaveLength(0);
      // The next gap, 10 s, counts from that retry's settle.
      await advance(9_999);
      expect(sends()).toHaveLength(2);
      await advance(1);
      expect(sends()).toHaveLength(3);
      expect(asks()).toHaveLength(0);
    });

    it('current() null at the retry: the stored body is sent as it was, with no ask, and its body is kept until the reply', async () => {
      net.answers[0] = FAIL;
      net.answers[1] = HOLD;
      await holdLate();
      // The visit key goes before the retry: the retry reads only the stored body.
      vk.drop('switch');
      await advance(3_000);
      expect(sends()).toHaveLength(2);
      expect(sends()[1]!.init.body).toBe(sends()[0]!.init.body);
      expect(asks()).toHaveLength(0);
      // The body is kept until the reply, and gone once it is sent.
      expect(entry().body).not.toBeNull();
      expect(states()).toEqual(['sending']);
      net.release(1);
      await settle();
      expect(states()).toEqual(['sent']);
      expect(entry().body).toBeNull();
      expect(hasSig(1)).toBe(false);
      expect(sends()).toHaveLength(2);
    });
  });

  describe('the stops', () => {
    it.each(['switch'] as const)('sendHeld sends a waiting answer once and waits for it, and asks nothing (%s)', async (reason) => {
      net.answers[0] = FAIL;
      net.answers[1] = HOLD;
      await holdLate();
      let out: unknown = null;
      const p = sendHeld(reason).then((o) => {
        out = o;
      });
      await flush();
      expect(sends()).toHaveLength(2);
      expect(asks()).toHaveLength(0);
      await advance(WRITE_TIMEOUT_MS - 1);
      expect(out).toBeNull();
      await advance(1);
      await p;
      expect(out).toContainEqual({ id: ID(1), item: ITEM, outcome: 'failed', error: null });
      // No ask is ever made for a waiting answer.
      expect(asks()).toHaveLength(0);
      expect(urls()).toEqual(['/api/answers', '/api/answers']);
      // The hung send waits to send, and goes again once, delivered; nothing is asked.
      await advance(TEN_MIN);
      expect(urls()).toEqual(['/api/answers', '/api/answers', '/api/answers']);
      expect(states()).toEqual(['sent']);
    });

    it('a switch sends a held answer once, and its failure leaves it waiting', async () => {
      net.answers[0] = FAIL;
      await hold();
      const out = await sendHeld('switch');
      expect(sends()).toHaveLength(1);
      expect(out).toEqual([{ id: ID(1), item: ITEM, outcome: 'failed', error: null }]);
      expect(states()).toEqual(['waiting']);
    });

    it('two waiting answers: independent tries; a switch sends each once and waits for both, with no ask', async () => {
      for (let i = 0; i < 4; i++) net.answers[i] = FAIL;
      net.answers[4] = HOLD;
      net.answers[5] = HOLD;
      // Each is sent at Confirm. T0: ID(1) fails; T0 + 3 s: its first retry fails.
      await hold(1, ITEM);
      await advance(5_000);
      // T0 + 5 s: ID(2) fails; T0 + 8 s: its first retry fails (ID(1)'s next is at T0 + 13 s).
      await hold(2, OTHER);
      await advance(3_000);
      expect(askedIds()).toEqual([]);
      expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1), ID(1), ID(2), ID(2)]);
      let out: unknown = null;
      const p = sendHeld('switch').then((o) => {
        out = o;
      });
      await flush();
      expect(sends().slice(4).map((c) => c.body.answer.id)).toEqual([ID(1), ID(2)]);
      expect(asks()).toHaveLength(0);
      const last = net.calls.length;
      net.release(last - 2);
      await settle();
      expect(out).toBeNull();
      net.release(last - 1);
      await p;
      expect(out).toEqual([
        { id: ID(1), item: ITEM, outcome: 'sent', error: null },
        { id: ID(2), item: OTHER, outcome: 'sent', error: null },
      ]);
      await advance(TEN_MIN);
      expect(net.calls).toHaveLength(last);
    });

    it('hidden: no resend, and the next try at once on visible, with no ask', async () => {
      net.answers[0] = FAIL;
      await hold();
      await advance(1_000);
      setVisibility('hidden');
      expect(sends()).toHaveLength(1);
      await settle();
      expect(sends()).toHaveLength(1);
      // More than a minute passes while hidden, past the try due at T0 + 3 s: no retry, no send, no ask.
      await advance(120_000);
      expect(sends()).toHaveLength(1);
      expect(asks()).toHaveLength(0);
      expect(states()).toEqual(['waiting']);
      // Shown again: the answer is sent at once, once.
      setVisibility('visible');
      await advance(1);
      expect(asks()).toHaveLength(0);
      expect(sends()).toHaveLength(2);
      await advance(TEN_MIN);
      expect(sends()).toHaveLength(2);
      expect(states()).toEqual(['sent']);
    });

    it('pagehide does the same: nothing is sent, and the answer still waits', async () => {
      net.answers[0] = FAIL;
      await hold();
      await advance(1_000);
      window.dispatchEvent(pageEvent('pagehide', false));
      await settle();
      expect(sends()).toHaveLength(1);
      expect(states()).toEqual(['waiting']);
      // The page goes away: more than a minute passes hidden, with no retry and no send.
      setVisibility('hidden');
      await advance(120_000);
      expect(sends()).toHaveLength(1);
      expect(asks()).toHaveLength(0);
      expect(states()).toEqual(['waiting']);
      // Shown again: it is sent once.
      setVisibility('visible');
      await advance(1);
      expect(sends()).toHaveLength(2);
      await advance(TEN_MIN);
      expect(sends()).toHaveLength(2);
      expect(states()).toEqual(['sent']);
      // A pagehide after hidden sends nothing either.
      setup(m);
      net.answers[0] = FAIL;
      await hold();
      await advance(1_000);
      setVisibility('hidden');
      await settle();
      window.dispatchEvent(pageEvent('pagehide', false));
      await settle();
      expect(sends()).toHaveLength(1);
      await advance(120_000);
      expect(sends()).toHaveLength(1);
      expect(asks()).toHaveLength(0);
      expect(states()).toEqual(['waiting']);
      setVisibility('visible');
      await advance(1);
      expect(sends()).toHaveLength(2);
      await advance(TEN_MIN);
      expect(sends()).toHaveLength(2);
      expect(states()).toEqual(['sent']);
    });

    it("until near: nothing runs early; a waiting answer's tries keep their own gaps, with no ask", async () => {
      // The first failure settles at T0 (Confirm sends at once); on, `until` is 70 s after it, as before, so the near
      // window opens 10 s after the first failure.
      const key = movableKey(m.mode, m.mode === 'on' ? new Date(T0.getTime() + 70_000).toISOString() : '-');
      useHold({ ...deps(), visitKey: key });
      for (let i = 0; i < 20; i++) net.answers[i] = FAIL;
      await hold();
      await settle();
      // Try 2 at +3 s: no ask, a resend that fails.
      await advance(3_000);
      expect(urls()).toEqual(['/api/answers', '/api/answers']);
      // Try 3 falls at +13 s, whatever `until` is: not a moment early.
      await advance(9_999);
      expect(net.calls).toHaveLength(2);
      await advance(1);
      expect(urls()).toEqual(['/api/answers', '/api/answers', '/api/answers']);
      // Try 4 at +30 s on, and nothing is asked about at any point.
      await advance(29_999);
      expect(net.calls).toHaveLength(3);
      await advance(1);
      expect(urls()).toEqual(['/api/answers', '/api/answers', '/api/answers', '/api/answers']);
      // Then one try every 60 s, not a moment early.
      for (let k = 0; k < 3; k++) {
        const before = net.calls.length;
        await advance(59_999);
        expect(net.calls).toHaveLength(before);
        await advance(1);
        expect(urls().slice(before)).toEqual(['/api/answers']);
      }
      expect(net.calls).toHaveLength(7);
      // Ten minutes more: ten tries, one a minute, and nothing asked.
      await advance(TEN_MIN);
      expect(sends()).toHaveLength(17);
      expect(net.calls).toHaveLength(17);
      expect(asks()).toHaveLength(0);
      expect(states()).toEqual(['waiting']);
    });

    it("sendHeld('until') sends nothing, and does not disturb the tries of a waiting answer", async () => {
      const key = movableKey(m.mode, m.mode === 'on' ? m.until : '-');
      useHold({ ...deps(), visitKey: key });
      net.answers[0] = FAIL;
      // T0: ID(1)'s send fails at Confirm; its next try is set for T0 + 3 s.
      await hold(1, ITEM);
      await settle();
      // The answer on the other item is sent at its own Confirm, once.
      await hold(2, OTHER);
      await settle();
      if (m.mode === 'on') key.until = new Date(Date.now() + 30_000).toISOString();
      await advance(1_000);
      expect(await sendHeld('until')).toEqual([]);
      expect(asks()).toHaveLength(0);
      expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1), ID(2)]);
      // Its try runs at T0 + 3 s as set, with no ask.
      await advance(2_000);
      expect(asks()).toHaveLength(0);
      expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1), ID(2), ID(1)]);
      await advance(TEN_MIN);
      expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1), ID(2), ID(1)]);
      expect(asks()).toHaveLength(0);
    });

    it('a held answer is not sent on hidden, even past its minute; shown again, it is sent at once, with no ask', async () => {
      net.answers[0] = FAIL;
      // Confirmed on a hidden page, which sends nothing: the minute runs out unseen.
      setVisibility('hidden');
      await hold();
      await advance(5_000);
      await settle();
      await advance(60_000);
      expect(asks()).toHaveLength(0);
      expect(sends()).toHaveLength(0);
      // Shown again: the answer is due, so it is sent at once.
      setVisibility('visible');
      await advance(1);
      expect(asks()).toHaveLength(0);
      expect(sends()).toHaveLength(1);
      expect(urls()).toEqual(['/api/answers']);
    });

    it("a switch's own failed send asks nothing while the switch waits on a slow second send", async () => {
      // Both are sent at Confirm: ID(1)'s fails, ID(2)'s stays out. The switch's own send of ID(1) fails too.
      net.answers[0] = FAIL;
      net.answers[1] = HOLD;
      net.answers[2] = FAIL;
      await hold(1, ITEM);
      await hold(2, OTHER);
      await advance(1_000);
      let done = false;
      const p = sendHeld('switch').then(() => {
        done = true;
      });
      // ID(1)'s switch send fails at once (its next try is 10 s on); ID(2)'s stays out.
      await advance(5_000);
      expect(done).toBe(false);
      expect(askedIds()).toEqual([]);
      expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1), ID(2), ID(1)]);
      await advance(WRITE_TIMEOUT_MS);
      await p;
      await advance(TEN_MIN);
      // Nothing is ever asked about a waiting answer; each is tried again once, and both are delivered.
      expect(askedIds()).toEqual([]);
      expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1), ID(2), ID(1), ID(1), ID(2)]);
      expect(states().sort()).toEqual(['sent', 'sent']);
    });

    it('hidden during a resend in flight sends nothing more', async () => {
      net.answers[0] = FAIL;
      net.answers[1] = HOLD;
      await hold();
      await settle();
      // Round 1: its ask, then the resend, in flight.
      await advance(3_000);
      setVisibility('hidden');
      await settle();
      expect(sends()).toHaveLength(2);
      await advance(TEN_MIN);
      expect(sends()).toHaveLength(2);
    });

    it('a send in flight keeps its item busy: a new answer is told busy, and the first waits to send when it gets no reply', async () => {
      net.answers[0] = HOLD;
      await hold(1);
      await settle();
      // A new answer to the item while the first send is out: the item is busy, and nothing new is held.
      expect(await hold(2)).toEqual({ busy: true });
      // The first send ends with no reply: it waits to send.
      await advance(WRITE_TIMEOUT_MS);
      expect(states()).toEqual(['waiting']);
      await advance(TEN_MIN);
      // Only the first answer is ever sent: the send that got no reply, and its retry 3 s on, which is delivered.
      expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1), ID(1)]);
      expect(states()).toEqual(['sent']);
      expect(askedIds()).toEqual([]);
    });
  });

  describe("the body's life", () => {
    it('body kept after the last scheduled retry: a waiting answer keeps its body', async () => {
      // The fourth send waits until it is failed by hand, so its settle is seen with no timer run after it.
      const gate = gated(4);
      useHold({ ...deps(), fetcher: gate.fetcher });
      for (let i = 0; i < 3; i++) net.answers[i] = FAIL;
      await hold();
      await settle();
      await advance(3_000);
      await advance(10_000);
      await advance(30_000);
      gate.fail();
      await flush();
      expect(entry().body).not.toBeNull();
      expect(hasSig()).toBe(true);
    });

    it('body kept after a switch whose send failed', async () => {
      net.answers[0] = FAIL;
      net.answers[1] = FAIL;
      await hold();
      await settle();
      await sendHeld('switch');
      expect(sends()).toHaveLength(2);
      expect(entry().body).not.toBeNull();
    });

    it("body kept at a switch's collection, while the switch waits on a send in flight", async () => {
      net.answers[0] = HOLD;
      await hold();
      await settle();
      const p = sendHeld('switch');
      expect(entry().body).not.toBeNull();
      expect(hasSig()).toBe(true);
      net.release(0);
      await p;
    });

    it("body kept at a switch's collection of a waiting answer, while the switch waits on its retry", async () => {
      net.answers[0] = FAIL;
      net.answers[1] = HOLD;
      await hold();
      await settle();
      let out: unknown = null;
      const p = sendHeld('switch').then((o) => {
        out = o;
      });
      await flush();
      expect(sends()).toHaveLength(2);
      expect(entry().body).not.toBeNull();
      expect(JSON.stringify(heldEntriesForTests())).toContain(SIG);
      net.release(1);
      await p;
      expect(out).toEqual([{ id: ID(1), item: ITEM, outcome: 'sent', error: null }]);
      expect(entry().body).toBeNull();
    });

    it("body kept at a switch's collection of a held answer, while the switch waits on its send", async () => {
      net.answers[0] = HOLD;
      await hold();
      const p = sendHeld('switch');
      await flush();
      expect(sends()).toHaveLength(1);
      expect(entry().body).not.toBeNull();
      expect(JSON.stringify(heldEntriesForTests())).toContain(SIG);
      net.release(0);
      await p;
    });

    it("a writing answer a switch collected begins its send once written, and keeps its body", async () => {
      net.answers[0] = HOLD;
      const release = idb.stallNext();
      const writing = hold();
      await flush();
      expect(states()).toEqual(['writing']);
      const p = sendHeld('switch');
      release();
      await writing;
      await settle();
      expect(sends()).toHaveLength(1);
      expect(entry().body).not.toBeNull();
      expect(JSON.stringify(heldEntriesForTests())).toContain(SIG);
      net.release(0);
      await p;
    });

    it('a writing answer a switch collected begins its send after its record write fails, and keeps its body', async () => {
      net.answers[0] = HOLD;
      idb.failNext('put');
      const writing = hold();
      expect(states()).toEqual(['writing']);
      const p = sendHeld('switch');
      await writing;
      await settle();
      expect(sends()).toHaveLength(1);
      expect(entry().body).not.toBeNull();
      expect(JSON.stringify(heldEntriesForTests())).toContain(SIG);
      net.release(0);
      await p;
    });

    it('a new answer to an item with a send in flight is told busy, and the first keeps its body', async () => {
      net.answers[0] = HOLD;
      await hold(1);
      await settle();
      expect(await hold(2)).toEqual({ busy: true });
      expect(entry(1).body).not.toBeNull();
      net.release(0);
      await settle();
      expect(entry(1).body).toBeNull();
    });

    it('a new answer to an item with a waiting send that was tried is told busy, and the first keeps its body', async () => {
      net.answers[0] = FAIL;
      await hold(1);
      await settle();
      expect(await hold(2)).toEqual({ busy: true });
      expect(hasSig(1)).toBe(true);
    });

    const conclusive: [string, FetchEntry, FetchEntry][] = [
      ['201', { status: 201, body: { id: ID(1) } }, { status: 200, body: { held: [] } }],
      ['a refusal', { status: 422, body: { error: 'rev' } }, { status: 200, body: { held: [] } }],
      ['named at the ask', { status: 409, body: { error: 'used' } }, { status: 200, body: { held: [ID(1)] } }],
    ];
    it.each(conclusive)('body gone after a conclusive outcome: %s', async (_name, reply, ask) => {
      net.answers[0] = FAIL;
      net.answers[1] = reply;
      net.held[0] = ask;
      await hold();
      await settle();
      await advance(3_000);
      expect(entry().body).toBeNull();
    });

    it('nothing survives resetHoldState', async () => {
      // During the rounds.
      net.answers[0] = FAIL;
      await hold();
      await settle();
      resetHoldState();
      expect(vi.getTimerCount()).toBe(0);
      await advance(TEN_MIN);
      expect(net.calls).toHaveLength(1);
      // With a resend in flight.
      setup(m);
      net.answers[0] = FAIL;
      net.answers[1] = HOLD;
      await hold();
      await settle();
      await advance(3_000);
      const made = net.calls.length;
      resetHoldState();
      expect(vi.getTimerCount()).toBe(0);
      changed.mockClear();
      net.release(made - 1);
      await settle();
      expect(vi.getTimerCount()).toBe(0);
      expect(changed).not.toHaveBeenCalled();
      expect(net.calls).toHaveLength(made);
      await advance(TEN_MIN);
      expect(net.calls).toHaveLength(made);
    });

    it("a retry in flight leaves no timer at reset", async () => {
      net.answers[0] = FAIL;
      net.answers[1] = HOLD;
      await hold();
      await settle();
      await advance(3_000);
      expect(asks()).toHaveLength(0);
      expect(sends()).toHaveLength(2);
      const made = net.calls.length;
      resetHoldState();
      expect(vi.getTimerCount()).toBe(0);
      changed.mockClear();
      net.release(made - 1);
      await settle();
      expect(changed).not.toHaveBeenCalled();
      expect(net.calls).toHaveLength(made);
    });

    it("a retry in flight, waited on by a switch, leaves no timer at reset", async () => {
      net.answers[0] = FAIL;
      net.answers[1] = HOLD;
      await hold();
      await settle();
      await advance(3_000);
      expect(asks()).toHaveLength(0);
      const p = sendHeld('switch');
      await flush();
      expect(sends()).toHaveLength(2);
      const made = net.calls.length;
      resetHoldState();
      // Only the switch's own bound on its wait may remain, one timer at most; once it ends, no timer is left.
      expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
      await advance(WRITE_TIMEOUT_MS - 1);
      expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
      await advance(1);
      await p;
      expect(vi.getTimerCount()).toBe(0);
      // Nothing is sent after the reset, and no timer comes back.
      await advance(TEN_MIN);
      expect(vi.getTimerCount()).toBe(0);
      expect(net.calls).toHaveLength(made);
    });

    it("a resend's 409 used ask in flight leaves no timer at reset", async () => {
      const later = replyLater(2);
      useHold({ ...deps(), fetcher: later.fetcher });
      net.answers[0] = FAIL;
      net.held[0] = HOLD;
      await hold();
      await settle();
      await advance(3_000);
      later.reply({ status: 409, body: { error: 'used' } });
      await flush();
      expect(asks()).toHaveLength(1);
      const made = net.calls.length;
      resetHoldState();
      expect(vi.getTimerCount()).toBe(0);
      changed.mockClear();
      net.release(made - 1);
      await settle();
      expect(changed).not.toHaveBeenCalled();
      expect(net.calls).toHaveLength(made);
    });

    it("a reset entry's resend answered 409 used makes no ask", async () => {
      const later = replyLater(2);
      useHold({ ...deps(), fetcher: later.fetcher });
      net.answers[0] = FAIL;
      await hold();
      await settle();
      await advance(3_000);
      expect(sends()).toHaveLength(2);
      const made = net.calls.length;
      const asked = asks().length;
      resetHoldState();
      changed.mockClear();
      later.reply({ status: 409, body: { error: 'used' } });
      await settle();
      expect(asks()).toHaveLength(asked);
      expect(changed).not.toHaveBeenCalled();
      expect(net.calls).toHaveLength(made);
    });

    it('body kept while a send is in flight, then gone at its outcome', async () => {
      net.answers[0] = HOLD;
      await hold();
      await settle();
      expect(hasSig()).toBe(true);
      net.release(0);
      await settle();
      expect(entry().body).toBeNull();
    });
  });
});

// Piece 7's real card against the real hold, as page-hold-card.test.ts runs it.
describe.each(MODES)("piece 7's card on a W37 line, $mode", (m) => {
  const added: [EventTarget, string, any][] = [];
  let stateNow: any;
  const app = () => document.getElementById('app')!;
  const rows = () => app().querySelector('.answer-rows') as HTMLElement;
  const press = (b: Element | null | undefined) => {
    expect(b, 'the button').toBeTruthy();
    b!.dispatchEvent(new Event('click', { bubbles: true }));
  };
  const buttonIn = (root: Element, label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label);
  const confirmIn = (root: Element) => [...root.querySelectorAll('button.confirm')][0] as HTMLButtonElement | undefined;
  const tick = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await flush();
  };
  const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
  /** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
  const go = async (hash: string) => {
    if (location.hash === hash) return;
    const moved = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
    location.hash = hash;
    await moved;
    await tick(0);
  };
  const confirmYes = async () => {
    await tick(600);
    press(confirmIn(rows()));
    await tick(0);
  };

  beforeEach(async () => {
    for (const target of [window, document] as EventTarget[]) {
      const real = target.addEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
        if (fn !== null) added.push([target, type, fn]);
        real(type, fn, o);
      }) as never);
    }
    vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
    resetHoldState();
    resetCardState();
    resetCardLines();
    resetVisitKey();
    idb = fakeIdb();
    useIdbFactory(idb.factory);
    net = fakeFetch();
    vi.stubGlobal('fetch', net.fetcher);
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    stateNow = answeringState({ answering: { ...ANSWERING_ON, mode: m.mode } });
    await go('#/');
  });
  afterEach(() => {
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  });

  it('a waiting card has Cancel and no Confirm: a Confirm cannot be made while the tries run', async () => {
    const f = await fakeDeps({
      current: { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: [fullPreparedFor(itemById(ITEM), m, 1), fullPreparedFor(itemById(ITEM), m, 2), fullPreparedFor(itemById(ITEM), m, 3)],
      signs: Array.from({ length: 8 }, () => SIG),
    });
    useAnswering({ ...f.deps, give: holdAnswer, lineFor });
    useHold({ fetcher: net.fetcher, visitKey: f.deps.visitKey, answeringChanged: vi.fn(answeringChanged) });
    await go('#/item/v2-tap');
    await load(loader, () => {}, [{}, cardSlot, {}, holdSlot, {}, {}]);
    await tick(0);
    for (let i = 0; i < 20; i++) net.answers[i] = FAIL;
    await confirmYes();
    await tick(60_000);
    // 1. The waiting line is drawn, with no Confirm (the minute is over).
    expect(rows().querySelector('.held-line')?.textContent).toBe(WAITING_TEXT);
    expect(confirmIn(rows())).toBeUndefined();
    // 2. Ten minutes on, the answer's own tries are the only calls: no ask, and its body is kept.
    await tick(TEN_MIN);
    expect(net.calls.filter((c) => c.url === ASKED)).toEqual([]);
    // Every call is the answer's own try: four at 0.6 (Confirm), 3.6, 13.6 and 43.6 s, then one a minute from 103.6 s, ten by T0 + 660.6 s.
    expect(sends().map((c) => c.body.answer.id)).toEqual(Array(14).fill(ID(1)));
    expect(heldEntriesForTests().find((e) => e.id === ID(1))!.body).not.toBeNull();
    expect(rows().querySelector('.held-line')?.textContent).toBe(WAITING_TEXT);
  });
});
