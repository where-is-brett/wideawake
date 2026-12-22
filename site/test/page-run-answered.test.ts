// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplay } from '../../format/example-display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, setVisibility } from './fake-answering.ts';
import { useIdbFactory } from '../public/app/device-key.js';
import { answeredNow, heldEntriesForTests, holdAnswer, lineFor, resetHoldState, setCoordinatorForTests, startHold, undo, useHold } from '../public/app/answer.js';
import { runOrder } from '../public/app/model.js';
import { W35 } from '../public/app/view-confirm.js';
import { W37, w12, w12First, w31 } from '../public/app/view-held.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { renderRun, useAnsweredNow } from '../public/app/view-run.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const END = '#end';
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const TEN_MIN = 600_000;

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let opens: ReturnType<typeof vi.fn>;

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
// The counter helper, as clean-up-counter.test.ts reads it.
const text = (n: Element) => n.textContent ?? '';
const count = (root: Element) => text(root.querySelector('.run-count')!);
const href = (id: string) => '#/run/' + encodeURIComponent(id);
const idOf = (link: string) => decodeURIComponent(link.slice('#/run/'.length));
const states = () => heldEntriesForTests().map((e) => [e.id, e.state]);
const openMore = async (root: Element) => { const app = document.createElement('main'); app.id = 'app'; app.append(root); document.body.replaceChildren(app); (root.querySelector('button.menu-more') as HTMLButtonElement).click(); await advance(600); };
const fakeAct = () => {
  const calls: string[] = [];
  const act = {
    hold: async (id: string) => (calls.push('hold ' + id), { ok: true }),
    lift: async (id: string) => (calls.push('lift ' + id), { ok: true }),
    send: async () => ({ ok: true }),
  };
  return { act: act as never, calls };
};

/** Walks the run by Next from its first card to the end, then by Back from the end, reading the count on each screen. */
function walk(st: any) {
  const first = runOrder(st.display, null, new Set(st.chat ? st.holds : []))[0]!;
  const forward: string[] = [];
  const counts: string[] = [];
  let id = first;
  for (let i = 0; i < 20; i++) {
    const root = renderRun(st, null, id, T0);
    forward.push(id);
    counts.push(count(root));
    if (id === END) break;
    id = idOf(root.querySelector('a.run-next')!.getAttribute('href')!);
  }
  id = END;
  for (let i = 0; i < 20; i++) {
    const root = renderRun(st, null, id, T0);
    counts.push(count(root));
    const back = root.querySelector('a.run-back');
    if (back === null) break;
    id = idOf(back.getAttribute('href')!);
  }
  return { forward, counts };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
  resetPageMemory();
  resetHoldState();
  location.hash = '#/';
  idb = fakeIdb();
  // Every IndexedDB open is seen.
  const real = idb.factory.open.bind(idb.factory);
  opens = vi.fn((name: string, version?: number) => real(name, version));
  useIdbFactory({ open: opens } as never);
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  useIdbFactory(null);
  resetPageMemory();
  setVisibility('visible');
  vi.useRealTimers();
});

describe.each(MODES)('the run counter counts an answer at once, $mode', (m: Mode) => {
  beforeEach(() => useAnsweredNow(answeredNow));
  afterEach(() => useAnsweredNow(null));
  const onState = (over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode: m.mode }, ...over });
  const order = runOrder(exampleDisplayV2, null);
  const n = order.length;
  /** The card after ITEM in the run, where the run moves on to once ITEM is answered. */
  const next = order[order.indexOf(ITEM) + 1] ?? END;
  const hold = (k = 1, item = ITEM) => holdAnswer(signedFor(itemById(item), 'proposed', m, k));
  /** The hold plugged with fresh fakes. */
  const plug = () => {
    net = fakeFetch();
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
    setCoordinatorForTests('the coordinator');
  };
  /** The first send at hold + 60 s and its three resends all reject. */
  const roundsEnd = async () => {
    await advance(60_000);
    await advance(3_000);
    await advance(10_000);
    await advance(30_000);
  };

  it('answering lowers left at once', async () => {
    plug();
    const st = onState();
    expect(count(renderRun(st, null, next, T0))).toBe(`${n} left`);
    // Sending: the send goes at the Confirm, and its reply is held back.
    net.answers[0] = HOLD;
    expect(await hold(1)).toEqual({ ok: true });
    await advance(0);
    expect(states()).toEqual([[ID(1), 'sending']]);
    expect(count(renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
    // After a 201 inside the minute: held at the site, for Undo.
    net.release(0);
    await advance(0);
    expect(states()).toEqual([[ID(1), 'atSite']]);
    expect(count(renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
    // The minute ends: Sent.
    await advance(60_000);
    expect(states()).toEqual([[ID(1), 'sent']]);
    expect(count(renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
    // While a send's outcome is unknown, it waits to send, on a fresh hold. Its resends (3, 13 and 43 s) fail too.
    resetHoldState();
    plug();
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    expect(await hold(2)).toEqual({ ok: true });
    await advance(60_000);
    expect(states()).toEqual([[ID(2), 'waiting']]);
    expect(lineFor(ITEM)?.line.textContent).toBe('Waiting to send No, email only. Cancel');
    expect(count(renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
  });

  it('a card both held (Not now) and answered counts once, as answered', async () => {
    plug();
    const st = onState({ chat: true, holds: [ITEM] });
    const held = runOrder(exampleDisplayV2, null, new Set([ITEM]));
    expect(count(renderRun(st, null, held[0]!, T0))).toBe(`${n - 1} left · 1 not now`);
    await hold(1);
    expect(states()).toEqual([[ID(1), 'held']]);
    const seen = [...held, END].map((id) => count(renderRun(st, null, id, T0)));
    expect(seen).toEqual([...held, END].map(() => `${n - 1} left`));
  });

  it('the count never steps back on Next, Back or Not now during the gap', async () => {
    plug();
    const st = onState({ chat: true });
    await hold(1);
    expect(states()).toEqual([[ID(1), 'held']]);
    // Every card of the run and the end, by Next and then by Back.
    const a = walk(st);
    expect(a.forward).toEqual([...order, END]);
    expect(a.counts).toEqual(a.counts.map(() => `${n - 1} left`));
    // Not now on another card, then the state its write leaves behind.
    location.hash = href(OTHER);
    const w = fakeAct();
    const root = renderRun(st, null, OTHER, T0, w.act);
    await openMore(root);
    (document.querySelector('.menu button.later-hold') as HTMLButtonElement).click();
    await flush();
    expect(w.calls).toEqual(['hold ' + OTHER]);
    const after = onState({ chat: true, holds: [OTHER] });
    const b = walk(after);
    expect(b.forward).toEqual([...runOrder(exampleDisplayV2, null, new Set([OTHER])), END]);
    expect(b.counts).toEqual(b.counts.map(() => `${n - 2} left · 1 not now`));
  });

  it('an Undo raises left again', async () => {
    plug();
    const st = onState();
    await hold(1);
    expect(count(renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
    await advance(600);
    // The send went at the Confirm, so Undo asks the site to withdraw it (the stub says withdrawn).
    expect(await undo(ID(1))).toBe(true);
    await advance(0);
    expect(states()).toEqual([[ID(1), 'undone']]);
    expect(count(renderRun(st, null, next, T0))).toBe(`${n} left`);
  });

  it('a real refusal or a conclusive not-held raises left again', async () => {
    plug();
    const st = onState();
    // A 422 rev.
    net.answers[0] = { status: 422, body: { error: 'rev' } };
    await hold(1, ITEM);
    expect(count(renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
    await advance(60_000);
    expect(heldEntriesForTests().map((e) => [e.id, e.state])).toEqual([[ID(1), 'refused']]);
    expect(count(renderRun(st, null, next, T0))).toBe(`${n} left`);
    // A 409 used that the Worker does not hold, on another item: refused, the site could not store it.
    net.answers[1] = { status: 409, body: { error: 'used' } };
    await hold(2, OTHER);
    expect(count(renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
    await advance(60_000);
    expect(heldEntriesForTests().find((e) => e.id === ID(2))!.state).toBe('refused');
    expect(net.calls.filter((c) => c.url === '/api/answers/held').map((c) => c.body.ids)).toEqual([[ID(2)]]);
    expect(lineFor(OTHER)?.line.textContent).toBe('Not delivered: the site could not store it. Confirm again. Dismiss');
    expect(count(renderRun(st, null, next, T0))).toBe(`${n} left`);
  });

  it('a 409 live keeps it answered', async () => {
    plug();
    const st = onState();
    net.answers[0] = { status: 409, body: { error: 'live' } };
    await hold(1);
    await advance(60_000);
    expect(states()).toEqual([[ID(1), 'refused']]);
    expect(lineFor(ITEM)?.confirm).toBe(false);
    expect(lineFor(ITEM)?.line.textContent).toBe('Not delivered: this was already answered on another device Dismiss');
    expect(count(renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
  });

  it('a never-sent entry is held in memory for its full minute, and reads n - 1 left', async () => {
    plug();
    const st = onState();
    // Its record write is refused and the calls are gone when it would be sent: held in memory, not yet sent.
    idb.failNext('put');
    const p = hold(1);
    useHold(null);
    await p;
    expect(states()).toEqual([[ID(1), 'held']]);
    expect(lineFor(ITEM)?.confirm).toBe(false);
    // What he sees: the held line with its seconds and Undo, and the warning that closing the page loses the answer.
    expect(lineFor(ITEM)?.line.textContent).toBe(`${w12First(60)} Closing this page will lose this answer.`);
    expect(count(renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
    // Its minute is whole: nothing is sent, and it is still held, at 59 999 ms.
    await advance(59_999);
    expect(net.calls).toHaveLength(0);
    expect(states()).toEqual([[ID(1), 'held']]);
    expect(count(renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
    await advance(1);
    expect(states()).toEqual([[ID(1), 'waiting']]);
    expect(count(renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
  });

  it("the state's liveAnswers takes over", async () => {
    plug();
    // 1. Answered and sent.
    await hold(1);
    await advance(60_000);
    expect(states()).toEqual([[ID(1), 'sent']]);
    const before = onState();
    startHold(before);
    expect(count(renderRun(before, null, next, T0))).toBe(`${n - 1} left`);
    // 2. A state with the item in liveAnswers is drawn.
    const live = onState({ liveAnswers: [{ item: ITEM, at: '2026-12-02T22:01:00Z' }] });
    startHold(live);
    expect(answeredNow(ITEM)).toBe(false);
    expect(count(renderRun(live, null, next, T0))).toBe(`${n - 1} left`);
    // 3. A later state without it (a "Not recorded" receipt).
    const gone = onState({ liveAnswers: [] });
    startHold(gone);
    expect(count(renderRun(gone, null, next, T0))).toBe(`${n} left`);
  });

  it('off, nothing answered: the count is as before', async () => {
    const plain = (over: Record<string, unknown> = {}) => ({
      me: { label: 'Me', owner: true },
      chat: true,
      display: exampleDisplay,
      receivedAt: '2026-12-02T11:30:00Z',
      holds: [] as string[],
      previousVisit: null as string | null,
      chats: {},
      ...over,
    });
    const run = runOrder(exampleDisplay, null);
    const k = run.length;
    /** Each card drawn as the router draws it: the hold slot's beforeDraw first. */
    const drawn = (st: any, id: string) => {
      startHold(st);
      return count(renderRun(st, null, id, T0));
    };
    // Nothing held.
    const none = plain();
    expect([...run, END].map((id) => drawn(none, id))).toEqual([...run, END].map(() => `${k} left`));
    // One held.
    const one = plain({ holds: [run[0]!] });
    const held = runOrder(exampleDisplay, null, new Set([run[0]!]));
    expect([...held, END].map((id) => drawn(one, id))).toEqual([...held, END].map(() => `${k - 1} left · 1 not now`));
    // Every card held.
    const all = plain({ holds: [...run] });
    const allHeld = runOrder(exampleDisplay, null, new Set(run));
    expect([...allHeld, END].map((id) => drawn(all, id))).toEqual([...allHeld, END].map(() => `0 left · ${k} not now`));
    await advance(TEN_MIN);
    expect(opens).not.toHaveBeenCalled();
  });
});

describe.each(MODES)('the run counter with nothing registered, $mode', (m: Mode) => {
  const order = runOrder(exampleDisplayV2, null);
  const n = order.length;
  const next = order[order.indexOf(ITEM) + 1] ?? END;

  it('an answer held for Undo leaves the count to the state alone, as before the piece', async () => {
    net = fakeFetch();
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
    setCoordinatorForTests('the coordinator');
    const st = answeringState({ answering: { ...ANSWERING_ON, mode: m.mode } });
    expect(count(renderRun(st, null, next, T0))).toBe(`${n} left`);
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    expect(states()).toEqual([[ID(1), 'held']]);
    expect(count(renderRun(st, null, next, T0))).toBe(`${n} left`);
  });
});

describe('the hold slot registers the count source', () => {
  const m = MODES[0]!;
  const order = runOrder(exampleDisplayV2, null);
  const n = order.length;
  const next = order[order.indexOf(ITEM) + 1] ?? END;
  /** The modules of the fresh load, so they are cleaned up after it. */
  let fresh: { answer: typeof import('../public/app/answer.js'); keys: typeof import('../public/app/device-key.js') } | null = null;
  afterEach(() => {
    if (fresh === null) return;
    fresh.answer.resetHoldState();
    fresh.answer.useHold(null);
    fresh.keys.useIdbFactory(null);
    fresh = null;
  });

  it('loaded as the page loads it, the slot makes a held and then sent answer lower the count', async () => {
    // A fresh load of the modules: this file's own useAnsweredNow calls reach only its first copy of view-run.js.
    vi.resetModules();
    const keys = await import('../public/app/device-key.js');
    const answer = await import('../public/app/answer.js');
    const run = await import('../public/app/view-run.js');
    await import('../public/app/slots/hold.js');
    fresh = { answer, keys };
    keys.useIdbFactory({ open: opens } as never);
    net = fakeFetch();
    answer.useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
    answer.setCoordinatorForTests('the coordinator');
    const st = answeringState({ answering: { ...ANSWERING_ON, mode: m.mode } });
    const freshStates = () => answer.heldEntriesForTests().map((e) => [e.id, e.state]);
    expect(count(run.renderRun(st, null, next, T0))).toBe(`${n} left`);
    // Held for Undo.
    expect(await answer.holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    expect(freshStates()).toEqual([[ID(1), 'held']]);
    expect(count(run.renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
    // Sent.
    await advance(60_000);
    expect(freshStates()).toEqual([[ID(1), 'sent']]);
    expect(count(run.renderRun(st, null, next, T0))).toBe(`${n - 1} left`);
  });
});
