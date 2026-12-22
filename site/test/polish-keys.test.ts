// @vitest-environment happy-dom
// Arrow keys and Escape at desktop, and the two motion curves. The router's `load` runs the real slots over a
// fetcher that gives made-up owner states; the keys are real keydown events on the page. The curves are read from the
// calls a fake `animate` records.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceKeyMake, useIdbFactory } from '../public/app/device-key.js';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as registerSlot } from '../public/app/slots/register.js';
import { plugAnswering, resetCardLines, resetHoldState } from '../public/app/answer.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { answeringChanged, resetCardState, tapOk, useAnswering } from '../public/app/view-confirm.js';
import { closeMenu } from '../public/app/menu.js';
import { SESSION_TITLE, plugSwitch, resetSwitchState } from '../public/app/view-switch.js';
import * as motion from '../public/app/motion.js';
import { move, realMotion, useMotion } from '../public/app/motion.js';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import { switchDeps } from './fake-switch.ts';

const FROM = '2026-12-05T10:00:00Z';
const T0 = new Date(FROM);
const HOST = 'dash.example.test';

// The real timer, kept before the fake clock replaces it: WebCrypto and the fake IndexedDB finish in real time.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const sleep = (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms));
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

const app = () => document.getElementById('app')!;
const text = () => app().textContent ?? '';
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const stateOf = (mode: 'on' | 'off', answering: Record<string, unknown> = {}, over: Record<string, unknown> = {}) =>
  answeringState({ answering: { ...ANSWERING_ON, mode, offOffered: true, ...answering }, chat: true, ...over });

describe('arrow keys, Escape and the switch header reset', () => {
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await flush();
  };
  /** Waits for a condition, with no cap of its own (the case's timeout bounds it). */
  async function until(cond: () => boolean): Promise<boolean> {
    while (!cond()) {
      await flush();
      await sleep(2);
    }
    return cond();
  }
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await sleep(4);
      await advance(0);
    }
  };
  const go = async (hash: string) => {
    location.hash = hash;
    await settle();
  };
  const press = (b: Element) => click(b, () => {});
  const heads = () => [...app().querySelectorAll('.switch-head')] as HTMLElement[];
  const w23Count = () => [...app().querySelectorAll('h2')].filter((n) => n.textContent === SESSION_TITLE).length;
  const continueButtons = () => [...app().querySelectorAll('button')].filter((b) => b.textContent === 'Continue') as HTMLButtonElement[];

  // The router adds listeners to the window and the document on each load; take them away after each test.
  const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
  let realWindowAdd: typeof window.addEventListener;
  let realDocAdd: typeof document.addEventListener;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(T0);
    (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
    resetVisitKey();
    resetCardState();
    resetSwitchState();
    resetHoldState();
    document.body.replaceChildren(document.createElement('main'));
    document.body.firstElementChild!.id = 'app';
    location.hash = '#/';
    setVisibility('visible');
    realWindowAdd = window.addEventListener.bind(window);
    realDocAdd = document.addEventListener.bind(document);
    vi.spyOn(window, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
      if (t === 'hashchange') added.push([window, t, l]);
      realWindowAdd(t, l, o);
    }) as any);
    vi.spyOn(document, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
      const capture = o === true || (typeof o === 'object' && o !== null && o.capture === true);
      if (l !== undefined && !capture && (t === 'visibilitychange' || t === 'keydown')) added.push([document, t, l]);
      realDocAdd(t, l, o);
    }) as any);
  });
  afterEach(() => {
    closeMenu();
    plugSwitch(null);
    plugAnswering(null);
    useAnswering(null);
    resetCardLines();
    resetCardState();
    resetSwitchState();
    resetHoldState();
    resetVisitKey();
    vi.restoreAllMocks();
    for (const [target, t, l] of added.splice(0)) target.removeEventListener(t, l);
    setVisibility('visible');
    useIdbFactory(null);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const realSlots = (broken = false) => SLOTS.map((s) => (s === holdSlot ? {} : broken && s === registerSlot ? { screens: { register: () => 'not a node' } } : s));

  /** Plugs a fresh switch fake, optionally keeps a device key of this window, and loads the page on a hash over the real slots. */
  async function page(hash: string, state: unknown, o: { keep?: string; broken?: boolean } = {}) {
    const f2 = await fakeDeps();
    useAnswering(f2.deps);
    const f = await switchDeps();
    f.deps.answeringChanged = answeringChanged;
    if (o.keep !== undefined) {
      const made = await deviceKeyMake();
      expect(await made!.keep(o.keep)).toBe(true);
    }
    plugSwitch(f.deps as any);
    const feed = { state };
    location.hash = hash;
    const fetcher = async (url: string) => ok(url === '/api/state' ? feed.state : {});
    const handle = await load(fetcher as any, undefined, realSlots(o.broken === true) as any);
    await settle();
    return { ...f, handle, feed };
  }

  // ---- keys ----

  type KeyOpts = { alt?: boolean; ctrl?: boolean; meta?: boolean; shift?: boolean; composing?: boolean; prevented?: boolean };
  /** A real keydown on `target`, bubbling and cancelable. */
  function key(target: Element | Document, k: string, o: KeyOpts = {}) {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, altKey: o.alt === true, ctrlKey: o.ctrl === true, metaKey: o.meta === true, shiftKey: o.shift === true });
    if (o.composing === true) Object.defineProperty(e, 'isComposing', { value: true });
    if (o.prevented === true) target.addEventListener('keydown', (ev) => ev.preventDefault(), { once: true });
    target.dispatchEvent(e);
    return e;
  }
  const onCard = () => app().querySelector('article.run-card')!;
  const runPage = async (hash: string) => {
    const p = await page(hash, stateOf('on'));
    expect(await until(() => app().querySelector('article.run-card') !== null)).toBe(true);
    return p;
  };
  const hrefOf = (sel: string) => app().querySelector(sel)!.getAttribute('href')!;
  const SECOND = '#/run/alpha/v2-tap';
  const FIRST = '#/run/alpha/v2-confirm';

  describe('arrow keys', () => {
    it('ArrowRight on a run card goes to the next link, and ArrowLeft to the back link', async () => {
      await runPage(SECOND);
      const next = hrefOf('a.run-next');
      const back = hrefOf('a.run-back');
      expect(next).not.toBe(back);
      key(onCard(), 'ArrowRight');
      expect(location.hash).toBe(next);
      await go(SECOND);
      expect(await until(() => app().querySelector('article.run-card') !== null)).toBe(true);
      key(onCard(), 'ArrowLeft');
      expect(location.hash).toBe(back);
    });

    it('ArrowLeft with a disabled Back does nothing, and ArrowRight still goes on', async () => {
      await runPage(FIRST);
      expect(app().querySelector('span.run-back[aria-disabled="true"]')).not.toBeNull();
      key(onCard(), 'ArrowLeft');
      expect(location.hash).toBe(FIRST);
      key(onCard(), 'ArrowRight');
      expect(location.hash).toBe(hrefOf('a.run-next'));
    });

    const NOT_PLAIN: [string, KeyOpts][] = [
      ['Alt down', { alt: true }],
      ['Ctrl down', { ctrl: true }],
      ['Meta down', { meta: true }],
      ['Shift down', { shift: true }],
      ['composing', { composing: true }],
      ['preventDefault already called', { prevented: true }],
    ];
    it.each(NOT_PLAIN)('does nothing with %s, and the plain key still moves', async (_name, o) => {
      await runPage(SECOND);
      const next = hrefOf('a.run-next');
      key(onCard(), 'ArrowRight', o);
      expect(location.hash).toBe(SECOND);
      key(onCard(), 'ArrowLeft', o);
      expect(location.hash).toBe(SECOND);
      key(onCard(), 'ArrowRight');
      expect(location.hash).toBe(next);
    });

    const FIELDS: [string, () => HTMLElement][] = [
      ['an input', () => document.createElement('input')],
      ['a textarea', () => document.createElement('textarea')],
      ['a contenteditable', () => {
        const d = document.createElement('div');
        d.setAttribute('contenteditable', 'true');
        return d;
      }],
    ];
    it.each(FIELDS)('does nothing when the target is %s, and the card still moves', async (_name, make) => {
      await runPage(SECOND);
      const next = hrefOf('a.run-next');
      const field = make();
      app().append(field);
      key(field, 'ArrowRight');
      expect(location.hash).toBe(SECOND);
      key(field, 'ArrowLeft');
      expect(location.hash).toBe(SECOND);
      key(onCard(), 'ArrowRight');
      expect(location.hash).toBe(next);
    });

    it('an arrow where no run head is drawn does nothing: Home and an item sheet', async () => {
      await page('#/', stateOf('on'));
      key(document.body, 'ArrowRight');
      key(document.body, 'ArrowLeft');
      expect(location.hash).toBe('#/');
      await go('#/item/v2-confirm');
      expect(await until(() => app().querySelector('article.sheet') !== null)).toBe(true);
      key(app().querySelector('article.sheet')!, 'ArrowRight');
      key(app().querySelector('article.sheet')!, 'ArrowLeft');
      expect(location.hash).toBe('#/item/v2-confirm');
      await go(SECOND);
      expect(await until(() => app().querySelector('article.run-card') !== null)).toBe(true);
      const next = hrefOf('a.run-next');
      expect(next).not.toBe(SECOND);
      key(onCard(), 'ArrowRight');
      expect(location.hash).toBe(next);
    });

    it('on the run\'s end screen, ArrowLeft follows the head\'s Back link to the last card, and ArrowRight (Next disabled) does nothing', async () => {
      const END = '#/run/alpha/%23end';
      await page(END, stateOf('on'));
      expect(await until(() => app().querySelector('header.run-head a.run-back') !== null)).toBe(true);
      expect(app().querySelector('header.run-head span.run-next[aria-disabled="true"]')).not.toBeNull();
      expect(app().querySelector('article.run-card')).toBeNull();
      const back = hrefOf('header.run-head a.run-back');
      expect(back).toBe(SECOND);
      key(document.body, 'ArrowRight');
      expect(location.hash).toBe(END);
      key(document.body, 'ArrowLeft');
      expect(location.hash).toBe(back);
    });

    it.each(['ArrowLeft', 'ArrowRight'])('%s pressed with focus in More\'s menu closes it, leaves the hash, and puts focus back on More', async (k) => {
      await runPage(SECOND);
      const more = app().querySelector('.menu-more') as HTMLElement;
      more.focus();
      press(more);
      expect(app().querySelector('.menu')).not.toBeNull();
      expect(app().querySelector('.menu')!.contains(document.activeElement)).toBe(true);
      key((document.activeElement as Element) ?? document.body, k);
      expect(app().querySelector('.menu')).toBeNull();
      expect(location.hash).toBe(SECOND);
      expect(document.activeElement).toBe(more);
    });

    it.each(['ArrowLeft', 'ArrowRight'])('%s with More\'s menu open closes the menu and the hash does not change; with it closed it moves', async (k) => {
      await runPage(SECOND);
      const more = app().querySelector('.menu-more')!;
      press(more);
      expect(app().querySelector('.menu')).not.toBeNull();
      key(onCard(), k);
      expect(app().querySelector('.menu')).toBeNull();
      expect(location.hash).toBe(SECOND);
      key(onCard(), k);
      expect(location.hash).toBe(hrefOf(k === 'ArrowRight' ? 'a.run-next' : 'a.run-back'));
    });
  });

  describe('Escape', () => {
    const closeHref = () => app().querySelector('article.sheet a.close')!.getAttribute('href')!;
    const sheetPage = async (hash: string) => {
      const p = await page(hash, stateOf('on'));
      expect(await until(() => app().querySelector('article.sheet') !== null)).toBe(true);
      return p;
    };

    it('on an item sheet it moves to the close href', async () => {
      await sheetPage('#/item/v2-confirm');
      const to = closeHref();
      expect(to).not.toBe('#/item/v2-confirm');
      key(app().querySelector('article.sheet')!, 'Escape');
      expect(location.hash).toBe(to);
    });

    it('on a chat sheet it moves to the close href', async () => {
      await sheetPage('#/chat/v2-confirm');
      const to = closeHref();
      expect(to).not.toBe('#/chat/v2-confirm');
      key(app().querySelector('article.sheet')!, 'Escape');
      expect(location.hash).toBe(to);
    });

    it('with the menu open it closes only the menu, and a second Escape closes the sheet', async () => {
      await sheetPage('#/item/v2-confirm');
      const to = closeHref();
      press(app().querySelector('.menu-more')!);
      expect(app().querySelector('.menu')).not.toBeNull();
      key(document.activeElement ?? document.body, 'Escape');
      expect(app().querySelector('.menu')).toBeNull();
      expect(location.hash).toBe('#/item/v2-confirm');
      key(app().querySelector('article.sheet')!, 'Escape');
      expect(location.hash).toBe(to);
    });

    it('in a chat textarea holding text it does nothing; with an empty one it closes the sheet', async () => {
      await sheetPage('#/chat/v2-confirm');
      const to = closeHref();
      const field = app().querySelector('textarea')!;
      field.value = 'a note';
      key(field, 'Escape');
      expect(location.hash).toBe('#/chat/v2-confirm');
      field.value = '';
      key(field, 'Escape');
      expect(location.hash).toBe(to);
    });

    const NOT_PLAIN: [string, KeyOpts][] = [
      ['composing', { composing: true }],
      ['preventDefault already called', { prevented: true }],
    ];
    it.each(NOT_PLAIN)('does nothing when %s, and the plain Escape closes the sheet', async (_name, o) => {
      await sheetPage('#/item/v2-confirm');
      const to = closeHref();
      const sheet = app().querySelector('article.sheet')!;
      key(sheet, 'Escape', o);
      expect(location.hash).toBe('#/item/v2-confirm');
      key(sheet, 'Escape');
      expect(location.hash).toBe(to);
    });

    it('with no sheet (Home) nothing happens', async () => {
      await page('#/', stateOf('on'));
      key(document.body, 'Escape');
      expect(location.hash).toBe('#/');
      await go('#/item/v2-confirm');
      expect(await until(() => app().querySelector('article.sheet') !== null)).toBe(true);
      const to = closeHref();
      key(app().querySelector('article.sheet')!, 'Escape');
      expect(location.hash).toBe(to);
    });

    it('on the confirmation screen and on a run card it does nothing', async () => {
      await page('#/confirm/v2-confirm/option-2', stateOf('on'));
      expect(await until(() => app().querySelector('[data-screen="confirm"]') !== null)).toBe(true);
      expect(app().querySelector('article.sheet')).toBeNull();
      key(app().querySelector('[data-screen="confirm"]')!, 'Escape');
      expect(location.hash).toBe('#/confirm/v2-confirm/option-2');
      await go(SECOND);
      expect(await until(() => app().querySelector('article.run-card') !== null)).toBe(true);
      key(onCard(), 'Escape');
      expect(location.hash).toBe(SECOND);
      await go('#/item/v2-confirm');
      expect(await until(() => app().querySelector('article.sheet') !== null)).toBe(true);
      const to = closeHref();
      key(app().querySelector('article.sheet')!, 'Escape');
      expect(location.hash).toBe(to);
    });
  });

  describe('the switch header after an unreachable draw', () => {
    it('a slot list whose switch entry has no header, or whose header throws, still draws the unreachable page', async () => {
      const f2 = await fakeDeps();
      useAnswering(f2.deps);
      const feed = { state: stateOf('on') };
      const fetcher = async (url: string) => ok(url === '/api/state' ? feed.state : {});
      for (const entry of [{}, { header: () => { throw new Error('header broke'); } }]) {
        const slots = SLOTS.map((s) => (s === holdSlot ? {} : s === registerSlot ? { screens: { register: () => 'not a node' } } : s === SLOTS[5] ? entry : s));
        location.hash = '#/register';
        document.getElementById('app')!.replaceChildren();
        await load(fetcher as any, undefined, slots as any);
        await settle();
        expect(text()).toContain("Can't reach the dashboard right now.");
      }
    });

    it('a draw whose render threw leaves W23 to come back with a fresh 600 ms guard', async () => {
      const w23 = () => page('#/', stateOf('off', { switchFrom: FROM }), { keep: FROM, broken: true });
      await w23();
      expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
      await settle();
      await advance(700);
      expect(tapOk()).toBe(true);
      // a draw whose screen render throws: the unreachable page replaces the page
      await go('#/register');
      expect(await until(() => text().includes("Can't reach the dashboard right now."))).toBe(true);
      expect(w23Count()).toBe(0);
      // a good draw: W23 comes back, and what is under it takes no tap for a fresh 600 ms
      await go('#/');
      expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
      await settle();
      expect(heads().length).toBe(1);
      expect(tapOk()).toBe(false);
      press(continueButtons()[0]!);
      expect(w23Count()).toBe(1);
      await advance(599);
      press(continueButtons()[0]!);
      expect(w23Count()).toBe(1);
      await advance(1);
      press(continueButtons()[0]!);
      expect(w23Count()).toBe(0);
    });
  });
});

describe('the motion curves', () => {
  type Call = { node: Element; keyframes: any[]; options: any; anim: any };
  let calls: Call[] = [];
  let reduced = false;
  const realAnimate = Element.prototype.animate;
  const settleAnim = () => {
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const finished = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    finished.catch(() => {});
    let done = false;
    return {
      finished,
      finish() {
        if (!done) {
          done = true;
          resolve();
        }
      },
      cancel() {
        if (!done) {
          done = true;
          reject(new Error('cancelled'));
        }
      },
    };
  };
  const hashchange = () => window.dispatchEvent(new Event('hashchange'));
  const el = (tag: string, attrs: Record<string, string> = {}, ...kids: (Node | string)[]) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    e.append(...kids);
    return e;
  };
  const card = (id: string) => el('article', { class: 'run-card', 'data-item': id }, el('h2', {}, 'Q ' + id));
  const CARD = 'cubic-bezier(0.32, 0.72, 0, 1)';
  const STRIP = 'cubic-bezier(0.23, 1, 0.32, 1)';

  beforeEach(() => {
    calls = [];
    reduced = false;
    Element.prototype.animate = function (this: Element, keyframes: any, options: any) {
      const anim = settleAnim();
      calls.push({ node: this, keyframes: Array.isArray(keyframes) ? keyframes : [], options, anim });
      return anim as unknown as Animation;
    } as never;
    vi.spyOn(window, 'matchMedia').mockImplementation(((q: string) => ({ matches: reduced && q.includes('prefers-reduced-motion'), media: q, addEventListener() {}, removeEventListener() {} })) as never);
    document.body.replaceChildren(el('main', { id: 'app' }));
    useMotion(realMotion);
  });
  afterEach(async () => {
    for (const c of calls) c.anim.cancel();
    await flush();
    useMotion(null);
    Element.prototype.animate = realAnimate;
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  /** A card move, both halves: the leave at once, the arrival at the hashchange. */
  const cardMove = (kind: 'forward' | 'back') => {
    const a = card('a');
    app().append(a);
    move(kind, a);
    app().replaceChildren(card('b'));
    hashchange();
    expect(calls).toHaveLength(2);
    return calls;
  };

  it('exports the four values, with the spec\'s numbers', () => {
    const m = motion as Record<string, unknown>;
    expect(m.CARD_EASE).toBe(CARD);
    expect(m.CARD_MS).toBe(300);
    expect(m.STRIP_EASE).toBe(STRIP);
    expect(m.STRIP_MS).toBe(200);
  });

  it.each(['forward', 'back'] as const)('%s: the leave and the arrival take the card curve at 300 ms', (kind) => {
    for (const c of cardMove(kind)) {
      expect(c.options.easing).toBe(CARD);
      expect(c.options.duration).toBe(300);
    }
  });

  it.each(['forward', 'back'] as const)('%s with reduced motion: the leave and the arrival take 150 ms on the card curve', (kind) => {
    reduced = true;
    for (const c of cardMove(kind)) {
      expect(c.options.easing).toBe(CARD);
      expect(c.options.duration).toBe(150);
    }
  });

  it('strip-in takes the strip curve at 200 ms', () => {
    const s = el('div', { class: 'strip' });
    app().append(s);
    move('strip-in', s);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.options.easing).toBe(STRIP);
    expect(calls[0]!.options.duration).toBe(200);
  });

  it('strip-out takes the strip curve at 200 ms', () => {
    const s = el('div', { class: 'strip' });
    app().append(s);
    move('strip-out', s);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.options.easing).toBe(STRIP);
    expect(calls[0]!.options.duration).toBe(200);
  });

  it.each(['strip-in', 'strip-out'] as const)('%s with reduced motion takes 150 ms on the strip curve', (kind) => {
    reduced = true;
    const s = el('div', { class: 'strip' });
    app().append(s);
    move(kind, s);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.options.easing).toBe(STRIP);
    expect(calls[0]!.options.duration).toBe(150);
  });
});
