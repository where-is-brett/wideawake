// @vitest-environment happy-dom
// Card advance: taps that land on the next card. For 600 ms after an advance, the card drawn there refuses
// Confirm (the face guard), Not now and Bring back (answering on).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { MODES, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, SIG, ID, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { heldEntriesForTests, holdAnswer, lineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { CONFIRM_MORE, CONFIRM_THIS, answeringChanged, resetCardState, useAdvanced, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { guardAfterAdvance, resetPageMemory } from '../public/app/view-item.js';
import { markFocusNext } from '../public/app/view-run.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';


const T0 = new Date('2026-12-02T22:00:00Z');
// The all-groups order is v2-confirm, v2-tap (alpha), v2-session, v2-check (beta), v2-bare (loose).
const TAP = 'v2-tap';
const MORE = 'v2-confirm';
const NEXT = 'v2-session';
const GUARD = 600;

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
/** Listeners added to window and document, to take off again. */
const added: [EventTarget, string, any][] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** The holds the page wrote, as `PUT /api/holds/<id>` and `DELETE /api/holds/<id>`: they go through the router's fetcher. */
const holdLog: string[] = [];
const loader = async (url: string, init?: any) => {
  if (url.startsWith('/api/holds/')) {
    holdLog.push(`${init?.method} ${url}`);
    // The next state read shows the hold, or no longer shows it.
    const id = decodeURIComponent(url.slice('/api/holds/'.length));
    stateNow.holds = (stateNow.holds as string[]).filter((x) => x !== id);
    if (init?.method === 'PUT') stateNow.holds.push(id);
    return { ok: true, status: 204, json: async () => ({}) };
  }
  return { ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) };
};
const withHold = () => [{}, cardSlot, {}, holdSlot, {}, {}];
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  b!.dispatchEvent(new Event('click', { bubbles: true }));
};
const buttonIn = (root: Element, label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement | undefined;
/** The marker of a card he cannot answer on the page: an answer bar with no answer rows and none of the old footer's parts. Undefined on an answering card. */
const plainBarIn = (root: Element) => {
  const bar = root.querySelector('.answer-bar') as HTMLElement | null;
  if (bar === null || bar.querySelector('.answer-rows') !== null) return undefined;
  for (const sel of ['.answer-label', '.answer-at', 'button.copy', '.readback']) expect(bar.querySelector(sel), sel).toBeNull();
  expect(bar.textContent ?? '', 'no Copy name').not.toContain('Copy name');
  return bar;
};
const confirmButton = () => app().querySelector('.answer-bar button.confirm') as HTMLButtonElement | null;
const openMore = () => press(app().querySelector('button.menu-more'));
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
/** Goes to the hash, and waits for its hashchange and the draw it makes. */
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
const drawnItem = () => app().querySelector('[data-item]')?.getAttribute('data-item') ?? null;
const holdCalls = () => [...holdLog];

beforeEach(async () => {
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      real(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  holdLog.length = 0;
  resetPageMemory();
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

describe.each(MODES)('taps that land on the next card, $mode', (m: Mode) => {
  /** Chat is on, so every card draws Not now (and Bring back when held). */
  const onState = (holds: string[] = []) => answeringState({ chat: true, holds, answering: { ...ANSWERING_ON, mode: m.mode } });
  /** The page on `#/` with the hold on and the card plugged, giving through holdAnswer; the cards open in this order. */
  const start = async (opened: string[], items: (id: string) => any = itemById) => {
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
    const f = await fakeDeps({
      current: { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: opened.map((id, i) => fullPreparedFor(items(id), m, i + 1)),
      signs: opened.map(() => SIG),
    });
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
    useAnswering(f.deps);
    await load(loader, () => {}, withHold());
    await advance(0);
  };
  /**
   * Like `start`, with v2-session made a tap card too: the display has one answerable tap card, and a card that is not
   * answerable draws the plain Chat / Not now row, not an open card's.
   */
  const startTwin = async (opened: string[], twinId = NEXT, holds: string[] = []) => {
    const twin = onState(holds);
    twin.display = structuredClone(twin.display);
    const items = twin.display.items;
    items.find((i: any) => i.id === twinId).fields = structuredClone(items.find((i: any) => i.id === TAP).fields);
    stateNow = twin;
    await start(opened, (id) => items.find((i: any) => i.id === id));
  };
  /** Presses Confirm on the tap card he is on, and waits for the move to the next card. Time then stands at 0. */
  const answerTap = async () => {
    await advance(GUARD);
    press(confirmButton());
    const changed = hashChanged();
    await changed;
    await advance(0);
  };
  const notNow = () => buttonIn(app(), 'Not now');
  const removeHold = () => buttonIn(app(), 'Bring back');

  beforeEach(() => {
    stateNow = onState();
  });

  it("after a tap answer, card 2's Confirm inside 600 ms does nothing", async () => {
    await startTwin([TAP, NEXT]);
    await go('#/run/v2-tap');
    await answerTap();
    expect(location.hash).toBe('#/run/v2-session');
    expect(drawnItem()).toBe(NEXT);
    const confirm = confirmButton();
    expect(confirm, 'card 2 draws Confirm').toBeTruthy();
    await advance(GUARD - 1);
    const before = location.hash;
    press(confirm);
    await advance(0);
    // Nothing recorded: card 2 has no hold entry, and the hash is where it was.
    expect(heldEntriesForTests().map((e) => e.item)).toEqual([TAP]);
    expect(location.hash).toBe(before);
    // After the 600 ms the same Confirm records, and the run moves on.
    await answerTap();
    expect(heldEntriesForTests().map((e) => e.item)).toEqual([TAP, NEXT]);
  });

  it('Not now inside 600 ms of the advance does nothing; after 600 ms it holds', async () => {
    await startTwin([TAP, NEXT]);
    await go('#/run/v2-tap');
    await answerTap();
    expect(drawnItem()).toBe(NEXT);
    openMore();
    expect(notNow()!.disabled).toBe(true);
    press(notNow());
    await advance(GUARD - 1);
    expect(holdCalls()).toEqual([]);
    expect(location.hash).toBe('#/run/v2-session');
    expect(notNow()!.disabled).toBe(true);
    // The guard ends on its own, with no redraw.
    await advance(1);
    expect(notNow()!.disabled).toBe(false);
    press(notNow());
    await advance(0);
    expect(holdCalls()).toEqual(['PUT /api/holds/v2-session']);
  });

  it('Bring back the same, on a held card reached by an advance', async () => {
    // alpha's order is v2-tap, then the held v2-confirm last.
    stateNow = onState([MORE]);
    await start([TAP, MORE]);
    await go('#/run/alpha/v2-tap');
    await answerTap();
    expect(location.hash).toBe('#/run/alpha/v2-confirm');
    expect(drawnItem()).toBe(MORE);
    openMore();
    expect(removeHold()!.disabled).toBe(true);
    press(removeHold());
    await advance(GUARD - 1);
    expect(holdCalls()).toEqual([]);
    expect(removeHold()!.disabled).toBe(true);
    await advance(1);
    expect(removeHold()!.disabled).toBe(false);
    press(removeHold());
    await advance(0);
    expect(holdCalls()).toEqual(['DELETE /api/holds/v2-confirm']);
  });

  it("the same after the confirm screen's advance", async () => {
    await start([MORE, MORE, TAP]);
    await go('#/run/v2-confirm');
    await advance(GUARD);
    press(app().querySelector('.option[data-key="proposed"]'));
    await advance(GUARD);
    expect(confirmButton()!.disabled).toBe(false);
    await go('#/confirm/v2-confirm/proposed');
    expect(buttonIn(app(), CONFIRM_THIS)).toBeTruthy();
    await advance(GUARD);
    const changed = hashChanged();
    press(buttonIn(app(), CONFIRM_THIS));
    await changed;
    await advance(0);
    expect(location.hash).toBe('#/run/v2-tap');
    expect(drawnItem()).toBe(TAP);
    openMore();
    expect(notNow()!.disabled).toBe(true);
    press(notNow());
    await advance(GUARD - 1);
    expect(holdCalls()).toEqual([]);
    await advance(1);
    expect(notNow()!.disabled).toBe(false);
    press(notNow());
    await advance(0);
    expect(holdCalls()).toEqual(['PUT /api/holds/v2-tap']);
  });

  it('the same after Undo moves him: the strip Undo from a run card', async () => {
    await start([MORE, TAP]);
    // MORE is answered and held, then he is on TAP's card; the strip is MORE's.
    await go('#/run/v2-confirm');
    expect(await holdAnswer({ item: MORE, key: 'proposed', session: ID(900), signature: SIG, answer: fullPreparedFor(itemById(MORE), m, 1) as any })).toEqual({ ok: true });
    await advance(0);
    await go('#/run/v2-tap');
    expect(drawnItem()).toBe(TAP);
    await advance(GUARD);
    const undo = buttonIn(app().querySelector('.hold-strip')!, 'Undo');
    const changed = hashChanged();
    press(undo);
    await changed;
    await advance(0);
    expect(location.hash).toBe('#/run/v2-confirm');
    expect(drawnItem()).toBe(MORE);
    openMore();
    expect(notNow()!.disabled).toBe(true);
    press(notNow());
    await advance(GUARD - 1);
    expect(holdCalls()).toEqual([]);
    await advance(1);
    expect(notNow()!.disabled).toBe(false);
    press(notNow());
    await advance(0);
    expect(holdCalls()).toEqual(['PUT /api/holds/v2-confirm']);
  });

  it('an advance onto a card that cannot be answered: its Not now waits 600 ms', async () => {
    // The unaltered display: v2-session cannot be answered, so it draws the plain Chat / Not now row.
    await start([TAP, NEXT]);
    await go('#/run/v2-tap');
    await answerTap();
    expect(location.hash).toBe('#/run/v2-session');
    expect(drawnItem()).toBe(NEXT);
    expect(plainBarIn(app())).toBeTruthy();
    openMore();
    expect(notNow()!.disabled).toBe(true);
    press(notNow());
    await advance(GUARD - 1);
    expect(holdCalls()).toEqual([]);
    expect(notNow()!.disabled).toBe(true);
    await advance(1);
    expect(notNow()!.disabled).toBe(false);
    press(notNow());
    await advance(0);
    expect(holdCalls()).toEqual(['PUT /api/holds/v2-session']);
  });

  describe("an answering card's own Not now", () => {
    /** Presses Not now on the card he is on, and waits for the move it makes. */
    const holdMoving = async () => {
      const changed = hashChanged();
      press(notNow());
      await changed;
      await advance(0);
    };

    it('a double tap holds only that card, and the second tap on a plain next card does nothing', async () => {
      await start([TAP, NEXT]);
      await go('#/run/v2-tap');
      openMore();
      await advance(GUARD);
      await holdMoving();
      expect(location.hash).toBe('#/run/v2-session');
      expect(drawnItem()).toBe(NEXT);
      expect(plainBarIn(app())).toBeTruthy();
      expect(holdCalls()).toEqual(['PUT /api/holds/v2-tap']);
      // The second tap of the double tap lands on the next card.
      openMore();
      expect(notNow()!.disabled).toBe(true);
      press(notNow());
      await advance(GUARD - 1);
      expect(holdCalls()).toEqual(['PUT /api/holds/v2-tap']);
      await advance(1);
      expect(notNow()!.disabled).toBe(false);
      press(notNow());
      await advance(0);
      expect(holdCalls()).toEqual(['PUT /api/holds/v2-tap', 'PUT /api/holds/v2-session']);
    });

    it('the second tap on an answering next card does nothing', async () => {
      await start([MORE, TAP]);
      await go('#/run/v2-confirm');
      openMore();
      await advance(GUARD);
      await holdMoving();
      expect(location.hash).toBe('#/run/v2-tap');
      expect(drawnItem()).toBe(TAP);
      expect(plainBarIn(app())).toBeUndefined();
      expect(holdCalls()).toEqual(['PUT /api/holds/v2-confirm']);
      openMore();
      expect(notNow()!.disabled).toBe(true);
      press(notNow());
      await advance(GUARD - 1);
      expect(holdCalls()).toEqual(['PUT /api/holds/v2-confirm']);
      await advance(1);
      expect(notNow()!.disabled).toBe(false);
      press(notNow());
      await advance(0);
      expect(holdCalls()).toEqual(['PUT /api/holds/v2-confirm', 'PUT /api/holds/v2-tap']);
    });
  });

  describe('Not now moves guard directly, and call no advanced', () => {
    /** Registers a spy as the run view's advanced hook, and puts an equal function back after. */
    const withSpy = async (run: (spy: ReturnType<typeof vi.fn>) => Promise<void>) => {
      const spy = vi.fn();
      useAdvanced(spy);
      try {
        await run(spy);
      } finally {
        // view-run registers this pair at load and keeps no handle on it: the same two calls, put back.
        useAdvanced((hash: string, item: string | null) => {
          guardAfterAdvance(hash);
          markFocusNext(item);
        });
      }
    };
    const holdOn = async () => {
      const changed = hashChanged();
      press(notNow());
      await changed;
      await advance(0);
    };

    it('a Not now move calls no advanced, on an answering card and on a plain card', async () => {
      await start([TAP, NEXT]);
      await withSpy(async (spy) => {
        await go('#/run/v2-tap');
        openMore();
        await advance(GUARD);
        expect(plainBarIn(app())).toBeUndefined();
        await holdOn();
        expect(location.hash).toBe('#/run/v2-session');
        expect(holdCalls()).toEqual(['PUT /api/holds/v2-tap']);
        expect(spy).not.toHaveBeenCalled();
        // The plain card he landed on: its own Not now, after the guard.
        expect(plainBarIn(app())).toBeTruthy();
        openMore();
        await advance(GUARD);
        await holdOn();
        expect(location.hash).toBe('#/run/v2-check');
        expect(holdCalls()).toEqual(['PUT /api/holds/v2-tap', 'PUT /api/holds/v2-session']);
        expect(spy).not.toHaveBeenCalled();
      });
    });

    it('an advance onto a held card that cannot be answered: its Bring back waits 600 ms', async () => {
      // beta's order is v2-check (made a tap card), then v2-session, held and plain.
      await startTwin(['v2-check', NEXT], 'v2-check', [NEXT]);
      await go('#/run/beta/v2-check');
      await answerTap();
      expect(location.hash).toBe('#/run/beta/v2-session');
      expect(drawnItem()).toBe(NEXT);
      expect(plainBarIn(app())).toBeTruthy();
      expect(buttonIn(app(), 'Bring back')!.disabled).toBe(true);
      press(buttonIn(app(), 'Bring back'));
      await advance(GUARD - 1);
      expect(holdCalls()).toEqual([]);
      expect(buttonIn(app(), 'Bring back')!.disabled).toBe(true);
      await advance(1);
      expect(buttonIn(app(), 'Bring back')!.disabled).toBe(false);
      press(buttonIn(app(), 'Bring back'));
      await advance(0);
      expect(holdCalls()).toEqual(['DELETE /api/holds/v2-session']);
    });

    it("after a plain Not now the held line's Undo on the landed card is live at once and one lift goes out", async () => {
      await start([TAP, NEXT]);
      await go('#/run/v2-session');
      openMore();
      await advance(GUARD);
      await holdOn();
      expect(location.hash).toBe('#/run/v2-check');
      expect(holdCalls()).toEqual(['PUT /api/holds/v2-session']);
      const undo = () => app().querySelector('.held-undo') as HTMLButtonElement | null;
      expect(undo(), 'the held line draws Undo').toBeTruthy();
      expect(undo()!.disabled).toBe(false);
      press(undo());
      await advance(0);
      expect(holdCalls()).toEqual(['PUT /api/holds/v2-session', 'DELETE /api/holds/v2-session']);
      await advance(GUARD);
      expect(holdCalls()).toEqual(['PUT /api/holds/v2-session', 'DELETE /api/holds/v2-session']);
    });
  });

  it('the guard ends when he leaves the hash: on another hash, none from it', async () => {
    await startTwin([TAP, NEXT, MORE]);
    await go('#/run/v2-tap');
    await answerTap();
    openMore();
    expect(notNow()!.disabled).toBe(true);
    // Inside the 600 ms, to another answerable card: its Not now is live.
    await go('#/run/v2-confirm');
    expect(drawnItem()).toBe(MORE);
    openMore();
    expect(notNow()!.disabled).toBe(false);
    await advance(GUARD);
    press(notNow());
    await advance(0);
    expect(holdCalls()).toEqual(['PUT /api/holds/v2-confirm']);
  });
});

describe('answering off', () => {
  it('draws no guard: a card at the hash of a move has Not now as before', async () => {
    stateNow = answeringState({ chat: true, answering: null });
    await load(loader, () => {}, withHold());
    await advance(0);
    await go('#/run/v2-tap');
    openMore();
    const button = buttonIn(app(), 'Not now');
    expect(button).toBeTruthy();
    expect(button!.disabled).toBe(false);
  });
});
