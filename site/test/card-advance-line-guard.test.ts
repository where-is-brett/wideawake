// @vitest-environment happy-dom
// Card advance: the answer line's Undo on the card he lands on refuses for 600 ms after an advance, as
// Not now and Bring back do. It reads the run view's guard through a plug the hold slot registers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { MODES, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, SIG, ID, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { heldEntriesForTests, holdAnswer, lineFor, resetCardLines, resetHoldState, useAdvanceGuard, useHold } from '../public/app/answer.js';
import { W13 } from '../public/app/view-held.js';
import { CONFIRM_THIS, answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { afterAdvanceLeft, guardAfterAdvance, resetPageMemory } from '../public/app/view-item.js';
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
/** The holds the page wrote, as `PUT /api/holds/<id>` and `DELETE /api/holds/<id>`. */
const holdLog: string[] = [];
const loader = async (url: string, init?: any) => {
  if (url.startsWith('/api/holds/')) {
    holdLog.push(`${init?.method} ${url}`);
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
const confirmButton = () => app().querySelector('.answer-bar button.confirm') as HTMLButtonElement | null;
const openMore = () => press(app().querySelector('button.menu-more'));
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
const drawnItem = () => app().querySelector('[data-item]')?.getAttribute('data-item') ?? null;
/** The answer line's Undo in the card's answer bar (the hold's W12 line, not the strip, not a Not now's held line). */
const lineUndo = () => app().querySelector('.answer-bar p.held-line button.held-undo') as HTMLButtonElement | null;
const stateOf = (item: string) => heldEntriesForTests().filter((e) => e.item === item).map((e) => e.state);
const sends = () => net.calls.filter((c) => c.url === '/api/answers');
const withdraws = () => net.calls.filter((c) => c.url === '/api/answers/withdraw');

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
  resetAnnouncerForTests();
  useMotion(null);
  resetPageMemory();
  resetHoldState();
  resetCardState();
  resetCardLines();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  await go('#/');
});
afterEach(() => {
  resetAnnouncerForTests();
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

describe('afterAdvanceLeft', () => {
  it('gives the ms left of the guard at the current hash, else 0, and moves nothing', async () => {
    expect(afterAdvanceLeft()).toBe(0);
    await go('#/run/v2-tap');
    guardAfterAdvance('#/run/v2-tap');
    expect(afterAdvanceLeft()).toBe(GUARD);
    await advance(100);
    expect(afterAdvanceLeft()).toBe(GUARD - 100);
    expect(afterAdvanceLeft()).toBe(GUARD - 100);
    await go('#/run/v2-session');
    expect(afterAdvanceLeft()).toBe(0);
    await go('#/run/v2-tap');
    expect(afterAdvanceLeft()).toBe(GUARD - 100);
    await advance(GUARD);
    expect(afterAdvanceLeft()).toBe(0);
  });
});

describe.each(MODES)("the answer line's Undo after an advance, $mode", (m: Mode) => {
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
  /** Like `start`, with v2-session made a tap card too (the twin tap cards v2-tap then v2-session). */
  const startTwin = async (opened: string[]) => {
    const twin = onState();
    twin.display = structuredClone(twin.display);
    const items = twin.display.items;
    items.find((i: any) => i.id === NEXT).fields = structuredClone(items.find((i: any) => i.id === TAP).fields);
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
  /** The reader's sketch: v2-session answered and held, then v2-tap answered, which lands him on v2-session's card. */
  const tapOntoHeld = async () => {
    await startTwin([NEXT, TAP, NEXT, TAP]);
    await go('#/run/v2-session');
    await answerTap();
    // Confirm sent it at once: held at the site, drawn as held.
    expect(stateOf(NEXT)).toEqual(['atSite']);
    await advance(5_000);
    await go('#/run/v2-tap');
    await answerTap();
    expect(location.hash).toBe('#/run/v2-session');
    expect(drawnItem()).toBe(NEXT);
    expect(lineUndo(), "v2-session's own W12 line draws Undo").toBeTruthy();
    expect(lineUndo()!.closest('p.held-line')!.textContent).toMatch(/^Sending in \d+ s · Undo\./);
  };
  /** v2-tap answered and held, then v2-confirm answered through the confirm screen, which lands him on v2-tap's card. */
  const confirmOntoHeld = async () => {
    stateNow = onState();
    await start([TAP, TAP, MORE, MORE, TAP]);
    await go('#/run/v2-tap');
    await answerTap();
    // Confirm sent it at once: held at the site, drawn as held.
    expect(stateOf(TAP)).toEqual(['atSite']);
    await go('#/run/v2-confirm');
    await advance(GUARD);
    press(app().querySelector('.option[data-key="proposed"]'));
    await advance(GUARD);
    await go('#/confirm/v2-confirm/proposed');
    expect(buttonIn(app(), CONFIRM_THIS)).toBeTruthy();
    await advance(GUARD);
    const changed = hashChanged();
    press(buttonIn(app(), CONFIRM_THIS));
    await changed;
    await advance(0);
    expect(location.hash).toBe('#/run/v2-tap');
    expect(drawnItem()).toBe(TAP);
    expect(lineUndo(), "v2-tap's own W12 line draws Undo").toBeTruthy();
  };

  it('the tap Confirm move: a press at 0 ms undoes nothing, the entry stays held, nothing is sent and no hold is lifted', async () => {
    await tapOntoHeld();
    // Each Confirm sent its answer at once: these two sends are all there are, and the press adds none.
    expect(sends().map((c) => c.body.answer.item)).toEqual([NEXT, TAP]);
    press(lineUndo());
    await advance(0);
    expect(stateOf(NEXT)).toEqual(['atSite']);
    expect(sends().map((c) => c.body.answer.item)).toEqual([NEXT, TAP]);
    expect(withdraws(), 'the site is not asked to withdraw it').toEqual([]);
    expect(holdLog).toEqual([]);
    expect(lineUndo(), 'the W12 line is still drawn').toBeTruthy();
  });

  it('the confirm move: a press at 0 ms undoes nothing, the entry stays held, nothing is sent and no hold is lifted', async () => {
    await confirmOntoHeld();
    // Each Confirm sent its answer at once: these two sends are all there are, and the press adds none.
    expect(sends().map((c) => c.body.answer.item)).toEqual([TAP, MORE]);
    press(lineUndo());
    await advance(0);
    expect(stateOf(TAP)).toEqual(['atSite']);
    expect(sends().map((c) => c.body.answer.item)).toEqual([TAP, MORE]);
    expect(withdraws(), 'the site is not asked to withdraw it').toEqual([]);
    expect(holdLog).toEqual([]);
    expect(lineUndo(), 'the W12 line is still drawn').toBeTruthy();
  });

  it('a press at 599 ms still undoes nothing; at 600 ms the Undo works: one undo, W13', async () => {
    await tapOntoHeld();
    await advance(GUARD - 1);
    press(lineUndo());
    await advance(0);
    expect(stateOf(NEXT)).toEqual(['atSite']);
    await advance(1);
    press(lineUndo());
    await advance(0);
    expect(stateOf(NEXT)).toEqual(['undone']);
    expect(app().querySelector('.answer-bar p.held-line')?.textContent).toBe(W13);
    // One undo: v2-session's answer was sent at its Confirm and is withdrawn, once; v2-tap's, still held at the site,
    // is Sent at its own 60 s. Nothing more is sent.
    await advance(120_000);
    expect(sends().map((c) => c.body.answer.item)).toEqual([NEXT, TAP]);
    expect(withdraws().map((c) => c.body.id)).toEqual([sends()[0]!.body.answer.id]);
    expect(holdLog).toEqual([]);
  });

  it('after the confirm move, the Undo works at 600 ms', async () => {
    await confirmOntoHeld();
    await advance(GUARD);
    press(lineUndo());
    await advance(0);
    expect(stateOf(TAP)).toEqual(['undone']);
    expect(app().querySelector('.answer-bar p.held-line')?.textContent).toBe(W13);
  });

  it("the guard is the line's own: none on another hash; back at the advance's hash inside the 600 ms, the line Undo still waits it out", async () => {
    await tapOntoHeld();
    await advance(100);
    // On another hash the guard reads 0: nothing there is held back by it.
    await go('#/run/v2-check');
    expect(afterAdvanceLeft()).toBe(0);
    // Back at the hash the move set, inside its 600 ms: the line Undo refuses, as Not now there is drawn disabled.
    await go('#/run/v2-session');
    expect(drawnItem()).toBe(NEXT);
    expect(afterAdvanceLeft()).toBe(GUARD - 100);
    press(lineUndo());
    await advance(0);
    expect(stateOf(NEXT)).toEqual(['atSite']);
    // The window ends at the advance's 600 ms, not later: both are live then.
    await advance(GUARD - 100);
    press(lineUndo());
    await advance(0);
    expect(stateOf(NEXT)).toEqual(['undone']);
  });

  describe('the plug', () => {
    // These cases change the plug the hold slot registered at load; each puts the slot's own function back. The cases
    // above change nothing, so they read the slot's registration itself.
    afterEach(() => useAdvanceGuard(afterAdvanceLeft));

    it('with no plug registered the Undo is as today: a press at 0 ms undoes', async () => {
      await tapOntoHeld();
      useAdvanceGuard(null);
      press(lineUndo());
      await advance(0);
      expect(stateOf(NEXT)).toEqual(['undone']);
    });

    it('a plug that is not a function is none', async () => {
      await tapOntoHeld();
      useAdvanceGuard('x' as never);
      press(lineUndo());
      await advance(0);
      expect(stateOf(NEXT)).toEqual(['undone']);
    });

    it('a plug that throws counts as 0', async () => {
      await tapOntoHeld();
      useAdvanceGuard(() => {
        throw new Error('broke');
      });
      press(lineUndo());
      await advance(0);
      expect(stateOf(NEXT)).toEqual(['undone']);
    });

    it('a plug that gives more than 0 refuses even with no advance: the plug alone decides past the answer guard', async () => {
      await tapOntoHeld();
      await advance(GUARD);
      useAdvanceGuard(() => 1);
      press(lineUndo());
      await advance(0);
      expect(stateOf(NEXT)).toEqual(['atSite']);
      useAdvanceGuard(() => 0);
      press(lineUndo());
      await advance(0);
      expect(stateOf(NEXT)).toEqual(['undone']);
    });
  });
});
