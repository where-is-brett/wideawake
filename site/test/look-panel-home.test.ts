// @vitest-environment happy-dom
// The panel on the plain home and on a theme's, through the real router, engine and hold. Made-up values only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { SIZES, baseRules, caughtBy, valueOf, type Size } from './look-cascade.ts';
import { madeUpTheme, type MadeOver } from './look-theme.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { answerPhase, answeredNow, heldEntriesForTests, holdAnswer, lineFor, needsYou, resetCardLines, resetHoldState, unsettledAway, useHold } from '../public/app/answer.js';
import { answeringChanged, resetCardState, tapOk, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { setHomeRefresh, useAnswerPhase, useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as sessionSlot } from '../public/app/slots/session.js';
import { dayView } from '../public/app/look/day.js';
import { keepingFocus, mountedHome, needsSection, watchingPanel } from '../public/app/look/home.js';
import { themedHome } from '../public/app/look/mount.js';
import { useAboveMoved, useHeavyMoved } from '../public/app/view-held.js';

const M = MODES[0]!;
const T0 = new Date('2026-12-02T22:00:00Z');
const GONE = 'That one is no longer waiting.';
const ASKED = 'Should the form ask for a phone number?';
const SECOND = 'Should the list be sorted by date?';

const base = exampleDisplayV2.items;
const TAP = base.find((i) => i.id === 'v2-tap')!;
const TAP2 = {
  ...TAP,
  id: 'v2-tap2',
  group: 'beta',
  waiting: 0,
  fields: TAP.fields.map((f) => (f.name === 'question' ? { ...f, text: SECOND } : f.name === 'proposal' ? { ...f, text: 'Yes, newest first.' } : f)),
};
const ITEMS = [TAP, TAP2, ...base.filter((i) => i.id === 'v2-session')];
const displayOf = (items: unknown[] = ITEMS) => ({ ...exampleDisplayV2, items });
const answersOf = (over: Record<string, unknown> = {}) => ({ ...ANSWERING_ON, mode: M.mode, undoWait: 60, ...over });
const onState = (over: Record<string, unknown> = {}) => answeringState({ display: displayOf(), answering: answersOf(), ...over });
const live = (...ids: string[]) => ids.map((item) => ({ item, at: '2026-12-02T21:00:00Z' }));
let received = 0;
const again = (state: any) => ({ ...state, receivedAt: new Date(Date.parse('2026-12-02T11:31:00Z') + ++received * 1000).toISOString() });
const MAC = { mac: { seenAt: '2026-12-02T21:59:00.000Z', wake: 'off' } };

let net: ReturnType<typeof fakeFetch>;
let fake: Awaited<ReturnType<typeof fakeDeps>>;
let stateNow: any;
let page: Awaited<ReturnType<typeof load>>;
/** The height the measured node gives. */
let tall: () => number;
const added: [EventTarget, string, any][] = [];
const removed: [EventTarget, string, any][] = [];
let themes = 0;

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  location.hash = hash;
  await changed;
  await advance(0);
};

async function plug() {
  useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(M), answeringChanged: vi.fn(answeringChanged) });
  fake = await fakeDeps({ current: { session: ID(900), mode: M.mode, until: M.until }, signs: Array(20).fill(SIG) });
  let n = 0;
  fake.deps.prepareAnswer = async (id: string, display: any) => {
    fake.log.push('prepareAnswer');
    return fullPreparedFor(display.items.find((i: any) => i.id === id), M, ++n);
  };
  fake.deps.give = holdAnswer;
  fake.deps.lineFor = lineFor;
  useAnswering(fake.deps);
}

/** The page on Home with this home, plugged, and its guard passed. */
async function open(state: any = onState(), home: any = mountedHome) {
  stateNow = state;
  await plug();
  page = await load(loader as never, () => {}, [{}, cardSlot, sessionSlot, holdSlot, {}, {}] as never, { screens: { home } });
  await advance(600);
}
const themed = (made: MadeOver = {}, loading?: () => Promise<unknown>) => {
  const theme = madeUpTheme(made);
  const name = `Panel theme ${++themes}`;
  const home = themedHome({ name, load: loading ?? (async () => theme.module) });
  return { theme, name, home };
};
const later = () => {
  let give!: (value: unknown) => void;
  const promise = new Promise<unknown>((resolve) => (give = resolve));
  return { promise, give };
};
const refresh = async (state: any) => {
  stateNow = state;
  await page.refresh();
  await advance(0);
};

const press = async (b: Element | null | undefined) => {
  expect(b, 'the control').toBeTruthy();
  b!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  await advance(0);
};
const panelNode = () => app().querySelector<HTMLElement>('.plain-panel')!;
const card = () => app().querySelector<HTMLElement>('article.run-card');
const at = () => card()?.getAttribute('data-item') ?? null;
const answer = (key = 'proposed') => app().querySelector<HTMLButtonElement>(`.plain-answers button[data-key="${key}"]`);
const give = () => press(answer());
const buttonIn = (root: Element | null | undefined, label: string) => [...(root?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label);
const lineUndo = () => buttonIn(app().querySelector('.answer-rows'), 'Undo');
const stripUndo = () => buttonIn(app().querySelector('.hold-strip'), 'Undo');
const states = () => heldEntriesForTests().map((e) => [e.item, e.state]);
const signed = () => fake.log.filter((x) => x.startsWith('sign:')).length;
const asks = () => fake.log.filter((x) => x === 'prepareAnswer').length;
const untilSent = async () => {
  for (let i = 0; i < 700 && !heldEntriesForTests().some((e) => e.state === 'sent'); i++) await advance(100);
  expect(states().map((s) => s[1])).toContain('sent');
};
/** One answer bar, and one run card while a decision stands. */
const one = (cards = 1) => {
  expect(app().querySelectorAll('.answer-bar')).toHaveLength(1);
  expect(app().querySelectorAll('article.run-card')).toHaveLength(cards);
  expect(app().querySelectorAll('.plain-panel')).toHaveLength(1);
};
const headings = () => [...app().querySelectorAll('.section-title')].filter((x) => x.textContent === 'Needs you');
const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
/** Listeners of this type now on the target. */
const listening = (target: EventTarget, type: string) =>
  added.filter(([t, k]) => t === target && k === type).length - removed.filter(([t, k]) => t === target && k === type).length;

/** Where a node stands: by how much is drawn before it. */
function topOf(node: Element) {
  const root = document.getElementById('app');
  if (root === null || !root.contains(node)) return 0;
  return [...root.querySelectorAll('*')].filter(
    (x) => !x.contains(node) && x.closest('.hold-strip') === null && Boolean(node.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_PRECEDING),
  ).length;
}

/** A browser drops a node's scroll when it is taken out and put back; happy-dom does not. */
function scrollLikeABrowser(node: HTMLElement) {
  let kept: { value: number; parent: Node | null } = { value: 0, parent: null };
  Object.defineProperty(node, 'scrollTop', {
    configurable: true,
    get: () => (kept.parent === node.parentNode ? kept.value : 0),
    set: (value: number) => (kept = { value, parent: node.parentNode }),
  });
}

beforeEach(async () => {
  for (const target of [window, document] as EventTarget[]) {
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      add(type, fn, o);
    }) as never);
    vi.spyOn(target, 'removeEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) removed.push([target, type, fn]);
      remove(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
  tall = () => 100;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const top = topOf(this);
    return { x: 0, y: top, top, left: 0, right: 0, bottom: top, width: 0, height: tall() } as DOMRect;
  });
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
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
  await go('#/before');
  await go('#/');
});
afterEach(async () => {
  // Away from Home, so that the router tells the home it is going.
  await go('#/list');
  setHomeRefresh(null);
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetPageMemory();
  useNeedsYou(needsYou);
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  removed.splice(0);
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const HOMES: [string, () => any][] = [
  ['the plain home', () => mountedHome],
  ["a theme's home", () => themed().home],
];

describe('where the panel stands', () => {
  it('on the plain home: under the goal, above "not delivered", with one "Needs you" above the decision', async () => {
    await open();
    const root = app().querySelector('.plain-home')!;
    expect(panelNode().parentElement).toBe(root);
    expect(panelNode().previousElementSibling!.matches('.plain-bar')).toBe(true);
    useNeedsYou(() => [{ item: 'v2-tap2', at: 1 }]);
    await refresh(again(onState()));
    expect(panelNode().nextElementSibling!.matches('.plain-attention')).toBe(true);
    expect(headings()).toHaveLength(1);
    expect(before(headings()[0]!, card()!)).toBe(true);
    expect(app().querySelector('.plain-needs, .plain-first, .plain-start')).toBeNull();
    one();
  });

  it('with nothing to answer shows the needs block, with one heading', async () => {
    await open(onState({ display: displayOf([]) }));
    expect(panelNode().querySelector('.plain-clear')!.textContent).toBe('Nothing waiting');
    expect(headings()).toHaveLength(1);
    one(0);
  });

  it("in a theme's panel spot, with the strip spot left empty", async () => {
    const { home } = themed();
    await open(onState(), home);
    const spot = app().querySelector('.made-panel')!;
    expect([...spot.childNodes]).toEqual([panelNode()]);
    expect(app().querySelector('.made-strip')!.childNodes).toHaveLength(0);
    expect(headings()).toHaveLength(1);
    one();
    await give();
    expect(app().querySelector('.made-strip')!.childNodes).toHaveLength(0);
    one();
  });
});

describe('the node stays', () => {
  it.each(HOMES)('never taken out while %s stands, through ten refreshes and a change of what is round it', async (_name, home) => {
    await open(onState(), home());
    const node = panelNode();
    const parent = node.parentElement!;
    const watched = new MutationObserver(() => {});
    watched.observe(parent, { childList: true });
    for (let i = 0; i < 10; i++) await refresh(again(onState()));
    useNeedsYou(() => [{ item: 'v2-tap2', at: 1 }]);
    await refresh(again(onState(MAC)));
    expect(watched.takeRecords().flatMap((r) => [...r.removedNodes]).filter((n) => n === node)).toEqual([]);
    expect(panelNode()).toBe(node);
    expect(node.parentElement).toBe(parent);
    one();
  });

  it('ten refreshes with nothing changed ask nothing anew, move nothing, and a tap right after counts', async () => {
    await open();
    const root = app().querySelector('.plain-home')!;
    const around = () => [...root.children].filter((x) => x !== panelNode()).map((x) => x.outerHTML);
    const first = around();
    const node = panelNode();
    const asked = asks();
    for (let i = 0; i < 10; i++) await refresh(again(onState()));
    expect(asks()).toBe(asked);
    expect(around()).toEqual(first);
    expect(panelNode()).toBe(node);
    await give();
    expect(signed()).toBe(1);
    one();
  });

  it('first shown before it is in the page: measured once it is, and nothing asked twice', async () => {
    let measured = 0;
    tall = () => (measured++, 100);
    await open();
    expect(measured).toBeGreaterThan(0);
    expect(answer()).not.toBeNull();
    expect(app().querySelector('.plain-read')).toBeNull();
    expect(asks()).toBe(1);
    one();
  });
});

describe('one tap', () => {
  it.each(HOMES)('on %s signs one answer, the words on the button, with Undo in the panel at once', async (_name, home) => {
    await open(onState(), home());
    const words = answer()!.querySelector('.option-text')!.textContent;
    await give();
    expect(signed()).toBe(1);
    expect(states()).toEqual([['v2-tap', 'atSite']]);
    expect(panelNode().contains(lineUndo()!)).toBe(true);
    one();
    await untilSent();
    const sent = net.calls.find((c) => c.url === '/api/answers')!;
    expect(sent.body.answer.text).toBe(words);
    expect(words).toBe(TAP.fields.find((f) => f.name === 'proposal')!.text);
    expect(signed()).toBe(1);
  });
});

describe('Undo at the foot', () => {
  const rules = baseRules();
  const bar = () => app().querySelector('.answer-bar')!;
  /** What round the bar keeps room at its end, by its class. */
  const room = (size: Size) => {
    const out: string[] = [];
    for (let up = bar().parentElement; up !== null && up !== app(); up = up.parentElement) {
      if (valueOf(up, 'padding-bottom', size, rules) !== null) out.push(up.className.split(' ')[0]!);
    }
    return out;
  };

  it.each([
    ['the plain home', () => mountedHome, 'plain-home'],
    ["a theme's home", () => themed().home, 'look-home'],
    ['the plain home in the place of a theme that failed', () => themed({ homeThrows: true }).home, 'plain-home'],
  ] as [string, () => any, string][])('on %s: fixed, caught by nothing, with room kept once, and all of it gone with Undo', async (_name, home, where) => {
    await open(onState(), home());
    for (const [, size] of SIZES) expect([valueOf(bar(), 'position', size, rules), room(size)]).toEqual(['static', []]);
    await give();
    const stands = () => {
      for (const [at, size] of SIZES) {
        expect(valueOf(bar(), 'position', size, rules), at).toBe('fixed');
        expect(caughtBy(bar(), size, rules), at).toEqual([]);
        expect(room(size), at).toEqual([where]);
      }
    };
    stands();
    await advance(600);
    await press(app().querySelector('.plain-next'));
    expect(at()).toBe('v2-tap2');
    stands();
    await advance(600);
    await press(stripUndo());
    await advance(3_000);
    expect(app().querySelector('.hold-strip')).toBeNull();
    for (const [, size] of SIZES) expect([valueOf(bar(), 'position', size, rules), room(size)]).toEqual(['static', []]);
  });

  it('answering off with no answer on its way: no strip, no line, and no bar at the foot', async () => {
    await open();
    await refresh(again(onState({ answering: null })));
    const nothing = () => {
      expect(app().querySelector('.hold-strip, .hold-more')).toBeNull();
      for (const [, size] of SIZES) expect([valueOf(bar(), 'position', size, rules), room(size)]).toEqual(['static', []]);
    };
    nothing();
    window.dispatchEvent(new Event('resize'));
    await advance(2_000);
    nothing();
  });

  describe('on a small phone, 320 by 568, with long questions', () => {
    const SMALL: Size = { width: 320, height: 568 };
    const asking = (item: typeof TAP, text: string) => ({ ...item, fields: item.fields.map((f) => (f.name === 'question' ? { ...f, text } : f)) });
    const LONG = 'Should the form ask for a phone number '.repeat(6).trim() + '?';
    const LONGER = 'Should the list be sorted by its date '.repeat(20).trim() + '?';

    it.each([
      ['the plain home, staying', () => mountedHome, 'plain-home', false],
      ['the plain home, on by "Next"', () => mountedHome, 'plain-home', true],
      ["a theme's home, staying", () => themed().home, 'look-home', false],
      ['a theme\'s home, on by "Next"', () => themed().home, 'look-home', true],
    ] as [string, () => any, string, boolean][])('on %s: from the tap to the end of the wait the bar is fixed, and what it covers can be scrolled free', async (_name, home, where, goOn) => {
      Object.defineProperty(window, 'innerWidth', { value: SMALL.width, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: SMALL.height, configurable: true });
      // As much of the window as a decision may take and still have its answers here: three fifths.
      tall = () => 340;
      await open(onState({ display: displayOf([asking(TAP, LONG), asking(TAP2, LONGER)]) }), home());
      expect([valueOf(bar(), 'position', SMALL, rules), room(SMALL)]).toEqual(['static', []]);
      await give();
      const stands = (covered: string) => {
        const of = (prop: string) => valueOf(bar(), prop, SMALL, rules);
        expect([of('position'), of('bottom'), caughtBy(bar(), SMALL, rules), room(SMALL)]).toEqual(['fixed', '0', [], [where]]);
        // The most the bar can take, its padding and its line counted in, is what the page keeps free under all it holds.
        const keeps = bar().closest(`.${where}`)!;
        expect(of('max-height')).toMatch(/^calc\(/);
        expect(valueOf(keeps, 'padding-bottom', SMALL, rules)).toBe(of('max-height'));
        expect(rules.some((r) => r.ctx.length === 0 && r.selectors.includes('*') && r.decls.get('box-sizing') === 'border-box')).toBe(true);
        const under = keeps.querySelector(covered)!;
        expect(under, covered).not.toBeNull();
        expect(bar().contains(under)).toBe(false);
        // Its own while the panel is on it, and the strip's after "Next".
        const undo = at() === 'v2-tap' ? lineUndo() : stripUndo();
        expect(undo, 'Undo').toBeDefined();
        expect(bar().contains(undo!)).toBe(true);
      };
      stands('.plain-answers > button');
      expect(app().querySelector('h2.question')!.textContent).toBe(LONG);
      if (goOn) {
        await advance(600);
        tall = () => 900;
        await press(app().querySelector('.plain-next'));
        expect(app().querySelector('h2.question')!.textContent).toBe(LONGER);
        expect(app().querySelector('.plain-read')!.textContent).toBe('Read and answer');
      }
      let looks = 0;
      for (; looks < 30 && !states().some(([, s]) => s === 'sent'); looks++) {
        stands(goOn ? '.plain-read' : '.plain-answers > button');
        await advance(5_000);
      }
      expect(looks).toBeGreaterThan(10);
      expect(states()).toEqual([['v2-tap', 'sent']]);
      await advance(10_000);
      expect(at()).toBe('v2-tap2');
      expect(app().querySelector('.hold-strip')).toBeNull();
      expect([valueOf(bar(), 'position', SMALL, rules), room(SMALL)]).toEqual(['static', []]);
    });
  });

  describe('with more than one answer that can still be undone', () => {
    const ONE = '1 more can still be undone';
    const THIRD = 'Should the page have a footer?';
    const TAP3 = { ...TAP2, id: 'v2-tap3', fields: TAP2.fields.map((f) => (f.name === 'question' ? { ...f, text: THIRD } : f)) };
    const SESSION = ITEMS.at(-1)!;
    const strips = () => [...app().querySelectorAll('.hold-strip')];
    const more = () => app().querySelector<HTMLAnchorElement>('.hold-strip > .hold-more:last-child');
    /** The first two answered one after the other, with the panel on the second. */
    const twoGiven = async () => {
      await give();
      await advance(600);
      await press(app().querySelector('.plain-next'));
      expect(at()).toBe('v2-tap2');
      await advance(600);
      await give();
      expect(states()).toEqual([['v2-tap', 'atSite'], ['v2-tap2', 'atSite']]);
    };
    /** Fixed at every size, caught by nothing, with the room kept once. */
    const atFoot = (where: string) => {
      for (const [size, s] of SIZES) {
        expect([valueOf(bar(), 'position', s, rules), caughtBy(bar(), s, rules), room(s)], size).toEqual(['fixed', [], [where]]);
        // The room is the most the bar can take, whatever the strip holds.
        const home = bar().closest(`.${where}`)!;
        expect(valueOf(home, 'padding-bottom', s, rules), size).toBe(valueOf(bar(), 'max-height', s, rules));
      }
    };
    const PLACES: [string, () => any, string][] = [
      ['the plain home', () => mountedHome, 'plain-home'],
      ["a theme's home", () => themed().home, 'look-home'],
    ];

    it.each(PLACES)('on %s, on the newest: its own Undo, and in the same bar at once the line alone', async (_name, home, where) => {
      await open(onState({ display: displayOf([TAP, TAP2, TAP3, SESSION]) }), home());
      await twoGiven();
      const stands = () => {
        expect(at()).toBe('v2-tap2');
        expect(bar().contains(lineUndo()!)).toBe(true);
        expect(strips()).toHaveLength(1);
        expect([...strips()[0]!.childNodes]).toEqual([more()]);
        expect([more()!.textContent, more()!.getAttribute('href')]).toEqual([ONE, '#/answers']);
        expect(strips()[0]!.parentElement).toBe(bar());
        atFoot(where);
        one();
      };
      stands();
      await refresh(again(stateNow));
      stands();
    });

    it.each([
      ['another to answer', [TAP, TAP2, TAP3, SESSION], 'v2-tap3'],
      ['one only at the Mac', [TAP, TAP2, SESSION], 'v2-session'],
      ['nothing left', [TAP, TAP2], null],
    ] as [string, unknown[], string | null][])("on %s: the newest one's Undo and the count, at once", async (_name, items, then) => {
      await open(onState({ display: displayOf(items) }));
      await twoGiven();
      await advance(600);
      await press(app().querySelector('.plain-next'));
      const stands = () => {
        expect(at()).toBe(then);
        expect(strips()).toHaveLength(1);
        expect(strips()[0]!.querySelector('p')!.textContent).toContain(SECOND);
        expect(bar().contains(stripUndo()!)).toBe(true);
        expect(more()?.textContent).toBe(ONE);
        atFoot('plain-home');
      };
      stands();
      await refresh(again(stateNow));
      stands();
    });

    it.each([
      ['on the newest', false],
      ['on another', true],
    ])('ten refreshes %s: the same nodes stand, and the guard does not start again', async (_name, goOn) => {
      await open(onState({ display: displayOf([TAP, TAP2, TAP3, SESSION]) }));
      await twoGiven();
      await advance(600);
      if (goOn) await press(app().querySelector('.plain-next'));
      // The decision's own line counts its seconds, and a draw in another second is another face to the guard, with one
      // answer as with two: the ten that ask the guard come 600 ms after a draw, in its second.
      await advance(400);
      await refresh(again(stateNow));
      await advance(600);
      const nodes = () => [strips()[0], more(), stripUndo()];
      const first = nodes();
      expect(first[1]).not.toBeNull();
      const moved = vi.fn();
      useHeavyMoved(moved);
      const still = async () => {
        await refresh(again(stateNow));
        expect(nodes().map((n, k) => n === first[k])).toEqual([true, true, true]);
      };
      try {
        for (let i = 0; i < 10; i++) {
          await still();
          expect(tapOk()).toBe(true);
        }
        for (let i = 0; i < 10; i++) {
          await advance(1_000);
          await still();
        }
        expect(moved).not.toHaveBeenCalled();
      } finally {
        useHeavyMoved(null);
      }
    });

    it('on one just taken back, with nothing on its way itself: the line alone holds the bar at the foot', async () => {
      const { home, theme } = themed();
      await open(onState({ display: displayOf([TAP, TAP2, TAP3, SESSION]) }), home);
      await twoGiven();
      await advance(600);
      await press(app().querySelector('.plain-next'));
      await advance(600);
      await press(stripUndo());
      theme.made.tools[0]!.select('v2-tap2');
      await advance(0);
      expect(at()).toBe('v2-tap2');
      expect(panelNode().classList.contains('plain-underway')).toBe(false);
      expect(strips().map((s) => s.textContent)).toEqual([ONE]);
      atFoot('look-home');
    });

    it('answering goes off: the strip and the line stay, and its Undo is taken', async () => {
      await open(onState({ display: displayOf([TAP, TAP2, TAP3, SESSION]) }));
      await twoGiven();
      // With answering off the site takes no withdraw.
      net.withdraw.push(...Array(20).fill({ status: 404 }));
      await refresh(again(onState({ display: displayOf([TAP, TAP2, TAP3, SESSION]), answering: null })));
      const stands = () => {
        expect(strips()).toHaveLength(1);
        expect(strips()[0]!.querySelector('p')!.textContent).toContain(SECOND);
        expect(stripUndo()).toBeTruthy();
        expect(more()?.textContent).toBe(ONE);
      };
      stands();
      await advance(2_000);
      stands();
      await press(stripUndo());
      expect(states()).toEqual([['v2-tap', 'atSite'], ['v2-tap2', 'cancelling']]);
    });
  });
});

describe('a wait through a change of homes', () => {
  /** The panel, its wait and its Undo, on whichever home. */
  const undoWorks = async (node: HTMLElement) => {
    expect(panelNode()).toBe(node);
    expect(at()).toBe('v2-tap');
    expect(node.contains(lineUndo()!)).toBe(true);
    one();
    await advance(600);
    await press(lineUndo());
    await advance(600);
    expect(states().filter((s) => ['held', 'waiting', 'atSite'].includes(s[1]!))).toEqual([]);
  };

  it.each([
    ['its update throws', { updateThrowsAt: 2 }],
    ['its update throws and its leave too', { updateThrowsAt: 2, leaveThrows: true }],
    ['its update takes the panel spot out', { updateRemoves: 'panel' }],
  ] as [string, MadeOver][])('the theme thrown out because %s: the plain home, the same node, and Undo works', async (_case, made) => {
    // A spot taken out fails at the first update, so the answer is given before any.
    const { home, name } = themed(made);
    await open(onState(), home);
    const node = panelNode();
    await give();
    for (let i = 0; i < 2 && app().querySelector('.made-home') !== null; i++) await refresh(again(onState()));
    expect(app().querySelector('.plain-home')).not.toBeNull();
    expect(app().textContent).toContain(`${name} could not be drawn.`);
    await undoWorks(node);
  });

  it('the display gone and back, with a leave that throws: the same node, and Undo works', async () => {
    const { home, name } = themed({ leaveThrows: true });
    await open(onState(), home);
    const node = panelNode();
    await give();
    await refresh(again(onState({ display: null })));
    await refresh(again(onState()));
    expect(app().textContent).toContain(`${name} could not be drawn.`);
    await undoWorks(node);
  });

  it("the theme's module arriving during a wait: the same node, decision and Undo, in the theme's panel spot", async () => {
    const wait = later();
    const { home, theme } = themed({}, () => wait.promise);
    await open(onState(), home);
    const node = panelNode();
    await give();
    wait.give(theme.module);
    await advance(0);
    expect(app().querySelector('.made-panel')!.firstChild).toBe(node);
    await undoWorks(node);
  });

  it("the theme's module arriving during a mark keeps the mark", async () => {
    const wait = later();
    const { home, theme } = themed({}, () => wait.promise);
    const off = onState({ answering: answersOf({ undoWait: 0 }) });
    await open(off, home);
    await give();
    await advance(100);
    expect(answer()!.classList.contains('plain-marked')).toBe(true);
    const node = panelNode();
    wait.give(theme.module);
    await advance(0);
    expect(app().querySelector('.made-panel')!.firstChild).toBe(node);
    expect(answer()!.classList.contains('plain-marked')).toBe(true);
    one();
  });

  it("the theme's module arriving with a finger down: the tap that ends then answers nothing", async () => {
    const wait = later();
    const { home, theme } = themed({}, () => wait.promise);
    await open(onState(), home);
    answer()!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await advance(100);
    wait.give(theme.module);
    await advance(0);
    const b = answer()!;
    b.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    await press(b);
    expect(signed()).toBe(0);
    await advance(600);
    await give();
    expect(signed()).toBe(1);
  });
});

describe('what moves the panel', () => {
  it.each(HOMES)('on %s a notice that comes above it 300 ms before a tap: the tap does nothing', async (_name, home) => {
    await open(onState(), home());
    await refresh(again(onState(MAC)));
    expect(app().querySelector('.mac-line')).not.toBeNull();
    await advance(300);
    await give();
    expect(signed()).toBe(0);
    await advance(400);
    await give();
    expect(signed()).toBe(1);
  });

  it.each(HOMES)('on %s one that comes under it: the tap counts', async (_name, home) => {
    const made = home();
    await open(onState(), made);
    const under = () => (app().querySelector('.made-home') ? null : app().querySelector('.plain-attention'));
    useNeedsYou(() => [{ item: 'v2-tap2', at: 1 }]);
    await refresh(again(onState()));
    // A theme's notices stand above its panel, so there nothing under it is tried.
    if (under() === null) return;
    await advance(300);
    await give();
    expect(signed()).toBe(1);
  });

  // With the check off, the slot draws its row on Home: it comes and goes with the state.
  it("the session's line from its own slot, coming and going", async () => {
    await open();
    await refresh(again(onState({ answering: answersOf({ mode: 'off' }) })));
    expect(app().querySelector('.session-head')).not.toBeNull();
    await advance(300);
    await give();
    expect(signed()).toBe(0);
    await advance(600);
    await refresh(again(onState()));
    expect(app().querySelector('.session-head')).toBeNull();
    await advance(300);
    await give();
    expect(signed()).toBe(0);
    await advance(400);
    await give();
    expect(signed()).toBe(1);
    one();
  });
});

describe('the count in place of "N more"', () => {
  const count = () => app().querySelector<HTMLAnchorElement>('.plain-under a[href="#/list"]')!;

  it('is the needs block\'s count link, last under the decision, and there is no "more"', async () => {
    await open(onState({ chat: true, holds: ['v2-session'] }));
    expect(count().className).toBe('plain-count');
    expect([...count().children].map((x) => x.textContent)).toEqual(['2 decisions', '1 not now']);
    expect(count().parentElement!.lastElementChild).toBe(count());
    expect(app().querySelector('.plain-more')).toBeNull();
    expect(app().textContent).not.toMatch(/\d more/);
  });

  describe('"All"', () => {
    const says = () => [...count().children].map((x) => x.textContent);

    it('stands while nothing else is counted: not during a wait, and again after Undo', async () => {
      await open();
      expect(says()).toEqual(['All 3 decisions']);
      await give();
      await refresh(again(onState()));
      expect(says()).toEqual(['2 decisions', '1 sending']);
      await advance(600);
      await press(lineUndo());
      await refresh(again(onState()));
      expect(says()).toEqual(['All 3 decisions']);
    });

    it('never with one', async () => {
      await open(onState({ display: displayOf([TAP]) }));
      expect(says()).toEqual(['1 decision']);
    });

    it.each([
      ['one put off', { chat: true, holds: ['v2-session'] }, null, '1 not now'],
      ['one on its way', {}, 'sending', '1 sending'],
      ['one being checked', {}, 'checking', '1 being checked'],
    ] as [string, Record<string, unknown>, 'sending' | 'checking' | null, string][])('not with %s', async (_name, over, phase, note) => {
      if (phase !== null) {
        useAnsweredNow((id) => id === 'v2-session');
        useAnswerPhase((id) => (id === 'v2-session' ? phase : null));
      }
      await open(onState(over));
      expect(at()).toBe('v2-tap');
      expect(says()).toEqual(['2 decisions', note]);
    });

    it('not under one just sent, which is none of those it counts', async () => {
      await open();
      await give();
      await untilSent();
      await refresh(again(onState()));
      expect([at(), states()]).toEqual(['v2-tap', [['v2-tap', 'sent']]]);
      expect(says()).toEqual(['2 decisions']);
    });

    it('not under one answered elsewhere, which is none of them either', async () => {
      await open();
      await refresh(again(onState({ liveAnswers: live('v2-tap') })));
      expect(at()).toBe('v2-tap');
      expect(says()).toEqual(['2 decisions']);
      await advance(600);
      await press(app().querySelector('.plain-next'));
      expect(at()).toBe('v2-tap2');
      expect(says()).toEqual(['All 2 decisions']);
    });

    it('not where no decision stands: in the needs block', () => {
      const block = needsSection({ count: { left: 4, held: 0, sending: 0, checking: 0 }, first: null });
      expect(block.querySelector('.plain-number')!.textContent).toBe('4 decisions');
    });
  });

  it('keeps the focus through a refresh and through a change of what it says', async () => {
    await open();
    count().focus();
    await refresh(again(onState()));
    expect(document.activeElement).toBe(count());
    await refresh(again(onState({ chat: true, holds: ['v2-session'] })));
    expect(count().querySelector('.plain-note')).not.toBeNull();
    expect(document.activeElement).toBe(count());
  });
});

describe('`at` and `select`', () => {
  const view = (theme: ReturnType<typeof madeUpTheme>) => [...theme.made.views, ...theme.made.updates].at(-1) as any;

  it('is null in the view of the day alone', () => {
    expect(dayView(onState() as never, T0).at).toBeNull();
  });

  it('the theme is told where the panel stands: at first, after `select`, after it goes on, and null with nothing left', async () => {
    const { home, theme } = themed();
    await open(onState(), home);
    expect(view(theme).at).toBe('v2-tap');
    expect(Object.isFrozen(view(theme))).toBe(true);
    const tools = theme.made.tools[0]!;
    tools.select('v2-tap2');
    await advance(600);
    expect([at(), view(theme).at, location.hash]).toEqual(['v2-tap2', 'v2-tap2', '#/']);
    await give();
    await untilSent();
    await advance(1600);
    expect(at()).not.toBe('v2-tap2');
    expect(view(theme).at).toBe(at());
    await refresh(again(onState({ display: displayOf([]) })));
    await refresh(again(onState({ display: displayOf([]) })));
    expect(view(theme).at).toBeNull();
  });

  it('for an id neither waiting nor on its way, and after the home is left, does nothing', async () => {
    const { home, theme } = themed();
    await open(onState({ liveAnswers: live('v2-session') }), home);
    const tools = theme.made.tools[0]!;
    for (const id of ['gone', 'v2-session', '', 'toString']) {
      tools.select(id);
      await advance(0);
      expect([at(), location.hash], id).toEqual(['v2-tap', '#/']);
    }
    const node = panelNode();
    await go('#/list');
    const left = node.innerHTML;
    tools.select('v2-tap2');
    await advance(600);
    expect(node.innerHTML).toBe(left);
  });

  it("a throw of the panel's own does not mark the theme as failed", async () => {
    const { home, theme } = themed();
    await open(onState(), home);
    let breaks = true;
    tall = () => {
      if (breaks) throw new Error('measure broke');
      return 100;
    };
    // Another width measures again, so the draw throws inside the panel.
    Object.defineProperty(window, 'innerWidth', { value: 500, configurable: true });
    await refresh(again(onState()));
    breaks = false;
    const next = home(onState() as never, { now: new Date(), arg: null, item: null, entries: [], rows: [], act: {} as never }) as any;
    expect(next.node.querySelector('.made-home')).not.toBeNull();
    expect(theme.made.homes).toBe(2);
    next.leave();
  });
});

describe('the focus and the scroll', () => {
  it('stay on the same answer and place as the plain home gives way to the theme', async () => {
    const wait = later();
    const { home, theme } = themed({}, () => wait.promise);
    await open(onState({ chat: true }), home);
    scrollLikeABrowser(panelNode());
    panelNode().scrollTop = 40;
    app().querySelector<HTMLElement>('.plain-count')!.focus();
    wait.give(theme.module);
    await advance(0);
    expect(app().querySelector('.made-home')).not.toBeNull();
    expect((document.activeElement as HTMLElement).className).toContain('plain-count');
    expect(panelNode().contains(document.activeElement)).toBe(true);
    expect(panelNode().scrollTop).toBe(40);
  });

  it('a link that is drawn anew keeps the focus, of two to one place the same one', async () => {
    tall = () => 900;
    useNeedsYou(() => [{ item: 'v2-tap', at: 1 }]);
    await open();
    const both = () => [...app().querySelectorAll<HTMLElement>('a[href="#/run/v2-tap"]')];
    expect(both().map((a) => a.textContent)).toEqual(['Read and answer', '1 not delivered']);
    for (const k of [1, 0]) {
      both()[k]!.focus();
      await refresh(again(onState()));
      expect(document.activeElement).toBe(both()[k]);
    }
  });

  it('stay as the theme is thrown out', async () => {
    const { home } = themed({ updateThrowsAt: 1 });
    await open(onState({ chat: true }), home);
    scrollLikeABrowser(panelNode());
    panelNode().scrollTop = 40;
    app().querySelector<HTMLElement>('.menu-more')!.focus();
    await refresh(again(onState({ chat: true })));
    expect(app().querySelector('.plain-home')).not.toBeNull();
    expect(panelNode().contains(document.activeElement)).toBe(true);
    expect((document.activeElement as HTMLElement).className).toContain('menu-more');
    expect(panelNode().scrollTop).toBe(40);
  });

  it('stay when a theme empties the panel spot and it is filled again', async () => {
    const { home } = themed({ updateEmpties: 'panel' });
    await open(onState({ chat: true }), home);
    scrollLikeABrowser(panelNode());
    panelNode().scrollTop = 40;
    app().querySelector<HTMLElement>('.menu-more')!.focus();
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    await refresh(again(onState({ chat: true })));
    expect((document.activeElement as HTMLElement).className).toContain('menu-more');
    expect(panelNode().scrollTop).toBe(40);
    for (const call of focus.mock.calls) expect(call).toEqual([{ preventScroll: true }]);
  });
});

describe('no display', () => {
  it.each(HOMES)('on %s: no panel and no throw, and the panel is there again with the display', async (_name, home) => {
    await open(onState(), home());
    const node = panelNode();
    await refresh(again(onState({ display: null })));
    expect(app().querySelector('.plain-panel')).toBeNull();
    expect(app().textContent).toContain('Nothing here yet.');
    expect(app().querySelectorAll('.answer-bar, article.run-card')).toHaveLength(0);
    await refresh(again(onState()));
    expect(panelNode()).toBe(node);
    expect(at()).toBe('v2-tap');
    one();
    await advance(600);
    await give();
    expect(signed()).toBe(1);
  });

  it('a home first opened without one draws the panel when it comes', async () => {
    await open(onState({ display: null }));
    expect(app().querySelector('.plain-panel')).toBeNull();
    await refresh(again(onState()));
    await advance(600);
    expect(at()).toBe('v2-tap');
    expect(answer()).not.toBeNull();
    one();
  });
});

describe('left, and come back', () => {
  it.each(HOMES)('%s left during a wait: the strip has Undo elsewhere, and back the panel stands on one to be answered', async (_name, home) => {
    await open(onState(), home());
    await give();
    await go('#/list');
    expect(stripUndo()).toBeTruthy();
    expect(app().querySelector('.plain-panel')).toBeNull();
    await go('#/');
    await advance(600);
    expect(at()).toBe('v2-tap2');
    expect(answer()).not.toBeNull();
    expect(stripUndo()).toBeTruthy();
    one();
    // The strip's Undo takes that very answer back.
    const { id } = net.calls.find((c) => c.url === '/api/answers')!.body.answer;
    await press(stripUndo());
    expect(states()).toEqual([['v2-tap', 'undone']]);
    expect(net.calls.filter((c) => c.url === '/api/answers/withdraw').map((c) => c.body)).toEqual([{ id }]);
  });

  it.each(HOMES)('two of %s one after the other: one set of listeners, and one timer', async (_name, home) => {
    await open(onState(), home());
    await go('#/list');
    expect([listening(window, 'resize'), listening(window, 'pointerup')]).toEqual([0, 0]);
    await go('#/');
    await advance(600);
    expect([listening(window, 'resize'), listening(window, 'pointerup')]).toEqual([1, 1]);
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await give();
    await untilSent();
    expect(timers.mock.calls.filter((c) => c[1] === 1500)).toHaveLength(1);
    await advance(1600);
    expect(at()).toBe('v2-tap2');
  });
});

describe('what is left alone', () => {
  it.each(HOMES)('on %s the node is never handed to a removal or put in again', async (_name, home) => {
    await open(onState(), home());
    const node = panelNode();
    const parent = node.parentElement!;
    const spies = (['replaceChildren', 'removeChild', 'append', 'prepend', 'appendChild'] as const).map((m) => vi.spyOn(parent, m as 'append'));
    // Its second argument only says where.
    const inserted = vi.spyOn(parent, 'insertBefore');
    const own = vi.spyOn(node, 'remove');
    for (let i = 0; i < 3; i++) await refresh(again(onState()));
    expect([...spies.flatMap((s) => s.mock.calls.flat()), ...inserted.mock.calls.map((c) => c[0])].filter((x) => x === node)).toEqual([]);
    expect(own).not.toHaveBeenCalled();
  });

  it('a short decision is never drawn long when the display first comes: it is in the page when first measured', async () => {
    await open(onState({ display: null }));
    const appended = vi.spyOn(Element.prototype, 'append');
    await refresh(again(onState()));
    expect(answer()).not.toBeNull();
    expect(appended.mock.calls.flat().filter((x) => x instanceof Element && x.classList.contains('plain-read'))).toEqual([]);
  });

  it.each(HOMES)('on %s a goal that grows above the panel: the tap 300 ms later does nothing', async (_name, home) => {
    const planned = (total: number) =>
      onState({ display: { ...displayOf(), plan: { now: { id: 'p-1', title: 'The intake form', done: 1, total }, next: [], later: [] } } });
    await open(planned(3), home());
    await refresh(again(planned(5)));
    await advance(300);
    await give();
    expect(signed()).toBe(0);
  });

  it('an answer on a themed home that shows the plain one draws the panel too', async () => {
    const { home } = themed({}, () => new Promise(() => {}));
    await open(onState(), home);
    const count = () => app().querySelector('.plain-under .plain-number')!.textContent;
    expect(count()).toBe('All 3 decisions');
    useAnsweredNow((id) => id === 'v2-session');
    answeringChanged();
    expect(count()).toBe('2 decisions');
  });

  it("a theme's own link that its update draws anew keeps the focus", async () => {
    const { home } = themed();
    await open(onState(), home);
    const own = () => app().querySelector<HTMLElement>('.made-own a[href="#/settings"]')!;
    const first = own();
    first.focus();
    await refresh(again(onState()));
    expect(own()).not.toBe(first);
    expect(document.activeElement).toBe(own());
  });

  it('with nothing to count, a decision that still stands has no count under it', async () => {
    const only = displayOf(ITEMS.slice(0, 1));
    await open(onState({ display: only }));
    await refresh(again(onState({ display: only, liveAnswers: live('v2-tap') })));
    expect(at()).toBe('v2-tap');
    expect(app().querySelector('.plain-under .plain-count')).toBeNull();
  });

  it('the display back during a wait that was left: the strip is in the panel at once', async () => {
    await open();
    await give();
    await go('#/list');
    await go('#/');
    await advance(600);
    await refresh(again(onState({ display: null })));
    await refresh(again(onState()));
    expect(panelNode().querySelector('.hold-strip')).not.toBeNull();
    one();
  });
});

describe('what is redrawn and said', () => {
  it.each(HOMES)('on %s a sent decision goes on by itself, and the next question is said', async (_name, home) => {
    await open(onState(), home());
    await give();
    await untilSent();
    await advance(2000);
    expect(at()).toBe('v2-tap2');
    expect([...document.querySelectorAll('[aria-live]')].map((x) => x.textContent)).toContain(SECOND);
    expect(app().textContent).not.toContain(ASKED);
    one();
  });

  it('one gone unanswered has its line and "Next", under one heading', async () => {
    await open();
    await refresh(again(onState({ display: displayOf(ITEMS.slice(1)) })));
    expect(panelNode().textContent).toContain(GONE);
    expect(headings()).toHaveLength(1);
    one(0);
  });
});

describe('the gone line, and the section round what stands', () => {
  const body = () => [...app().querySelector('.plain-panel-body')!.children];
  const classes = (nodes: Iterable<Element>) => [...nodes].map((x) => x.className);

  it('a decision stands in one section with its heading and what is under it', async () => {
    await open();
    expect(body().map((x) => x.tagName)).toEqual(['SECTION']);
    expect(classes(body()[0]!.children)).toEqual(['section-title', 'run-card', 'plain-under']);
  });

  it('the gone line has the count too, last under "Next", in the same section', async () => {
    await open();
    await refresh(again(onState({ display: displayOf(ITEMS.slice(1)) })));
    expect(body().map((x) => x.tagName)).toEqual(['SECTION']);
    expect(classes(body()[0]!.children)).toEqual(['section-title', 'screen-line', 'plain-next role-secondary', 'plain-under']);
    const under = body()[0]!.lastElementChild!;
    expect(classes(under.children)).toEqual(['plain-count']);
    expect(under.textContent).toBe('2 decisions');
    expect(under.firstElementChild!.getAttribute('href')).toBe('#/list');
  });

  it('with nothing left to count the gone line has none', async () => {
    const only = displayOf(ITEMS.slice(0, 1));
    await open(onState({ display: only }));
    await refresh(again(onState({ display: displayOf([]) })));
    expect(panelNode().textContent).toContain(GONE);
    expect(panelNode().querySelector('.plain-count, .plain-under')).toBeNull();
  });
});

describe('a theme that selects as it is drawn', () => {
  /** The made-up theme, asking `pick` for an id inside `home` or `update`; `during` counts the draws inside each ask. */
  const selecting = (where: 'home' | 'update', pick: (view: any) => string | null) => {
    const made = madeUpTheme();
    const during: number[] = [];
    const draws = () => made.made.homes + made.made.updates.length;
    const ask = (tools: any, view: any) => {
      const id = pick(view);
      if (id === null) return;
      const before = draws();
      tools.select(id);
      during.push(draws() - before);
    };
    const theme = {
      home: (view: any, tools: any) => {
        const drawn = made.theme.home(view, tools);
        if (where === 'home') ask(tools, view);
        return {
          ...drawn,
          update: (next: any) => {
            drawn.update(next);
            if (where === 'update') ask(tools, next);
          },
        };
      },
    };
    const home = themedHome({ name: `Panel theme ${++themes}`, load: async () => ({ default: theme }) });
    return { made: made.made, during, home, draws };
  };
  const stands = () => app().querySelector('.made-home') !== null;

  it('from `update`: nothing is drawn inside the call, and one draw more follows', async () => {
    const { made, during, home, draws } = selecting('update', () => 'v2-tap2');
    await open(onState(), home);
    const before = draws();
    await refresh(again(onState()));
    expect(during).toEqual([0, 0]);
    expect(draws() - before).toBe(2);
    expect([at(), made.updates.at(-1).at, stands()]).toEqual(['v2-tap2', 'v2-tap2', true]);
    await refresh(again(onState()));
    expect(draws() - before).toBe(3);
    one();
  });

  it('from `home`: the same', async () => {
    const { made, during, home } = selecting('home', () => 'v2-tap2');
    await open(onState(), home);
    expect(during).toEqual([0]);
    expect([made.homes, made.updates.length]).toEqual([1, 1]);
    expect([at(), made.updates.at(-1).at, stands()]).toEqual(['v2-tap2', 'v2-tap2', true]);
    one();
  });

  it('from `home` of a theme that has come already, drawn before the home is in the page', async () => {
    let ids = 'v2-tap';
    const { made, home } = selecting('home', () => ids);
    await open(onState(), home);
    await go('#/list');
    ids = 'v2-tap2';
    await go('#/');
    await advance(600);
    expect([at(), made.updates.at(-1).at, stands()]).toEqual(['v2-tap2', 'v2-tap2', true]);
    one();
  });

  it('what is selected only in the draw that follows never moves the panel, at a later refresh either', async () => {
    const picks = ['v2-tap2', 'v2-tap'];
    const { made, home } = selecting('update', () => picks.shift() ?? null);
    await open(onState(), home);
    await refresh(again(onState()));
    expect([at(), picks.length]).toEqual(['v2-tap2', 0]);
    for (let i = 0; i < 2; i++) await refresh(again(onState()));
    expect([at(), made.updates.at(-1).at]).toEqual(['v2-tap2', 'v2-tap2']);
  });

  it('one that selects another at every draw gets one draw more each time, and no more', async () => {
    const { during, home, draws } = selecting('update', (view) => (view.at === 'v2-tap2' ? 'v2-tap' : 'v2-tap2'));
    await open(onState(), home);
    for (let i = 0; i < 3; i++) {
      const before = draws();
      await refresh(again(onState()));
      expect(draws() - before).toBe(2);
    }
    expect(during.every((n) => n === 0)).toBe(true);
    expect(stands()).toBe(true);
  });
});

describe("the theme's panel spot", () => {
  it('holds the panel alone: what a theme puts after it goes at the next draw, as in the spots the base fills', async () => {
    const { home } = themed();
    await open(onState(), home);
    const spot = app().querySelector('.made-panel')!;
    spot.append(h('p', null, "the theme's own"));
    await refresh(again(onState()));
    expect([...spot.childNodes]).toEqual([panelNode()]);
  });
});

describe('a home that never came to stand, and the notices', () => {
  it('a plain home whose first draw throws leaves its own panel: no listener stays', () => {
    const heard = () => [listening(window, 'resize'), listening(window, 'pointerup'), listening(document, 'visibilitychange')];
    const before = heard();
    const broken = new Error('the first draw broke');
    const state = Object.defineProperty(onState(), 'display', {
      get: () => {
        throw broken;
      },
    });
    const ctx = { now: new Date(), arg: null, item: null, entries: [], rows: [], act: {} };
    expect(() => mountedHome(state, ctx as never)).toThrow(broken);
    expect(heard()).toEqual(before);
  });

  it("ten minutes of a Mac line whose words change, on a theme's home, do not start the guard", async () => {
    const away = () => onState({ mac: { seenAt: '2026-12-02T21:00:00.000Z', wake: 'on' } });
    const { home } = themed();
    await open(away(), home);
    const line = () => app().querySelector('.made-notices .mac-line')!.textContent;
    const said = new Set([line()]);
    for (let i = 0; i < 10; i++) {
      await advance(60_000);
      await refresh(again(away()));
      said.add(line());
    }
    expect(said.size).toBeGreaterThan(9);
    await give();
    expect(signed()).toBe(1);
  });
});

describe('the two helpers', () => {
  it('keepingFocus calls no focus for an element that kept it', () => {
    const link = h('a', { href: '#/list' }, 'x');
    const root = h('div', null, link);
    app().append(root);
    link.focus();
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    keepingFocus(root as HTMLElement, () => root as HTMLElement);
    expect(focus).not.toHaveBeenCalled();
  });

  // Last in the file: it takes the engine's own guard off.
  it('watchingPanel calls only for a node that stood in the page before and stands elsewhere after', () => {
    const moved = vi.fn();
    useAboveMoved(moved);
    const node = h('div', null);
    watchingPanel(node, () => app().append(h('p', null), node));
    expect(moved).toHaveBeenCalledTimes(0);
    watchingPanel(node, () => {});
    expect(moved).toHaveBeenCalledTimes(0);
    watchingPanel(node, () => app().prepend(h('p', null)));
    expect(moved).toHaveBeenCalledTimes(1);
    watchingPanel(node, () => node.remove());
    expect(moved).toHaveBeenCalledTimes(1);
  });
});
