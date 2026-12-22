// @vitest-environment happy-dom
// Card advance: focus follows the card after his own answer or his Undo, and never moves on a refresh.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fakeIdb } from './fake-idb.ts';
import { MODES, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, SIG, ID, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { holdAnswer, lineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { CONFIRM_THIS, answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { markFocusNext, useNeedsYou } from '../public/app/view-run.js';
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
let handle: { refresh: () => Promise<void> } | null = null;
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
const loader = async (url: string, init?: any) => {
  if (url.startsWith('/api/holds/')) {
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
const openMore = async () => { press(app().querySelector('button.menu-more')); await advance(GUARD); };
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
const cardOf = () => app().querySelector('article.run-card') as HTMLElement | null;
const active = () => document.activeElement;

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
  resetAnnouncerForTests();
  resetPageMemory();
  resetHoldState();
  resetCardState();
  resetCardLines();
  useMotion(null);
  useNeedsYou(null);
  handle = null;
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
  useNeedsYou(null);
  unload();
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(MODES)('focus follows the card, $mode', (m: Mode) => {
  const onState = (holds: string[] = []) => answeringState({ chat: true, holds, answering: { ...ANSWERING_ON, mode: m.mode } });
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
    handle = await load(loader, () => {}, withHold());
    await advance(0);
  };
  /** Like `start`, with v2-session made a tap card too, so the next card is an answering card. */
  const startTwin = async (opened: string[]) => {
    const twin = onState();
    twin.display = structuredClone(twin.display);
    const items = twin.display.items;
    items.find((i: any) => i.id === NEXT).fields = structuredClone(items.find((i: any) => i.id === TAP).fields);
    stateNow = twin;
    await start(opened, (id) => items.find((i: any) => i.id === id));
  };
  /** Presses Confirm on the tap card he is on, and waits for the move. */
  const answerTap = async () => {
    await advance(GUARD);
    press(confirmButton());
    const changed = hashChanged();
    await changed;
    await advance(0);
  };
  const notNow = () => buttonIn(app(), 'Not now');
  /** A state the router sees as changed, so a refresh redraws. */
  const changeState = () => {
    stateNow = { ...stateNow, bumped: ((stateNow.bumped as number | undefined) ?? 0) + 1 };
  };

  beforeEach(() => {
    stateNow = onState();
  });

  it('focus is on card 2 after a tap answer', async () => {
    await startTwin([TAP, NEXT]);
    await go('#/run/v2-tap');
    await answerTap();
    expect(drawnItem()).toBe(NEXT);
    expect(active()).toBe(cardOf());
    expect(active()?.tagName).toBe('ARTICLE');
  });

  it("the article carries tabindex -1 and aria-labelledby its question, whose id is unique on the page", async () => {
    await startTwin([TAP, NEXT]);
    await go('#/run/v2-tap');
    await answerTap();
    const card = cardOf()!;
    expect(card.getAttribute('tabindex')).toBe('-1');
    const labelled = card.getAttribute('aria-labelledby')!;
    expect(labelled).toMatch(/^[A-Za-z][A-Za-z0-9_-]*$/);
    const question = card.querySelector('.question') as HTMLElement;
    expect(question.id).toBe(labelled);
    expect(app().querySelectorAll(`[id="${labelled}"]`)).toHaveLength(1);
    expect(document.querySelectorAll(`[id="${labelled}"]`)).toHaveLength(1);
  });

  it("after the confirm screen's answer", async () => {
    await start([MORE, MORE, TAP]);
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
    expect(drawnItem()).toBe(TAP);
    expect(active()).toBe(cardOf());
  });

  it('after strip Undo, on the returned card', async () => {
    await start([MORE, TAP]);
    await go('#/run/v2-confirm');
    expect(await holdAnswer({ item: MORE, key: 'proposed', session: ID(900), signature: SIG, answer: fullPreparedFor(itemById(MORE), m, 1) as any })).toEqual({ ok: true });
    await advance(0);
    await go('#/run/v2-tap');
    expect(drawnItem()).toBe(TAP);
    expect(active()).not.toBe(cardOf());
    await advance(GUARD);
    const undo = buttonIn(app().querySelector('.hold-strip')!, 'Undo');
    const changed = hashChanged();
    press(undo);
    await changed;
    await advance(0);
    expect(drawnItem()).toBe(MORE);
    expect(active()).toBe(cardOf());
  });

  it("on the end screen's title after the last card", async () => {
    // alpha's order is v2-confirm, v2-tap: answering the tap card moves to the end of that run.
    await start([TAP]);
    await go('#/run/alpha/v2-tap');
    await answerTap();
    expect(location.hash).toBe('#/run/alpha/%23end');
    const title = app().querySelector('.run-end-title') as HTMLElement;
    expect(title).toBeTruthy();
    expect(app().querySelector('a.run-attention')).toBeNull();
    expect(active()).toBe(title);
    expect(title.getAttribute('tabindex')).toBe('-1');
  });

  it("on the end screen's title when the count is above zero", async () => {
    useNeedsYou(() => [{ item: MORE, at: 1 }]);
    await start([TAP]);
    await go('#/run/alpha/v2-tap');
    await answerTap();
    expect(location.hash).toBe('#/run/alpha/%23end');
    const title = app().querySelector('.run-end-title') as HTMLElement;
    expect(title?.textContent).toBe('1 answer needs you');
    expect(active()).toBe(title);
  });

  it('the in-place refresh on the end screen keeps focus on the title: the trouble title swapped for the left title', async () => {
    let needs = [{ item: MORE, at: 1 }];
    useNeedsYou(() => needs);
    await start([TAP]);
    await go('#/run/alpha/v2-tap');
    await answerTap();
    expect(active()).toBe(app().querySelector('.run-end-title.tone-trouble'));
    needs = [];
    answeringChanged();
    await advance(0);
    const title = app().querySelector('.run-end-title') as HTMLElement;
    expect(title?.textContent).toBe('1 left');
    expect(app().querySelector('.run-end-title.tone-trouble')).toBeNull();
    expect(active()).toBe(title);
  });

  it('the in-place refresh moves no focus when it was elsewhere', async () => {
    let needs: { item: string; at: number }[] = [];
    useNeedsYou(() => needs);
    await start([TAP]);
    await go('#/run/alpha/v2-tap');
    await answerTap();
    const list = app().querySelector('a.run-home') as HTMLElement;
    list.focus();
    expect(active()).toBe(list);
    needs = [{ item: MORE, at: 1 }];
    answeringChanged();
    await advance(0);
    expect(app().querySelector('.run-end-title.tone-trouble')).toBeTruthy();
    expect(active()).toBe(list);
  });

  it('focus never moves on a refresh or a poll', async () => {
    await startTwin([TAP, NEXT]);
    await go('#/run/v2-tap');
    await answerTap();
    expect(active()).toBe(cardOf());
    // Focus goes elsewhere on the page; a refresh that redraws the card puts it nowhere on the card.
    (cardOf()!.querySelector('button, a') as HTMLElement | null)?.focus();
    const before = cardOf();
    changeState();
    await handle!.refresh();
    await advance(0);
    expect(cardOf()).not.toBe(before);
    expect(active()).not.toBe(cardOf());
    // A chat draft keeps its focus through a refresh after the advance has settled.
    await go('#/chat/v2-session');
    const box = app().querySelector('textarea') as HTMLTextAreaElement;
    expect(box, 'the chat box').toBeTruthy();
    box.focus();
    box.value = 'hello';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    changeState();
    await handle!.refresh();
    await advance(0);
    const after = app().querySelector('textarea') as HTMLTextAreaElement;
    expect(active()).toBe(after);
    expect(after.value).toBe('hello');
  });

  it('a Not now move does not move focus', async () => {
    await startTwin([TAP, NEXT]);
    await go('#/run/v2-tap');
    await advance(GUARD);
    await openMore();
    const changed = hashChanged();
    press(notNow());
    await changed;
    // Read at once, before any later redraw could drop a focus the draw gave.
    await Promise.resolve();
    expect(drawnItem()).toBe(NEXT);
    expect(active()).not.toBe(cardOf());
    expect(active()).toBe(document.body);
    await advance(0);
    expect(active()).toBe(document.body);
  });

  it('the mark is cleared by a draw of anything else', async () => {
    await startTwin([TAP, NEXT]);
    await go('#/run/v2-session');
    expect(active()).not.toBe(cardOf());
    // The mark a move leaves, then a draw of the list instead of the card, then back to the card.
    markFocusNext(NEXT);
    await go('#/list');
    await go('#/run/v2-session');
    expect(drawnItem()).toBe(NEXT);
    expect(active()).not.toBe(cardOf());
    // A draw of another card clears it too.
    markFocusNext(NEXT);
    await go('#/run/v2-tap');
    await go('#/run/v2-session');
    expect(active()).not.toBe(cardOf());
  });

  it('a mark is used once: a redraw of the card after its focus does not take focus again', async () => {
    await startTwin([TAP, NEXT]);
    await go('#/run/v2-tap');
    await answerTap();
    expect(active()).toBe(cardOf());
    (active() as HTMLElement).blur();
    changeState();
    await handle!.refresh();
    await advance(0);
    expect(active()).not.toBe(cardOf());
  });
});

describe('the keyboard ring stays', () => {
  it('app.css removes no outline for :focus-visible, or a bare :focus, on the card or the end title', () => {
    const css = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const offending: string[] = [];
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/outline\s*:\s*(none|0)\b/.test(rule[2]!)) continue;
      for (const sel of rule[1]!.split(',').map((s) => s.trim())) {
        if (!/\.(run-card|run-end-title)\b/.test(sel)) continue;
        // The pointer-only form is the one allowed; anything still naming :focus or :focus-visible removes the keyboard ring.
        if (/:focus/.test(sel.replace(/:focus:not\(:focus-visible\)/g, ''))) offending.push(sel);
      }
    }
    expect(offending).toEqual([]);
    // The pointer-only rule is there, for both.
    expect(css).toMatch(/\.run-card:focus:not\(:focus-visible\)\s*,\s*\.run-end-title:focus:not\(:focus-visible\)\s*\{\s*outline:\s*none;\s*\}/);
  });
});
