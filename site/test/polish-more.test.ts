// @vitest-environment happy-dom
// Polish: More and its menu, the session-kind card, no grab, and the answering-off end's roles.
// No test here presses Yes or records through Confirm: a Confirm that must not be pressed carries a spy of its own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { exampleDisplay } from '../../format/example-display.ts';
import { fakeIdb } from './fake-idb.ts';
import { MODES, SIG, ID, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { heldEntriesForTests, holdAnswer, lineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { answeringChanged, resetCardState, showFace, tapOk, useAnswering } from '../public/app/view-confirm.js';
import { guardAfterAdvance, renderItem, resetPageMemory } from '../public/app/view-item.js';
import { renderRun } from '../public/app/view-run.js';
import { renderChat } from '../public/app/view-chat.js';
import { renderDecidedItem } from '../public/app/view-decided.js';
import { closeMenu } from '../public/app/menu.js';
import { useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const NOW = T0;
const GUARD = 600;
const SWALLOW = 400;
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const FAILED = "Couldn't reach the dashboard. Try again.";

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const more = () => app().querySelector('button.menu-more') as HTMLButtonElement | null;
const menu = () => app().querySelector('.menu') as HTMLElement | null;
const menus = () => document.querySelectorAll('.menu').length;
const layers = () => document.querySelectorAll('.menu-layer').length;
const itemsOf = () => [...(menu()?.querySelectorAll('[role="menuitem"]') ?? [])] as HTMLElement[];
const notNow = () => app().querySelector('.menu button.later-hold') as HTMLButtonElement | null;
const chat = () => app().querySelector('.menu a.later-chat') as HTMLAnchorElement | null;
const text = (n: Element | null) => n?.textContent ?? '';
const openMore = async () => {
  expect(more(), 'More').toBeTruthy();
  more()!.dispatchEvent(new Event('click', { bubbles: true }));
  await flush();
};
const fire = (target: Element | Document, type: string, init: EventInit = {}) => target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true, ...init }));
const key = (k: string, target: Element | Document = document.body) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
/** A spy on the element's own click: called only when a click reaches it. */
const spyOn = (el: Element) => {
  const spy = vi.fn();
  el.addEventListener('click', spy);
  return spy;
};

/** Listeners on window and document that this file's tests have added and not removed, by target, type and capture. */
const registered = new Set<string>();
const added: [EventTarget, string, any, any][] = [];
const ids = new Map<unknown, number>();
const idOf = (fn: unknown) => {
  if (!ids.has(fn)) ids.set(fn, ids.size + 1);
  return ids.get(fn)!;
};
const capture = (o: unknown) => o === true || (typeof o === 'object' && o !== null && (o as any).capture === true);
const slotOf = (t: EventTarget, type: string, fn: unknown, o: unknown) => `${t === window ? 'window' : 'document'}:${type}:${idOf(fn)}:${capture(o)}`;
const track = () => {
  for (const target of [window, document] as EventTarget[]) {
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) {
        added.push([target, type, fn, o]);
        // A listener added to run once takes itself off, so it is not one that is left.
        if (!(typeof o === 'object' && o !== null && o.once === true)) registered.add(slotOf(target, type, fn, o));
      }
      add(type, fn, o);
    }) as never);
    vi.spyOn(target, 'removeEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      registered.delete(slotOf(target, type, fn, o));
      remove(type, fn, o);
    }) as never);
  }
};
const unload = () => {
  for (const [t, type, fn, o] of added.splice(0)) t.removeEventListener(type, fn, o);
  registered.clear();
};

const fakeAct = (result: unknown = { ok: true }) => {
  const calls: string[] = [];
  const act = {
    hold: async (id: string) => (calls.push('hold ' + id), result),
    lift: async (id: string) => (calls.push('lift ' + id), result),
    send: async () => ({ ok: true }),
  };
  return { act: act as never, calls };
};
/** Chat on, answering off: the plain bar. */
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
const SESSION = { session: 's-open', mode: 'on' as const, until: '2026-12-02T23:30:00Z' };
/** Sets the hash and waits for its hashchange, so the event never arrives after the test's own steps. */
const setHash = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  location.hash = hash;
  await changed;
};

describe('More and its menu', () => {
  beforeEach(async () => {
    track();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(T0);
    resetCardState();
    resetPageMemory();
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    await setHash('#/');
  });
  afterEach(() => {
    closeMenu();
    resetCardState();
    resetPageMemory();
    vi.restoreAllMocks();
    unload();
    vi.useRealTimers();
  });

  /** Plugs the fake answering calls, draws the card of `ITEM` (or `id`) into #app, and passes the guard. */
  async function draw(kind: 'item' | 'run', over: Record<string, unknown> = {}, act?: never, id = ITEM) {
    const f = await fakeDeps({ current: SESSION });
    useAnswering(f.deps);
    const state = answeringState({ chat: true, ...over });
    await setHash(kind === 'run' ? '#/run/' + id : '#/item/' + id);
    app().replaceChildren((kind === 'item' ? renderItem(state, id, NOW, act) : renderRun(state, id, null, NOW, act)) as HTMLElement);
    await flush();
    await advance(GUARD);
    return f;
  }
  /** The plain bar (answering off), chat on. */
  async function drawPlain(kind: 'item' | 'run', over: Record<string, unknown> = {}, act?: never, id = 'q-1') {
    const state = plain(over);
    await setHash(kind === 'run' ? '#/run/' + id : '#/item/' + id);
    app().replaceChildren((kind === 'item' ? renderItem(state as never, id, NOW, act) : renderRun(state as never, id, null, NOW, act)) as HTMLElement);
    await flush();
    await advance(GUARD);
  }

  describe('where More is drawn', () => {
    it('is drawn exactly where the old row was: chat on, answering on and off, and nowhere with chat off', async () => {
      for (const kind of ['item', 'run'] as const) {
        for (const chatOn of [true, false]) {
          await draw(kind, { chat: chatOn });
          expect(app().querySelectorAll('button.menu-more'), `answering on, ${kind}, chat ${chatOn}`).toHaveLength(chatOn ? 1 : 0);
          resetCardState();
          await drawPlain(kind, { chat: chatOn });
          expect(app().querySelectorAll('button.menu-more'), `answering off, ${kind}, chat ${chatOn}`).toHaveLength(chatOn ? 1 : 0);
        }
      }
    });

    it('is a text button named More that announces a menu, collapsed', async () => {
      await draw('item');
      const b = more()!;
      expect(b.textContent).toBe('More');
      expect(b.getAttribute('aria-haspopup')).toBe('menu');
      expect(b.getAttribute('aria-expanded')).toBe('false');
      expect(b.classList.contains('role-text')).toBe(true);
      expect(b.getAttribute('type')).toBe('button');
    });

    it("is the last child of the run card's head, and in a sheet sits just before Close", async () => {
      await draw('run');
      const head = app().querySelector('.run-card .sheet-head')!;
      expect(head.lastElementChild).toBe(more());
      await draw('item');
      const sheetHead = app().querySelector('.sheet .sheet-head')!;
      expect(more()!.nextElementSibling).toBe(sheetHead.querySelector('a.close'));
    });

    it('leaves no menu item, menu or layer in the page while it is closed, and no .later row in the bar', async () => {
      for (const kind of ['item', 'run'] as const) {
        await draw(kind);
        expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0);
        expect(document.querySelectorAll('.menu, .menu-layer')).toHaveLength(0);
        expect(app().querySelector('.later, .later-chat, .later-hold, .later-lift')).toBeNull();
        expect(app().querySelector('.answer-bar .later')).toBeNull();
        await drawPlain(kind);
        expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0);
        expect(app().querySelector('.later, .later-chat, .later-hold, .later-lift')).toBeNull();
      }
    });
  });

  describe('what the menu holds', () => {
    it('holds Chat and Not now, each a menu item, with today’s href', async () => {
      await draw('run', {}, fakeAct().act);
      await openMore();
      const m = menu()!;
      expect(m.getAttribute('role')).toBe('menu');
      expect(m.parentElement).toBe(app());
      expect(itemsOf().map((e) => e.textContent)).toEqual(['Chat', 'Not now']);
      expect(chat()!.getAttribute('href')).toBe('#/chat/' + ITEM);
      expect(chat()!.getAttribute('role')).toBe('menuitem');
      expect(notNow()!.getAttribute('role')).toBe('menuitem');
      expect(notNow()!.tagName).toBe('BUTTON');
      expect(more()!.getAttribute('aria-expanded')).toBe('true');
      expect(layers()).toBe(1);
      expect(m.style.top).toMatch(/px$/);
      expect(m.style.left).toMatch(/px$/);
    });

    it('is placed through the element’s style, never through a style attribute written as text', async () => {
      await draw('item', {}, fakeAct().act);
      await openMore();
      expect(menu()!.style.top).toMatch(/^\d+px$/);
      expect(menu()!.style.left).toMatch(/^\d+px$/);
      // The page's CSP is style-src 'self': a written style attribute would be refused.
      const source = readFileSync(process.cwd() + '/site/public/app/menu.js', 'utf8');
      expect(source).not.toMatch(/setAttribute\(\s*['"`]style/);
      expect(source).not.toMatch(/cssText|innerHTML|insertAdjacentHTML/);
      expect(source).toMatch(/menu\.style\.top\s*=/);
      expect(source).toMatch(/menu\.style\.left\s*=/);
    });

    it('holds Chat and Bring back on a card put aside, answering on', async () => {
      await draw('run', { holds: [ITEM] }, fakeAct().act);
      await openMore();
      expect(itemsOf().map((e) => e.textContent)).toEqual(['Chat', 'Bring back']);
      expect(app().querySelector('.menu button.later-lift')!.getAttribute('role')).toBe('menuitem');
      expect(notNow()).toBeNull();
    });

    it('a held card with answering off has a menu of Chat only', async () => {
      await drawPlain('item', { holds: ['q-1'] }, fakeAct().act);
      await openMore();
      expect(itemsOf().map((e) => e.textContent)).toEqual(['Chat']);
      expect(menu()!.querySelector('button')).toBeNull();
      closeMenu();
      await drawPlain('run', { holds: ['q-1'] }, fakeAct().act);
      await openMore();
      expect(itemsOf().map((e) => e.textContent)).toEqual(['Chat']);
    });

    it('a plain card has Chat and Not now', async () => {
      await drawPlain('item', {}, fakeAct().act);
      await openMore();
      expect(itemsOf().map((e) => e.textContent)).toEqual(['Chat', 'Not now']);
    });
  });

  describe('the guard', () => {
    it('an item clicked within 600 ms of opening does nothing; past it, Not now holds with the same write', async () => {
      const a = fakeAct();
      await draw('run', {}, a.act);
      const from = location.hash;
      await openMore();
      await advance(GUARD - 1);
      notNow()!.click();
      await advance(0);
      expect(a.calls).toEqual([]);
      expect(location.hash).toBe(from);
      expect(menus()).toBe(1);
      chat()!.click();
      await advance(0);
      expect(a.calls).toEqual([]);
      expect(location.hash).toBe(from);
      expect(menus()).toBe(1);
      await advance(1);
      notNow()!.click();
      await advance(0);
      expect(a.calls).toEqual(['hold ' + ITEM]);
      expect(location.hash).toBe('#/run/v2-session');
      expect(menus()).toBe(0);
      expect(layers()).toBe(0);
    });

    it('Chat goes to the chat past the guard, and the menu is gone', async () => {
      await draw('item', {}, fakeAct().act);
      await openMore();
      await advance(GUARD);
      chat()!.click();
      await advance(0);
      expect(location.hash).toBe('#/chat/' + ITEM);
      expect(menus()).toBe(0);
    });

    it('More opens inside the 600 ms after an advance, and its items are held until the guard ends', async () => {
      const a = fakeAct();
      const f = await fakeDeps({ current: SESSION });
      useAnswering(f.deps);
      await setHash('#/run/' + ITEM);
      guardAfterAdvance(location.hash);
      app().replaceChildren(renderRun(answeringState({ chat: true }), ITEM, null, NOW, a.act) as HTMLElement);
      await flush();
      await advance(300);
      await openMore();
      expect(menus()).toBe(1);
      expect(more()!.getAttribute('aria-expanded')).toBe('true');
      expect(notNow()!.disabled).toBe(true);
      notNow()!.click();
      // The advance's own 600 ms have ended; the menu's own have not, and its tap guard still swallows a press.
      await advance(300);
      expect(a.calls).toEqual([]);
      expect(tapOk()).toBe(false);
      notNow()!.click();
      await advance(GUARD - 301);
      expect(a.calls).toEqual([]);
      expect(tapOk()).toBe(false);
      notNow()!.click();
      chat()!.click();
      expect(location.hash).toBe('#/run/' + ITEM);
      await advance(1);
      expect(notNow()!.disabled).toBe(false);
      notNow()!.click();
      await advance(0);
      expect(a.calls).toEqual(['hold ' + ITEM]);
    });

    it('with answering off, opening More restarts the guard', async () => {
      await drawPlain('item');
      showFace('probe');
      await advance(GUARD);
      expect(tapOk()).toBe(true);
      await openMore();
      expect(tapOk()).toBe(false);
      await advance(GUARD - 1);
      expect(tapOk()).toBe(false);
      await advance(1);
      expect(tapOk()).toBe(true);
    });

    it('closing the menu restarts the guard', async () => {
      await draw('item');
      await openMore();
      await advance(GUARD);
      expect(tapOk()).toBe(true);
      key('Escape');
      expect(menus()).toBe(0);
      expect(tapOk()).toBe(false);
      await advance(GUARD - 1);
      expect(tapOk()).toBe(false);
      await advance(1);
      expect(tapOk()).toBe(true);
    });

    it('closing a menu opened with no face held still restarts the guard', async () => {
      await drawPlain('item');
      resetCardState();
      await openMore();
      await advance(GUARD);
      expect(tapOk()).toBe(true);
      key('Escape');
      expect(menus()).toBe(0);
      expect(tapOk()).toBe(false);
      await advance(GUARD - 1);
      expect(tapOk()).toBe(false);
      await advance(1);
      expect(tapOk()).toBe(true);
    });

    it('closing the menu restarts the guard once, keeping the bar’s face', async () => {
      await draw('item');
      expect(tapOk()).toBe(true);
      await openMore();
      await advance(GUARD);
      key('Escape');
      expect(menus()).toBe(0);
      expect(tapOk()).toBe(false);
      await advance(GUARD - 1);
      expect(tapOk()).toBe(false);
      await advance(1);
      expect(tapOk()).toBe(true);
    });

    it('an unchanged redraw of the bar after the menu closed does not restart the guard, and Confirm is taken', async () => {
      await draw('item');
      await openMore();
      await advance(GUARD);
      key('Escape');
      await advance(GUARD);
      expect(tapOk()).toBe(true);
      answeringChanged();
      await flush();
      expect(tapOk()).toBe(true);
      const confirm = app().querySelector('.answer-bar button.confirm') as HTMLButtonElement;
      confirm.click();
      await advance(0);
      // The record this tap makes is read in polish-record.test.ts: '(A74b) after More closes and its guard ends, an unchanged redraw of the bar does not restart the guard, and a Confirm tap records'.
    });

    it('a second press on More closes the menu, restarts the guard, and leaves one or no menu', async () => {
      await draw('item');
      await openMore();
      expect(menus()).toBe(1);
      await advance(GUARD);
      expect(tapOk()).toBe(true);
      await openMore();
      expect(menus()).toBe(0);
      expect(layers()).toBe(0);
      expect(more()!.getAttribute('aria-expanded')).toBe('false');
      expect(tapOk()).toBe(false);
      await advance(GUARD);
      expect(tapOk()).toBe(true);
      await openMore();
      expect(menus()).toBe(1);
      expect(layers()).toBe(1);
      await openMore();
      expect(menus()).toBe(0);
      await openMore();
      await openMore();
      await openMore();
      expect(menus()).toBe(1);
      expect(layers()).toBe(1);
    });

    it('with answering on, a redraw that takes the open menu away restarts the guard, so a choice tap inside 600 ms selects nothing', async () => {
      await draw('item');
      await openMore();
      await advance(GUARD);
      app().replaceChildren(renderItem(answeringState({ chat: true }), ITEM, NOW, undefined) as HTMLElement);
      expect(menus()).toBe(0);
      expect(layers()).toBe(0);
      await advance(GUARD - 1);
      const choice = () => app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
      expect(choice().getAttribute('aria-pressed')).toBe('false');
      choice().click();
      await advance(0);
      expect(choice().getAttribute('aria-pressed')).toBe('false');
      await advance(1);
      choice().click();
      await advance(0);
      expect(choice().getAttribute('aria-pressed')).toBe('true');
    });

    it('an old menu’s item does nothing while a new menu is open', async () => {
      const a = fakeAct();
      await draw('run', {}, a.act);
      await openMore();
      await advance(GUARD);
      const oldNotNow = notNow()!;
      key('Escape');
      expect(menus()).toBe(0);
      await openMore();
      await advance(GUARD);
      expect(menus()).toBe(1);
      oldNotNow.click();
      await advance(0);
      expect(a.calls).toEqual([]);
      expect(menus()).toBe(1);
      expect(more()!.getAttribute('aria-expanded')).toBe('true');
    });
  });

  describe('closing', () => {
    it('Escape closes the menu and puts focus back on More', async () => {
      await draw('item');
      await openMore();
      key('Escape');
      expect(menus()).toBe(0);
      expect(layers()).toBe(0);
      expect(document.activeElement).toBe(more());
      expect(more()!.getAttribute('aria-expanded')).toBe('false');
    });

    it('opening focuses the first item; Up and Down move between items, and Tab leaves and closes', async () => {
      await draw('item', {}, fakeAct().act);
      await openMore();
      expect(document.activeElement).toBe(chat());
      key('ArrowDown', document.activeElement as Element);
      expect(document.activeElement).toBe(notNow());
      key('ArrowDown', document.activeElement as Element);
      expect(document.activeElement).toBe(chat());
      key('ArrowUp', document.activeElement as Element);
      expect(document.activeElement).toBe(notNow());
      key('Tab', document.activeElement as Element);
      expect(menus()).toBe(0);
      expect(layers()).toBe(0);
    });

    it('a tap on the outside layer closes the menu and presses nothing', async () => {
      const a = fakeAct();
      await draw('run', {}, a.act);
      const from = location.hash;
      await openMore();
      await advance(GUARD);
      fire(app().querySelector('.menu-layer')!, 'click');
      await advance(0);
      expect(menus()).toBe(0);
      expect(layers()).toBe(0);
      expect(a.calls).toEqual([]);
      expect(location.hash).toBe(from);
    });

    it('a press outside the menu closes it, and the click of that press never lands on the Confirm beneath (A21)', async () => {
      const f = await draw('item', { chat: true });
      const confirm = app().querySelector('.answer-bar button.confirm') as HTMLButtonElement;
      const spy = spyOn(confirm);
      await openMore();
      await advance(GUARD);
      fire(confirm, 'pointerdown');
      expect(menus()).toBe(0);
      expect(layers()).toBe(0);
      fire(confirm, 'pointerup');
      fire(confirm, 'click');
      await advance(0);
      expect(spy).not.toHaveBeenCalled();
      expect(f.log.filter((x) => x.startsWith('give:'))).toEqual([]);
      // Swallowed once: the next click, wherever it lands, is not.
      const option = app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
      const reached = spyOn(option);
      await advance(GUARD);
      fire(option, 'click');
      expect(reached).toHaveBeenCalledTimes(1);
    });

    it('a click on anything outside the menu with no press before it closes the menu and lands nowhere', async () => {
      await draw('item');
      const confirm = app().querySelector('.answer-bar button.confirm') as HTMLButtonElement;
      const spy = spyOn(confirm);
      await openMore();
      await advance(GUARD);
      fire(confirm, 'click');
      expect(spy).not.toHaveBeenCalled();
      expect(menus()).toBe(0);
    });

    it('a press outside that becomes a scroll closes the menu; a tap made past the guard and 400 ms after the pointercancel is not swallowed (A33)', async () => {
      await draw('item');
      const option = app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
      const spy = spyOn(option);
      await openMore();
      await advance(GUARD);
      fire(app().querySelector('h2.question')!, 'pointerdown');
      expect(menus()).toBe(0);
      fire(document.body, 'pointercancel');
      await advance(SWALLOW + 1);
      // More than 400 ms on, a click is not swallowed: it reaches the option (which is still inside the guard).
      fire(option, 'click');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(app().querySelector('.option[data-key="option-1"]')!.getAttribute('aria-pressed')).toBe('false');
      // Past the guard, his next tap selects it.
      await advance(GUARD);
      fire(app().querySelector('.option[data-key="option-1"]')!, 'click');
      await advance(0);
      expect(app().querySelector('.option[data-key="option-1"]')!.getAttribute('aria-pressed')).toBe('true');
    });

    it('a click inside 400 ms of the pointercancel is swallowed, and costs only that one tap', async () => {
      await draw('item');
      const option = app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
      const spy = spyOn(option);
      await openMore();
      fire(app().querySelector('h2.question')!, 'pointerdown');
      fire(document.body, 'pointercancel');
      await advance(SWALLOW - 1);
      fire(option, 'click');
      expect(spy).not.toHaveBeenCalled();
      await advance(GUARD);
      fire(option, 'click');
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('a pointerdown outside, held 700 ms, then pointerup and click on Confirm: nothing lands (A31)', async () => {
      const f = await draw('item');
      const confirm = app().querySelector('.answer-bar button.confirm') as HTMLButtonElement;
      const spy = spyOn(confirm);
      await openMore();
      await advance(GUARD);
      fire(app().querySelector('h2.question')!, 'pointerdown');
      await advance(700);
      expect(tapOk()).toBe(true);
      fire(confirm, 'pointerup');
      fire(confirm, 'click');
      await advance(0);
      expect(spy).not.toHaveBeenCalled();
      expect(f.log.filter((x) => x.startsWith('give:') || x.startsWith('sign:'))).toEqual([]);
    });

    it('the swallower ends on the closing press’s own pointerup, not another finger’s', async () => {
      await draw('item');
      const option = app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
      const spy = spyOn(option);
      await openMore();
      await advance(GUARD);
      const pointer = (target: Element | Document, type: string, pointerId: number) => {
        const e = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(e, 'pointerId', { value: pointerId });
        target.dispatchEvent(e);
      };
      pointer(app().querySelector('h2.question')!, 'pointerdown', 1);
      expect(menus()).toBe(0);
      pointer(document.body, 'pointerup', 2);
      await advance(500);
      pointer(document.body, 'pointerup', 1);
      fire(option, 'click');
      expect(spy).not.toHaveBeenCalled();
    });

    it('a pointerup with no pointerId after a press with one still ends that press’s swallow', async () => {
      await draw('item');
      const option = app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
      const spy = spyOn(option);
      await openMore();
      await advance(GUARD);
      const e = new Event('pointerdown', { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'pointerId', { value: 1 });
      app().querySelector('h2.question')!.dispatchEvent(e);
      expect(menus()).toBe(0);
      fire(document.body, 'pointerup');
      await advance(SWALLOW + 1);
      fire(option, 'click');
      expect(spy).toHaveBeenCalledTimes(1);
    });

    const ptr = (target: Element | Document, type: string, init: Record<string, unknown> = {}) =>
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, ...init }));

    it('a press on the layer that never ends on the page lets a tap 5 s later land', async () => {
      await draw('item');
      const option = app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
      const spy = spyOn(option);
      await openMore();
      await advance(GUARD);
      const layer = app().querySelector('.menu-layer')!;
      fire(layer, 'pointerdown');
      expect(menus()).toBe(0);
      fire(layer, 'pointercancel');
      await advance(5000);
      fire(option, 'pointerdown');
      fire(option, 'pointerup');
      fire(option, 'click');
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('a second press 100 ms after the closing one is swallowed too', async () => {
      await draw('item');
      const option = app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
      const spy = spyOn(option);
      await openMore();
      await advance(GUARD);
      ptr(app().querySelector('h2.question')!, 'pointerdown', { pointerId: 1 });
      expect(menus()).toBe(0);
      await advance(100);
      ptr(option, 'pointerdown', { pointerId: 2 });
      ptr(option, 'pointerup', { pointerId: 2 });
      ptr(option, 'click', { pointerId: 2 });
      expect(spy).not.toHaveBeenCalled();
    });

    it('a right-press outside leaves the menu open', async () => {
      await draw('item');
      await openMore();
      await advance(GUARD);
      ptr(app().querySelector('h2.question')!, 'pointerdown', { pointerType: 'mouse', button: 2 });
      expect(menus()).toBe(1);
      expect(layers()).toBe(1);
      expect(more()!.getAttribute('aria-expanded')).toBe('true');
    });

    it('another pointer’s click does not end the swallow of a held press', async () => {
      await draw('item');
      const option = app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
      const spy = spyOn(option);
      await openMore();
      await advance(GUARD);
      const question = app().querySelector('h2.question')!;
      ptr(question, 'pointerdown', { pointerId: 1 });
      expect(menus()).toBe(0);
      ptr(question, 'click', { pointerId: 2 });
      await advance(700);
      ptr(option, 'pointerup', { pointerId: 1 });
      ptr(option, 'click', { pointerId: 1 });
      expect(spy).not.toHaveBeenCalled();
    });

    /** Opens More past the guard, then presses the layer: the closing press, whose end never reaches the page. */
    const closeOnLayer = async () => {
      await draw('item');
      const option = app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
      const spy = spyOn(option);
      await openMore();
      await advance(GUARD);
      fire(app().querySelector('.menu-layer')!, 'pointerdown');
      expect(menus()).toBe(0);
      return { option, spy };
    };

    it('a later press 399 ms after the closing one does not end the swallow', async () => {
      const { option, spy } = await closeOnLayer();
      await advance(399);
      fire(option, 'pointerdown');
      fire(option, 'pointerup');
      fire(option, 'click');
      expect(spy).not.toHaveBeenCalled();
    });

    it('a later press at 400 ms after the closing one ends the swallow, and its click lands', async () => {
      const { option, spy } = await closeOnLayer();
      await advance(400);
      fire(option, 'pointerdown');
      fire(option, 'pointerup');
      fire(option, 'click');
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('a right-press arms nothing: the next click lands', async () => {
      await draw('item');
      const option = app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
      const spy = spyOn(option);
      await openMore();
      await advance(GUARD);
      ptr(app().querySelector('h2.question')!, 'pointerdown', { pointerType: 'mouse', button: 2 });
      expect(menus()).toBe(1);
      key('Escape');
      expect(menus()).toBe(0);
      fire(option, 'click');
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('the closing press’s own click ends the swallow at once', async () => {
      await draw('item');
      const option = app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
      const question = app().querySelector('h2.question')!;
      const first = spyOn(question);
      const spy = spyOn(option);
      await openMore();
      await advance(GUARD);
      ptr(question, 'pointerdown', { pointerId: 1 });
      expect(menus()).toBe(0);
      ptr(question, 'click', { pointerId: 1 });
      expect(first).not.toHaveBeenCalled();
      await advance(50);
      fire(option, 'click');
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('a hash change with the menu open leaves no menu, no layer and no listener, and the next screen’s first tap past 400 ms lands', async () => {
      await draw('run', {}, fakeAct().act);
      const before = new Set(registered);
      await openMore();
      expect([...registered].filter((k) => !before.has(k)).length).toBeGreaterThan(0);
      await setHash('#/list');
      await flush();
      expect(menus()).toBe(0);
      expect(layers()).toBe(0);
      expect([...registered].filter((k) => !before.has(k))).toEqual([]);
      // The next screen's first tap, past 400 ms, lands.
      const next = h('button', { type: 'button' }, 'Next screen');
      const spy = spyOn(next);
      app().replaceChildren(next);
      await advance(SWALLOW + 1);
      fire(next, 'click');
      expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  describe('a hashchange with the menu open', () => {
    const hashEvent = (hash: string) => {
      const url = new URL(location.href);
      url.hash = hash;
      window.dispatchEvent(new HashChangeEvent('hashchange', { newURL: url.href, oldURL: location.href }));
    };

    it('a hashchange reporting the hash More opened on, with nothing redrawn, leaves the menu open', async () => {
      const f = await fakeDeps({ current: SESSION });
      useAnswering(f.deps);
      const state = answeringState({ chat: true });
      let arrived = false;
      window.addEventListener('hashchange', () => (arrived = true), { once: true });
      location.hash = '#/run/' + ITEM;
      app().replaceChildren(renderRun(state, ITEM, null, NOW, fakeAct().act) as HTMLElement);
      more()!.dispatchEvent(new Event('click', { bubbles: true }));
      expect(arrived).toBe(false);
      expect(menus()).toBe(1);
      while (!arrived) await new Promise((r) => setImmediate(r));
      await flush();
      expect(arrived).toBe(true);
      expect(menus()).toBe(1);
      expect(more()!.getAttribute('aria-expanded')).toBe('true');
    });

    it('queued hashchange events reporting an older hash, with nothing redrawn, leave the menu open when the hash is still the one it opened on', async () => {
      const f = await fakeDeps({ current: SESSION });
      useAnswering(f.deps);
      let arrived = 0;
      window.addEventListener('hashchange', () => arrived++);
      location.hash = '#/list';
      location.hash = '#/run/' + ITEM;
      app().replaceChildren(renderRun(answeringState({ chat: true }), ITEM, null, NOW, fakeAct().act) as HTMLElement);
      more()!.dispatchEvent(new Event('click', { bubbles: true }));
      expect(arrived).toBe(0);
      expect(menus()).toBe(1);
      while (arrived < 2) await new Promise((r) => setImmediate(r));
      await flush();
      expect(menus()).toBe(1);
      expect(more()!.getAttribute('aria-expanded')).toBe('true');
    });

    it('a menu whose card was redrawn without a hashchange writes nothing when its Not now is pressed', async () => {
      const a = fakeAct();
      await draw('run', {}, a.act);
      await openMore();
      await advance(GUARD);
      const oldNotNow = notNow()!;
      app().replaceChildren(renderRun(answeringState({ chat: true }), ITEM, null, NOW, a.act) as HTMLElement);
      expect(menus()).toBe(0);
      oldNotNow.click();
      await advance(0);
      expect(a.calls).toEqual([]);
    });

    it('a menu closed by Escape writes nothing when its old Not now is pressed', async () => {
      const a = fakeAct();
      await draw('run', {}, a.act);
      await openMore();
      await advance(GUARD);
      const oldNotNow = notNow()!;
      key('Escape');
      expect(menus()).toBe(0);
      expect(more()!.isConnected).toBe(true);
      oldNotNow.click();
      await advance(GUARD);
      expect(a.calls).toEqual([]);
    });

    it('a hashchange to another hash closes the menu', async () => {
      await draw('run', {}, fakeAct().act);
      await openMore();
      expect(menus()).toBe(1);
      await setHash('#/list');
      expect(menus()).toBe(0);
      expect(layers()).toBe(0);
      expect(more()!.getAttribute('aria-expanded')).toBe('false');
    });

    it('a hashchange closes a menu taken out of the page while More stays', async () => {
      await draw('run', {}, fakeAct().act);
      await openMore();
      expect(more()!.getAttribute('aria-expanded')).toBe('true');
      document.querySelector('.menu')!.remove();
      expect(more()!.isConnected).toBe(true);
      hashEvent(location.hash);
      expect(more()!.getAttribute('aria-expanded')).toBe('false');
    });

    it('a hashchange reporting the opening hash closes the menu when the card was redrawn and More replaced, and the old item’s Not now cannot be pressed afterwards', async () => {
      const a = fakeAct();
      await draw('run', {}, a.act);
      await openMore();
      const oldNotNow = notNow()!;
      const oldMore = more()!;
      expect(menus()).toBe(1);
      await advance(GUARD);
      // Only the card is redrawn: the menu and its layer stay in #app, as they would under a router that drew into a child.
      app().firstElementChild!.replaceWith(renderRun(answeringState({ chat: true }), ITEM, null, NOW, a.act) as HTMLElement);
      expect(more()).not.toBe(oldMore);
      expect(menus()).toBe(1);
      hashEvent(location.hash);
      expect(menus()).toBe(0);
      expect(layers()).toBe(0);
      expect(oldMore.getAttribute('aria-expanded')).toBe('false');
      oldNotNow.click();
      await advance(0);
      expect(a.calls).toEqual([]);
    });
  });

  describe('focus after an item', () => {
    it('choosing an item that does not move the page puts focus on More', async () => {
      const a = fakeAct({ ok: false, reason: 'failed' });
      await drawPlain('item', {}, a.act, 'q-4');
      const from = location.hash;
      await openMore();
      await advance(GUARD);
      notNow()!.click();
      await advance(0);
      expect(a.calls).toEqual(['hold q-4']);
      expect(location.hash).toBe(from);
      expect(menus()).toBe(0);
      expect(document.activeElement).toBe(more());
    });

    it('choosing Chat does not pull focus back to More', async () => {
      await draw('item', {}, fakeAct().act);
      const oldMore = more()!;
      await openMore();
      await advance(GUARD);
      chat()!.click();
      await advance(0);
      expect(location.hash).toBe('#/chat/' + ITEM);
      expect(menus()).toBe(0);
      expect(document.activeElement).not.toBe(oldMore);
    });
  });

  describe('a failed Not now', () => {
    it('closes the menu and draws its line in the sheet, where it was, and a fresh sheet shows it (A42)', async () => {
      const a = fakeAct({ ok: false, reason: 'failed' });
      await draw('item', {}, a.act, 'v2-confirm');
      expect(app().querySelector('.later-box')).toBeNull();
      await openMore();
      await advance(GUARD);
      notNow()!.click();
      await advance(0);
      expect(a.calls).toEqual(['hold v2-confirm']);
      expect(menus()).toBe(0);
      expect(layers()).toBe(0);
      const alert = app().querySelector('[role=alert]')!;
      expect(alert.textContent).toBe(FAILED);
      expect(alert.closest('.menu')).toBeNull();
      expect(alert.closest('.answer-bar')).not.toBeNull();
      expect(location.hash).toBe('#/item/v2-confirm');
      // A fresh draw shows the stored failure with the menu closed.
      const again = renderItem(answeringState({ chat: true }), 'v2-confirm', NOW, a.act);
      expect(again.querySelector('p.write-failed')!.textContent).toBe(FAILED);
      expect(again.querySelector('.menu')).toBeNull();
      // Pressing again clears the line.
      const ok = fakeAct();
      app().replaceChildren(renderItem(answeringState({ chat: true }), 'v2-confirm', NOW, ok.act));
      await openMore();
      await advance(GUARD);
      notNow()!.click();
      await advance(0);
      expect(app().querySelector('[role=alert]')).toBeNull();
      expect(app().querySelector('.later-box')).toBeNull();
    });

    it('draws the failure in the plain bar too, and no empty box when there is none', async () => {
      const a = fakeAct({ ok: false, reason: 'failed' });
      await drawPlain('item', {}, a.act, 'q-2');
      expect(app().querySelector('.later-box')).toBeNull();
      const bar = app().querySelector('.answer-bar') as HTMLElement;
      expect(bar.childElementCount, 'the bar holds nothing before a failure').toBe(0);
      await openMore();
      await advance(GUARD);
      notNow()!.click();
      await advance(0);
      expect(menus()).toBe(0);
      expect(app().querySelector('.answer-bar .later-box [role=alert]')!.textContent).toBe(FAILED);
      expect(bar.childElementCount, 'the line is the only thing in the bar').toBe(1);
      const again = renderItem(plain() as never, 'q-2', NOW, a.act);
      expect(again.querySelector('.answer-bar p.write-failed')!.textContent).toBe(FAILED);
      const none = renderItem(plain() as never, 'q-3', NOW, a.act);
      expect(none.querySelector('.later-box')).toBeNull();
      // Pressing again, and it goes through: the line goes and the bar is empty again.
      const ok = fakeAct();
      app().replaceChildren(renderItem(plain() as never, 'q-2', NOW, ok.act));
      const shown = app().querySelector('.answer-bar') as HTMLElement;
      expect(shown.querySelector('p.write-failed')!.textContent).toBe(FAILED);
      await openMore();
      await advance(GUARD);
      notNow()!.click();
      await advance(0);
      expect(app().querySelector('[role=alert]')).toBeNull();
      expect(shown.childElementCount, 'the line cleared, the bar empty again').toBe(0);
    });

    /** An act whose hold is sent and stays in flight until `gate` is called. */
    const deferred = () => {
      const calls: string[] = [];
      const box: { gate: (r: unknown) => void } = { gate: () => {} };
      const act = {
        hold: (id: string) =>
          new Promise((r) => {
            calls.push('hold ' + id);
            box.gate = r;
          }),
        lift: async () => ({ ok: true }),
        send: async () => ({ ok: true }),
      };
      return { act: act as never, calls, box };
    };

    it('a Not now whose sheet is redrawn while it is sent shows its failure in the new sheet', async () => {
      const d = deferred();
      await drawPlain('item', {}, d.act, 'q-2');
      await openMore();
      await advance(GUARD);
      notNow()!.click();
      await advance(0);
      expect(d.calls).toEqual(['hold q-2']);
      app().replaceChildren(renderItem(plain() as never, 'q-2', NOW, d.act));
      d.box.gate({ ok: false, reason: 'failed' });
      await advance(0);
      expect(app().querySelector('.answer-bar [role=alert]')?.textContent).toBe(FAILED);
    });

    it('the same on the open card’s bar', async () => {
      const d = deferred();
      await draw('item', {}, d.act, 'v2-confirm');
      await openMore();
      await advance(GUARD);
      notNow()!.click();
      await advance(0);
      expect(d.calls).toEqual(['hold v2-confirm']);
      app().replaceChildren(renderItem(answeringState({ chat: true }), 'v2-confirm', NOW, d.act));
      d.box.gate({ ok: false, reason: 'failed' });
      await advance(0);
      expect(app().querySelector('.answer-bar [role=alert]')?.textContent).toBe(FAILED);
    });

    it('a Not now that fails after he has moved to another card shows nowhere until that card is drawn again', async () => {
      const d = deferred();
      await drawPlain('item', {}, d.act, 'q-2');
      await openMore();
      await advance(GUARD);
      notNow()!.click();
      await advance(0);
      expect(d.calls).toEqual(['hold q-2']);
      await drawPlain('item', {}, d.act, 'q-3');
      d.box.gate({ ok: false, reason: 'failed' });
      await advance(0);
      expect(app().querySelector('[role=alert]')).toBeNull();
      app().replaceChildren(renderItem(plain() as never, 'q-2', NOW, d.act));
      expect(app().querySelector('.answer-bar [role=alert]')?.textContent).toBe(FAILED);
    });
  });
});

describe('the session-kind card', () => {
  beforeEach(() => {
    resetCardState();
    resetPageMemory();
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const differing = () => {
    const d = structuredClone(exampleDisplay) as any;
    d.vocab.answerPlace = 'the planning desk';
    d.items.find((i: any) => i.id === 'q-1').answerAt = 'Delta 9 note';
    return plain({ display: d });
  };
  const count = (s: string, part: string) => s.split(part).length - 1;

  it('draws no answerPlace, answerAt, Copy name or read-back: the bar is an empty div', () => {
    const root = renderItem(differing() as never, 'q-1', NOW);
    const bar = root.querySelector('.answer-bar') as HTMLElement;
    expect(bar.tagName).toBe('DIV');
    expect(bar.childElementCount).toBe(0);
    expect(bar.textContent).toBe('');
    const all = root.textContent ?? '';
    expect(count(all, 'the planning desk')).toBe(0);
    expect(count(all, 'Delta 9 note')).toBe(0);
    expect(count(all, 'Copy name')).toBe(0);
    for (const sel of ['.answer-label', '.answer-at', 'button.copy', '.readback', '.answer-line']) {
      expect(root.querySelector(sel), sel).toBeNull();
    }
  });

  it('card.css hides an empty answer bar with the one rule, and app.css has no :empty rule for it', () => {
    const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
    const card = strip(readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8'));
    const app = strip(readFileSync(process.cwd() + '/site/public/app.css', 'utf8'));
    expect(card).toContain('.answer-bar:empty { display: none; }');
    expect(card.split('.answer-bar:empty { display').length - 1, 'once').toBe(1);
    expect(app).not.toMatch(/\.answer-bar\s*:empty/);
  });

  it('card.css gives the run and the sheet their bottom clearance on a phone while the bar is hidden', () => {
    const card = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const phone = card.match(/@media \(max-width: 1023px\) \{([^{}]*\{[^{}]*\})*[^{}]*\}/g) ?? [];
    const rules = phone.join('\n');
    expect(rules).toContain('main > .run:has(> .answer-bar:empty) { padding-bottom: max(20px, env(safe-area-inset-bottom)); }');
    expect(rules).toContain('.sheet:not(.chat):has(> .answer-bar:empty) .sheet-body { padding-bottom: max(20px, env(safe-area-inset-bottom)); }');
  });
});

describe('no grab, and the answering-off end', () => {
  beforeEach(() => {
    resetCardState();
    resetPageMemory();
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
  });

  it('has no .grab in the item sheet, the chat sheet or the decided sheet', () => {
    const decided = renderDecidedItem(plain({ chat: true }) as never, 'd-1') as HTMLElement;
    expect(decided.getAttribute('data-screen')).toBe('decided-item');
    expect(decided.querySelector('.sheet-head')).not.toBeNull();
    expect(decided.querySelector('.grab')).toBeNull();
    for (const over of [{ chat: true }, { chat: false }]) {
      const sheet = renderItem(plain(over) as never, 'q-1', NOW);
      expect(sheet.classList.contains('sheet')).toBe(true);
      expect(sheet.querySelector('.grab')).toBeNull();
    }
    const chatSheet = renderChat(plain({ chat: true }) as never, 'q-1', NOW, fakeAct().act);
    expect((chatSheet as HTMLElement).classList.contains('chat')).toBe(true);
    expect((chatSheet as HTMLElement).querySelector('.grab')).toBeNull();
  });

  it('answering-off end: See the list role-secondary, Home role-text', () => {
    const root = renderRun(plain({ chat: false }) as never, null, '#end', NOW);
    const face = root.querySelector('.run-end')!;
    const list = face.querySelector('a[href="#/list"]')!;
    expect(list.textContent).toBe('See the list');
    expect(list.classList.contains('role-secondary')).toBe(true);
    const home = face.querySelector('a.start-home')!;
    expect(home.textContent).toBe('Home');
    expect(home.classList.contains('role-text')).toBe(true);
    expect(face.querySelector('.role-primary')).toBeNull();
    expect(root.querySelector('.run-nav')).toBeNull();
  });
});

// ---- with the hold and the router: the strip's Undo, and a real route change ----

describe('More with the strip and the router', () => {
  let idb: ReturnType<typeof fakeIdb>;
  let net: ReturnType<typeof fakeFetch>;
  let stateNow: any;
  const FAR = MODES[0]!;
  const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
  const withHold = () => [{}, cardSlot, {}, holdSlot, {}, {}];
  const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  const go = async (hash: string) => {
    if (location.hash === hash) return;
    const changed = hashChanged();
    location.hash = hash;
    await changed;
    await advance(0);
  };
  const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
  const stripUndo = () => [...strips()[0]!.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!;
  const states = () => heldEntriesForTests().map((e) => [e.item, e.state]);
  const holdApi = (n: number, item = ITEM, m: Mode = FAR) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));

  beforeEach(async () => {
    track();
    vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(T0);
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
    stateNow = answeringState({ chat: true, answering: { ...ANSWERING_ON, mode: 'on' } });
    await go('#/');
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(FAR), answeringChanged: vi.fn(answeringChanged) });
    const f = await fakeDeps({
      current: { session: ID(900), mode: FAR.mode, until: FAR.until },
      prepareAnswers: [ITEM, OTHER].map((id, i) => fullPreparedFor(itemById(id), FAR, i + 1)),
      signs: [ITEM, OTHER].map(() => SIG),
    });
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
    useAnswering(f.deps);
    await load(loader, () => {}, withHold());
    await advance(0);
  });
  afterEach(() => {
    closeMenu();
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

  /** An answer held for ITEM, the page on OTHER's run card, past the guard, with the strip's Undo in the page. */
  const heldAndOnOther = async () => {
    expect(await holdApi(1)).toEqual({ ok: true });
    await go('#/run/' + OTHER);
    await advance(GUARD);
    expect(strips()).toHaveLength(1);
    expect(stripUndo()).toBeTruthy();
  };

  it('with the menu open, a pointerdown then a separate click on Undo undoes nothing, and closes the menu (A21)', async () => {
    await heldAndOnOther();
    const before = states();
    const at = location.hash;
    const undo = stripUndo();
    const spy = spyOn(undo);
    await openMore();
    expect(menus()).toBe(1);
    await advance(GUARD);
    fire(undo, 'pointerdown');
    expect(menus()).toBe(0);
    fire(undo, 'pointerup');
    fire(undo, 'click');
    await advance(0);
    expect(spy).not.toHaveBeenCalled();
    expect(states()).toEqual(before);
    expect(location.hash).toBe(at);
    expect(strips()[0]!.textContent).toMatch(/^Sending "No, email only\." for "Should the form ask for a phone number\?" in \d+ sUndo$/);
  });

  it('a pointerdown outside, held 700 ms, then pointerup and click on Undo: nothing is undone (A31)', async () => {
    await heldAndOnOther();
    const before = states();
    const undo = stripUndo();
    const spy = spyOn(undo);
    await openMore();
    await advance(GUARD);
    fire(app().querySelector('h2.question')!, 'pointerdown');
    expect(menus()).toBe(0);
    await advance(700);
    fire(undo, 'pointerup');
    fire(undo, 'click');
    await advance(0);
    expect(spy).not.toHaveBeenCalled();
    expect(states()).toEqual(before);
    expect(strips()[0]!.textContent).toMatch(/^Sending "No, email only\." for "Should the form ask for a phone number\?" in \d+ sUndo$/);
  });

  it('a route change through the router with the menu open leaves no menu, layer or listener, and the next card’s first tap lands', async () => {
    expect(await holdApi(1)).toEqual({ ok: true });
    await go('#/run/' + OTHER);
    await advance(GUARD);
    const before = new Set(registered);
    await openMore();
    expect(menus()).toBe(1);
    await go('#/run/v2-session');
    expect(menus()).toBe(0);
    expect(layers()).toBe(0);
    expect([...registered].filter((k) => !before.has(k))).toEqual([]);
    await advance(SWALLOW + 1);
    const next = app().querySelector('a.run-next') as HTMLElement;
    const spy = spyOn(next);
    fire(next, 'click');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
