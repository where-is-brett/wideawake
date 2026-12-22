// @vitest-environment happy-dom
// The review's fixes, F1 to F5, each in both modes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, itemById, signedFor, type FetchEntry, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { heldPut, useIdbFactory } from '../public/app/device-key.js';
import {
  answeredNow, checkHeld, heldEntriesForTests, holdAnswer, keepState, lineFor, resetCardLines, resetHoldState, sendHeld,
  setCoordinatorForTests, useHold,
} from '../public/app/answer.js';
import { runOrder } from '../public/app/model.js';
import { W11, W35, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { w31 } from '../public/app/view-held.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { renderRun, useAnsweredNow } from '../public/app/view-run.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';

const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const ASKED = '/api/answers/held';
const WAITING_TEXT = 'Waiting to send No, email only. Cancel';
const TEN_MIN = 600_000;
const FAIL: FetchEntry = { status: 500, body: {} };
const USED: FetchEntry = { status: 409, body: { error: 'used' } };
const ENDED: FetchEntry = { status: 409, body: { error: 'ended' } };

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let vk: ReturnType<typeof fakeVisitKey>;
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

/** A visit key whose session can end, and a newer one begin in its place. */
function twoSessions(m: Mode) {
  let session: string | null = ID(900);
  // As visit-key.js's: every drop raises the epoch, a session held or not.
  let epoch = 0;
  const k = {
    drops: [] as string[],
    current: () => (session === null ? null : { session, mode: m.mode, until: m.until }),
    drop: (reason: string) => {
      epoch++;
      session = null;
      k.drops.push(reason);
    },
    begin: (next: string) => {
      session = next;
    },
    /** A start of `next` still waiting on Face ID; finishing it gives 'dismissed' if a drop came meanwhile, as visit-key.js's does. */
    start: (next: string) => {
      const at = epoch;
      return () => {
        if (epoch !== at) return 'dismissed';
        session = next;
        return 'held';
      };
    },
  };
  return k;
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
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  useAnsweredNow(answeredNow);
});
afterEach(() => {
  useAnsweredNow(null);
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetPageMemory();
  setVisibility('visible');
  useIdbFactory(null);
  vi.useRealTimers();
});

describe.each(MODES)("the hostile read's fixes, $mode", (m) => {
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

  describe("F1: a failed ask after a resend's 409 used", () => {
    it('stays waiting: the waiting line kept, the record kept, and the next try is set', async () => {
      net.answers[0] = FAIL;
      net.answers[1] = USED;
      // The only ask is the one after the 409 used: it is refused busy.
      net.held[0] = { status: 503, body: { error: 'busy' } };
      await holdLate();
      await advance(3_000);
      await settle();
      expect(states()).toEqual(['waiting']);
      const line = lineFor(ITEM);
      expect(line?.line.textContent).toBe(WAITING_TEXT);
      expect(line?.confirm).toBe(false);
      expect(dump()).toEqual([expect.objectContaining({ id: ID(1), state: 'waiting' })]);
      expect(askedIds()).toEqual([[ID(1)]]);
      expect(sends()).toHaveLength(2);
      // The next try's timer, and the entry's minute-end timer (the clock was moved to the minute's end, not run).
      expect(vi.getTimerCount()).toBe(2);
    });

    it('a 200 that does not name it stays refused used', async () => {
      net.answers[0] = FAIL;
      net.answers[1] = USED;
      net.held[0] = { status: 200, body: { held: [] } };
      await holdLate();
      await advance(3_000);
      await settle();
      expect(states()).toEqual(['refused']);
      const line = lineFor(ITEM);
      expect(line?.line.textContent).toBe('Not delivered: the site could not store it. Confirm again. Dismiss');
      expect(line?.confirm).toBe(true);
      // A refusal keeps its record.
      expect(dump()).toEqual([expect.objectContaining({ id: ID(1), state: 'refused' })]);
    });

    it('left does not rise on the failed-ask path', async () => {
      location.hash = '#/';
      resetPageMemory();
      const st = answeringState({ answering: { ...ANSWERING_ON, mode: m.mode } });
      const order = runOrder(exampleDisplayV2, null);
      const n = order.length;
      const next = order[order.indexOf(ITEM) + 1] ?? '#end';
      const count = () => renderRun(st, null, next, T0).querySelector('.run-count')!.textContent ?? '';
      net.answers[0] = FAIL;
      net.answers[1] = USED;
      net.held[0] = { status: 503, body: { error: 'busy' } };
      await holdLate();
      expect(count()).toBe(`${n - 1} left`);
      await advance(3_000);
      await settle();
      expect(states()).toEqual(['waiting']);
      expect(answeredNow(ITEM)).toBe(true);
      expect(count()).toBe(`${n - 1} left`);
    });
  });

  describe('F4: the body before the 409 used ask', () => {
    it('is kept when the ask is made; a failed ask then leaves it waiting, and the next try sends it again', async () => {
      /** The memory entries as each held ask is made. */
      const atAsk: string[] = [];
      useHold({
        ...deps(),
        fetcher: (url: string, init?: unknown) => {
          if (url === ASKED) atAsk.push(JSON.stringify(heldEntriesForTests()));
          return net.fetcher(url, init);
        },
      });
      net.answers[0] = FAIL;
      net.answers[1] = USED;
      net.held[0] = HOLD;
      await holdLate();
      await advance(3_000);
      await flush();
      // The only ask is the one after the 409 used, still out.
      expect(atAsk).toHaveLength(1);
      expect(atAsk[0]).toContain(SIG);
      expect(entry().body).not.toBeNull();
      expect(hasSig()).toBe(true);
      // No reply to the ask within WRITE_TIMEOUT_MS: the answer waits to send.
      await advance(WRITE_TIMEOUT_MS);
      expect(states()).toEqual(['waiting']);
      expect(entry().body).not.toBeNull();
      // The next try sends it again, and it is delivered.
      await advance(TEN_MIN);
      expect(sends()).toHaveLength(3);
      expect(states()).toEqual(['sent']);
    });
  });

  describe('F2: a newer session', () => {
    it("a retry after a newer session begins sends the stored body, is refused as ended, and keeps the newer session", async () => {
      const key = twoSessions(m);
      useHold({ ...deps(), visitKey: key });
      net.answers[0] = FAIL;
      // Were the old body sent under the newer session, the Worker would refuse it as ended.
      net.answers[1] = { status: 409, body: { error: 'ended' } };
      await hold();
      // T0: the send, made at Confirm, fails; the first retry is set for T0 + 3 s.
      await settle();
      // T0 + 1 s: the first session reaches its end.
      await advance(1_000);
      key.drop('until');
      // T0 + 2 s: a newer session begins within the gap.
      await advance(1_000);
      key.begin(ID(901));
      const at = net.calls.length;
      // T0 + 3 s: the first retry runs: the stored body goes as it was, and the Worker says ended.
      await advance(1_000);
      await settle();
      expect(net.calls.slice(at).filter((c) => c.url === '/api/answers')).toHaveLength(1);
      expect(sends()).toHaveLength(2);
      expect(states()).toEqual(['refused']);
      // What he sees: the session-ended words, with Confirm to answer again.
      expect(lineFor(ITEM)?.line.textContent).toBe(`${W11} Dismiss`);
      expect(lineFor(ITEM)?.confirm).toBe(true);
      expect(dump()).toEqual([expect.objectContaining({ id: ID(1), state: 'refused', body: null, reason: 'ended' })]);
      // The refusal is for the old session: the newer one is not dropped.
      expect(key.drops).toEqual(['until']);
      expect(key.current()).toEqual({ session: ID(901), mode: m.mode, until: m.until });
      expect(entry().body).toBeNull();
      expect(hasSig()).toBe(false);
      // Nothing is asked.
      await advance(TEN_MIN);
      expect(askedIds()).toEqual([]);
    });
  });

  describe('F5: pagehide', () => {
    it('sends nothing and keeps the waiting answer with its body, stored to be sent when shown', async () => {
      net.answers[0] = FAIL;
      net.answers[1] = HOLD;
      await hold();
      await advance(1_000);
      window.dispatchEvent(pageEvent('pagehide', false));
      await settle();
      expect(sends()).toHaveLength(1);
      expect(states()).toEqual(['waiting']);
      expect(entry().body).not.toBeNull();
      expect(dump()).toEqual([expect.objectContaining({ id: ID(1), state: 'waiting', body: entry().body })]);
    });

    it('the back-forward cache: hidden, pagehide, pageshow and visible send the stored answer once, when shown again', async () => {
      net.answers[0] = FAIL;
      await hold();
      await advance(1_000);
      // Hidden: nothing is sent.
      setVisibility('hidden');
      await settle();
      expect(sends()).toHaveLength(1);
      // The page goes into the back-forward cache.
      window.dispatchEvent(pageEvent('pagehide', true));
      await advance(TEN_MIN);
      expect(sends()).toHaveLength(1);
      // Back from the cache, and shown again: the stored answer goes once, the same body.
      window.dispatchEvent(pageEvent('pageshow', true));
      setVisibility('visible');
      await settle();
      await advance(TEN_MIN);
      expect(sends()).toHaveLength(2);
      expect(sends()[1]!.init.body).toBe(sends()[0]!.init.body);
      expect(states()).toEqual(['sent']);
    });
  });

  // ---- The second review's fixes ----

  describe('31.1: a late 409 ended drops only the session its body was signed under', () => {
    const w11 = () => {
      const line = lineFor(ITEM);
      expect(line?.line.textContent).toBe(`${W11} Dismiss`);
      expect(line?.confirm).toBe(true);
    };

    it("8b's held timer sends the first session's body after a newer session begins: the newer session stays", async () => {
      const key = twoSessions(m);
      useHold({ ...deps(), visitKey: key });
      net.answers[0] = ENDED;
      // Held on a hidden page, which sends nothing at Confirm.
      setVisibility('hidden');
      await hold();
      // T0 + 10 s: a switch drops the first session, with no sendHeld.
      await advance(10_000);
      key.drop('switch');
      // T0 + 20 s: a newer session is held.
      await advance(10_000);
      key.begin(ID(901));
      // T0 + 60 s: the page is shown, and sends the first session's body, as 8b does, and it is refused ended.
      await advance(40_000);
      expect(sends()).toHaveLength(0);
      setVisibility('visible');
      await settle();
      expect(sends()).toHaveLength(1);
      expect(key.drops).toEqual(['switch']);
      expect(key.current()).toEqual({ session: ID(901), mode: m.mode, until: m.until });
      w11();
    });

    it("sendHeld('until') sends nothing early; the first session's held body, sent when due after a newer session begins: the newer session stays", async () => {
      const key = twoSessions(m);
      useHold({ ...deps(), visitKey: key });
      net.answers[0] = ENDED;
      // Held on a hidden page, which sends nothing at Confirm.
      setVisibility('hidden');
      await hold();
      await advance(10_000);
      key.drop('switch');
      await advance(10_000);
      key.begin(ID(901));
      // The newer session's own `until` flush sends nothing.
      expect(await sendHeld('until')).toEqual([]);
      await settle();
      expect(sends()).toHaveLength(0);
      await advance(40_000);
      await settle();
      expect(sends()).toHaveLength(0);
      // Shown, the first session's held body is sent at once.
      setVisibility('visible');
      await settle();
      expect(sends()).toHaveLength(1);
      expect(key.drops).toEqual(['switch']);
      expect(key.current()).toEqual({ session: ID(901), mode: m.mode, until: m.until });
      w11();
    });

    it('a send in flight when a newer session starts: its late ended does not cancel the start waiting on Face ID', async () => {
      const key = twoSessions(m);
      const later = replyLater(1);
      useHold({ ...deps(), fetcher: later.fetcher, visitKey: key });
      await hold();
      // T0: the first send is out, made at Confirm.
      await settle();
      expect(sends()).toHaveLength(1);
      // T0 + 1 s: the first session ends; T0 + 2 s: a newer start waits on Face ID.
      await advance(1_000);
      key.drop('until');
      await advance(1_000);
      const finish = key.start(ID(901));
      // The send's late reply: ended.
      later.reply({ status: 409, body: { error: 'ended' } });
      await settle();
      expect(key.drops).toEqual(['until']);
      expect(finish()).toBe('held');
      expect(key.current()).toEqual({ session: ID(901), mode: m.mode, until: m.until });
      w11();
    });
  });

  describe('31.2 (N1): pagehide sends nothing for held, sending and writing answers, and keeps each body until its answer is settled', () => {
    it('a held answer', async () => {
      // Held on a hidden page, which claims nothing at Confirm.
      net.answers[0] = HOLD;
      setVisibility('hidden');
      await hold();
      expect(states()).toEqual(['held']);
      window.dispatchEvent(pageEvent('pagehide', false));
      await settle();
      expect(sends()).toHaveLength(0);
      expect(states()).toEqual(['held']);
      expect(entry().body).not.toBeNull();
    });

    it('a sending answer', async () => {
      net.answers[0] = HOLD;
      await hold();
      await settle();
      expect(states()).toEqual(['sending']);
      window.dispatchEvent(pageEvent('pagehide', false));
      expect(sends()).toHaveLength(1);
      expect(states()).toEqual(['sending']);
      // Settled, the body goes: the answer is held at the site for its minute.
      net.release(0);
      await settle();
      expect(states()).toEqual(['atSite']);
      expect(entry().body).toBeNull();
      expect(hasSig()).toBe(false);
    });

    it('a writing answer, once its write commits', async () => {
      net.answers[0] = HOLD;
      const release = idb.stallNext();
      const writing = hold();
      await flush();
      expect(states()).toEqual(['writing']);
      // The real order: hidden first, then pagehide.
      setVisibility('hidden');
      window.dispatchEvent(pageEvent('pagehide', false));
      release();
      await writing;
      expect(sends()).toHaveLength(0);
      expect(states()).toEqual(['held']);
      expect(entry().body).not.toBeNull();
    });

    it('the back-forward cache: a held answer is not sent on hidden; pagehide sends nothing, and it is sent once, at once, when shown', async () => {
      const later = replyLater(1);
      useHold({ ...deps(), fetcher: later.fetcher });
      // Held on a hidden page: nothing is sent.
      setVisibility('hidden');
      await hold();
      await settle();
      expect(states()).toEqual(['held']);
      expect(sends()).toHaveLength(0);
      window.dispatchEvent(pageEvent('pagehide', true));
      await settle();
      expect(sends()).toHaveLength(0);
      // Back from the cache and shown again: it is sent at once, and the send ends with a 500, so it waits and goes again.
      window.dispatchEvent(pageEvent('pageshow', true));
      setVisibility('visible');
      await settle();
      expect(sends()).toHaveLength(1);
      expect(states()).toEqual(['sending']);
      later.reply({ status: 500, body: {} });
      await settle();
      expect(states()).toEqual(['waiting']);
      await advance(3_000);
      expect(sends()).toHaveLength(2);
      // The second is delivered inside the minute: held at the site, then Sent at the minute's end.
      expect(states()).toEqual(['atSite']);
      await advance(60_000);
      expect(states()).toEqual(['sent']);
    });
  });

  describe('32: a writing answer at pagehide', () => {
    it('R1: hidden, then pagehide, then the write completes: nothing is sent, the answer is held, and it is sent once shown and due', async () => {
      const later = replyLater(1);
      useHold({ ...deps(), fetcher: later.fetcher });
      const release = idb.stallNext();
      const writing = hold();
      await flush();
      expect(states()).toEqual(['writing']);
      // The real order: hidden first, then pagehide into the back-forward cache.
      setVisibility('hidden');
      window.dispatchEvent(pageEvent('pagehide', true));
      // The write completes afterwards: it is held, and nothing is sent.
      release();
      await writing;
      expect(sends()).toHaveLength(0);
      expect(states()).toEqual(['held']);
      // Back from the cache and shown again: it is sent at once; the send ends with a 500, and it waits and goes again.
      window.dispatchEvent(pageEvent('pageshow', true));
      setVisibility('visible');
      await settle();
      expect(sends()).toHaveLength(1);
      later.reply({ status: 500, body: {} });
      await settle();
      expect(states()).toEqual(['waiting']);
      await advance(3_000);
      expect(sends()).toHaveLength(2);
      // The second is delivered: held at the site, with its body and signature gone, and Sent at the minute's end.
      await settle();
      expect(states()).toEqual(['atSite']);
      await advance(60_000);
      expect(states()).toEqual(['sent']);
      expect(entry().body).toBeNull();
      expect(JSON.stringify(heldEntriesForTests())).not.toContain(SIG);
    });

    it('R2: pagehide, then the record write fails: nothing is sent, the answer is held in memory with its body, and it is sent when due', async () => {
      net.answers[0] = HOLD;
      idb.failNext('put');
      const writing = hold();
      expect(states()).toEqual(['writing']);
      // The real order: hidden first, then pagehide.
      setVisibility('hidden');
      window.dispatchEvent(pageEvent('pagehide', false));
      await writing;
      expect(sends()).toHaveLength(0);
      expect(states()).toEqual(['held']);
      expect(entry().body).not.toBeNull();
      // Shown, it is sent at once, from memory.
      setVisibility('visible');
      await settle();
      expect(sends()).toHaveLength(1);
      net.release(0);
      await settle();
      expect(states()).toEqual(['atSite']);
      expect(entry().body).toBeNull();
      expect(JSON.stringify(heldEntriesForTests())).not.toContain(SIG);
    });
  });

  describe('31.3 to 31.5: the card', () => {
    /** Window 1's A fails all its tries and waits to send; window 2's R, to the same item and later, is in the store; the check asks about R alone, and names nothing. */
    const twoWindows = async () => {
      setCoordinatorForTests('the coordinator');
      for (let i = 0; i < 8; i++) net.answers[i] = 'reject';
      await hold(1);
      // These two calls make R's write a second window's, so it cannot delete A's own record.
      useIdbFactory(idb.factory);
      await heldPut({ id: ID(2), item: ITEM, choice: 'proposed', text: 'No, email only.', at: T0.getTime() + 10_000, state: 'sending' });
      useIdbFactory(idb.factory);
      await advance(60_000);
      await advance(3_000);
      await advance(10_000);
      await advance(30_000);
      // T0 + 223_000: the held check, made at a page load, asks about R alone (A waits to send, and is never asked about), and names nothing.
      await advance(120_000);
      await checkHeld();
      expect(askedIds().at(-1)).toEqual([ID(2)]);
    };

    it('N2: two windows: the own waiting send in answered draws the waiting line, never W31', async () => {
      keepState(answeringState());
      await twoWindows();
      const line = lineFor(ITEM);
      expect(line?.line.textContent).toBe('Waiting to send No, email only. Cancel');
      expect(line?.confirm).toBe(false);
    });

    it("N2: once the state shows the item answered, the card shows that, not the waiting line", async () => {
      location.hash = '#/';
      await twoWindows();
      const f = await fakeDeps({ current: { session: ID(900), mode: m.mode, until: m.until } });
      useAnswering({ ...f.deps, give: holdAnswer, lineFor });
      const on = { ...ANSWERING_ON, mode: m.mode };
      const rows = (st: any) => renderRun(st, null, ITEM, new Date()).querySelector('.answer-rows');
      expect(rows(answeringState({ answering: on }))?.textContent).toContain('Waiting to send');
      expect(rows(answeringState({ answering: on }))?.textContent).not.toContain(w31('the coordinator'));
      // Window 2's answer is live in the state.
      const live = rows(answeringState({ answering: on, liveAnswers: [{ item: ITEM, at: '2026-12-02T22:01:00Z' }] }));
      expect(live?.querySelector('.live-line')).not.toBeNull();
      expect(live?.textContent).not.toContain(w31('the coordinator'));
    });
  });
});
