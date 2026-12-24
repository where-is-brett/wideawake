// @vitest-environment happy-dom
// The second tap in the new look: on the panel of the plain and of a theme's home, on the run card and on the sheet,
// through the real router, engine and hold. Made-up values only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, signedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { PHONE, baseRules, valueOf } from './look-cascade.ts';
import { madeUpTheme } from './look-theme.ts';
import { offersMissing } from './look-theme.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import {
  answerPhase, answeredNow, heldEntriesForTests, holdAnswer, lineFor, needsYou, receiptLineFor, resetCardLines, resetHoldState, unsettledAway, useHold,
} from '../public/app/answer.js';
import { answeringChanged, openView, resetCardState, restartGuardOnly, useAnswering } from '../public/app/view-confirm.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';
import { useMotion } from '../public/app/motion.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { setHomeRefresh, useAnswerPhase, useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { freshView } from '../public/app/look/answers.js';
import { cardScreens } from '../public/app/look/card.js';
import { dayView } from '../public/app/look/day.js';
import { mountedHome } from '../public/app/look/home.js';
import { themedHome } from '../public/app/look/mount.js';
import { panel } from '../public/app/look/panel.js';

const M = MODES[0]!;
const T0 = new Date('2026-12-02T22:00:00Z');
const AGAIN = 'Tap again to send';
const NOW = 'Sending now';
const NONE = 'None of these';
const NOW_URL = '/api/answers/now';
const A = 'v2-tap';
const A2 = 'v2-tap2';
const B = 'v2-confirm';

const base = exampleDisplayV2.items;
const TAP = (() => {
  const t = structuredClone(base.find((i) => i.id === A)!) as any;
  t.offersNone = true;
  t.fields.push({ name: 'option', text: NONE });
  return t;
})();
const TAP2 = {
  ...TAP,
  id: A2,
  group: 'beta',
  waiting: 0,
  offersNone: false,
  fields: TAP.fields.map((f: any) => (f.name === 'question' ? { ...f, text: 'Should the list be sorted by date?' } : f)),
};
const CONFIRM = base.find((i) => i.id === B)!;
const displayOf = (items: unknown[]) => ({ ...exampleDisplayV2, items, vocab: { ...exampleDisplayV2.vocab, noneOption: NONE } });
const DISPLAY = displayOf([TAP, TAP2]);
const itemOf = (id: string): any => [TAP, TAP2, CONFIRM].find((i) => i.id === id);
const on = (over: Record<string, unknown> = {}) =>
  answeringState({ display: DISPLAY, answering: { ...ANSWERING_ON, mode: M.mode, undoWait: 60 }, sendNow: true, chat: true, ...over });
const undoOff = (over: Record<string, unknown> = {}) => on({ answering: { ...ANSWERING_ON, mode: M.mode, undoWait: 0 }, ...over });
let received = 0;
const again = (state: any) => ({ ...state, receivedAt: new Date(Date.parse('2026-12-02T11:31:00Z') + ++received * 1000).toISOString() });

type Reply = { status: number; body?: unknown };
let net: ReturnType<typeof fakeFetch>;
let fake: Awaited<ReturnType<typeof fakeDeps>>;
let stateNow: any;
let page: any;
let asked = 0;
let themes = 0;
/** The height the measured node gives. */
let tall: number;
let nowReplies: (Reply | Promise<Reply>)[] = [];
let nowCalls: unknown[] = [];
const added: [EventTarget, string, any][] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** Whether the reads of the state fail, and whether the site takes no "Not now". */
let readFails = false;
let holdFails = false;
const loader = async (url: string) => {
  if (url === '/api/state' && readFails) throw new Error('down');
  if (url.startsWith('/api/holds/') && holdFails) return { ok: false, status: 500, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) };
};
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  location.hash = hash;
  await changed;
  await advance(0);
};
const fetcher = (url: string, init?: any): Promise<any> => {
  if (url !== NOW_URL) return net.fetcher(url, init);
  nowCalls.push(JSON.parse(init.body));
  const reply = nowReplies.shift() ?? { status: 200, body: { state: 'released' } };
  return Promise.resolve(reply).then((r) => ({ ok: r.status >= 200 && r.status < 300, status: r.status, type: 'basic', json: async () => r.body }));
};
/** A reply that comes when it is called for. */
const late = (reply: Reply) => {
  let come = () => {};
  nowReplies.push(new Promise((resolve) => (come = () => resolve(reply))));
  return async () => {
    come();
    await advance(0);
  };
};
const released: Reply = { status: 200, body: { state: 'released' } };

const themedOne = () => {
  const theme = madeUpTheme({});
  return themedHome({ name: `Second tap theme ${++themes}`, load: async () => theme.module });
};
/** The page on the hash with the real hold, plugged, and its guard passed. */
async function open(hash = '#/', state: any = on(), home: any = mountedHome) {
  stateNow = state;
  await go(hash);
  useHold({ fetcher, visitKey: fakeVisitKey(M), answeringChanged: vi.fn(answeringChanged) });
  fake = await fakeDeps({ current: { session: ID(900), mode: M.mode, until: M.until }, signs: Array(20).fill(SIG) });
  let n = 100;
  fake.deps.prepareAnswer = async (id: string) => fullPreparedFor(itemOf(id), M, ++n);
  fake.deps.give = holdAnswer;
  fake.deps.lineFor = (item: string) => lineFor(item) ?? receiptLineFor(item);
  useAnswering(fake.deps);
  const cards = cardScreens({ redraw: () => page?.redraw() });
  page = await load(loader as never, () => {}, [{}, cardSlot, {}, holdSlot, answersSlot, {}] as never, { screens: { home, run: cards.run, item: cards.item } });
  await advance(600);
}
const becomes = async (state: any) => {
  stateNow = state;
  await page.refresh();
  await advance(0);
};
/** The answer held, as a tap leaves it, without one being made here. */
const held = async (id = A, key = 'proposed') => {
  expect(await holdAnswer(signedFor(itemOf(id), key, M, ++asked))).toEqual({ ok: true });
  await advance(0);
};

const answers = () => [...app().querySelectorAll<HTMLButtonElement>('.plain-answers button')];
const answer = (key = 'proposed') => app().querySelector<HTMLButtonElement>(`.plain-answers button[data-key="${key}"]`)!;
const span = (b: Element) => b.querySelector<HTMLElement>(':scope > .plain-again');
/** The words to be seen on the answer, or null. */
const words = (key = 'proposed') => {
  const s = span(answer(key));
  return s === null || s.getAttribute('aria-hidden') === 'true' ? null : s.textContent;
};
const pointer = (b: Element, type: string) => b.dispatchEvent(new MouseEvent(type, { bubbles: true }));
const click = (b: Element) => b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
const tap = async (b: Element = answer()) => {
  pointer(b, 'pointerdown');
  pointer(b, 'pointerup');
  click(b);
  await advance(0);
};
const buttonIn = (root: Element | null, label: string) => [...(root?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label);
const lineUndo = () => buttonIn(app().querySelector('.answer-rows'), 'Undo');
const stripUndo = () => buttonIn(app().querySelector('.hold-strip'), 'Undo');
const line = () => app().querySelector('.row-b')?.textContent ?? '';
const next = () => app().querySelector<HTMLButtonElement>('.plain-next');
const at = () => app().querySelector('article.run-card, article.sheet')?.getAttribute('data-item') ?? null;
const signs = () => fake.log.filter((x) => x.startsWith('sign:')).length;

/** Records every change of the node from now on; what it gives ends it and tells them all. */
const recording = (node: Node, what: MutationObserverInit) => {
  // After any wait the records have gone to the callback, and are no longer there to take.
  const seen: MutationRecord[] = [];
  const observer = new MutationObserver((records) => void seen.push(...records));
  observer.observe(node, what);
  return () => {
    seen.push(...observer.takeRecords());
    observer.disconnect();
    return seen;
  };
};

const PANELS: [string, string, () => any][] = [
  ['the panel of the plain home', '#/', () => mountedHome],
  ["the panel of a theme's home", '#/', themedOne],
];
const PLACES: [string, string, () => any][] = [
  ...PANELS,
  ['the run card', '#/run/' + A, () => mountedHome],
  ['the sheet', '#/item/' + A, () => mountedHome],
];

beforeEach(async () => {
  for (const target of [window, document] as EventTarget[]) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      add(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
  tall = 100;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: tall }) as DOMRect);
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetPageMemory();
  resetAnnouncerForTests();
  useAnsweredNow(answeredNow, unsettledAway);
  useAnswerPhase(answerPhase);
  useNeedsYou(needsYou);
  useMotion(null);
  useIdbFactory(fakeIdb().factory);
  net = fakeFetch();
  asked = 0;
  readFails = false;
  holdFails = false;
  nowReplies = [];
  nowCalls = [];
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
  await go('#/before');
  await go('#/');
});
afterEach(async () => {
  await go('#/list');
  setHomeRefresh(null);
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetPageMemory();
  useNeedsYou(needsYou);
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('first tap, second tap', () => {
  it.each(PLACES)('on %s: the words, sent at 600 ms and not before, "Sending now", "Sent"', async (name, hash, home) => {
    await open(hash, on(), home());
    await tap();
    expect(signs()).toBe(1);
    expect(words()).toBe(AGAIN);
    expect(answer().textContent!.endsWith(AGAIN)).toBe(true);
    expect(answer().hasAttribute('aria-disabled')).toBe(false);
    expect(answers().filter((b) => b !== answer()).every((b) => b.getAttribute('aria-disabled') === 'true')).toBe(true);
    await advance(599);
    await tap();
    expect(nowCalls).toEqual([]);
    const come = late(released);
    await advance(1);
    await tap();
    expect(nowCalls).toHaveLength(1);
    expect(words()).toBe(NOW);
    expect(answer().getAttribute('aria-disabled')).toBe('true');
    expect(answer().disabled).toBe(false);
    expect(lineUndo()).toBeUndefined();
    expect(line()).toContain(NOW);
    if (name !== 'the sheet') expect(next()).not.toBeNull();
    await tap();
    expect(nowCalls).toHaveLength(1);
    await come();
    expect(line()).toContain('Sent');
    expect(words()).toBeNull();
  });

  it.each(PANELS)('%s goes on 1.5 seconds after "Sent", and not before', async (_name, hash, home) => {
    await open(hash, on(), home());
    await tap();
    await advance(600);
    await tap();
    expect(line()).toContain('Sent');
    await advance(1_499);
    expect(at()).toBe(A);
    await advance(1);
    expect(at()).toBe(A2);
  });

  it.each(PANELS)('"Next" on %s during "Sending now" goes on, and the strip holds no Undo of it', async (_name, hash, home) => {
    await open(hash, on(), home());
    await tap();
    late(released);
    await advance(600);
    await tap();
    expect(words()).toBe(NOW);
    // "Next" takes the shared guard's 600 ms.
    await advance(600);
    await tap(next()!);
    expect(at()).toBe(A2);
    expect(stripUndo()).toBeUndefined();
  });

  it.each(PLACES)('on %s the second tap sends while the shared guard runs, and a press begun too soon never does', async (_name, hash, home) => {
    await open(hash, on(), home());
    await tap();
    await advance(599);
    pointer(answer(), 'pointerdown');
    await advance(2_400);
    pointer(answer(), 'pointerup');
    click(answer());
    await advance(0);
    expect(nowCalls).toEqual([]);
    restartGuardOnly();
    // A finger that moved is no tap, here as at the first.
    pointer(answer(), 'pointerdown');
    answer().dispatchEvent(new MouseEvent('pointerup', { clientX: 10, bubbles: true }));
    click(answer());
    await advance(0);
    expect(nowCalls).toEqual([]);
    await tap();
    expect(nowCalls).toHaveLength(1);
  });

  it('by the Enter key: from 600 ms, and the focus stays on the answer', async () => {
    await open('#/run/' + A);
    await tap();
    answer().focus();
    const enter = async () => {
      answer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      click(answer());
      await advance(0);
    };
    await advance(599);
    await enter();
    expect(nowCalls).toEqual([]);
    late(released);
    await advance(1);
    const button = answer();
    await enter();
    expect(nowCalls).toHaveLength(1);
    expect(answer()).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it('a confirming answer takes it on its card', async () => {
    await open('#/run/' + B, on({ display: displayOf([CONFIRM]) }));
    await held(B);
    expect(words()).toBe(AGAIN);
    await advance(600);
    await tap();
    expect(nowCalls).toHaveLength(1);
    expect(location.hash).toBe('#/run/' + B);
  });

  it('"None of these" takes it too, at full strength while it is sent', async () => {
    await open('#/run/' + A);
    await held(A, 'option-2');
    const none = () => app().querySelector<HTMLButtonElement>('.plain-answers button[data-none]')!;
    const key = none().dataset.key!;
    expect(words(key)).toBe(AGAIN);
    late(released);
    await advance(600);
    await tap(none());
    expect(words(key)).toBe(NOW);
    const rules = baseRules();
    expect(valueOf(none(), 'opacity', PHONE, rules)).toBe('1');
  });

  it.each(PLACES)('on %s no other answer takes it, "None of these" neither', async (_name, hash, home) => {
    await open(hash, on(), home());
    await tap();
    expect(words()).toBe(AGAIN);
    await advance(700);
    const others = answers().filter((b) => b !== answer());
    expect(others.length).toBeGreaterThan(1);
    expect(others.some((b) => b.hasAttribute('data-none'))).toBe(true);
    const before = app().cloneNode(true);
    const [calls, where] = [net.calls.length, location.hash];
    for (const b of others) {
      await tap(b);
      expect([nowCalls.length, net.calls.length, signs(), location.hash]).toEqual([0, calls, 1, where]);
      expect(app().isEqualNode(before)).toBe(true);
    }
    await tap();
    expect(nowCalls).toHaveLength(1);
  });
});

describe('what stands in the panel stays under the finger', () => {
  const card = () => app().querySelector('article.run-card')!;
  const states = () => heldEntriesForTests().map((e) => [e.item, e.state]);
  /** The site's 201 to the answer sent last, which was kept back. */
  const arrives = async () => {
    net.release(net.calls.findLastIndex((c) => c.url === '/api/answers'));
    await advance(0);
  };
  /** Whether the node was taken out or put in since, by itself or with what holds it. */
  const watching = (node: Node) => {
    const records = recording(document.body, { subtree: true, childList: true });
    return () => records().some((r) => [...r.removedNodes, ...r.addedNodes].some((n) => n === node || n.contains(node)));
  };

  it.each(PANELS)('on %s the 201 comes between down and up: the click on that button sends', async (_name, hash, home) => {
    await open(hash, on(), home());
    net.answers.push(HOLD);
    await tap();
    expect(states()).toEqual([[A, 'sending']]);
    await advance(600);
    const button = answer();
    const moved = watching(button);
    pointer(button, 'pointerdown');
    await arrives();
    expect(states()).toEqual([[A, 'atSite']]);
    expect([answer() === button, moved()]).toEqual([true, false]);
    pointer(button, 'pointerup');
    click(button);
    await advance(0);
    expect(nowCalls).toHaveLength(1);
  });

  it.each(PANELS)('on %s so it is as a second passes and as another answer settles', async (_name, hash, home) => {
    await open(hash, on(), home());
    net.answers.push(HOLD);
    await held(A2);
    const other = net.calls.findLastIndex((c) => c.url === '/api/answers');
    // The strip that came takes the shared guard's 600 ms.
    await advance(600);
    await tap();
    await advance(600);
    const button = answer();
    const moved = watching(button);
    pointer(button, 'pointerdown');
    await advance(1_000);
    expect([answer() === button, moved()]).toEqual([true, false]);
    const movedLater = watching(button);
    net.release(other);
    await advance(0);
    expect(states()).toEqual([[A2, 'atSite'], [A, 'atSite']]);
    expect([answer() === button, movedLater()]).toEqual([true, false]);
    pointer(button, 'pointerup');
    click(button);
    await advance(0);
    expect(nowCalls).toHaveLength(1);
  });

  it.each(PANELS)('on %s it reads at every step as one drawn anew from the same state', async (_name, hash, home) => {
    await open(hash, on(), home());
    const asDrawnAnew = async () => {
      const stood = card();
      const now = app().querySelector('.plain-panel')!.cloneNode(true);
      await becomes(again(on()));
      // Else it would be compared with itself.
      expect(card()).not.toBe(stood);
      expect(app().querySelector('.plain-panel')!.isEqualNode(now)).toBe(true);
    };
    /** A step of the answers, through which the card stands. */
    const step = async (act: () => Promise<unknown>) => {
      const stood = card();
      await act();
      expect(card()).toBe(stood);
      await asDrawnAnew();
      await advance(600);
    };
    await step(() => held(A2));
    net.answers.push({ status: 201 }, HOLD);
    await step(() => tap());
    expect(states().at(-1)).toEqual([A, 'sending']);
    await step(arrives);
    expect(words()).toBe(AGAIN);
    await step(() => tap(lineUndo()!));
    expect(line()).toContain('Undone');
    await step(() => tap());
    expect(words()).toBe(AGAIN);
    const come = late(released);
    await step(() => tap());
    expect(words()).toBe(NOW);
    await step(come);
    expect(line()).toContain('Sent');
  });

  it.each(PANELS)('on %s a draw of the page alone paints what stands, and a view opened anew gets answers of its own', async (_name, hash, home) => {
    await open(hash, on(), home());
    const stood = card();
    expect(answer().hasAttribute('aria-disabled')).toBe(false);
    // The session ends with nothing prepared: nothing is ready to sign.
    const current = fake.deps.visitKey.current;
    fake.deps.visitKey.current = () => null;
    page.redraw();
    expect(card()).toBe(stood);
    expect(answer().getAttribute('aria-disabled')).toBe('true');
    fake.deps.visitKey.current = current;
    page.redraw();
    expect(answer().hasAttribute('aria-disabled')).toBe(false);
    freshView(stateNow, A, { key: 'panel:' + A, from: '#/' });
    page.redraw();
    expect(card()).not.toBe(stood);
    await advance(600);
    await tap();
    expect([signs(), words()]).toEqual([1, AGAIN]);
  });

  it('a panel that a theme took out between two draws comes back as it is now', async () => {
    await open('#/', on(), themedOne());
    app().querySelector('.plain-panel')!.remove();
    fake.deps.visitKey.current = () => null;
    page.redraw();
    expect(answer().getAttribute('aria-disabled')).toBe('true');
  });

  it.each(PANELS)('on %s an open menu closes as the 201 comes, though its button stays, and the 600 ms start again', async (_name, hash, home) => {
    await open(hash, on(), home());
    net.answers.push(HOLD);
    await tap();
    await advance(600);
    const more = app().querySelector('.menu-more')!;
    click(more);
    await advance(700);
    await arrives();
    expect([more.isConnected, more.getAttribute('aria-expanded')]).toEqual([true, 'false']);
    expect(app().querySelector('.menu, .menu-layer')).toBeNull();
    await advance(599);
    await tap();
    expect(nowCalls).toEqual([]);
    await advance(1);
    await tap();
    expect(nowCalls).toHaveLength(1);
  });

  it.each(PANELS)('on %s "Next" is last in the bar again after the line of a failed "Not now", and is not moved for it', async (_name, hash, home) => {
    await open(hash, on(), home());
    await tap();
    await advance(600);
    const [stood, button] = [card(), next()!];
    holdFails = true;
    click(app().querySelector('.menu-more')!);
    await advance(600);
    click(app().querySelector('.menu .later-hold')!);
    await advance(0);
    const bar = app().querySelector('.answer-bar')!;
    const failure = bar.querySelector('.write-failed')!;
    expect(failure.textContent).toContain('Try again');
    const moved = watching(button);
    page.redraw();
    expect(card()).toBe(stood);
    expect([bar.lastElementChild === button, moved(), bar.contains(failure)]).toEqual([true, false, true]);
  });

  it.each(PANELS)('on %s another width draws it anew, in the form that fits', async (_name, hash, home) => {
    await open(hash, on(), home());
    const stood = card();
    tall = 500;
    Object.defineProperty(window, 'innerWidth', { value: 320, configurable: true });
    window.dispatchEvent(new Event('resize'));
    await advance(0);
    expect(card()).not.toBe(stood);
    expect(app().querySelector('.plain-long')).not.toBeNull();
    expect(answers()).toEqual([]);
    // And the long one stands as another answer comes.
    const long = card();
    await held(A2);
    expect(card()).toBe(long);
    expect(app().querySelector('.plain-long .plain-read')).not.toBeNull();
    expect(answers()).toEqual([]);
  });
});

describe('an open menu that a draw of the page takes away', () => {
  const failsToRead = async () => {
    readFails = true;
    await page.refresh();
  };
  const redraws = async () => page.redraw();

  it.each(PLACES.flatMap(([name, ...rest]) => [['a second failed read', name, failsToRead, ...rest], ['a draw alone', name, redraws, ...rest]] as const))(
    '%s, on %s: a tap at once sends nothing, one 700 ms later does',
    async (_what, _name, drawn, hash, home) => {
      await open(hash, on(), home());
      // The first one brings its line, which starts every clock by itself.
      await drawn();
      await advance(700);
      await tap();
      expect(words()).toBe(AGAIN);
      await advance(700);
      const more = () => app().querySelector('.menu-more')!;
      click(more());
      expect(more().getAttribute('aria-expanded')).toBe('true');
      await advance(700);
      await drawn();
      expect(app().querySelector('.menu, .menu-layer')).toBeNull();
      expect(more().getAttribute('aria-expanded')).toBe('false');
      await tap();
      expect(nowCalls).toEqual([]);
      await advance(700);
      await tap();
      expect(nowCalls).toHaveLength(1);
    },
  );
});

describe('the room for the words', () => {
  /** The answers' parts by class, the tick apart. */
  const parts = () => answers().map((b) => [...b.children].map((c) => c.className).filter((c) => c !== 'selected-mark'));

  it.each(PLACES)('on %s stands in every answer before the first tap, and only the tick comes after it', async (_name, hash, home) => {
    await open(hash, on(), home());
    expect(answers().length).toBeGreaterThan(2);
    expect(answers().map((b) => b.lastElementChild!.className)).toEqual(answers().map(() => 'plain-again'));
    expect(answers().map((b) => [span(b)!.textContent, span(b)!.getAttribute('data-room'), span(b)!.getAttribute('aria-hidden')])).toEqual(
      answers().map(() => [AGAIN, AGAIN, 'true']),
    );
    const before = parts();
    await tap();
    expect(parts()).toEqual(before);
    late(released);
    await advance(600);
    await tap();
    expect(parts()).toEqual(before);
  });

  it('stands in a confirming decision before it is answered', async () => {
    await open('#/run/' + B, on({ display: displayOf([CONFIRM]) }));
    expect(answers().map((b) => span(b)?.textContent)).toEqual(answers().map(() => AGAIN));
  });

  it('with sendNow missing and Undo on there is none', async () => {
    await open('#/', on({ sendNow: undefined }));
    expect(app().querySelector('.plain-again, [data-room]')).toBeNull();
    await tap();
    expect(app().querySelector('.plain-again, [data-room]')).toBeNull();
    expect(answer().getAttribute('aria-disabled')).toBe('true');
    await advance(600);
    await tap();
    expect(nowCalls).toEqual([]);
  });

  it('with sendNow missing and Undo off it is as built, not marked for the second tap', async () => {
    await open('#/', undoOff({ sendNow: undefined }));
    expect(answers().map((b) => span(b)?.textContent)).toEqual(answers().map(() => AGAIN));
    expect(app().querySelector('[data-room]')).toBeNull();
  });

  it('"Sending now" is still said when a newer state takes sendNow away', async () => {
    await open('#/run/' + A);
    await tap();
    late(released);
    await advance(600);
    await tap();
    await becomes(again(on({ sendNow: false })));
    expect(words()).toBe(NOW);
    expect(answer().getAttribute('aria-disabled')).toBe('true');
  });

  it.each(PLACES)('ten paints on %s leave the chosen button and its words as they stand, offered and sending', async (_name, hash, home) => {
    await open(hash, on(), home());
    await tap();
    const unchanged = async () => {
      const button = answer();
      const own = span(button)!;
      const text = own.firstChild;
      const changes = recording(button, { subtree: true, childList: true, characterData: true, attributes: true });
      // Ten seconds of the line, each with a paint of the drawn view. A full draw makes new buttons, as it did before.
      for (let i = 0; i < 10; i++) {
        await advance(1_000);
        openView(on(), A, null as never)!.redraw!();
      }
      expect(changes().map((r) => [r.type, r.attributeName, (r.target as Element).className])).toEqual([]);
      expect([answer() === button, span(button) === own, own.firstChild === text]).toEqual([true, true, true]);
    };
    await unchanged();
    late(released);
    await tap();
    expect(words()).toBe(NOW);
    nowReplies.push({ status: 503 }, { status: 503 }, { status: 503 });
    await unchanged();
  });
});

describe('the site says no', () => {
  it.each(PLACES)('on %s: the words again, Undo back and dead for 600 ms, the second tap timed anew', async (_name, hash, home) => {
    await open(hash, on(), home());
    await tap();
    const no = late({ status: 403 });
    await advance(600);
    await tap();
    await advance(5_000);
    await no();
    expect(words()).toBe(AGAIN);
    expect(answer().hasAttribute('aria-disabled')).toBe(false);
    await advance(599);
    await tap(lineUndo()!);
    await tap();
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['atSite']);
    expect(nowCalls).toHaveLength(1);
    await advance(1);
    await tap();
    expect(nowCalls).toHaveLength(2);
  });
});

describe('the long form', () => {
  it.each(PANELS)('on a small window %s takes no second tap, and the card its way leads to does', async (_name, hash, home) => {
    Object.defineProperty(window, 'innerWidth', { value: 320, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 568, configurable: true });
    tall = 500;
    await open(hash, on(), home());
    await held();
    await advance(600);
    expect(answers()).toEqual([]);
    const seen = [...app().querySelectorAll('.again-words')].filter((n) => !n.closest('[hidden]'));
    expect(seen).toEqual([]);
    expect(app().querySelector('.plain-again')).toBeNull();
    const read = app().querySelector<HTMLAnchorElement>('.plain-read')!;
    expect(read.textContent).toBe('Read and answer');
    await go(read.getAttribute('href')!);
    expect(words()).toBe(AGAIN);
    await advance(600);
    await tap();
    expect(nowCalls).toHaveLength(1);
  });
});

describe('Undo off', () => {
  const block = () => app().querySelector('.plain-answers')!.cloneNode(true) as Element;

  it.each(PLACES)('on %s the answers with sendNow on are those without it, node for node, marked too', async (_name, hash, home) => {
    await open(hash, undoOff({ sendNow: undefined }), home());
    const same = async () => {
      const before = block();
      expect(before.querySelector('button[data-none]')).not.toBeNull();
      await becomes(again(undoOff()));
      expect(block().isEqualNode(before)).toBe(true);
      await becomes(again(undoOff({ sendNow: undefined })));
      expect(block().isEqualNode(before)).toBe(true);
    };
    await same();
    await advance(600);
    await tap();
    expect(answer().classList.contains('plain-marked')).toBe(true);
    await same();
    expect(answer().classList.contains('plain-marked')).toBe(true);
  });

  it('so are those of a confirming decision', async () => {
    const only = { display: displayOf([CONFIRM]) };
    await open('#/run/' + B, undoOff({ sendNow: undefined, ...only }));
    const before = block();
    expect(before.querySelectorAll('button').length).toBeGreaterThan(1);
    expect(before.querySelector('.plain-again')).toBeNull();
    await becomes(again(undoOff(only)));
    expect(block().isEqualNode(before)).toBe(true);
  });

  it('the second tap signs, as built, and nothing is sent sooner', async () => {
    await open('#/run/' + A, undoOff());
    const before = answers().map((b) => b.querySelector('.option-text')!.textContent);
    await tap();
    expect([signs(), words(), answer().classList.contains('plain-marked')]).toEqual([0, AGAIN, true]);
    await advance(600);
    // As the site replies with Undo off.
    net.answers.push({ status: 201, body: { wait: 0 } });
    await tap();
    expect(signs()).toBe(1);
    await advance(600);
    await tap();
    expect(nowCalls).toEqual([]);
    expect(app().textContent).not.toContain(NOW);
    expect(answers().map((b) => b.querySelector('.option-text')!.textContent)).toEqual(before);
  });

  it('a mark gives way to an answer the site holds and offers to send', async () => {
    await open('#/run/' + A, undoOff());
    await tap(answer('option-1'));
    expect(answer('option-1').classList.contains('plain-marked')).toBe(true);
    await held();
    expect(app().querySelector('.plain-marked')).toBeNull();
    expect(words('option-1')).toBeNull();
    expect(words()).toBe(AGAIN);
    expect(answer().hasAttribute('aria-disabled')).toBe(false);
  });
});

describe('what a home must offer', () => {
  it.each(PANELS)('is all on %s, with the room in the panel and then with the words', async (_name, hash, home) => {
    await open(hash, on(), home());
    const missing = () => offersMissing(app().firstElementChild!, dayView(on(), new Date()));
    expect(span(answer())).not.toBeNull();
    expect(missing()).toEqual([]);
    await tap();
    expect(words()).toBe(AGAIN);
    // The panel keeps the answered decision, so the first one waiting is no longer the one it holds.
    expect(missing().filter((x) => x !== '3 first')).toEqual([]);
  });
});

describe("another person's page", () => {
  it('with the panel drawn alone: no strip, no words, no second tap', async () => {
    let shown: ReturnType<typeof panel>;
    const alone = (state: any, ctx: any) => {
      const node = h('div', { class: 'plain-home', 'data-screen': 'home' });
      shown = panel({ redraw: () => page?.redraw(), say: () => {} });
      const update = (next: any, nextCtx: any) => shown.show(next, dayView(next, new Date()), nextCtx.act);
      node.append(shown.node);
      update(state, ctx);
      setHomeRefresh(() => page?.redraw());
      return { node, update, leave: () => shown.leave() };
    };
    await open('#/', on(), alone);
    await tap();
    late(released);
    await advance(600);
    await tap();
    expect(words()).toBe(NOW);
    // Another answer can still be undone: the owner has a strip for it.
    await held(A2);
    expect(stripUndo()).toBeTruthy();
    await becomes(again(on({ me: { label: 'Other', owner: false } })));
    expect(app().querySelector('h2.question')).not.toBeNull();
    expect(app().querySelector('.hold-strip')).toBeNull();
    expect(app().querySelector('.plain-again, .again-words, .plain-answers')).toBeNull();
    for (const b of app().querySelectorAll('button')) await tap(b);
    expect(nowCalls).toHaveLength(1);
  });
});

describe('look/base.css', () => {
  it('shows the words that are not hidden, and keeps in an unseen room the longer of the two', async () => {
    await open('#/run/' + A);
    const rules = baseRules();
    const seen = () => valueOf(span(answer())!, 'visibility', PHONE, rules);
    expect(seen()).toBe('hidden');
    await tap();
    expect(seen()).toBe('visible');
    const room = rules.find((r) => r.selectors.includes('.plain-again[data-room]::before'));
    expect(['content', 'float', 'width', 'margin-right', 'visibility'].map((p) => room?.decls.get(p))).toEqual(['attr(data-room)', 'left', '100%', '-100%', 'hidden']);
  });

  it('keeps "None of these" with the room clear of the ring, tick and text on one line', async () => {
    await open('#/run/' + A);
    const none = app().querySelector<HTMLElement>('.plain-answers button[data-none]')!;
    const rules = baseRules();
    expect([valueOf(none, 'padding-top', PHONE, rules), valueOf(none, 'padding-bottom', PHONE, rules)]).toEqual(['11px', '11px']);
    const text = none.querySelector('.option-text')!;
    expect([valueOf(text, 'flex', PHONE, rules), valueOf(text, 'max-width', PHONE, rules)]).toEqual(['0 1 auto', 'calc(100% - 2em)']);
  });
});
