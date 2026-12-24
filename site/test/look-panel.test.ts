// @vitest-environment happy-dom
// The new look's panel by itself: one decision with its answers, mounted as a home through the real load, on the real
// hold. The test's own host stands where the home will. Made-up values only.
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { rulesOf } from './css-rules.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { PHONE, SIZES, WIDE, WIDEST, caughtBy, reaches, valueOf, weightOf } from './look-cascade.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { STRIP_UNDONE_MS, heldEntriesForTests, holdAnswer, lineFor, needsYou, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { W13 } from '../public/app/view-held.js';
import { answeringChanged, inFlightKey, renderConfirm, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { setHomeRefresh, useNeedsYou } from '../public/app/view-run.js';
import { dayView } from '../public/app/look/day.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';

const PANEL_JS = '../public/app/look/panel.js';
const M = MODES[0]!;
const T0 = new Date('2026-12-02T22:00:00Z');
const GONE = 'That one is no longer waiting.';
const ASKED = 'Should the form ask for a phone number?';
const SECOND = 'Should the list be sorted by date?';

const base = exampleDisplayV2.items;
const TAP = base.find((i) => i.id === 'v2-tap')!;
/** A second light decision, so that what follows the first has answers of its own. */
const TAP2 = {
  ...TAP,
  id: 'v2-tap2',
  group: 'beta',
  waiting: 0,
  fields: TAP.fields.map((f) => (f.name === 'question' ? { ...f, text: SECOND } : f.name === 'proposal' ? { ...f, text: 'Yes, newest first.' } : f)),
};
const ITEMS = [TAP, TAP2, ...base.filter((i) => i.id === 'v2-session')];
const displayOf = (items: unknown[] = ITEMS) => ({ ...exampleDisplayV2, items });
const without = (...ids: string[]) => displayOf(ITEMS.filter((i) => !ids.includes(i.id)));
/** The items with one field of one of them rewritten. */
const rewritten = (id: string, name: string, text: string) =>
  displayOf(ITEMS.map((i) => (i.id === id ? { ...i, fields: i.fields.map((f) => (f.name === name ? { ...f, text } : f)) } : i)));

const answersOf = (over: Record<string, unknown> = {}) => ({ ...ANSWERING_ON, mode: M.mode, undoWait: 60, ...over });
const onState = (over: Record<string, unknown> = {}) => answeringState({ display: displayOf(), answering: answersOf(), ...over });
const live = (...ids: string[]) => ids.map((item) => ({ item, at: '2026-12-02T21:00:00Z' }));
let received = 0;
/** The same state, fetched again: never the time of an earlier fetch, so it is drawn. */
const again = (state: any) => ({ ...state, receivedAt: new Date(Date.parse('2026-12-02T11:31:00Z') + ++received * 1000).toISOString() });

let panelOf: any;
let realLoad: any;
let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let fake: Awaited<ReturnType<typeof fakeDeps>>;
let stateNow: any;
let page: any;
let panel: any;
let said: string[];
/** What the test's measure gives for a node; a number stands for every node. */
let tall: (node: Element) => number | null;
let measured: number;
const added: [EventTarget, string, any][] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const loader = async (url: string) => {
  const held = url.startsWith('/api/holds/');
  if (held) stateNow = { ...stateNow, holds: [...stateNow.holds, decodeURIComponent(url.slice('/api/holds/'.length))] };
  return { ok: true, status: held ? 201 : 200, json: async () => (url === '/api/state' ? stateNow : {}) };
};
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};

/** The test's host: the panel alone on the home, drawn by each draw and each change of the answers. */
function home(state: any, ctx: any) {
  let newest = { state, ctx };
  const node = h('div', { class: 'plain-home', 'data-screen': 'home' });
  const made = panelOf({
    measure: (n: Element) => {
      measured++;
      return tall(n);
    },
    redraw: () => page?.redraw(),
    say: (text: string) => said.push(text),
  });
  panel = made;
  node.append(made.node);
  const update = () => made.show(newest.state, dayView(newest.state, new Date()), newest.ctx.act);
  update();
  setHomeRefresh(() => {
    if (node.isConnected) update();
  });
  return {
    node,
    update: (next: any, nextCtx: any) => {
      newest = { state: next, ctx: nextCtx };
      update();
    },
    leave: () => made.leave(),
  };
}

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
/** The page on Home, plugged, and its guard passed. */
async function open(state: any = onState(), plugged: () => void = () => {}) {
  stateNow = state;
  await plug();
  plugged();
  page = await realLoad(loader, () => {}, [{}, cardSlot, {}, holdSlot, {}, {}], { screens: { home } });
  await advance(600);
}
const refresh = async (state: any) => {
  stateNow = state;
  await page.refresh();
  await advance(0);
};
/** Draws the panel at once, with nothing awaited. */
const showNow = (state: any) => panel.show(state, dayView(state, new Date()), {});

const press = (b: Element | null | undefined) => {
  expect(b, 'the control').toBeTruthy();
  b!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
};
const card = () => app().querySelector<HTMLElement>('article.run-card');
const at = () => card()?.getAttribute('data-item') ?? null;
const answers = () => [...app().querySelectorAll<HTMLButtonElement>('.plain-answers button')];
const answer = (key = 'proposed') => app().querySelector<HTMLButtonElement>(`.plain-answers button[data-key="${key}"]`);
const give = async (key = 'proposed') => {
  press(answer(key));
  await advance(0);
};
const next = () => app().querySelector<HTMLButtonElement>('.plain-next');
const strips = () => [...app().querySelectorAll<HTMLElement>('.hold-strip')];
const buttonIn = (root: Element, label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label);
const stripUndo = () => (strips()[0] ? buttonIn(strips()[0]!, 'Undo') : undefined);
const lineUndo = () => (app().querySelector('.answer-rows') ? buttonIn(app().querySelector('.answer-rows')!, 'Undo') : undefined);
const states = () => heldEntriesForTests().map((e) => [e.item, e.state]);
const question = () => card()?.querySelector('h2.question')?.textContent ?? null;
const bars = () => [...app().querySelectorAll('.answer-bar')];
const seenButtons = () => [...app().querySelectorAll<HTMLElement>('.plain-panel button')].filter((b) => b.closest('[hidden]') === null);
const confirmsSeen = () => seenButtons().filter((b) => b.matches('.confirm, .confirm-this'));
/** A tap counted: the answer went to the hold. */
const signed = () => fake.log.filter((x) => x.startsWith('sign:')).length;
/** Runs the clock until the only answer is sent. */
const untilSent = async () => {
  for (let i = 0; i < 700 && !heldEntriesForTests().some((e) => e.state === 'sent'); i++) await advance(100);
  expect(states().map((s) => s[1])).toContain('sent');
};
const point = (target: EventTarget, type: string) => target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
const width = (px: number) => Object.defineProperty(window, 'innerWidth', { value: px, configurable: true });
const height = (px: number) => Object.defineProperty(window, 'innerHeight', { value: px, configurable: true });
const resize = async () => {
  window.dispatchEvent(new Event('resize'));
  await advance(0);
};

/** The ids ask for one item says the site already holds an answer to it, which no state lists. */
const heldAtSite = (id: string) => () => {
  const prepare = fake.deps.prepareAnswer;
  fake.deps.prepareAnswer = async (item: string, display: any) => (item === id ? { error: 'live' } : prepare(item, display));
};
/** A pointer event of one finger of several. */
const finger = (target: EventTarget, type: string, pointerId: number, isPrimary: boolean) => {
  const e = new MouseEvent(type, { bubbles: true });
  Object.defineProperties(e, { pointerId: { value: pointerId }, isPrimary: { value: isPrimary } });
  target.dispatchEvent(e);
};

beforeAll(async () => {
  realLoad = ((await import('../public/app/router.js')) as any).load;
  panelOf = ((await import(/* @vite-ignore */ PANEL_JS)) as any).panel;
});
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
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetPageMemory();
  useMotion(null);
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  said = [];
  tall = () => 100;
  measured = 0;
  width(390);
  height(800);
  // A move each way, so that nothing of the row before is still on its way when this one begins.
  await go('#/before');
  await go('#/');
});
afterEach(() => {
  panel?.leave();
  panel = null;
  page = null;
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

describe('what it is', () => {
  it("a run card with the area, the question, what waits on it, the answers and today's bar, and no Confirm", async () => {
    await open();
    expect(card()!.getAttribute('data-item')).toBe('v2-tap');
    expect(card()!.querySelector('.capsule')!.textContent).toBe('Alpha');
    expect(question()).toBe(ASKED);
    expect(card()!.querySelector('.plain-waits')!.textContent).toBe('What waits on it1 waiting');
    expect(answers().map((b) => b.dataset.key)).toEqual(['proposed', 'option-1']);
    expect(card()!.querySelector('.answer-bar .answer-rows')).not.toBeNull();
    expect(app().querySelector('.options')!.hasAttribute('hidden')).toBe(true);
    expect(confirmsSeen()).toEqual([]);
    expect(card()!.querySelector('.new-version-tag')).toBeNull();
    expect(panel.at()).toBe('v2-tap');
    expect(app().querySelectorAll('article.run-card')).toHaveLength(1);
    expect(bars()).toHaveLength(1);
  });

  it('"New version" where today has it', async () => {
    await open(onState({ display: displayOf(ITEMS.map((i) => (i.id === 'v2-tap' ? { ...i, replaces: 'v1-old' } : i))) }));
    expect(card()!.querySelector('.sheet-head .new-version-tag')!.textContent).toBe('New version');
  });

  it('under it: "Reasons" with today\'s rows, the menu, and the count to the list', async () => {
    await open(onState({ chat: true, display: rewritten('v2-tap', 'why', 'Fewer fields.') }));
    const under = app().querySelector<HTMLElement>('.plain-under')!;
    expect(under.closest('article')).toBeNull();
    const toggle = under.querySelector<HTMLElement>('.more-toggle')!;
    expect(toggle.textContent).toBe('Reasons');
    expect([...under.querySelectorAll('.more-row')].map((r) => r.textContent)).toEqual(['WhyFewer fields.']);
    press(toggle);
    expect(under.classList.contains('expanded')).toBe(true);
    await refresh(again(stateNow));
    expect(app().querySelector('.plain-under')!.classList.contains('expanded')).toBe(true);
    expect(app().querySelector('.plain-under .menu-more')).not.toBeNull();
    const count = app().querySelector<HTMLAnchorElement>('.plain-under .plain-count')!;
    expect([count.textContent, count.getAttribute('href')]).toEqual(['All 3 decisions', '#/list']);
    press(app().querySelector('.more-toggle'));
  });

  it('the count says the put off ones too', async () => {
    await open(onState({ chat: true, holds: ['v2-tap2'] }));
    expect([...app().querySelector('.plain-count')!.children].map((x) => x.textContent)).toEqual(['2 decisions', '1 not now']);
  });

  it('one that was put off and stands has today\'s "Not now" tag, and another has none', async () => {
    await open(onState({ chat: true, holds: ['v2-tap2'] }));
    expect(card()!.querySelector('.held-tag')).toBeNull();
    panel.select('v2-tap2');
    await advance(0);
    expect(card()!.querySelector('.sheet-head .held-tag')!.textContent).toBe('Not now');
  });

  it('with nothing else waiting there is no "more"', async () => {
    await open(onState({ display: without('v2-tap2', 'v2-session') }));
    expect(app().querySelector('.plain-more')).toBeNull();
  });

  it('a refresh with nothing changed does not swallow a tap, and the view stays open', async () => {
    await open();
    await refresh(again(onState()));
    await refresh(again(onState()));
    await give();
    expect(states()).toEqual([['v2-tap', 'atSite']]);
  });

  it('a focus on an answer stays through a refresh', async () => {
    await open();
    answer('option-1')!.focus();
    await refresh(again(onState()));
    expect(document.activeElement).toBe(answer('option-1'));
  });
});

describe('which decision', () => {
  it('the first waiting that is not put off', async () => {
    await open(onState({ chat: true, holds: ['v2-tap'] }));
    expect(at()).toBe('v2-tap2');
  });

  it('it stays on the one it stands on when others come ahead of it', async () => {
    await open(onState({ display: without('v2-tap') }));
    expect(at()).toBe('v2-tap2');
    await refresh(again(onState()));
    expect(at()).toBe('v2-tap2');
  });

  it('during the wait it stands, with Undo in its line, no strip and "Next" last in its bar', async () => {
    await open();
    await give();
    expect(next()).not.toBeNull();
    await advance(5_000);
    expect(at()).toBe('v2-tap');
    expect(lineUndo()).toBeTruthy();
    expect(strips()).toEqual([]);
    expect(next()!.parentElement!.lastElementChild).toBe(next());
    await refresh(again(onState()));
    expect(at()).toBe('v2-tap');
    expect(lineUndo()).toBeTruthy();
    expect(next()!.parentElement!.lastElementChild).toBe(next());
  });

  it('"Next" during the wait: the next one, with Undo in the strip, and Undo moves nothing', async () => {
    await open();
    await give();
    await advance(600);
    press(next());
    await advance(0);
    expect(at()).toBe('v2-tap2');
    expect(stripUndo()).toBeTruthy();
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([['v2-tap', 'undone']]);
    expect(at()).toBe('v2-tap2');
  });

  it('Undo in the line takes "Next" away', async () => {
    await open();
    await give();
    await advance(600);
    press(lineUndo());
    await advance(0);
    expect(states()).toEqual([['v2-tap', 'undone']]);
    expect(next()).toBeNull();
  });

  it('the state listing its own waiting answer brings no going on', async () => {
    await open();
    await give();
    await advance(600);
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    await advance(3_000);
    expect(at()).toBe('v2-tap');
    expect(lineUndo()).toBeTruthy();
  });

  it('one that waits again after it was sent has no "Next" and stays', async () => {
    await open();
    await give();
    await untilSent();
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    await refresh(again(onState()));
    expect(at()).toBe('v2-tap');
    expect(next()).toBeNull();
    await advance(3_000);
    expect(at()).toBe('v2-tap');
  });

  it('"Next" on one the site already holds: it is not taken again while it waits', async () => {
    await open(onState(), heldAtSite('v2-tap'));
    await advance(600);
    press(next());
    await advance(0);
    expect(at()).toBe('v2-tap2');
    await refresh(again(onState()));
    expect(at()).toBe('v2-tap2');
  });

  it('once it has left the waiting it may be taken again', async () => {
    await open(onState({ chat: true }), heldAtSite('v2-tap'));
    await advance(600);
    press(next());
    await advance(0);
    await refresh(onState({ chat: true, liveAnswers: live('v2-tap') }));
    await refresh(again(onState({ chat: true })));
    await refresh(onState({ chat: true, holds: ['v2-tap2'] }));
    expect(at()).toBe('v2-tap');
  });

  it('sent: it goes on after 1.5 seconds, and says the next question', async () => {
    await open();
    await give();
    await untilSent();
    expect(at()).toBe('v2-tap');
    expect(next()).not.toBeNull();
    await advance(1_300);
    expect(at()).toBe('v2-tap');
    expect(said).toEqual([]);
    await advance(200);
    expect(at()).toBe('v2-tap2');
    expect(said).toEqual([SECOND]);
    expect(answer()).not.toBeNull();
  });

  it('a refresh after it was sent does not start the 1.5 seconds again', async () => {
    await open();
    await give();
    await untilSent();
    await advance(1_000);
    await refresh(again(onState()));
    await advance(500);
    expect(at()).toBe('v2-tap2');
  });

  it('later while a finger is down on the panel: at once when it lifts, and the new one holds for 600 ms', async () => {
    await open();
    await give();
    await untilSent();
    point(card()!, 'pointerdown');
    await advance(5_000);
    expect(at()).toBe('v2-tap');
    point(document.body, 'pointerup');
    await advance(0);
    expect(at()).toBe('v2-tap2');
    await give();
    expect(signed()).toBe(1);
    await advance(600);
    await give();
    expect(signed()).toBe(2);
  });

  it('the timer moving under a finger that comes down with it: that tap counts for nothing', async () => {
    await open();
    await give();
    await untilSent();
    await advance(1_500);
    expect(at()).toBe('v2-tap2');
    point(answer()!, 'pointerdown');
    point(answer()!, 'pointerup');
    await give();
    expect(signed()).toBe(1);
  });

  it('a press that came down 100 ms after it went on and lifts at 650 sends nothing; the next tap sends once', async () => {
    await open();
    await give();
    await untilSent();
    await advance(1_500);
    expect(at()).toBe('v2-tap2');
    await advance(100);
    point(answer()!, 'pointerdown');
    await advance(550);
    point(answer()!, 'pointerup');
    await give();
    expect(signed()).toBe(1);
    expect(lineUndo()).toBeUndefined();
    point(answer()!, 'pointerdown');
    point(answer()!, 'pointerup');
    await give();
    expect(signed()).toBe(2);
    expect(heldEntriesForTests().map((e) => e.item)).toEqual(expect.arrayContaining(['v2-tap2']));
  });

  it('a finger whose lift never comes does not stop the going on for good: a new first finger clears it', async () => {
    await open();
    await give();
    await untilSent();
    finger(card()!, 'pointerdown', 1, true);
    finger(card()!, 'pointerdown', 2, true);
    await advance(5_000);
    expect(at()).toBe('v2-tap');
    finger(document.body, 'pointerup', 2, true);
    await advance(0);
    expect(at()).toBe('v2-tap2');
  });

  it('a second finger does not clear the first', async () => {
    await open();
    await give();
    await untilSent();
    finger(card()!, 'pointerdown', 1, true);
    finger(card()!, 'pointerdown', 2, false);
    finger(document.body, 'pointerup', 2, false);
    await advance(5_000);
    expect(at()).toBe('v2-tap');
    finger(document.body, 'pointerup', 1, true);
    await advance(0);
    expect(at()).toBe('v2-tap2');
  });

  it('a finger that was down when the page was hidden is forgotten', async () => {
    await open();
    await give();
    await untilSent();
    point(card()!, 'pointerdown');
    setVisibility('hidden');
    setVisibility('visible');
    await advance(1_500);
    expect(at()).toBe('v2-tap2');
  });

  it('another decision starts at its top, and one the person went to names itself by its question', async () => {
    await open();
    await give();
    await advance(600);
    panel.node.scrollTop = 40;
    next()!.focus();
    press(next());
    await advance(0);
    expect(panel.node.scrollTop).toBe(0);
    const heading = card()!.querySelector('h2.question')!;
    expect(document.activeElement).toBe(card());
    expect(card()!.getAttribute('tabindex')).toBe('-1');
    expect(heading.id).not.toBe('');
    expect(card()!.getAttribute('aria-labelledby')).toBe(heading.id);
  });

  it('a focus on Undo in the line stays through a refresh', async () => {
    await open();
    await give();
    await advance(600);
    lineUndo()!.focus();
    await refresh(again(stateNow));
    expect(document.activeElement).toBe(lineUndo());
  });

  it('nothing goes on while the page is hidden; it goes 1.5 seconds after it is shown', async () => {
    await open();
    await give();
    await untilSent();
    setVisibility('hidden');
    // A draw while hidden, as a change from another tab makes one.
    showNow(stateNow);
    await advance(10_000);
    expect(at()).toBe('v2-tap');
    setVisibility('visible');
    await advance(1_400);
    expect(at()).toBe('v2-tap');
    await advance(100);
    expect(at()).toBe('v2-tap2');
  });

  it('"Next" after it was sent goes at once, after the 600 ms, and nothing is said', async () => {
    await open();
    await give();
    await untilSent();
    await advance(600);
    press(next());
    await advance(0);
    expect(at()).toBe('v2-tap2');
    await advance(5_000);
    expect(at()).toBe('v2-tap2');
    expect(said).toEqual([]);
  });

  it('answered elsewhere, as by another tab: it stands with today\'s line, and "Next" takes the 600 ms', async () => {
    await open();
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    expect(at()).toBe('v2-tap');
    expect(card()!.querySelector('.live-line')!.textContent).toContain('This dashboard holds your answer to this item');
    expect(next()!.parentElement!.lastElementChild).toBe(next());
    expect(next()!.parentElement!.classList.contains('answer-bar')).toBe(true);
    expect(next()!.className).toBe('plain-next role-secondary');
    next()!.focus();
    await advance(599);
    press(next());
    await advance(5_000 - 599);
    expect(at()).toBe('v2-tap');
    await refresh(again(stateNow));
    expect(document.activeElement).toBe(next());
    press(next());
    await advance(0);
    expect(at()).toBe('v2-tap2');
    expect(document.activeElement).toBe(card());
    expect(said).toEqual([]);
  });

  it('one that nobody can answer here, answered elsewhere: "Next" goes after 600 ms', async () => {
    await open(onState({ display: displayOf([ITEMS[2], TAP]) , chat: true, holds: ['v2-tap'] }));
    expect(at()).toBe('v2-session');
    await refresh(onState({ display: displayOf([ITEMS[2], TAP]), liveAnswers: live('v2-session') }));
    await advance(600);
    press(next());
    await advance(0);
    expect(at()).not.toBe('v2-session');
  });

  it('no "Next" while a tap is in flight', async () => {
    await open();
    idb.stallNext();
    await give();
    expect(inFlightKey('v2-tap')).toBe('proposed');
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    expect(at()).toBe('v2-tap');
    expect(next()).toBeNull();
  });
});

describe('gone from the display', () => {
  it('with its wait running: it goes on at once, and the strip has Undo in the same draw', async () => {
    await open();
    await give();
    await advance(600);
    showNow(onState({ display: without('v2-tap') }));
    expect(at()).toBe('v2-tap2');
    expect(stripUndo()).toBeTruthy();
    expect(strips()[0]!.closest('.answer-bar')!.closest('article')).toBe(card());
    expect(said).toEqual([SECOND]);
  });

  it('with its wait running after the state had listed the answer: the same', async () => {
    await open();
    await give();
    await advance(600);
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    await refresh(onState({ display: without('v2-tap') }));
    expect(at()).toBe('v2-tap2');
    expect(stripUndo()).toBeTruthy();
  });

  const gone = () => {
    expect(card()).toBeNull();
    expect(answers()).toEqual([]);
    expect(panel.node.querySelector('button.option')).toBeNull();
    expect(panel.node.querySelector('p.screen-line').textContent).toBe(GONE);
    expect(seenButtons()).toEqual([next()]);
    expect(panel.at()).toBeNull();
  };

  it('unanswered: the line and "Next", and no other answers until "Next"', async () => {
    await open();
    await refresh(onState({ display: without('v2-tap') }));
    gone();
    await advance(5_000);
    await refresh(again(onState({ display: without('v2-tap') })));
    gone();
    expect(said).toEqual([]);
    press(next());
    await advance(0);
    expect(at()).toBe('v2-tap2');
    expect(app().querySelector('p.screen-line')).toBeNull();
  });

  it('its "Next" takes the 600 ms from when it came', async () => {
    await open();
    await refresh(onState({ display: without('v2-tap') }));
    await advance(599);
    press(next());
    await advance(0);
    gone();
    await advance(1);
    press(next());
    await advance(0);
    expect(at()).toBe('v2-tap2');
  });

  it('gone in the same state that switches answering off: "Next" still goes after 600 ms', async () => {
    await open();
    await refresh(onState({ answering: null, display: without('v2-tap') }));
    gone();
    await advance(600);
    press(next());
    await advance(0);
    expect(at()).toBe('v2-tap2');
  });

  it('answered elsewhere and then gone: it goes on', async () => {
    await open();
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    await refresh(onState({ display: without('v2-tap') }));
    expect(at()).toBe('v2-tap2');
  });

  it('sent once, waiting again and then gone: the line', async () => {
    await open();
    await give();
    await untilSent();
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    await refresh(again(onState()));
    await refresh(onState({ display: without('v2-tap') }));
    gone();
  });

  it('taken back by Undo and then gone: the line', async () => {
    await open();
    await give();
    await advance(600);
    press(lineUndo());
    await advance(0);
    showNow(onState({ display: without('v2-tap') }));
    gone();
  });

  it('taken back by Undo where only the card is drawn again, and then gone: the line', async () => {
    await open();
    await give();
    await advance(600);
    showNow(stateNow);
    setHomeRefresh(null);
    press(lineUndo());
    await advance(0);
    showNow(onState({ display: without('v2-tap') }));
    gone();
  });

  it('answered where only the card is drawn again, and then gone: it goes on', async () => {
    await open();
    setHomeRefresh(null);
    await give();
    showNow(onState({ display: without('v2-tap') }));
    expect(at()).toBe('v2-tap2');
  });

  it('taken back while the state still lists it: no "Next", and its leaving gives the line', async () => {
    await open();
    await give();
    await advance(600);
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    press(lineUndo());
    await advance(0);
    expect(states()).toEqual([['v2-tap', 'undone']]);
    expect(card()!.textContent).toContain(W13);
    expect(next()).toBeNull();
    await refresh(onState({ display: without('v2-tap') }));
    gone();
  });

  it('put off before, selected, standing and then gone: the line', async () => {
    await open(onState({ chat: true, holds: ['v2-tap2'] }));
    panel.select('v2-tap2');
    await advance(0);
    await refresh(onState({ chat: true, holds: ['v2-tap2'], display: without('v2-tap2') }));
    gone();
  });

  it('once answering is off the strip stays until the wait is over, and its end is said', async () => {
    await open();
    await give();
    await advance(600);
    await refresh(onState({ answering: null, display: without('v2-tap') }));
    expect(stripUndo()).toBeTruthy();
    await advance(59_000);
    expect(stripUndo()).toBeTruthy();
    await untilSent();
    expect(stripUndo()).toBeUndefined();
    await advance(STRIP_UNDONE_MS);
    expect(strips()).toEqual([]);
  });

  /** The tap's Face ID sheet stays up until the returned call. */
  const stallSign = () => {
    let sign!: () => void;
    fake.deps.visitKey.sign = () => new Promise<string>((resolve) => (sign = () => resolve(SIG)));
    return () => sign();
  };

  it('while its tap is not yet signed: the line', async () => {
    await open();
    stallSign();
    await give();
    await refresh(onState({ display: without('v2-tap') }));
    gone();
  });

  it('with its answer still being written: it goes on', async () => {
    await open();
    idb.stallNext();
    await give();
    await refresh(onState({ display: without('v2-tap') }));
    expect(at()).toBe('v2-tap2');
  });

  it('back as "only at the Mac" while its wait runs: the card has no line, so the strip has Undo', async () => {
    await open();
    const sign = stallSign();
    await give();
    await refresh(onState({ display: without('v2-tap') }));
    sign();
    await advance(0);
    expect(states()).toEqual([['v2-tap', 'atSite']]);
    await refresh(onState({ display: rewritten('v2-tap', 'by', 'session') }));
    expect(panel.node.querySelector('h2.question').textContent).toBe(ASKED);
    expect(answers()).toEqual([]);
    expect(stripUndo()).toBeTruthy();
    expect(next()).not.toBeNull();
  });

  it('a focus that was in the panel goes to the "Next" of the line', async () => {
    await open();
    answer()!.focus();
    await refresh(onState({ display: without('v2-tap') }));
    expect(document.activeElement).toBe(next());
  });

  it('when it comes back it stands there again', async () => {
    await open();
    await refresh(onState({ display: without('v2-tap') }));
    await refresh(again(onState()));
    expect(at()).toBe('v2-tap');
    expect(app().querySelector('p.screen-line')).toBeNull();
    await advance(600);
    await give();
    expect(states()).toEqual([['v2-tap', 'atSite']]);
  });

  it('moved to another area it is not gone', async () => {
    await open();
    await refresh(onState({ display: displayOf([{ ...TAP, group: 'gamma' }, ...ITEMS.slice(1)]) }));
    expect(at()).toBe('v2-tap');
    expect(app().querySelector('p.screen-line')).toBeNull();
  });

  it('put off and gone in one: it goes on', async () => {
    await open(onState({ chat: true }));
    await refresh(onState({ chat: true, holds: ['v2-tap'], display: without('v2-tap') }));
    expect(at()).toBe('v2-tap2');
  });

  it('with nothing else waiting "Next" leads to the plain words', async () => {
    await open(onState({ display: without('v2-tap2', 'v2-session') }));
    await refresh(onState({ display: without('v2-tap', 'v2-tap2', 'v2-session') }));
    gone();
    await advance(600);
    press(next());
    await advance(0);
    expect(panel.node.querySelector('.plain-clear').textContent).toBe('Nothing waiting');
  });
});

describe('put off and nothing waiting', () => {
  const putOff = async () => {
    press(app().querySelector('.menu-more'));
    await advance(600);
    press(document.querySelector('.later-hold'));
    await advance(0);
  };

  it('put off from the menu: the next one, which holds for 600 ms', async () => {
    await open(onState({ chat: true }));
    await putOff();
    expect(at()).toBe('v2-tap2');
    expect(said).toEqual([SECOND]);
    await give();
    expect(signed()).toBe(0);
  });

  it('one put off and brought back where the plain words stood: its answers hold for 600 ms', async () => {
    const one = without('v2-tap2', 'v2-session');
    await open(onState({ chat: true, display: one }));
    await refresh(onState({ chat: true, display: one, holds: ['v2-tap'] }));
    expect(card()).toBeNull();
    await advance(600);
    await refresh(again(onState({ chat: true, display: one })));
    expect(at()).toBe('v2-tap');
    await give();
    expect(signed()).toBe(0);
    await advance(600);
    await give();
    expect(signed()).toBe(1);
  });

  it("all put off: the plain home's words and its ways", async () => {
    await open(onState({ chat: true, display: without('v2-session') }));
    await putOff();
    await advance(600);
    await putOff();
    expect(card()).toBeNull();
    expect(panel.node.querySelector('.plain-number').textContent).toBe('0 decisions');
    expect(panel.node.querySelector('.plain-note').textContent).toBe('2 not now');
    expect(panel.node.querySelector('.plain-start')).not.toBeNull();
  });

  it('all answered: "sending" while on its way, and "Nothing waiting" after', async () => {
    await open(onState({ display: without('v2-tap2', 'v2-session') }));
    await give();
    await refresh(onState({ display: without('v2-tap', 'v2-tap2', 'v2-session') }));
    expect(card()).toBeNull();
    expect(panel.node.querySelector('.plain-note').textContent).toContain('sending');
    expect(stripUndo()).toBeTruthy();
    await refresh(onState({ display: without('v2-tap', 'v2-tap2', 'v2-session'), receivedAt: '2026-12-02T11:39:00Z' }));
    expect(stripUndo()).toBeTruthy();
  });

  it('with no decision the strip has one place, and with one there is no second', async () => {
    await open(onState({ display: displayOf([]) }));
    expect(card()).toBeNull();
    expect(panel.node.querySelector('.plain-clear').textContent).toBe('Nothing waiting');
    expect(bars()).toHaveLength(1);
    await refresh(onState());
    expect(bars()).toHaveLength(1);
    expect(bars()[0]!.closest('article')).toBe(card());
  });
});

describe('select', () => {
  const select = async (id: string) => {
    panel.select(id);
    await advance(0);
  };

  it('goes to a waiting decision and stays there; nothing is said', async () => {
    await open();
    await select('v2-tap2');
    expect(at()).toBe('v2-tap2');
    expect(panel.at()).toBe('v2-tap2');
    await refresh(again(onState()));
    expect(at()).toBe('v2-tap2');
    expect(said).toEqual([]);
  });

  it('an id that is not waiting changes nothing', async () => {
    await open(onState({ liveAnswers: live('v2-tap2') }));
    const before = card();
    await select('v2-tap2');
    await select('nothing-of-the-kind');
    expect(card()).toBe(before);
    expect(at()).toBe('v2-tap');
  });

  it('one that was put off stands, until it is put off again', async () => {
    await open(onState({ chat: true, holds: ['v2-tap2'] }));
    await select('v2-tap2');
    await refresh(again(stateNow));
    expect(at()).toBe('v2-tap2');
    await refresh(onState({ chat: true }));
    await refresh(onState({ chat: true, holds: ['v2-tap2'] }));
    expect(at()).toBe('v2-tap');
  });

  it('while a wait runs: it goes, the strip has Undo, and Undo moves nothing', async () => {
    await open();
    await give();
    await select('v2-tap2');
    expect(at()).toBe('v2-tap2');
    expect(stripUndo()).toBeTruthy();
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([['v2-tap', 'undone']]);
    expect(at()).toBe('v2-tap2');
    expect(location.hash).toBe('#/');
    expect(strips().map((s) => s.textContent)).toEqual([W13]);
    expect(app().querySelector('.plain-count')!.textContent).toBe('All 3 decisions');
    await advance(5_000);
    expect(at()).toBe('v2-tap2');
  });

  it('while a tap is in flight it waits until it has settled', async () => {
    await open();
    const release = idb.stallNext();
    await give();
    await select('v2-tap2');
    expect(at()).toBe('v2-tap');
    release();
    await advance(0);
    expect(at()).toBe('v2-tap2');
    expect(states()).toEqual([['v2-tap', 'atSite']]);
    expect(stripUndo()).toBeTruthy();
  });

  it('after a failed tap too', async () => {
    await open();
    let fail!: () => void;
    fake.deps.give = () => new Promise((resolve) => (fail = () => resolve({ error: 'later' })));
    await give();
    await select('v2-tap2');
    expect(at()).toBe('v2-tap');
    fail();
    await advance(0);
    expect(at()).toBe('v2-tap2');
  });

  it('selecting the standing one again drops the selection that was waiting', async () => {
    await open();
    const release = idb.stallNext();
    await give();
    await select('v2-tap2');
    await select('v2-tap');
    release();
    await advance(0);
    expect(at()).toBe('v2-tap');
  });

  it('a waiting selection is taken at once when the standing one leaves in the meantime', async () => {
    const three = displayOf([...ITEMS, { ...TAP2, id: 'v2-tap3' }]);
    await open(onState({ display: three }));
    idb.stallNext();
    await give();
    await select('v2-tap3');
    showNow(onState({ display: displayOf([...ITEMS.slice(1), { ...TAP2, id: 'v2-tap3' }]) }));
    expect(at()).toBe('v2-tap3');
    expect(said).toEqual([]);
  });

  it('goes back to one whose answer is on its way, with its line and Undo', async () => {
    await open();
    await give();
    await select('v2-tap2');
    await advance(600);
    await give();
    await select('v2-tap');
    expect(at()).toBe('v2-tap');
    expect(lineUndo()).toBeTruthy();
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    await select('v2-tap2');
    await select('v2-tap');
    expect(at()).toBe('v2-tap');
    await advance(600);
    press(lineUndo());
    await advance(0);
    expect(states()).toContainEqual(['v2-tap', 'undone']);
  });

  it('one on its way that the display no longer holds is not gone to', async () => {
    await open();
    await give();
    await select('v2-session');
    await refresh(onState({ display: without('v2-tap') }));
    await select('v2-tap');
    expect(at()).toBe('v2-session');
  });

  it('clears the going on', async () => {
    await open();
    await give();
    await untilSent();
    await select('v2-tap2');
    await advance(5_000);
    expect(at()).toBe('v2-tap2');
    expect(said).toEqual([]);
  });
});

describe('a changed question', () => {
  const NEW = 'Should the form ask for an email address?';
  const changed = () => onState({ display: rewritten('v2-tap', 'question', NEW) });
  const offered = () => onState({ display: rewritten('v2-tap', 'proposal', 'Email and nothing else.') });

  it('with nothing: the new text, which takes the 600 ms, and the text on the button is the one signed', async () => {
    await open();
    await refresh(offered());
    expect(answer()!.querySelector('.option-text')!.textContent).toBe('Email and nothing else.');
    await advance(300);
    await give();
    expect(signed()).toBe(0);
    await advance(300);
    await give();
    expect(net.calls.find((c) => c.url === '/api/answers')!.body.answer.text).toBe('Email and nothing else.');
  });

  it('the question alone takes the 600 ms too', async () => {
    await open();
    await refresh(changed());
    expect(question()).toBe(NEW);
    await advance(300);
    await give();
    expect(signed()).toBe(0);
  });

  it('with a mark: the old text stays', async () => {
    await open(onState({ answering: answersOf({ undoWait: 0 }) }));
    await give();
    expect(answer()!.classList.contains('plain-marked')).toBe(true);
    await refresh(onState({ answering: answersOf({ undoWait: 0 }), display: rewritten('v2-tap', 'question', NEW) }));
    expect(question()).toBe(ASKED);
    expect(answer()!.classList.contains('plain-marked')).toBe(true);
  });

  it('with a wait: the old text stays', async () => {
    await open();
    await give();
    await advance(600);
    await refresh(changed());
    expect(question()).toBe(ASKED);
    expect(lineUndo()).toBeTruthy();
  });

  it('with a tap in flight: the old text stays', async () => {
    await open();
    idb.stallNext();
    await give();
    await refresh(changed());
    expect(question()).toBe(ASKED);
  });

  const stays = async () => {
    await refresh(changed());
    expect(question()).toBe(ASKED);
  };

  it('with the signing sheet still up, before anything is on its way: the old text stays', async () => {
    await open();
    fake.deps.visitKey.sign = () => new Promise<string>(() => {});
    await give();
    await stays();
  });

  it('with a wait that has no line of its own on the card: the old text stays', async () => {
    await open();
    await give();
    await advance(600);
    fake.deps.lineFor = () => null;
    await stays();
  });

  it("with the line an Undo left: the old text stays", async () => {
    await open();
    await give();
    await advance(600);
    press(lineUndo());
    await advance(0);
    await stays();
  });

  it('with the line of a send that failed: the old text stays', async () => {
    await open();
    fake.deps.give = async () => ({ error: 'later' });
    await give();
    await stays();
  });

  it('with a refusal line: the old text stays', async () => {
    await open();
    fake.deps.give = async () => ({ error: 'later' });
    fake.deps.lineForRefusal = () => ({ line: h('p', null, 'Made-up: refused'), confirm: false });
    await give();
    expect(card()!.textContent).toContain('Made-up: refused');
    await stays();
  });

  it('with the site already holding an answer: the old text stays', async () => {
    await open(onState(), heldAtSite('v2-tap'));
    await stays();
  });
});

describe('the menu through a draw', () => {
  const menu = () => app().querySelector('.menu');
  /** The menu has closed, or "Not now" still works. */
  const notNow = async () => {
    const item = app().querySelector('.later-hold');
    if (item === null) {
      expect(menu()).toBeNull();
      expect(app().querySelector('.menu-more')!.getAttribute('aria-expanded')).toBe('false');
      await advance(600);
      press(app().querySelector('.menu-more'));
    }
    await advance(600);
    press(app().querySelector('.later-hold'));
    await advance(0);
    expect(stateNow.holds).toHaveLength(1);
  };

  it('a refresh of the state', async () => {
    await open(onState({ chat: true }));
    press(app().querySelector('.menu-more'));
    await refresh(again(onState({ chat: true })));
    await notNow();
  });

  it("the home's own refresh, as when another answer is sent", async () => {
    await open(onState({ chat: true }));
    await give();
    panel.select('v2-tap2');
    await advance(600);
    press(app().querySelector('.menu-more'));
    await untilSent();
    await notNow();
  });
});

describe('the kinds', () => {
  it('a confirming one: its answers lead to the confirm screen', async () => {
    await open(onState({ display: displayOf([base.find((i) => i.id === 'v2-confirm')!]) }));
    expect(confirmsSeen()).toEqual([]);
    await advance(600);
    const moved = hashChanged();
    press(answer());
    await moved;
    expect(location.hash).toBe('#/confirm/v2-confirm/proposed');
    expect(signed()).toBe(0);
  });

  it.each([
    ['only at the Mac', { display: without('v2-tap', 'v2-tap2') }, 'v2-session'],
    ['answering off', { answering: null }, 'v2-tap'],
    ['not this phone', { me: { label: 'Other', owner: false } }, 'v2-tap'],
  ])("%s: the options as text, where to answer, the way to its page, today's bar and no button", async (_name, over, id) => {
    await open(onState(over));
    const where = (renderConfirm(onState(), 'v2-session', 'proposed', {}) as HTMLElement).textContent;
    expect(where).toContain('Answer in ');
    expect(at()).toBe(id);
    expect(card()!.querySelector('h2.question')!.nextElementSibling!.textContent).toBe(where);
    const proposal = ITEMS.find((i) => i.id === id)!.fields.find((f) => f.name === 'proposal')!.text;
    const options = card()!.querySelector('.options')!;
    expect(options.closest('[hidden]')).toBeNull();
    expect(options.querySelector('.option-text')!.textContent).toBe(proposal);
    expect(card()!.querySelector('.answer-bar')).not.toBeNull();
    expect(panel.node.querySelector('.plain-answers, button.option, .confirm')).toBeNull();
    expect(seenButtons().filter((b) => !b.matches('.more-toggle'))).toEqual([]);
    const read = panel.node.querySelectorAll('.plain-read');
    expect([...read].map((a: any) => [a.tagName, a.textContent, a.getAttribute('href')])).toEqual([['A', 'Read more', `#/item/${id}`]]);
    // Where "Read and answer" stands: last in the card's text, above the bar.
    expect(card()!.querySelector('.decision-main')!.lastElementChild).toBe(read[0]);
  });

  it('the way to its page keeps the focus through a refresh', async () => {
    await open(onState({ answering: null }));
    panel.node.querySelector('.plain-read').focus();
    await refresh(again(onState({ answering: null })));
    expect(document.activeElement).toBe(panel.node.querySelector('.plain-read'));
    expect(document.activeElement!.textContent).toBe('Read more');
  });

  it('beside answers, and where the decision is gone, there is no such way', async () => {
    await open();
    expect(answers().length).toBeGreaterThan(0);
    expect(panel.node.querySelector('.plain-read')).toBeNull();
    await refresh(onState({ display: without('v2-tap') }));
    expect(panel.node.querySelector('p.screen-line').textContent).toBe(GONE);
    expect(panel.node.querySelector('.plain-read')).toBeNull();
    await refresh(again(onState({ answering: null, display: without('v2-tap') })));
    expect(panel.node.querySelector('p.screen-line').textContent).toBe(GONE);
    expect(panel.node.querySelector('.plain-read')).toBeNull();
  });
});

describe('short and long', () => {
  const long = (id: string) => {
    expect(at()).toBe(id);
    expect(answers()).toEqual([]);
    expect(confirmsSeen()).toEqual([]);
    const read = panel.node.querySelector('a.plain-read');
    expect([read.textContent, read.getAttribute('href')]).toEqual(['Read and answer', `#/run/${id}`]);
    expect(card()!.classList.contains('plain-long')).toBe(true);
  };
  const short = () => {
    expect(answers().length).toBeGreaterThan(0);
    expect(panel.node.querySelector('.plain-read')).toBeNull();
    expect(card()!.classList.contains('plain-long')).toBe(false);
  };

  it('at three fifths of the window it is short, one px more is long', async () => {
    tall = () => 480;
    await open();
    short();
    panel.leave();
    tall = () => 481;
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    await open();
    long('v2-tap');
  });

  it.each([
    ['a height of 0', 0],
    ['no measure', null],
  ])('%s counts as long', async (_name, value) => {
    tall = () => value;
    await open();
    long('v2-tap');
  });

  it('what is measured is the question and the answers, and no other', async () => {
    let seen = '';
    tall = (n) => ((seen = n.textContent!), 100);
    await open(onState({ display: rewritten('v2-tap', 'why', 'Fewer fields.') }));
    expect(seen).toContain(ASKED);
    expect(seen).toContain('Yes, optional');
    expect(seen).not.toContain('Fewer fields.');
  });

  it('an option of 4,000 characters is long', async () => {
    tall = (n) => (n.textContent!.length > 2000 ? 3000 : 100);
    await open(onState({ display: rewritten('v2-tap', 'option', 'word '.repeat(800)) }));
    long('v2-tap');
  });

  it("a long one keeps today's bar", async () => {
    tall = () => 900;
    await open();
    expect(card()!.querySelector('.answer-bar .answer-rows')).not.toBeNull();
    // The engine draws the rows again by itself, and today's Confirm with them.
    answeringChanged();
    expect(card()!.querySelector('button.confirm')).not.toBeNull();
    expect(confirmsSeen()).toEqual([]);
  });

  it('a long confirming one has "Read and answer" too', async () => {
    tall = () => 900;
    await open(onState({ display: displayOf([base.find((i) => i.id === 'v2-confirm')!]) }));
    long('v2-confirm');
  });

  it('a long one that is answered elsewhere has today\'s line in its bar, and "Next"', async () => {
    tall = () => 900;
    await open();
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    long('v2-tap');
    expect(card()!.querySelector('.answer-bar .live-line')).not.toBeNull();
    expect(next()).not.toBeNull();
  });

  it('first shown before the node is in the page: nothing is measured and no answer button until it is', async () => {
    tall = () => 100;
    stateNow = onState();
    await plug();
    const made = panelOf({ measure: () => (measured++, 100), redraw: () => {}, say: () => {} });
    made.show(stateNow, dayView(stateNow, new Date()), {});
    expect(measured).toBe(0);
    expect(made.node.querySelector('.plain-answers button')).toBeNull();
    app().append(made.node);
    await advance(0);
    expect(measured).toBe(1);
    expect(made.node.querySelector('.plain-answers button')).not.toBeNull();
    made.leave();
  });

  it('measured again for a new width, not for a new height alone', async () => {
    tall = () => 300;
    await open();
    short();
    tall = () => 900;
    const before = measured;
    height(740);
    await resize();
    await refresh(again(onState()));
    expect(measured).toBe(before);
    short();
    width(320);
    await resize();
    long('v2-tap');
  });

  it('measured again for a new text size', async () => {
    await open();
    tall = () => 900;
    document.documentElement.style.fontSize = '34px';
    await resize();
    long('v2-tap');
    document.documentElement.style.fontSize = '';
  });

  it('a change of form starts the 600 ms again', async () => {
    tall = () => 900;
    await open();
    tall = () => 100;
    width(800);
    await resize();
    await advance(300);
    await give();
    expect(signed()).toBe(0);
    await advance(300);
    await give();
    expect(signed()).toBe(1);
  });

  it('a height of 0 is not kept: it is measured again at the next draw', async () => {
    tall = () => 0;
    await open();
    long('v2-tap');
    tall = () => 100;
    await refresh(again(onState()));
    short();
  });

  it.each([
    ['width', () => width(320)],
    ['text size', () => (document.documentElement.style.fontSize = '34px')],
  ])('a new %s starts the 600 ms again, also when the form stays', async (_name, change) => {
    await open(onState({ answering: answersOf({ undoWait: 0 }) }));
    await give();
    await advance(600);
    change();
    await resize();
    await advance(300);
    await give();
    expect(signed()).toBe(0);
    await advance(300);
    await give();
    expect(signed()).toBe(1);
    document.documentElement.style.fontSize = '';
  });

  it('a new height alone does not', async () => {
    await open();
    height(740);
    await resize();
    await give();
    expect(signed()).toBe(1);
  });

  it('the form stays from the tap until the answer is settled', async () => {
    await open();
    await give();
    tall = () => 900;
    width(320);
    await resize();
    short();
    await untilSent();
    await refresh(again(onState()));
    long('v2-tap');
  });
});

describe('what stands above', () => {
  const line = () => h('div', { class: 'notice' }, h('p', null, 'Answering open until 23:30'));

  it("a line that comes before the home starts the 600 ms again", async () => {
    await open();
    app().prepend(line());
    await advance(300);
    await give();
    expect(signed()).toBe(0);
    await advance(300);
    await give();
    expect(signed()).toBe(1);
  });

  it('the same line put back does not', async () => {
    await open();
    const node = line();
    app().prepend(node);
    await advance(600);
    node.remove();
    app().prepend(node);
    await advance(0);
    await give();
    expect(signed()).toBe(1);
  });

  /** A tap 0 ms after `change`, with a line above for 600 ms before it. */
  const tapAfter = async (change: (above: Element) => void) => {
    await open();
    const node = line();
    app().prepend(node);
    await advance(600);
    change(node);
    await advance(0);
    await give();
    return signed();
  };

  it('the same line drawn anew does not', async () => {
    expect(await tapAfter((above) => above.replaceWith(line()))).toBe(1);
  });

  it('one that differs in an attribute alone does', async () => {
    const wide = line();
    wide.classList.add('wide');
    expect(await tapAfter((above) => above.replaceWith(wide))).toBe(0);
  });

  it('an attribute changed on the line itself is seen with the next change of the page', async () => {
    expect(await tapAfter((above) => {
      above.firstElementChild!.setAttribute('class', 'wide');
      app().append(line());
    })).toBe(0);
  });

  it('other words, another order, and a line that goes do', async () => {
    const [first, second] = [h('p', null, 'One'), h('p', null, 'Two')];
    expect(await tapAfter((above) => (above.querySelector('p')!.textContent = 'Closed', app().append(line())))).toBe(0);
    app().prepend(first, second);
    await advance(600);
    second.after(first);
    await advance(0);
    await give();
    expect(signed()).toBe(0);
    await advance(600);
    second.remove();
    await advance(0);
    await give();
    expect(signed()).toBe(0);
    await advance(600);
    await give();
    expect(signed()).toBe(1);
  });

  it('the last line above it going does', async () => {
    expect(await tapAfter((above) => above.remove())).toBe(0);
  });

  it('something after the home does not', async () => {
    await open();
    app().append(line());
    await advance(0);
    await give();
    expect(signed()).toBe(1);
  });

  it('after leave it is watched no more, and a late show does not begin again', async () => {
    const seen: any[] = [];
    let watched = 0;
    const Real = window.MutationObserver;
    vi.stubGlobal('MutationObserver', class extends Real {
      override observe(...args: Parameters<MutationObserver['observe']>) {
        watched++;
        super.observe(...args);
      }
      override disconnect() {
        seen.push(this);
        super.disconnect();
      }
    });
    await open();
    panel.leave();
    showNow(onState({ display: without('v2-tap') }));
    expect(seen).toHaveLength(1);
    expect(watched).toBe(1);
    expect(at()).toBe('v2-tap');
  });
});

describe('on its way', () => {
  const underway = () => panel.node.classList.contains('plain-underway');

  it('from the tap itself, with Undo in the line, and gone with "Undone"', async () => {
    await open();
    expect(underway()).toBe(false);
    press(answer());
    expect(inFlightKey('v2-tap')).toBe('proposed');
    expect(underway()).toBe(true);
    await advance(0);
    expect(lineUndo()).toBeTruthy();
    expect(underway()).toBe(true);
    await refresh(again(onState()));
    expect(underway()).toBe(true);
    await advance(600);
    press(lineUndo());
    await advance(0);
    expect(card()!.querySelector('.answer-bar')!.textContent).toContain(W13);
    expect(underway()).toBe(false);
  });

  it('through "Sent", also once the state lists it, until the panel goes on', async () => {
    await open();
    await give();
    await untilSent();
    expect(underway()).toBe(true);
    await advance(1_000);
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    expect(at()).toBe('v2-tap');
    expect(underway()).toBe(true);
    await advance(500);
    expect(at()).toBe('v2-tap2');
    expect(underway()).toBe(false);
  });

  it('not for the next one after "Next", and again for the one gone back to', async () => {
    await open();
    await give();
    await advance(600);
    press(next());
    await advance(0);
    expect(at()).toBe('v2-tap2');
    expect(underway()).toBe(false);
    panel.select('v2-tap');
    await advance(0);
    expect(lineUndo()).toBeTruthy();
    expect(underway()).toBe(true);
  });

  it('again from a second tap after Undo', async () => {
    await open();
    await give();
    await advance(600);
    press(lineUndo());
    await advance(600);
    idb.stallNext();
    press(answer());
    expect(inFlightKey('v2-tap')).toBe('proposed');
    expect(underway()).toBe(true);
  });

  it('with Undo off not by the first tap, and by the second', async () => {
    await open(onState({ answering: answersOf({ undoWait: 0 }) }));
    await give();
    expect(answer()!.classList.contains('plain-marked')).toBe(true);
    expect(underway()).toBe(false);
    await advance(600);
    press(answer());
    expect(underway()).toBe(true);
  });

  it('not after a tap that came to nothing, nor for one answered elsewhere or waiting again after it was sent', async () => {
    await open();
    const real = fake.deps.give;
    fake.deps.give = async () => ({ error: 'later' });
    await give();
    expect(states()).toEqual([]);
    expect(underway()).toBe(false);
    fake.deps.give = real;
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    expect(next()).not.toBeNull();
    expect(underway()).toBe(false);
    await refresh(again(onState()));
    await advance(600);
    await give();
    await untilSent();
    await refresh(onState({ liveAnswers: live('v2-tap') }));
    expect(underway()).toBe(true);
    await refresh(again(onState()));
    expect(at()).toBe('v2-tap');
    expect(underway()).toBe(false);
  });

  it('where only the card is drawn again it follows too', async () => {
    await open();
    setHomeRefresh(null);
    await give();
    expect(underway()).toBe(true);
    await advance(600);
    press(lineUndo());
    await advance(0);
    expect(states()).toEqual([['v2-tap', 'undone']]);
    expect(underway()).toBe(false);
  });
});

describe('Undo comes to the foot, perhaps under the finger, and takes 600 ms', () => {
  /** Undo does nothing until 600 ms after now. */
  const takes600 = async (undo: () => Element | undefined) => {
    for (const wait of [0, 599]) {
      await advance(wait);
      press(undo());
      await advance(0);
      expect(states()[0], `after ${wait} ms`).toEqual(['v2-tap', 'atSite']);
    }
    await advance(1);
    press(undo());
    await advance(0);
    expect(states()[0]).toEqual(['v2-tap', 'undone']);
  };

  it('in the line after the tap', async () => {
    await open();
    await give();
    await takes600(lineUndo);
  });

  it('in the strip after "Next"', async () => {
    await open();
    await give();
    await advance(600);
    press(next());
    await advance(0);
    await takes600(stripUndo);
  });

  it('in the line of one gone back to', async () => {
    await open();
    await give();
    await advance(600);
    press(next());
    await advance(5_000);
    panel.select('v2-tap');
    await advance(0);
    expect(at()).toBe('v2-tap');
    await takes600(lineUndo);
  });
});

describe('base.css for the panel', () => {
  const rules = rulesOf(readFileSync('site/public/app/look/base.css', 'utf8'));
  const has = (selector: string, prop: string, value: string) =>
    rules.some((r) => r.selectors.includes(selector) && r.decls.get(prop) === value);

  const bar = () => app().querySelector('.plain-panel .answer-bar')!;
  /** Where the bar stands at each size. */
  const stands = () => SIZES.map(([, size]) => valueOf(bar(), 'position', size, rules));
  const every = (value: string) => SIZES.map(() => value);

  it('the panel scrolls inside itself and lets the scroll go on to the page, and its bar stands in the flow while nothing of the decision is on its way', async () => {
    expect(has('.plain-panel', 'overflow-y', 'auto')).toBe(true);
    await open();
    // Kept inside, a finger that starts on a panel as high as the window would never reach what is under it.
    for (const prop of ['overscroll-behavior', 'overscroll-behavior-y', 'overscroll-behavior-block']) {
      expect(SIZES.map(([, size]) => valueOf(panel.node, prop, size, rules) ?? 'auto'), prop).toEqual(every('auto'));
    }
    expect(stands()).toEqual(every('static'));
    expect(SIZES.map(([, size]) => valueOf(app().querySelector('.plain-home')!, 'padding-bottom', size, rules))).toEqual(SIZES.map(() => null));
  });

  it.each(SIZES)('from the tap on the bar stands at the foot over all else, on a ground of its own, with room under the page: %s', async (_name, size) => {
    await open();
    await give();
    expect(lineUndo()!.closest('.answer-bar')).toBe(bar());
    const of = (prop: string) => valueOf(bar(), prop, size, rules);
    expect([of('position'), of('left'), of('right'), of('bottom')]).toEqual(['fixed', '0', '0', '0']);
    expect(Number(of('z-index'))).toBeGreaterThanOrEqual(11);
    expect(of('background')).toBe('var(--card)');
    expect(of('padding')).toContain('env(safe-area-inset-bottom)');
    expect(of('overflow-y')).toBe('auto');
    // The page can be scrolled on by as much as the bar can take.
    expect(of('max-height')).toMatch(/^calc\(/);
    expect(valueOf(app().querySelector('.plain-home')!, 'padding-bottom', size, rules)).toBe(of('max-height'));
  });

  it('it is as wide as the page\'s column in a wide window, and as the window in a narrow one', async () => {
    await open();
    await give();
    const widths = (el: Element) => [PHONE, WIDE, WIDEST].map((size) => valueOf(el, 'max-width', size, rules));
    const [, wide, widest] = widths(app()).map((w) => parseInt(w!, 10) - 2 * 16);
    expect(valueOf(app(), 'padding', WIDE, rules)).toBe('16px');
    expect(widths(bar())).toEqual([null, `${wide}px`, `${widest}px`]);
    expect([WIDE, WIDEST].map((size) => valueOf(bar(), 'margin-inline', size, rules))).toEqual(['auto', 'auto']);
  });

  it('the strip after "Next" stands at the foot in the bar, also where no decision is left', async () => {
    await open();
    await give();
    await advance(600);
    press(next());
    await advance(0);
    expect(panel.node.classList.contains('plain-underway')).toBe(false);
    expect(strips()[0]!.parentElement).toBe(bar());
    expect(stands()).toEqual(every('fixed'));
    expect(valueOf(app().querySelector('.plain-home')!, 'padding-bottom', PHONE, rules)).toBe(valueOf(bar(), 'max-height', PHONE, rules));
    await refresh(onState({ display: displayOf([]) }));
    expect(card()).toBeNull();
    expect(stripUndo()).toBeTruthy();
    expect(strips()[0]!.parentElement).toBe(bar());
    expect(stands()).toEqual(every('fixed'));
    for (const [name, size] of SIZES) expect(caughtBy(bar(), size, rules), name).toEqual([]);
  });

  it('with neither it stands in the flow again: after Undo, and with "Not delivered"', async () => {
    await open();
    await give();
    await advance(600);
    press(lineUndo());
    await advance(0);
    expect(bar().textContent).toContain(W13);
    expect(stands()).toEqual(every('static'));
    fake.deps.give = async () => ({ error: 'later' });
    fake.deps.lineForRefusal = () => ({ line: h('p', null, 'Made-up: refused'), confirm: true });
    await advance(600);
    await give();
    expect(bar().textContent).toContain('Made-up: refused');
    expect(stands()).toEqual(every('static'));
  });

  it.each(SIZES)('nothing round it catches it or shuts it in: %s', async (_name, size) => {
    await open();
    await give();
    expect(caughtBy(bar(), size, rules)).toEqual([]);
    // What the reader is for: the card as it stands on its own page would shut it in.
    const alone = h('div', { class: 'deck' }, h('article', { class: 'run-card' }, h('div', { class: 'answer-bar' })));
    expect(caughtBy(alone.querySelector('.answer-bar')!, size, rules)).toEqual(['article.run-card { z-index: 1 }']);
  });

  it('the reader of the sheet picks as a browser does', () => {
    const leaf = h('span', { class: 'leaf' });
    const top = h('div', { class: 'top' }, h('p', { class: 'mid' }, h('span', null, leaf)), h('p', { class: 'side' }));
    const yes = ['.top:has(.leaf)', '.top:has(.mid .leaf)', '.top:has(> .mid)', '.top:not(:has(.none))', '.top:has(.mid + .side)'];
    const no = ['.top:has(.none .leaf)', '.top:has(.top .leaf)', '.top:has(> .leaf)', '.top:not(:has(.leaf))', '.top:has(.side ~ .mid)'];
    expect(yes.filter((s) => !reaches(top, s))).toEqual([]);
    expect(no.filter((s) => reaches(top, s))).toEqual([]);
    expect([reaches(leaf, '.top > .mid .leaf'), reaches(leaf, '.top > .leaf'), reaches(top.firstElementChild!, '.mid:has(~ .side)')]).toEqual([true, false, true]);
    // Asked again after a change further down.
    leaf.className = 'none';
    expect([reaches(top, '.top:has(.leaf)'), reaches(top, '.top:has(.none)')]).toEqual([false, true]);
    expect(['.a.b', '#x', '.a:has(.b, #y)', '.a:not(.b) > .c', 'main .a::before', '.a:hover[data-b]'].map(weightOf)).toEqual([
      [0, 2, 0], [1, 0, 0], [1, 1, 0], [0, 3, 0], [0, 1, 2], [0, 3, 0],
    ]);
    const wins = (css: string, size = PHONE) => valueOf(top, 'color', size, rulesOf(css));
    expect(wins('.top { color: a } div { color: b }')).toBe('a');
    expect(wins('.top { color: a } .top { color: b }')).toBe('b');
    expect(wins('.top { color: a } @media (min-width: 1024px) { .top { color: b } }')).toBe('a');
    expect(wins('.top { color: a } @media (max-height: 500px), (min-width: 1024px) { .top { color: b } }', WIDE)).toBe('b');
    expect(wins('.top { color: a } @media (max-width: 1023px) and (max-height: 500px) { .top { color: b } }')).toBe('a');
  });

  it('two answers share a line only when both fit unbroken, and a long question is cut to its first lines', () => {
    expect(has('.plain-panel .plain-answers', 'flex-flow', 'row wrap')).toBe(true);
    expect(has('.plain-panel .plain-answers > button', 'width', 'max-content')).toBe(true);
    expect(has('.plain-long .question', '-webkit-line-clamp', '3')).toBe(true);
  });
});
