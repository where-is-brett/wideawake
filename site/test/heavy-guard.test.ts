// @vitest-environment happy-dom
// The heavy card's tap guard starts again when something outside the card moves its button. Made-up values only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplay } from '../../format/example-display.ts';
import { STRIP_UNDONE_MS, holdAnswer, resetHoldState, startHold, undo, useHold } from '../public/app/answer.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { h } from '../public/app/h.js';
import { dress } from '../public/app/look/dress.js';
import { load } from '../public/app/router.js';
import { resetChatState } from '../public/app/view-chat.js';
import { aboveMoved, placeStrip } from '../public/app/view-held.js';
import { APPROVE_LABEL, heavyDeps, renderHeavyCard, resetHeavy } from '../public/app/view-heavy.js';
import { answeringState, setVisibility } from './fake-answering.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor } from './fake-hold.ts';
import { fakeIdb } from './fake-idb.ts';

// By a path in a variable and looked up at run time, so that a missing export fails its own cases alone.
const HELD_JS = '../public/app/view-held.js';

const NOW = new Date('2026-12-09T10:00:00.000Z');
const GROUP = 'g 1';
const HEAVY_HASH = '#/heavy/' + encodeURIComponent(GROUP);

const item = (key: string, title: string, text: string[]) => ({
  key,
  project: 'proj-a',
  action: 'do-it',
  params: { n: '1' },
  title,
  text,
  group: GROUP,
  askedAt: '2026-12-09T09:00:00.000Z',
  goneAt: null,
});
const HEAVY = {
  items: [
    item('a'.repeat(64), 'Decision: option 1', ['Pick one.', 'Option one: go left.']),
    item('b'.repeat(64), 'Decision: option 2', ['Pick one.', 'Option two: go right.']),
  ],
  records: [],
  pausedSince: null,
};

const ORIG = { approve: heavyDeps.approve, now: heavyDeps.now, refresh: heavyDeps.refresh, redraw: heavyDeps.redraw };

/**
 * Changes the address and waits for the hashchange, which happy-dom fires from its own timer, one the fake clock does not
 * hold: a late one would redraw in the middle of a test. A hash that stays the same fires none.
 */
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const moved = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  location.hash = hash;
  await moved;
  await vi.advanceTimersByTimeAsync(0);
};

/** The visibilitychange listeners a test's router added, taken off again after it. */
const shownListeners: EventListenerOrEventListenerObject[] = [];

beforeEach(async () => {
  const real = document.addEventListener.bind(document);
  vi.spyOn(document, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
    if (type === 'visibilitychange') shownListeners.push(fn);
    real(type, fn, o);
  }) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(NOW);
  // First, as an earlier test's router redraws on it.
  await go('');
  document.body.innerHTML = '';
  resetHeavy();
  resetChatState();
  heavyDeps.now = () => Date.now();
});
afterEach(() => {
  Object.assign(heavyDeps, ORIG);
  resetHeavy();
  for (const fn of shownListeners.splice(0)) document.removeEventListener('visibilitychange', fn);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const draw = () => {
  const node = renderHeavyCard(answeringState({ heavy: HEAVY }), GROUP, new Date(Date.now())) as HTMLElement;
  document.body.replaceChildren(node);
  return node;
};
const options = (card: ParentNode) => [...card.querySelectorAll('[role="radiogroup"] button[role="radio"]')] as HTMLButtonElement[];
const approveBtn = (card: ParentNode) => [...card.querySelectorAll('button')].find((b) => b.textContent === APPROVE_LABEL) as HTMLButtonElement;
const settle = () => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const useApprove = () => {
  const spy = vi.fn(async (..._a: unknown[]) => ({ ok: false as const, reason: 'cancelled' }));
  heavyDeps.approve = spy as any;
  return spy;
};
/** Chooses the first option and waits out the guard. */
const chooseAndWait = async (card: ParentNode) => {
  options(card)[0]!.click();
  await advance(650);
};
const tap = async (card: ParentNode) => {
  approveBtn(card).click();
  await settle();
};
/** A tap at once after a move, one at 599 ms after it, one at 600 ms. */
const expectGuarded = async (card: ParentNode, spy: ReturnType<typeof useApprove>) => {
  await tap(card);
  expect(spy, 'a tap at once after the move').not.toHaveBeenCalled();
  await advance(599);
  await tap(card);
  expect(spy, 'a tap 599 ms after the move').not.toHaveBeenCalled();
  await advance(1);
  await tap(card);
  expect(spy, 'a tap 600 ms after the move').toHaveBeenCalledTimes(1);
};

describe("something above the card's button moves it", () => {
  it('a tap within 600 ms of the move does nothing', async () => {
    const spy = useApprove();
    const card = draw();
    await chooseAndWait(card);
    aboveMoved();
    await expectGuarded(card, spy);
  });

  it('the move changes nothing else on the card', async () => {
    const card = draw();
    await chooseAndWait(card);
    const before = card.innerHTML;
    const button = approveBtn(card);
    aboveMoved();
    expect(card.innerHTML).toBe(before);
    // A card painted again has the same text and another button.
    expect(approveBtn(card)).toBe(button);
    expect(card.contains(button)).toBe(true);
    expect(options(card)[0]!.getAttribute('aria-checked')).toBe('true');
  });

  it('only the card drawn last hears it', async () => {
    const spy = useApprove();
    const old = draw();
    await chooseAndWait(old);
    const card = draw();
    await chooseAndWait(card);
    aboveMoved();
    await tap(card);
    expect(spy, 'the card drawn last').not.toHaveBeenCalled();
    await tap(old);
    expect(spy, 'the card drawn before it').toHaveBeenCalledTimes(1);
  });
});

describe('the two that hear a move', () => {
  /** A module of its own, so that nothing set here is kept for another test. */
  const fresh = async () => {
    vi.resetModules();
    const held: any = await import(/* @vite-ignore */ HELD_JS);
    expect(held.useHeavyMoved, 'view-held.js exports useHeavyMoved').toBeTypeOf('function');
    return held;
  };
  const broken = () => {
    throw new Error('broke');
  };

  it("the confirm view's is called when the heavy one throws", async () => {
    const held = await fresh();
    const confirm = vi.fn();
    held.useAboveMoved(confirm);
    held.useHeavyMoved(broken);
    expect(() => held.aboveMoved()).not.toThrow();
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("the heavy one is called when the confirm view's throws", async () => {
    const held = await fresh();
    const heavy = vi.fn();
    held.useAboveMoved(broken);
    held.useHeavyMoved(heavy);
    expect(() => held.aboveMoved()).not.toThrow();
    expect(heavy).toHaveBeenCalledTimes(1);
  });

  /** A page for placeStrip in that module, and a node to place. */
  const stripPage = () => {
    const root = h('main', null);
    root.id = 'app';
    document.body.replaceChildren(root);
    return { root, strip: h('div', { class: 'hold-strip' }, 'x') };
  };

  it("a strip is placed and taken away, and the confirm view's is called, when the heavy one throws", async () => {
    const held = await fresh();
    const confirm = vi.fn();
    held.useStripMoved(confirm);
    held.useHeavyMoved(broken);
    const { root, strip } = stripPage();
    expect(() => held.placeStrip(strip)).not.toThrow();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(root.firstChild).toBe(strip);
    expect(() => held.placeStrip(null)).not.toThrow();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(strip.isConnected).toBe(false);
  });

  it("a strip is placed and taken away, and the heavy one is called, when the confirm view's throws", async () => {
    const held = await fresh();
    const heavy = vi.fn();
    held.useStripMoved(broken);
    held.useHeavyMoved(heavy);
    const { root, strip } = stripPage();
    expect(() => held.placeStrip(strip)).not.toThrow();
    expect(heavy).toHaveBeenCalledTimes(1);
    expect(root.firstChild).toBe(strip);
    expect(() => held.placeStrip(null)).not.toThrow();
    expect(heavy).toHaveBeenCalledTimes(2);
    expect(strip.isConnected).toBe(false);
  });

  it.each([null, undefined, 'no function'])('%j clears the heavy one', async (value) => {
    const held = await fresh();
    const heavy = vi.fn();
    held.useHeavyMoved(heavy);
    held.useHeavyMoved(value);
    expect(() => held.aboveMoved()).not.toThrow();
    expect(heavy).not.toHaveBeenCalled();
  });
});

describe('through the router', () => {
  // Chat is on, so that a message can be typed and kept; the heavy card needs nothing of it.
  const STATE = {
    me: { label: 'Me', owner: true },
    chat: true,
    display: exampleDisplay,
    receivedAt: '2026-12-02T11:30:00Z',
    holds: [],
    previousVisit: null,
    chats: {},
    heavy: HEAVY,
  };
  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
  const app = () => document.getElementById('app')!;
  const card = () => app().querySelector('[data-screen="heavy"]') as HTMLElement;
  const open = async (hash: string) => {
    const root = h('main', null);
    root.id = 'app';
    document.body.replaceChildren(root);
    await go(hash);
    let status = 200;
    /** Called as the state is asked for. */
    let asked = () => {};
    const handle = await load(async (url: string) => {
      if (url === '/api/state') asked();
      if (url !== '/api/state' || status === 200) return ok(url === '/api/state' ? STATE : {});
      return { ok: false, status, json: async () => ({}) };
    }, vi.fn());
    await settle();
    return { handle, answer: (s: number) => (status = s), onAsk: (fn: () => void) => (asked = fn) };
  };

  describe('the page comes back from the background', () => {
    afterEach(() => setVisibility('visible'));

    it('a tap within 600 ms of it does nothing, and the card is the same one', async () => {
      const spy = useApprove();
      await open(HEAVY_HASH);
      await chooseAndWait(card());
      const button = approveBtn(card());
      setVisibility('hidden');
      await advance(5000);
      setVisibility('visible');
      await settle();
      // Not a card drawn afresh, which would have a guard of its own.
      expect(approveBtn(card())).toBe(button);
      await expectGuarded(card(), spy);
    });

    it('the guard has started by the time the state is asked for', async () => {
      const spy = useApprove();
      const s = await open(HEAVY_HASH);
      await chooseAndWait(card());
      let asks = 0;
      s.onAsk(() => {
        asks++;
        approveBtn(card()).click();
      });
      setVisibility('visible');
      await settle();
      expect(asks).toBe(1);
      expect(spy).not.toHaveBeenCalled();
    });

    it('going to the background starts nothing', async () => {
      const spy = useApprove();
      await open(HEAVY_HASH);
      await chooseAndWait(card());
      setVisibility('hidden');
      await tap(card());
      expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  it("a tap within 600 ms of the refused notice's Copy does nothing", async () => {
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const spy = useApprove();
      const s = await open('#/chat/q-1');
      const box = app().querySelector('textarea')!;
      box.value = 'my draft';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await go(HEAVY_HASH);
      s.answer(401);
      await s.handle.refresh();
      await settle();
      await chooseAndWait(card());
      (app().querySelector('.notice button.copy-draft') as HTMLButtonElement).click();
      await settle();
      expect(writeText).toHaveBeenCalledWith('my draft');
      expect(app().querySelector('.copy-status')!.textContent).toBe('Copied.');
      await expectGuarded(card(), spy);
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else delete (navigator as any).clipboard;
    }
  });

  it('a failed refresh, and the one that takes its line down, each leave nothing chosen and Approve disabled', async () => {
    const nothingChosen = () => {
      expect(options(card()).map((o) => o.getAttribute('aria-checked'))).toEqual(['false', 'false']);
      expect(approveBtn(card()).hasAttribute('disabled')).toBe(true);
    };
    const s = await open(HEAVY_HASH);
    await chooseAndWait(card());
    s.answer(500);
    await s.handle.refresh();
    expect(app().textContent).toContain("Couldn't refresh just now");
    nothingChosen();
    await chooseAndWait(card());
    s.answer(200);
    await s.handle.refresh();
    expect(app().textContent).not.toContain("Couldn't refresh just now");
    nothingChosen();
  });
});

/** The heavy card as the page holds it, inside #app, where placeStrip puts the strip. */
const drawInApp = () => {
  const root = h('main', null);
  root.id = 'app';
  root.append(renderHeavyCard(answeringState({ heavy: HEAVY }), GROUP, new Date(Date.now())));
  document.body.replaceChildren(root);
  return root.querySelector('[data-screen="heavy"]') as HTMLElement;
};
/** Takes away the strip a test left, so that the next one starts with none. */
const clearStrip = () => {
  if (document.getElementById('app') === null) drawInApp();
  placeStrip(null);
};
const strips = () => [...document.querySelectorAll('#app .hold-strip')] as HTMLElement[];

describe('the strip comes, goes or is swapped above the card', () => {
  const strip = () => h('div', { class: 'hold-strip' }, h('p', null, 'x'));
  afterEach(clearStrip);

  it('a tap within 600 ms of its coming does nothing', async () => {
    const spy = useApprove();
    const card = drawInApp();
    await chooseAndWait(card);
    placeStrip(strip());
    expect(strips()).toHaveLength(1);
    await expectGuarded(card, spy);
  });

  it('a tap within 600 ms of its leaving does nothing', async () => {
    const spy = useApprove();
    const card = drawInApp();
    placeStrip(strip());
    await chooseAndWait(card);
    placeStrip(null);
    expect(strips()).toHaveLength(0);
    await expectGuarded(card, spy);
  });

  it('a tap within 600 ms of its swap for another does nothing', async () => {
    const spy = useApprove();
    const card = drawInApp();
    placeStrip(strip());
    await chooseAndWait(card);
    const other = strip();
    placeStrip(other);
    expect(strips()).toEqual([other]);
    await expectGuarded(card, spy);
  });
});

describe('the strip of a held answer', () => {
  beforeEach(() => {
    useIdbFactory(fakeIdb().factory);
    const net = fakeFetch();
    resetHoldState();
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(MODES[0]!), answeringChanged: () => {} });
  });
  afterEach(() => {
    resetHoldState();
    useHold(null);
    useIdbFactory(null);
    clearStrip();
  });

  /** Holds an answer to another item, as Confirm does: answer.js places the strip itself. */
  const holdOne = async () => {
    const it = itemById('v2-tap');
    expect(await holdAnswer(signedFor(it, 'proposed', MODES[0]!, 1))).toEqual({ ok: true });
    await settle();
  };
  const started = async () => {
    const card = drawInApp();
    startHold(answeringState());
    await settle();
    expect(strips()).toHaveLength(0);
    return card;
  };
  const counted = () => Number(/(\d+) s/.exec(document.querySelector('#app .hold-strip .held-seconds')!.textContent!)![1]);

  it('a tap within 600 ms of its coming does nothing', async () => {
    const spy = useApprove();
    const card = await started();
    await chooseAndWait(card);
    await holdOne();
    expect(strips()).toHaveLength(1);
    await expectGuarded(card, spy);
  });

  it('a tap within 600 ms of its swap for the Undone line does nothing', async () => {
    const spy = useApprove();
    const card = await started();
    await holdOne();
    const before = strips()[0];
    await chooseAndWait(card);
    expect(await undo(ID(1), 'strip')).toBe(true);
    await settle();
    expect(strips()).toHaveLength(1);
    expect(strips()[0]).not.toBe(before);
    await expectGuarded(card, spy);
  });

  it('a tap within 600 ms of the Undone line leaving does nothing', async () => {
    const spy = useApprove();
    const card = await started();
    await holdOne();
    expect(await undo(ID(1), 'strip')).toBe(true);
    await settle();
    await chooseAndWait(card);
    await advance(STRIP_UNDONE_MS - 650);
    expect(strips()).toHaveLength(0);
    await expectGuarded(card, spy);
  });

  it('its counting seconds start no guard: a tap in the middle of the count counts', async () => {
    const spy = useApprove();
    const card = await started();
    await holdOne();
    const node = strips()[0];
    const first = counted();
    await chooseAndWait(card);
    // Ten seconds after the strip came, just as its seconds have changed again.
    await advance(10_000 - 650);
    expect(strips()).toEqual([node]);
    expect(counted()).toBe(first - 10);
    await tap(card);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('a stylesheet that answers late', () => {
  it.each(['load', 'error'])('a tap within 600 ms of its %s does nothing', async (type) => {
    const spy = useApprove();
    const holder = document.createElement('div');
    // As look/start.js dresses: `moved` is `aboveMoved`.
    dress({ choice: null, baseLoaded: false, attach: (link) => holder.append(link), moved: aboveMoved });
    await advance(4000);
    const card = draw();
    await chooseAndWait(card);
    holder.querySelector('link')!.dispatchEvent(new Event(type));
    await expectGuarded(card, spy);
  });
});
