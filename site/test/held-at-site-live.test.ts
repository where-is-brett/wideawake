// @vitest-environment happy-dom
// Held at the site, with a state that lists the item live inside the minute: the page that holds the answer keeps its
// own pill and Undo over W30 for the minute; another page with no entry for the item draws W30 (red tests, written
// before the code).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { heldEntriesForTests, holdAnswer, lineFor, resetCardLines, resetHoldState, undo, useHold } from '../public/app/answer.js';
import { W13 } from '../public/app/view-held.js';
import { answeringChanged, resetCardState, useAnswering, w30 } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { fetchedAtOf } from '../public/app/model.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const HASH = `#/item/${ITEM}`;
const COORD = exampleDisplayV2.vocab.coordinator;
const AT = T0.toISOString();
const PILL = /Sending in \d+ s · Undo\./;
const W30_START = 'This dashboard holds your answer to this item';

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
let stateFetches = 0;
/** Listeners added to window and document, to take off again. */
const added: [EventTarget, string, any][] = [];

const app = () => document.getElementById('app')!;
const text = () => app().textContent ?? '';
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** While set, a state fetch begins but its reply waits for the gate, then gives the state set at that time. */
let stateGate: Promise<void> | null = null;
const loader = async (url: string) => {
  if (url === '/api/state') stateFetches += 1;
  if (url === '/api/state' && stateGate !== null) await stateGate;
  return { ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) };
};
/** Holds the next state fetches' replies until the returned call opens the gate. */
const holdStates = () => {
  let open = () => {};
  stateGate = new Promise<void>((res) => {
    open = res;
  });
  return () => {
    stateGate = null;
    open();
  };
};
const withHold = () => [{}, cardSlot, {}, holdSlot, {}, {}];
const withdraws = () => net.calls.filter((c) => c.url === '/api/answers/withdraw');
const sends = () => net.calls.filter((c) => c.url === '/api/answers');
const confirms = () => [...app().querySelectorAll('button.confirm, button.confirm-this')];
const liveLine = () => app().querySelector('.live-line');
const cardUndo = () => [...app().querySelectorAll('.held-line button')].find((b) => b.textContent === 'Undo') as HTMLButtonElement | undefined;
/** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};
const unload = () => {
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
};
const onState = (m: Mode, over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode: m.mode }, ...over });
const liveState = (m: Mode) => onState(m, { liveAnswers: [{ item: ITEM, at: AT }] });

beforeEach(async () => {
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      real(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
  stateFetches = 0;
  stateGate = null;
  resetHoldState();
  resetCardState();
  resetCardLines();
  useMotion(null);
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  await go('#/');
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  unload();
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(MODES)('the own answer at the site keeps its pill over W30 for the minute, $mode', (m: Mode) => {
  /** The page loaded with the real card and hold slots, the card giving through the hold. */
  const start = async () => {
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
    const f = await fakeDeps({
      current: { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: [fullPreparedFor(itemById(ITEM), m, 1)],
      signs: [SIG],
    });
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
    useAnswering(f.deps);
    const r = await load(loader, () => {}, withHold());
    await advance(0);
    return r;
  };
  /** Confirmed on the item's sheet of a shown page: sent at once and held at the site. Then a state listing it live is drawn. */
  const atSiteThenLive = async () => {
    stateNow = onState(m);
    const r = await start();
    await go(HASH);
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    await advance(1_000);
    expect(sends(), 'sent at its Confirm').toHaveLength(1);
    expect(text(), 'the pill before any live state').toMatch(PILL);
    stateNow = liveState(m);
    await r.refresh();
    await advance(0);
    return r;
  };

  it('a state listing the item live inside the minute: the card keeps the pill with Undo, no W30, no Confirm', async () => {
    await atSiteThenLive();
    expect(text(), 'the pill').toMatch(PILL);
    expect(cardUndo(), 'with Undo').toBeTruthy();
    expect(liveLine(), 'no W30').toBeNull();
    expect(text()).not.toContain(W30_START);
    expect(confirms(), 'no Confirm').toHaveLength(0);
  });

  it('its Undo withdraws it from the site, and W13 is drawn', async () => {
    await atSiteThenLive();
    // The site no longer lists it once withdrawn.
    stateNow = onState(m);
    cardUndo()!.click();
    await advance(1_000);
    expect(withdraws(), 'one withdraw').toHaveLength(1);
    expect(text()).toContain(W13);
    expect(liveLine(), 'no W30').toBeNull();
    expect(text()).not.toContain(W30_START);
  });

  it('after the Undo, a later state that lists the item live again (answered elsewhere) draws W30', async () => {
    const r = await atSiteThenLive();
    stateNow = onState(m);
    cardUndo()!.click();
    await advance(1_000);
    expect(withdraws(), 'one withdraw').toHaveLength(1);
    expect(text()).toContain(W13);
    expect(liveLine(), 'no W30 yet').toBeNull();
    stateNow = onState(m, { liveAnswers: [{ item: ITEM, at: new Date(Date.now() + 1_000).toISOString() }] });
    await advance(2_000);
    await r.refresh();
    await advance(0);
    expect(liveLine(), 'W30 again').not.toBeNull();
    expect(liveLine()?.textContent?.startsWith(W30_START)).toBe(true);
    expect(text(), 'no W13').not.toContain(W13);
    expect(confirms(), 'no Confirm').toHaveLength(0);
  });

  /**
   * The Undo's withdraw is held; a state fetch begins while the Worker still lists the answer; then the withdrawn
   * verdict comes, and only after it the fetch's reply.
   */
  const staleAfterVerdict = async (stale: unknown) => {
    const r = await atSiteThenLive();
    net.withdraw[0] = HOLD;
    cardUndo()!.click();
    await advance(1_000);
    expect(withdraws(), 'one withdraw, held').toHaveLength(1);
    const open = holdStates();
    stateNow = stale;
    const fetching = r.refresh();
    await advance(500);
    net.release(net.calls.indexOf(withdraws()[0]!));
    await advance(500);
    expect(text(), 'W13 at the verdict').toContain(W13);
    open();
    await fetching;
    await advance(0);
    return r;
  };

  it("every state the page fetches carries its fetch's start: the load's first, a later one, and an unchanged one", async () => {
    stateNow = onState(m);
    const r = await start();
    const first = r.state();
    expect(fetchedAtOf(first), 'the load marks its first state').toBe(performance.now());
    await go(HASH);
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    await advance(1_000);
    stateNow = liveState(m);
    const began = performance.now();
    await r.refresh();
    expect(fetchedAtOf(r.state()), 'a later state, inside the minute').toBe(began);
    await advance(1_000);
    const again = performance.now();
    await r.refresh();
    expect(r.state(), 'an unchanged reply is a new object').not.toBe(first);
    expect(fetchedAtOf(r.state()), 'an unchanged state is marked too').toBe(again);
  });

  it('a stale state fetched before the verdict and drawn after it, unchanged (redrawn by a hash change), keeps W13', async () => {
    await staleAfterVerdict(liveState(m));
    await go('#/');
    await go(HASH);
    expect(text(), 'W13 stays').toContain(W13);
    expect(liveLine(), 'no W30').toBeNull();
  });

  it('a stale copy with one other field changed, fetched before the verdict and drawn after it, keeps W13', async () => {
    await staleAfterVerdict({ ...liveState(m), receivedAt: '2026-12-02T11:31:00Z' });
    expect(text(), 'W13 stays').toContain(W13);
    expect(liveLine(), 'no W30').toBeNull();
  });

  it('an answer held on the phone, taken back while a state listing another answer live is fetched, then that state drawn: W30, no Confirm', async () => {
    stateNow = onState(m);
    const r = await start();
    await go(HASH);
    setVisibility('hidden');
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    await advance(1_000);
    expect(sends(), 'nothing sent while hidden').toHaveLength(0);
    const open = holdStates();
    stateNow = liveState(m);
    const fetching = r.refresh();
    await advance(500);
    expect(await undo(ID(1), 'line')).toBe(true);
    await advance(500);
    expect(text(), 'W13 at the Undo').toContain(W13);
    open();
    await fetching;
    await advance(0);
    expect(liveLine()?.textContent).toBe(w30(AT, COORD, new Date()));
    expect(text(), 'no W13').not.toContain(W13);
    expect(confirms(), 'no Confirm').toHaveLength(0);
    expect(sends(), 'nothing sent').toHaveLength(0);
  });

  it('a send that failed (waiting, one try made) under a live state: the pill wins; at the minute end W30 is drawn with no new state', async () => {
    stateNow = onState(m);
    const r = await start();
    await go(HASH);
    for (let i = 0; i < 20; i++) net.answers.push('reject');
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    await advance(1_000);
    expect(sends(), 'tried once, at its Confirm').toHaveLength(1);
    expect(heldEntriesForTests().map((e) => e.state), 'waiting after its one try').toEqual(['waiting']);
    stateNow = liveState(m);
    await r.refresh();
    await advance(0);
    expect(text(), 'the pill').toMatch(PILL);
    expect(liveLine(), 'no W30').toBeNull();
    const fetched = stateFetches;
    await advance(60_000);
    expect(stateFetches, 'no new state').toBe(fetched);
    expect(liveLine()?.textContent).toBe(w30(AT, COORD, new Date()));
    expect(text(), 'no pill').not.toMatch(PILL);
  });

  it('at the minute end with no Undo, W30 is drawn with no state fetched after the one inside the minute', async () => {
    await atSiteThenLive();
    const fetched = stateFetches;
    await advance(60_000);
    expect(stateFetches, 'no new state').toBe(fetched);
    expect(liveLine()?.textContent).toBe(w30(AT, COORD, new Date()));
    expect(text(), 'no pill').not.toMatch(PILL);
    expect(confirms(), 'no Confirm').toHaveLength(0);
    expect(sends(), 'sent once only').toHaveLength(1);
  });

  it('another page load with no entry for the item draws W30 from the same state inside the minute', async () => {
    await atSiteThenLive();
    // Another device: fresh state in memory and an empty store.
    unload();
    resetHoldState();
    resetCardState();
    resetCardLines();
    idb = fakeIdb();
    useIdbFactory(idb.factory);
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    await start();
    await advance(1_000);
    expect(location.hash).toBe(HASH);
    expect(liveLine()?.textContent).toBe(w30(AT, COORD, new Date()));
    expect(text(), 'no pill').not.toMatch(PILL);
    expect(confirms(), 'no Confirm').toHaveLength(0);
  });

  it('an answer held on the phone (hidden page, nothing sent) under a live state: W30 is drawn, the mark is another answer', async () => {
    stateNow = onState(m);
    const r = await start();
    await go(HASH);
    setVisibility('hidden');
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    await advance(1_000);
    expect(sends(), 'nothing sent while hidden').toHaveLength(0);
    stateNow = liveState(m);
    await r.refresh();
    await advance(0);
    expect(liveLine()?.textContent).toBe(w30(AT, COORD, new Date()));
    expect(text(), 'no pill').not.toMatch(PILL);
    expect(confirms(), 'no Confirm').toHaveLength(0);
    expect(sends(), 'still nothing sent').toHaveLength(0);
  });

  it('after the minute, a fresh state still gives W30', async () => {
    const r = await atSiteThenLive();
    await advance(60_000);
    await r.refresh();
    await advance(0);
    expect(liveLine()?.textContent).toBe(w30(AT, COORD, new Date()));
    expect(text(), 'no pill').not.toMatch(PILL);
    expect(confirms(), 'no Confirm').toHaveLength(0);
  });
});
