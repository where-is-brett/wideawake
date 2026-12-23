// @vitest-environment happy-dom
// The new look's card and sheet: today's screens with the answers dressed, through the real load and the screens that
// look/start.js gives it, on the real hold. Made-up values only.
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, rejects, setVisibility } from './fake-answering.ts';
import { LOW, PHONE, WIDE, WIDE_LOW, baseRules, valueOf, type Size } from './look-cascade.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { heldEntriesForTests, holdAnswer, lineFor, needsYou, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { W13 } from '../public/app/view-held.js';
import { staleEl } from '../public/app/view-status.js';
import { answeringChanged, inFlightKey, openRunItem, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { runOrder } from '../public/app/model.js';
import { useMotion } from '../public/app/motion.js';
import { resetPageMemory, renderItem } from '../public/app/view-item.js';
import { renderRun, useNeedsYou } from '../public/app/view-run.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';

const START_JS = '../public/app/look/start.js';
const M = MODES[0]!;
const T0 = new Date('2026-12-02T22:00:00Z');
const GONE = 'That one is no longer waiting.';
// alpha's order is v2-confirm, v2-tap; beta's v2-session, v2-check.
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';

// start.js is run once: its `load` is caught, so that each case gives its own page the screens start.js made.
const seen = vi.hoisted(() => ({ look: null as any, page: null as any }));
vi.mock('../public/app/router.js', async (original) => {
  const real = await original<any>();
  return {
    ...real,
    realLoad: real.load,
    load: async (_f: unknown, _r: unknown, _s: unknown, look: unknown) => {
      seen.look = look;
      return { redraw: () => seen.page?.redraw() };
    },
  };
});
vi.mock('../public/app/lock.js', async (original) => ({ ...(await original<object>()), openLock: async () => {} }));
vi.mock('../public/app/look/dress.js', () => ({
  dress: () => ({ theme: null, ready: Promise.resolve('plain') }),
  change: async () => false,
  worn: () => null,
}));

let realLoad: any;
let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let fake: Awaited<ReturnType<typeof fakeDeps>>;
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
const loader = async (url: string) => {
  const held = url.startsWith('/api/holds/');
  if (held) stateNow = { ...stateNow, holds: [...stateNow.holds, decodeURIComponent(url.slice('/api/holds/'.length))] };
  return { ok: true, status: held ? 201 : 200, json: async () => (url === '/api/state' ? stateNow : {}) };
};
const press = (b: Element | null | undefined) => {
  expect(b, 'the control').toBeTruthy();
  b!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
};
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};
/** A press that moves the principal: waits for the hashchange and its draw. */
const pressMoving = async (b: Element | null | undefined) => {
  const changed = hashChanged();
  press(b);
  await changed;
  await advance(0);
};
const card = () => app().querySelector<HTMLElement>('article.run-card');
const sheet = () => app().querySelector<HTMLElement>('article.sheet');
const drawnItem = () => (card() ?? sheet())?.getAttribute('data-item') ?? null;
const answers = () => [...app().querySelectorAll<HTMLButtonElement>('.plain-answers button')];
const answer = (key = 'proposed') => app().querySelector<HTMLButtonElement>(`.plain-answers button[data-key="${key}"]`);
const next = () => app().querySelector<HTMLButtonElement>('.plain-next');
const strips = () => [...app().querySelectorAll<HTMLElement>('.hold-strip')];
const buttonIn = (root: Element, label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label);
const stripUndo = () => (strips()[0] ? buttonIn(strips()[0]!, 'Undo') : undefined);
const lineUndo = () => buttonIn(app().querySelector('.answer-rows')!, 'Undo');
const states = () => heldEntriesForTests().map((e) => [e.item, e.state]);
const confirmsSeen = () => [...app().querySelectorAll('button.confirm, button.confirm-this')].filter((b) => b.closest('[hidden]') === null);
const answersOf = (over: Record<string, unknown> = {}) => ({ ...ANSWERING_ON, mode: M.mode, undoWait: 60, ...over });
const onState = (over: Record<string, unknown> = {}) => answeringState({ answering: answersOf(), ...over });
const without = (...ids: string[]) => ({ ...exampleDisplayV2, items: exampleDisplayV2.items.filter((i) => !ids.includes(i.id)) });

/** The hold with the test's fakes, and the card's plug giving through it. */
async function plug() {
  useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(M), answeringChanged: vi.fn(answeringChanged) });
  fake = await fakeDeps({ current: { session: ID(900), mode: M.mode, until: M.until }, signs: Array(20).fill(SIG) });
  let n = 0;
  fake.deps.prepareAnswer = async (id: string) => {
    fake.log.push('prepareAnswer');
    return fullPreparedFor(itemById(id), M, ++n);
  };
  fake.deps.give = holdAnswer;
  fake.deps.lineFor = lineFor;
  useAnswering(fake.deps);
}
/** The page on the hash, plugged, and its guard passed. */
async function open(hash: string, state: any = onState()) {
  stateNow = state;
  await go(hash);
  await plug();
  seen.page = await realLoad(loader, () => {}, [{}, cardSlot, {}, holdSlot, {}, {}], seen.look);
  await advance(600);
  return seen.page as { refresh: () => Promise<void> };
}
/** A newer state is read and drawn. */
const refresh = async (state: any) => {
  stateNow = state;
  await seen.page.refresh();
  await advance(0);
};
/** The light kind's one tap; the answer is held at the site for its wait. */
const give = async (key = 'proposed') => {
  press(answer(key));
  await advance(0);
};

beforeAll(async () => {
  const router: any = await import('../public/app/router.js');
  realLoad = router.realLoad;
  document.body.replaceChildren(h('main', null));
  await import(/* @vite-ignore */ START_JS);
  await vi.waitFor(() => expect(seen.look).not.toBeNull());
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
  // A move each way, so that nothing of the row before is still on its way when this one begins.
  await go('#/before');
  await go('#/');
});
afterEach(() => {
  seen.page = null;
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

describe('what is drawn', () => {
  it('the look has a run and an item screen', () => {
    expect([typeof seen.look.screens.run, typeof seen.look.screens.item]).toEqual(['function', 'function']);
  });

  it.each([
    ['the run card', '#/run/v2-tap'],
    ['the sheet', '#/item/v2-tap'],
  ])('%s of the light kind has the answers and no Confirm to be seen', async (_name, hash) => {
    await open(hash);
    expect(answers().map((b) => b.dataset.key)).toContain('proposed');
    expect(app().querySelector('.options')!.hasAttribute('hidden')).toBe(true);
    expect(app().querySelector('button.confirm')).not.toBeNull();
    expect(confirmsSeen()).toEqual([]);
    expect(next()).toBeNull();
  });

  it.each([
    ['the run card', '#/run/v2-confirm'],
    ['the sheet', '#/item/v2-confirm'],
  ])('%s of the confirming kind: a tap opens the confirm screen, with its one Confirm', async (_name, hash) => {
    await open(hash);
    expect(confirmsSeen()).toEqual([]);
    await pressMoving(answer());
    expect(location.hash).toBe('#/confirm/v2-confirm/proposed');
    expect(confirmsSeen()).toHaveLength(1);
  });

  it("the head, the chevrons, the tags, More's button and \"More about this\" are today's", async () => {
    const st = onState({ chat: true, holds: [ITEM] });
    await open('#/run/v2-tap', st);
    const head = app().querySelector('.run-head')!.outerHTML;
    const sheetHead = app().querySelector('.sheet-head')!.outerHTML;
    const question = app().querySelector('.decision h2')!.outerHTML;
    const more = app().querySelector('.more-toggle')!.outerHTML;
    const today = renderRun(st, ITEM, null, new Date()) as HTMLElement;
    expect(more).toBe(today.querySelector('.more-toggle')!.outerHTML);
    expect(head).toBe(today.querySelector('.run-head')!.outerHTML);
    expect(sheetHead).toBe(today.querySelector('.sheet-head')!.outerHTML);
    expect(question).toBe(today.querySelector('.decision h2')!.outerHTML);
  });

  it.each([
    ['only at the Mac', '#/run/v2-session', {}],
    ['answering off', '#/run/v2-tap', { answering: null }],
    ["not the owner's phone", '#/run/v2-tap', { me: { label: 'Other', owner: false } }],
  ])("%s: today's card stands untouched", async (_name, hash, over) => {
    const st = onState(over);
    await open(hash, st);
    expect(app().querySelector('.plain-answers, .plain-hidden, .plain-next, [data-plain-at]')).toBeNull();
    const id = hash.split('/').pop()!;
    expect(card()!.outerHTML).toBe((renderRun(st, id, null, new Date()) as HTMLElement).querySelector('article')!.outerHTML);
  });

  const all = exampleDisplayV2.items.map((i) => i.id);
  it.each([
    ['one needs him', {}, [{ item: ITEM, at: 1 }]],
    ['some are left', {}, []],
    ['some are put off', { chat: true, holds: all }, []],
    ['all is done', { liveAnswers: all.map((item) => ({ item, at: '2026-12-02T21:00:00Z' })) }, []],
  ])("the end screen is today's: %s", async (_name, over, needs) => {
    const st = onState(over);
    await open('#/run/%23end', st);
    useNeedsYou(() => needs);
    window.dispatchEvent(new Event('hashchange'));
    await advance(0);
    const today = renderRun(st, '#end', null, new Date()) as HTMLElement;
    expect(app().querySelector('.run-end')!.outerHTML).toBe(today.querySelector('.run-end')!.outerHTML);
    expect(next()).toBeNull();
    expect(app().querySelector('.plain-answers, [data-plain-gone]')).toBeNull();
  });
});

describe('after a given answer the card stays', () => {
  it('with its wait and Undo, and "Next" under the line, last in the bar', async () => {
    await open('#/run/v2-tap');
    await give();
    expect(location.hash).toBe('#/run/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    expect(states()).toEqual([[ITEM, 'atSite']]);
    expect(lineUndo()).toBeTruthy();
    const bar = app().querySelector('.answer-bar')!;
    expect(next()!.textContent).toBe('Next');
    expect(next()!.parentElement).toBe(bar);
    expect(bar.lastElementChild).toBe(next());
    expect(next()!.closest('.answer-rows')).toBeNull();
    expect(strips()).toEqual([]);
  });

  it('the echo of the answering tap does not move him: "Next" takes the 600 ms', async () => {
    await open('#/run/v2-tap');
    await give();
    press(next());
    await advance(599);
    press(next());
    await advance(0);
    expect(location.hash).toBe('#/run/v2-tap');
  });

  it("Next does today's move: the card leaves, then the hash, and the focus goes to the next question", async () => {
    await open('#/run/v2-tap');
    await give();
    await advance(600);
    const moves: unknown[] = [];
    useMotion({ move: (kind: string, node: Element) => void moves.push([kind, node.getAttribute('data-item'), location.hash]) } as never);
    await pressMoving(next());
    expect(moves[0]).toEqual(['forward', ITEM, '#/run/v2-tap']);
    expect(location.hash).toBe('#/run/v2-session');
    expect(drawnItem()).toBe('v2-session');
    expect(document.activeElement).toBe(card());
    expect(card()!.getAttribute('aria-labelledby')).toBe(card()!.querySelector('h2.question')!.id);
    // His answer's Undo is on the strip of the next card.
    expect(stripUndo()).toBeTruthy();
  });

  it("on a group's last card Next goes to the run's end", async () => {
    await open('#/run/alpha/v2-tap');
    await give();
    await advance(600);
    await pressMoving(next());
    expect(location.hash).toBe('#/run/alpha/%23end');
    expect(app().querySelector('.run-end')).not.toBeNull();
    expect(stripUndo()).toBeTruthy();
  });

  it('at an address without a decision too', async () => {
    await open('#/run', onState({ display: without(OTHER) }));
    await give();
    await advance(600);
    await pressMoving(next());
    expect(location.hash).toBe('#/run/v2-session');
  });

  it('a sheet has no "Next"', async () => {
    await open('#/item/v2-tap');
    await give();
    await advance(600);
    expect(states()).toEqual([[ITEM, 'atSite']]);
    expect(lineUndo()).toBeTruthy();
    expect(next()).toBeNull();
  });

  it('no "Next" while the tap is in flight, on this card or back on it', async () => {
    await open('#/run/v2-tap');
    const release = idb.stallNext();
    await give();
    expect(inFlightKey(ITEM)).toBe('proposed');
    expect(next()).toBeNull();
    await go('#/run/v2-session');
    await go('#/run/v2-tap');
    expect(next()).toBeNull();
    release();
    await advance(0);
    expect(next()).not.toBeNull();
  });

  it('after an Undo it is gone, and where it had the focus the first answer has it', async () => {
    await open('#/run/v2-tap');
    await give();
    await advance(600);
    next()!.focus();
    press(lineUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone']]);
    expect(next()).toBeNull();
    expect(document.activeElement).toBe(answers()[0]);
  });

  it('after an Undo it is gone, and a focus elsewhere stays', async () => {
    await open('#/run/v2-tap');
    await give();
    await advance(600);
    const home = app().querySelector<HTMLElement>('.run-home')!;
    home.focus();
    press(lineUndo());
    await advance(0);
    expect(next()).toBeNull();
    expect(document.activeElement).toBe(home);
  });

  it('after an answer that did not arrive there is none', async () => {
    await open('#/run/v2-tap');
    fake.deps.give = async () => ({ error: 'later' }) as never;
    await give();
    await advance(0);
    expect(answers().every((b) => !b.hasAttribute('aria-disabled'))).toBe(true);
    expect(next()).toBeNull();
  });

  const listed = () => onState({ liveAnswers: [{ item: ITEM, at: '2026-12-02T21:00:00Z' }] });

  it('a card the state lists as answered has it, and keeps its focus across a draw', async () => {
    await open('#/run/v2-tap', listed());
    next()!.focus();
    const before = next();
    await refresh({ ...listed(), receivedAt: '2026-12-02T11:31:00Z' });
    expect(next()).not.toBe(before);
    expect(document.activeElement).toBe(next());
  });

  it('a draw that takes it away while it has the focus gives the first answer the focus', async () => {
    await open('#/run/v2-tap', listed());
    next()!.focus();
    await refresh(onState());
    expect(next()).toBeNull();
    expect(document.activeElement).toBe(answers()[0]);
  });

  it('a refresh keeps the focus on an answer and "More about this" open', async () => {
    await open('#/run/v2-tap');
    press(app().querySelector('.more-toggle'));
    answer()!.focus();
    await refresh({ ...onState(), receivedAt: '2026-12-02T11:31:00Z' });
    expect(document.activeElement).toBe(answer());
    expect(card()!.classList.contains('expanded')).toBe(true);
    press(app().querySelector('.more-toggle'));
  });

  it('an ask that failed: a tap asks again and the card is drawn anew', async () => {
    useAnswering(null);
    stateNow = onState();
    await go('#/run/v2-tap');
    await plug();
    const ask = fake.deps.prepareAnswer;
    fake.deps.prepareAnswer = async () => {
      fake.deps.prepareAnswer = ask;
      throw rejects();
    };
    seen.page = await realLoad(loader, () => {}, [{}, cardSlot, {}, holdSlot, {}, {}], seen.look);
    await advance(600);
    const before = card();
    await give();
    expect(card()).not.toBe(before);
    expect(states()).toEqual([]);
    await advance(600);
    await give();
    expect(states()).toEqual([[ITEM, 'atSite']]);
  });
});

describe('Back, Next, Not now and a swipe during a wait', () => {
  /** The strip on another card, and on the answer's own card the line and no strip. */
  const away = (item: string) => {
    expect(drawnItem()).toBe(item);
    expect(stripUndo()).toBeTruthy();
  };
  const home = () => {
    expect(drawnItem()).toBe(ITEM);
    expect(strips()).toEqual([]);
    expect(lineUndo()).toBeTruthy();
    expect(next()).not.toBeNull();
  };

  it('the chevrons', async () => {
    await open('#/run/v2-tap');
    await give();
    await pressMoving(app().querySelector('a.run-next'));
    away('v2-session');
    await pressMoving(app().querySelector('a.run-back'));
    home();
    await pressMoving(app().querySelector('a.run-back'));
    away(OTHER);
    await pressMoving(app().querySelector('a.run-next'));
    home();
  });

  it('a swipe', async () => {
    await open('#/run/v2-tap');
    await give();
    const point = (type: string, x: number) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 300 });
      for (const [k, v] of [['pointerId', 1], ['pointerType', 'touch'], ['isPrimary', true]] as const) Object.defineProperty(e, k, { value: v });
      card()!.dispatchEvent(e);
    };
    const changed = hashChanged();
    point('pointerdown', 400);
    for (let x = 370; x >= 100; x -= 30) {
      await advance(20);
      point('pointermove', x);
    }
    point('pointerup', 100);
    await advance(600);
    await changed;
    await advance(0);
    away('v2-session');
  });

  it('Not now on another card: the card it moves to is dressed as it was left, and the wait stands', async () => {
    await open('#/run/v2-session', onState({ chat: true }));
    await go('#/run/v2-tap');
    await advance(600);
    await give();
    expect(states()).toEqual([[ITEM, 'atSite']]);
    await go('#/run/v2-confirm');
    await advance(600);
    press(app().querySelector('button.menu-more'));
    await advance(600);
    await pressMoving(document.querySelector('.later-hold'));
    home();
  });

  it("answering off: Not now's held line and its Undo are today's", async () => {
    const st = onState({ chat: true, answering: null });
    await open('#/run/v2-tap', st);
    press(app().querySelector('button.menu-more'));
    await advance(600);
    await pressMoving(document.querySelector('.later-hold'));
    expect(app().querySelector('.held-line .held-undo')).not.toBeNull();
    expect(app().querySelector('.plain-answers, .plain-next')).toBeNull();
  });
});

describe('a decision that is gone draws no answers', () => {
  const noAnswers = () => {
    expect(app().querySelector('.plain-answers, button.option, button.confirm')).toBeNull();
    expect(app().querySelector('article.run-card, [data-item]:not(.hold-strip *)')).toBeNull();
    const gone = app().querySelector('.run[data-screen="run"]')!;
    expect(gone.querySelector('p.screen-line')!.textContent).toBe(GONE);
    expect(next()!.textContent).toBe('Next');
    expect(gone.lastElementChild).toBe(next());
  };
  /** The answer given on the address, then the decision leaves the display. */
  const answeredAndGone = async (hash: string, out: string[] = []) => {
    await open(hash, onState({ display: without(...out) }));
    await give();
    await advance(600);
    await refresh(onState({ display: without(...out, ITEM) }));
  };
  /** The address, what is left out of the display from the start, and where "Next" leads. */
  const ADDRESSES: [string, string[], string][] = [
    ['#/run/v2-tap', [], '#/run/v2-confirm'],
    ['#/run/alpha/v2-tap', [], '#/run/alpha/v2-confirm'],
    ['#/run', [OTHER], '#/run/v2-session'],
    ['#/run/alpha', [OTHER], '#/run/alpha/%23end'],
  ];

  it.each(ADDRESSES)('at %s, with the wait running and after it; the strip has Undo', async (hash, out, to) => {
    await answeredAndGone(hash, out);
    expect(location.hash).toBe(hash);
    noAnswers();
    expect(stripUndo()).toBeTruthy();
    expect(openRunItem()).toBeNull();
    expect(states()).toEqual([[ITEM, 'atSite']]);
    await refresh(onState({ display: without(...out, ITEM), receivedAt: '2026-12-02T11:32:00Z' }));
    noAnswers();
    await advance(61_000);
    expect(states()).toEqual([[ITEM, 'sent']]);
    await refresh(onState({ display: without(...out, ITEM), receivedAt: '2026-12-02T11:33:00Z' }));
    noAnswers();
    await advance(600);
    await pressMoving(next());
    expect(location.hash).toBe(to);
  });

  it('the Home link and the line are today\'s', async () => {
    await answeredAndGone('#/run/v2-tap');
    const st = onState({ display: without(ITEM) });
    const today = renderRun(st, '#end', null, new Date()) as HTMLElement;
    expect(app().querySelector('.run-head')!.innerHTML).toBe(today.querySelector('.run-home')!.outerHTML);
    const gone = app().querySelector('p.screen-line')!.textContent;
    expect((renderItem(st, ITEM, new Date()) as HTMLElement).querySelector('p')!.textContent).toBe(gone);
  });

  it('the strip\'s Undo there takes the answer back and says so, and nothing moves', async () => {
    await answeredAndGone('#/run/v2-tap');
    await pressAndStay(stripUndo());
    expect(states()).toEqual([[ITEM, 'undone']]);
    expect(location.hash).toBe('#/run/v2-tap');
    expect(strips().map((s) => s.textContent)).toEqual([W13]);
    noAnswers();
  });
  async function pressAndStay(b: Element | undefined) {
    await advance(600);
    press(b);
    await advance(0);
  }

  it('while the tap is still in flight, at an address without it', async () => {
    await open('#/run', onState({ display: without(OTHER) }));
    idb.stallNext();
    await give();
    expect(inFlightKey(ITEM)).toBe('proposed');
    await refresh(onState({ display: without(OTHER, ITEM) }));
    noAnswers();
  });

  it('after the state had listed the answer, at an address without it', async () => {
    await open('#/run', onState({ display: without(OTHER) }));
    await give();
    await advance(61_000);
    await refresh(onState({ display: without(OTHER), liveAnswers: [{ item: ITEM, at: '2026-12-02T22:01:00Z' }] }));
    expect(drawnItem()).toBe(ITEM);
    await refresh(onState({ display: without(OTHER, ITEM) }));
    noAnswers();
  });

  it.each([
    ['#/run', [OTHER], {}, ITEM],
    ['#/run/alpha', [OTHER], {}, ITEM],
    ['#/run', [], { answering: null }, OTHER],
    ['#/run/beta', [], {}, 'v2-session'],
  ])('a decision that leaves unanswered at %s (without %j, %j): no other comes up', async (hash, out, over, left) => {
    await open(hash, onState({ display: without(...out), ...over }));
    expect(drawnItem()).toBe(left);
    await refresh(onState({ display: without(...out, left), ...over }));
    noAnswers();
    await refresh(onState({ display: without(...out, left), ...over, receivedAt: '2026-12-02T11:32:00Z' }));
    noAnswers();
  });

  it("an address come to from elsewhere draws the first card, as a first opening does", async () => {
    await open('#/run', onState({ display: without(OTHER) }));
    expect(drawnItem()).toBe(ITEM);
    await give();
    await go('#/list');
    await refresh(onState({ display: without(OTHER, ITEM) }));
    await go('#/run');
    expect(drawnItem()).toBe('v2-session');
    expect(app().querySelector('[data-plain-gone]')).toBeNull();
  });

  it.each([
    ['#/run/beta', {}, 'v2-session'],
    ['#/run', { answering: null }, OTHER],
  ])('the card that stands at %s stays when others come ahead of it (%j)', async (hash, over, was) => {
    await open(hash, onState({ ...over, chat: true }));
    expect(drawnItem()).toBe(was);
    // Put off elsewhere, it goes to the end of the order.
    await refresh(onState({ ...over, chat: true, holds: [was] }));
    expect(runOrder(exampleDisplayV2 as never, hash === '#/run' ? null : 'beta', new Set([was]))[0]).not.toBe(was);
    expect(drawnItem()).toBe(was);
  });

  it.each(['#/run', '#/run/alpha'])("at %s one that comes back is the one drawn, though another is first; a tap sends its answer", async (hash) => {
    await open(hash, onState({ display: without(OTHER) }));
    await refresh(onState({ display: without(OTHER, ITEM) }));
    noAnswers();
    await refresh(onState({ receivedAt: '2026-12-02T11:32:00Z' }));
    expect(location.hash).toBe(hash);
    expect(drawnItem()).toBe(ITEM);
    expect(app().querySelector('[data-plain-gone]')).toBeNull();
    await advance(600);
    await give();
    expect(states()).toEqual([[ITEM, 'atSite']]);
  });

  it('the same after an Undo in the strip on the gone screen', async () => {
    await answeredAndGone('#/run', [OTHER]);
    await pressAndStay(stripUndo());
    expect(states()).toEqual([[ITEM, 'undone']]);
    await refresh(onState({ receivedAt: '2026-12-02T11:32:00Z' }));
    expect(drawnItem()).toBe(ITEM);
    await advance(600);
    await give();
    expect(states().at(-1)).toEqual([ITEM, 'atSite']);
  });

  /** The display without alpha, and without the decisions named. */
  const noAlpha = (...ids: string[]) => ({ ...without(...ids), groups: exampleDisplayV2.groups.filter((g) => g.id !== 'alpha') });
  const alphaLeaves = async () => {
    await open('#/run/alpha', onState({ display: without(OTHER) }));
    await refresh(onState({ display: noAlpha(OTHER, ITEM) }));
  };

  it('a group that leaves with its last decision: the gone screen stays, and "Next" leads to that group\'s end', async () => {
    await alphaLeaves();
    noAnswers();
    await refresh(onState({ display: noAlpha(OTHER, ITEM), receivedAt: '2026-12-02T11:32:00Z' }));
    noAnswers();
    await advance(600);
    await pressMoving(next());
    expect(location.hash).toBe('#/run/alpha/%23end');
    expect(app().querySelector('.run-end')).not.toBeNull();
  });

  it('the group back with the one that stood there: that one is drawn', async () => {
    await alphaLeaves();
    await refresh(onState({ receivedAt: '2026-12-02T11:32:00Z' }));
    expect(drawnItem()).toBe(ITEM);
  });

  it('the group back without it: the gone screen stays, and "Next" leads to the group\'s first waiting', async () => {
    await alphaLeaves();
    await refresh(onState({ display: without(ITEM) }));
    noAnswers();
    await advance(600);
    await pressMoving(next());
    expect(location.hash).toBe('#/run/alpha/v2-confirm');
  });

  /** The display with the item in beta; with `gone`, alpha has left too. */
  const moved = (gone = false, ...out: string[]) => {
    const d = gone ? noAlpha(...out) : without(...out);
    return { ...d, items: d.items.map((i) => (i.id === ITEM ? { ...i, group: 'beta' } : i)) };
  };
  it.each([
    ['#/run/alpha/v2-tap', [], false],
    ['#/run/alpha/v2-tap', [OTHER], true],
    ['#/run/alpha', [OTHER], false],
    ['#/run/alpha', [OTHER], true],
  ])('at %s a decision moved to another group still waits (without %j, alpha gone: %j)', async (hash, out, gone) => {
    await open(hash, onState({ display: without(...out) }));
    expect(drawnItem()).toBe(ITEM);
    await refresh(onState({ display: moved(gone, ...out) }));
    expect(location.hash).toBe(hash);
    expect(drawnItem()).toBe(ITEM);
    expect(app().querySelector('[data-plain-gone]')).toBeNull();
    await refresh(onState({ display: moved(gone, ...out), receivedAt: '2026-12-02T11:32:00Z' }));
    expect(drawnItem()).toBe(ITEM);
    await advance(600);
    await give();
    expect(states()).toEqual([[ITEM, 'atSite']]);
  });

  const GROUP = 'g #1';
  const FIRST = 'a #1';
  const SECOND = 'b %2';
  const oddly = (...ids: string[]) => ({
    ...exampleDisplayV2,
    groups: [{ ...exampleDisplayV2.groups[0]!, id: GROUP }],
    items: ids.map((id) => ({ ...itemById(ITEM), id, group: GROUP })),
  });
  it.each([
    ['the whole run', '#/run/a%20%231', '#/run/b%20%252'],
    ["a group's run", '#/run/g%20%231/a%20%231', '#/run/g%20%231/b%20%252'],
  ])('"Next" keeps %s and encodes what it names', async (_name, hash, to) => {
    await open(hash, onState({ display: oddly(FIRST, SECOND) }));
    await refresh(onState({ display: oddly(SECOND) }));
    await advance(600);
    await pressMoving(next());
    expect(location.hash).toBe(to);
    expect(drawnItem()).toBe(SECOND);
  });

  it("the line that says how old the figures are is today's, and its coming starts the 600 ms again", async () => {
    const at = T0.toISOString();
    const young = onState({ receivedAt: at, display: { ...exampleDisplayV2, built: { ...exampleDisplayV2.built, at } } });
    await open('#/run/gone-one', young);
    expect(app().querySelector('p.status.stale')).toBeNull();
    const old = onState();
    await refresh(old);
    expect(app().querySelector('p.status.stale')!.outerHTML).toBe(staleEl(old, new Date())!.outerHTML);
    press(next());
    await advance(0);
    expect(location.hash).toBe('#/run/gone-one');
    await advance(600);
    await pressMoving(next());
    expect(location.hash).toBe('#/run/v2-confirm');
  });

  it('a move to another run from the answered card is no leaving', async () => {
    await open('#/run/alpha/v2-tap');
    await give();
    await go('#/run/beta');
    expect(drawnItem()).toBe('v2-session');
    expect(app().querySelector('[data-plain-gone]')).toBeNull();
  });

  it('it starts the 600 ms again, and "Next" then goes to the first that waits', async () => {
    await answeredAndGone('#/run', [OTHER]);
    press(next());
    await advance(599);
    press(next());
    await advance(0);
    expect(location.hash).toBe('#/run');
    await advance(1);
    await pressMoving(next());
    expect(location.hash).toBe('#/run/v2-session');
    expect(document.activeElement).toBe(card());
  });

  it('"Next" passes over what is put off and what is answered, and goes to the end when nothing waits', async () => {
    const out = [ITEM];
    const rest = runOrder(without(...out) as never, null);
    const [first, ...others] = rest;
    await open('#/run/v2-tap', onState({ display: without(...out), chat: true, holds: [first], liveAnswers: [{ item: others[0], at: '2026-12-02T21:00:00Z' }] }));
    await pressMoving(next());
    expect(location.hash).toBe('#/run/' + others[1]);
    await go('#/');
    await refresh(onState({ display: without(...out), liveAnswers: rest.map((item) => ({ item, at: '2026-12-02T21:00:00Z' })) }));
    await go('#/run/v2-tap');
    await advance(600);
    await pressMoving(next());
    expect(location.hash).toBe('#/run/%23end');
    expect(document.activeElement).toBe(app().querySelector('.run-end-title'));
  });

  it('an address opened on a gone decision: "Next" answers after 600 ms', async () => {
    await open('#/run/gone-one');
    noAnswers();
    await pressMoving(next());
    expect(location.hash).toBe('#/run/v2-confirm');
  });

  it('come to from another screen: its "Next" waits 600 ms of its own coming', async () => {
    await open('#/run/v2-tap');
    await go('#/run/gone-one');
    press(next());
    await advance(0);
    expect(location.hash).toBe('#/run/gone-one');
    await advance(600);
    await go('#/list');
    await go('#/run/gone-one');
    press(next());
    await advance(0);
    expect(location.hash).toBe('#/run/gone-one');
  });

  it('a draw of the same screen does not start the 600 ms again', async () => {
    await open('#/run/gone-one');
    await refresh(onState({ receivedAt: '2026-12-02T11:31:00Z' }));
    await pressMoving(next());
    expect(location.hash).toBe('#/run/v2-confirm');
  });

  it('a focus that was in the screen goes to "Next", and a draw keeps it where it is', async () => {
    await open('#/run/v2-tap');
    await give();
    answer()!.focus();
    await refresh(onState({ display: without(ITEM) }));
    expect(document.activeElement).toBe(next());
    app().querySelector<HTMLElement>('.run-home')!.focus();
    await refresh(onState({ display: without(ITEM), receivedAt: '2026-12-02T11:32:00Z' }));
    expect(document.activeElement).toBe(app().querySelector('.run-home'));
    next()!.focus();
    await refresh(onState({ display: without(ITEM), receivedAt: '2026-12-02T11:33:00Z' }));
    expect(document.activeElement).toBe(next());
  });

  it('a focus that was nowhere stays nowhere', async () => {
    await open('#/run/v2-tap');
    await refresh(onState({ display: without(ITEM) }));
    expect(document.activeElement).toBe(document.body);
  });

  it("on the sheet: today's words and way back, and the strip has Undo", async () => {
    await open('#/item/v2-tap');
    await give();
    await advance(600);
    const st = onState({ display: without(ITEM) });
    await refresh(st);
    const today = renderItem(st, ITEM, new Date()) as HTMLElement;
    expect(app().querySelector('[data-screen="item"]')!.outerHTML).toBe(today.outerHTML);
    expect(stripUndo()).toBeTruthy();
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(strips().map((s) => s.textContent)).toEqual([W13]);
  });
});

describe('base.css', () => {
  it('keeps "Next" under whatever the bar takes in later', () => {
    expect(readFileSync('site/public/app/look/base.css', 'utf8')).toContain('.plain-next { order: 1; }');
  });

  const rules = baseRules();
  const bar = () => app().querySelector('.answer-bar')!;
  const at = (size: Size) => valueOf(bar(), 'position', size, rules);
  /** What round the bar scrolls or cuts at the size, the nearest first. */
  const cuts = (size: Size) => {
    const out: string[] = [];
    for (let up = bar().parentElement; up !== null; up = up.parentElement) {
      const values = ['overflow', 'overflow-x', 'overflow-y'].map((p) => valueOf(up!, p, size, rules)).filter((v) => v !== null && v !== 'visible');
      if (values.length > 0) out.push(up.className);
    }
    return out;
  };
  const SMALL: [string, Size][] = [['a phone on its side', LOW], ['a wide window', WIDE], ['a wide and low window', WIDE_LOW]];

  describe.each([
    ['the run card', '#/run/v2-tap', 'static', 'sticky'],
    ['the sheet', '#/item/v2-tap', 'relative', 'relative'],
  ])('the bar of %s', (_name, hash, low, tall) => {
    it.each(SMALL)('stays in sight while it holds an Undo, and only then: %s', async (_size, size) => {
      await open(hash);
      const flow = size === LOW ? low : 'static';
      expect(at(size)).toBe(flow);
      await give();
      expect(bar().contains(lineUndo()!)).toBe(true);
      expect([at(size), valueOf(bar(), 'bottom', size, rules), valueOf(bar(), 'background', size, rules)]).toEqual(['sticky', '0', 'var(--card)']);
      await advance(600);
      press(lineUndo());
      await advance(0);
      expect(bar().textContent).toContain(W13);
      expect(at(size)).toBe(flow);
    });

    it.each(SMALL)('and nothing between it and what scrolls cuts it off: %s', async (_size, size) => {
      await open(hash);
      await give();
      // The sheet scrolls as a whole on a phone on its side, and the bar stands right in it.
      expect(cuts(size)).toEqual(hash.startsWith('#/item') && size === LOW ? [bar().parentElement!.className] : []);
    });

    /** The Undo pressed, once its guard is past. */
    const undo = async () => {
      await give();
      await advance(600);
      press(lineUndo());
      await advance(0);
    };
    /** The minute passes, and nothing sent has had a reply that counts. */
    const noReply = async (reply: 'reject' | typeof HOLD) => {
      net.answers.push(...Array(20).fill(reply));
      await give();
      await advance(61_000);
    };
    const cancelIt = () => buttonIn(bar(), 'Cancel');
    const STILL: [string, string, string, () => Promise<void>][] = [
      ['an Undo that did not reach the site', 'cancelling', 'Undo has not reached the site yet. Try again', async () => {
        net.withdraw.push('reject');
        await undo();
      }],
      ['an Undo being sent', 'cancelling', 'Undoing…', async () => {
        net.withdraw.push(HOLD);
        await undo();
      }],
      ['waiting to be sent, after the minute', 'waiting', 'Waiting to send', async () => {
        await noReply('reject');
        expect(cancelIt()).toBeTruthy();
      }],
      ['being sent, after the minute', 'sending', 'Waiting to send', async () => {
        await noReply(HOLD);
        for (let i = 0; i < 90 && cancelIt(); i++) await advance(1000);
        expect(cancelIt()).toBeUndefined();
      }],
      ['a Cancel being sent', 'cancelling', 'Cancelling…', async () => {
        net.withdraw.push(HOLD);
        await noReply('reject');
        await advance(600);
        press(cancelIt());
        await advance(0);
      }],
    ];
    it.each(STILL.flatMap(([name, ...rest]) => SMALL.map(([where, size]) => [`${name}, ${where}`, size, ...rest] as const)))(
      'stays in sight while the answer can still go out: %s',
      async (_case, size, state, words, bring) => {
        await open(hash);
        await bring();
        expect(states()).toEqual([[ITEM, state]]);
        expect(bar().textContent).toContain(words);
        expect(lineUndo()).toBeUndefined();
        expect([at(size), valueOf(bar(), 'bottom', size, rules), valueOf(bar(), 'background', size, rules)]).toEqual(['sticky', '0', 'var(--card)']);
      },
    );

    it.each(SMALL)('and goes with the page again once "Try again" has reached the site: %s', async (_size, size) => {
      await open(hash);
      net.withdraw.push('reject');
      await undo();
      await advance(600);
      press(buttonIn(bar(), 'Try again'));
      await advance(0);
      expect(bar().textContent).toContain(W13);
      expect(at(size)).toBe(size === LOW ? low : 'static');
    });

    it('is as it was on a phone', async () => {
      await open(hash);
      expect(at(PHONE)).toBe(tall);
      await give();
      expect(at(PHONE)).toBe(tall);
      net.withdraw.push('reject');
      await advance(600);
      press(lineUndo());
      await advance(0);
      expect(buttonIn(bar(), 'Try again')).toBeTruthy();
      expect(at(PHONE)).toBe(tall);
    });
  });

  it("in a wide window the page scrolls, and the sheet's bar sticks at its foot with an Undo in it", async () => {
    await open('#/item/v2-tap');
    await give();
    expect(bar().contains(lineUndo()!)).toBe(true);
    expect(at(WIDE)).toBe('sticky');
    // The sheet stands in the page as tall as what it holds, with the bar last: there is all of it to stick in.
    expect(sheet()!.lastElementChild).toBe(bar());
    expect(['position', 'display', 'height', 'max-height'].map((p) => valueOf(sheet()!, p, WIDE, rules))).toEqual(['static', 'block', null, null]);
    expect(cuts(WIDE)).toEqual([]);
  });

  it.each(SMALL)("stays in sight with the strip's Undo of the card before in it: %s", async (_size, size) => {
    await open('#/run/v2-tap');
    await give();
    await advance(600);
    await pressMoving(next());
    await pressMoving(app().querySelector('.run-back'));
    await go('#/run/v2-confirm');
    expect(bar().contains(stripUndo()!)).toBe(true);
    expect(at(size)).toBe('sticky');
  });

  it.each([
    ['a card', '#/run/v2-session'],
    ['a sheet', '#/item/v2-session'],
  ].flatMap(([name, hash]) => SMALL.map(([where, size]) => [`${name}, ${where}`, hash!, size] as const)))(
    "stays in sight with another's Undo in it where nobody can answer: %s",
    async (_case, hash, size) => {
      await open('#/run/v2-tap');
      await give();
      await advance(600);
      await go(hash);
      expect([drawnItem(), answers().length]).toEqual(['v2-session', 0]);
      expect(bar().contains(stripUndo()!)).toBe(true);
      expect(at(size)).toBe('sticky');
    },
  );

  it.each([
    ['a card', '#/run/v2-confirm', 'static'],
    ['a sheet', '#/item/v2-confirm', 'relative'],
    ['a sheet where nobody can answer', '#/item/v2-session', 'relative'],
  ].flatMap(([name, hash, low]) => SMALL.map(([where, size]) => [`${name}, ${where}`, hash!, size, size === LOW ? low : 'static'] as const)))(
    'stays in sight with the line of the others in it, and no Undo: %s',
    async (_case, hash, size, flow) => {
      await open(hash);
      expect(at(size)).toBe(flow);
      // The newest is sent after 10 s, and the strip says so while the older one can still be undone.
      expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', M, 71))).toEqual({ ok: true });
      net.answers.push({ status: 201, body: { id: ID(71) } }, { status: 201, body: { id: ID(72), wait: 10 } });
      expect(await holdAnswer(signedFor(itemById('v2-check'), 'proposed', M, 72), 10_000)).toEqual({ ok: true });
      await advance(10_000);
      expect(states()).toEqual([[ITEM, 'atSite'], ['v2-check', 'sent']]);
      expect(bar().querySelector('.hold-strip > .hold-more')!.textContent).toBe('1 more can still be undone');
      expect(bar().querySelector('.held-undo')).toBeNull();
      expect([at(size), valueOf(bar(), 'bottom', size, rules), valueOf(bar(), 'background', size, rules)]).toEqual(['sticky', '0', 'var(--card)']);
    },
  );
});

describe('start.js, a draw wanted before load has answered', () => {
  it('is carried out right after it, once', async () => {
    vi.resetModules();
    const redraw = vi.fn();
    let answered!: () => void;
    let look: any = null;
    vi.doMock('../public/app/router.js', async (original) => ({
      ...(await original<object>()),
      load: (_f: unknown, _r: unknown, _s: unknown, l: unknown) => {
        look = l;
        return new Promise((resolve) => (answered = () => resolve({ redraw })));
      },
    }));
    await import(/* @vite-ignore */ START_JS);
    await vi.waitFor(() => expect(look).not.toBeNull());
    const confirm: any = await import('../public/app/view-confirm.js');
    const answering: any = await import('./fake-answering.ts');
    const f = await answering.fakeDeps({ current: { session: ID(900), mode: M.mode, until: M.until }, prepareAnswers: [rejects()] });
    confirm.useAnswering(f.deps);
    const st = onState();
    location.hash = '#/item/v2-tap';
    await advance(10);
    confirm.beginDraw(st);
    app().replaceChildren(look.screens.item(st, { arg: ITEM, item: null, now: new Date(), act: undefined }));
    await advance(600);
    press(answer());
    await advance(0);
    expect(redraw).not.toHaveBeenCalled();
    answered();
    await advance(0);
    expect(redraw).toHaveBeenCalledTimes(1);
    confirm.resetCardState();
    vi.doUnmock('../public/app/router.js');
    vi.resetModules();
  });
});
