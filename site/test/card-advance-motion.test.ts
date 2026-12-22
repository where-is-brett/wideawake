// @vitest-environment happy-dom
// Card advance: motion, last and separable. The module with a fake `animate`, then the call sites.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { MODES, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, SIG, ID, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { holdAnswer, lineFor, resetCardLines, resetHoldState, startHold, useHold } from '../public/app/answer.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { move, realMotion, useMotion } from '../public/app/motion.js';
import { placeStrip } from '../public/app/view-held.js';
import { CONFIRM_THIS, answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { useNeedsYou } from '../public/app/view-run.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const TAP = 'v2-tap';
const MORE = 'v2-confirm';
const NEXT = 'v2-session';
const GUARD = 600;

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const layer = () => document.querySelector('.motion-layer');
const copies = () => layer()?.children.length ?? 0;

// ---- a fake `animate`: records each call, and can finish, cancel or throw ----

type Fake = { finished: Promise<void>; cancelled: boolean; done: boolean; finish(): void; cancel(): void };
type Call = { node: Element; keyframes: any[]; options: any; anim: Fake; inApp: boolean };
let calls: Call[] = [];
let attempts = 0;
let throwOnAnimate = false;
const realAnimate = Element.prototype.animate;

function makeFake(): Fake {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const finished = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  finished.catch(() => {});
  const a: Fake = {
    finished,
    cancelled: false,
    done: false,
    finish() {
      if (a.done) return;
      a.done = true;
      resolve();
    },
    cancel() {
      if (a.done) return;
      a.done = true;
      a.cancelled = true;
      reject(new Error('cancelled'));
    },
  };
  return a;
}
function installAnimate() {
  Element.prototype.animate = function (this: Element, keyframes: any, options: any) {
    attempts++;
    if (throwOnAnimate) throw new Error('animate failed');
    const anim = makeFake();
    calls.push({ node: this, keyframes: Array.isArray(keyframes) ? keyframes : [], options, anim, inApp: app().contains(this) });
    return anim as unknown as Animation;
  } as never;
}
const finishAll = async () => {
  for (const c of calls) c.anim.finish();
  await flush();
};
const hashchange = () => window.dispatchEvent(new Event('hashchange'));
let reduced = false;

/** A plain element, ids allowed (the page's own `h` refuses them). */
const el = (tag: string, attrs: Record<string, string> = {}, ...kids: (Node | string)[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
const card = (id: string) => el('article', { class: 'run-card', 'data-item': id }, el('h2', { class: 'question', id: 'q-' + id }, 'Q ' + id), el('button', { type: 'button', id: 'b-' + id }, 'Yes'));

beforeEach(() => {
  calls = [];
  attempts = 0;
  throwOnAnimate = false;
  reduced = false;
  installAnimate();
  vi.spyOn(window, 'matchMedia').mockImplementation(((q: string) => ({ matches: reduced && q.includes('prefers-reduced-motion'), media: q, addEventListener() {}, removeEventListener() {} })) as never);
  document.body.replaceChildren(el('main', { id: 'app' }));
  useMotion(null);
});
afterEach(async () => {
  // Whatever a case left running ends, so no run leaks into the next.
  for (const c of calls) c.anim.cancel();
  await flush();
  useMotion(null);
  Element.prototype.animate = realAnimate;
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('motion, with a fake animate', () => {
  const plug = () => useMotion(realMotion);

  it('layer empty after finish', async () => {
    plug();
    const a = card('a');
    app().append(a);
    move('forward', a);
    expect(copies()).toBe(1);
    app().replaceChildren(card('b'));
    hashchange();
    await finishAll();
    expect(copies()).toBe(0);
  });

  it('layer empty after cancel', async () => {
    plug();
    const a = card('a');
    app().append(a);
    move('forward', a);
    expect(copies()).toBe(1);
    for (const c of calls) c.anim.cancel();
    await flush();
    expect(copies()).toBe(0);
  });

  it('layer empty after a throwing animate, and nothing thrown', async () => {
    plug();
    throwOnAnimate = true;
    const a = card('a');
    app().append(a);
    expect(() => move('forward', a)).not.toThrow();
    await flush();
    expect(attempts).toBeGreaterThan(0);
    expect(copies()).toBe(0);
  });

  it('copy has no id, is aria-hidden and inert, takes no pointer', () => {
    plug();
    const a = card('a');
    app().append(a);
    move('forward', a);
    const copy = layer()!.firstElementChild as HTMLElement;
    expect(copy).toBeTruthy();
    expect(copy.getAttribute('data-item')).toBe('a');
    expect(copy.hasAttribute('id')).toBe(false);
    expect(copy.querySelectorAll('[id]')).toHaveLength(0);
    expect(copy.getAttribute('aria-hidden')).toBe('true');
    expect(copy.hasAttribute('inert')).toBe(true);
    expect(copy.style.pointerEvents).toBe('none');
    // The source is left alone.
    expect(a.querySelectorAll('[id]')).toHaveLength(2);
    expect(a.hasAttribute('inert')).toBe(false);
    expect(layer()!.parentElement).toBe(document.body);
  });

  it('forward: the copy leaves left, then the live new card rises, with transform and opacity only', async () => {
    plug();
    const a = card('a');
    app().append(a);
    move('forward', a);
    expect(calls).toHaveLength(1);
    const leave = calls[0]!;
    expect(leave.node).toBe(layer()!.firstElementChild);
    const last = leave.keyframes[leave.keyframes.length - 1];
    expect(last.transform).toBe('translateX(-100%)');
    expect(last.opacity).toBe(0);
    expect(leave.options.duration).toBe(300);
    expect(leave.options.easing).toBe('cubic-bezier(0.32, 0.72, 0, 1)');
    app().replaceChildren(card('b'));
    hashchange();
    const rise = calls[1]!;
    expect(rise.node).toBe(app().querySelector('article.run-card'));
    expect(rise.keyframes[0].transform).toBe('translateY(12px) scale(0.97)');
    expect(rise.options.duration).toBe(300);
    for (const c of calls) for (const f of c.keyframes) expect(Object.keys(f).filter((k) => k !== 'offset' && k !== 'easing').sort().every((k) => k === 'transform' || k === 'opacity')).toBe(true);
  });

  it('back: the restored card comes in from the left while the copy settles into the peek place', async () => {
    plug();
    const a = card('a');
    app().append(a);
    move('back', a);
    const settle = calls[0]!;
    const end = settle.keyframes[settle.keyframes.length - 1];
    expect(end.transform).toBe('translateY(12px) scale(0.97)');
    expect(end.opacity).toBe(0);
    app().replaceChildren(card('b'));
    hashchange();
    const back = calls[1]!;
    expect(back.node).toBe(app().querySelector('article.run-card'));
    expect(back.keyframes[0].transform).toBe('translateX(-100%)');
  });

  it('Undo mid-leave starts from the live transform', async () => {
    plug();
    const a = card('a');
    app().append(a);
    move('forward', a);
    const copy = layer()!.firstElementChild as HTMLElement;
    copy.style.transform = 'translateX(-40px)';
    copy.style.opacity = '0.5';
    const b = card('b');
    app().replaceChildren(b);
    move('back', b);
    expect(calls[0]!.anim.cancelled).toBe(true);
    const second = calls[1]!;
    expect(second.keyframes[0].transform).toBe('translateX(-40px)');
    expect(String(second.keyframes[0].opacity)).toBe('0.5');
    // One copy only, still in the layer, and the cancel of the first did not take it away.
    await flush();
    expect(copies()).toBe(1);
    app().replaceChildren(card('c'));
    hashchange();
    await finishAll();
    expect(copies()).toBe(0);
  });

  it('reduced motion animates opacity only', async () => {
    reduced = true;
    plug();
    const a = card('a');
    app().append(a);
    move('forward', a);
    app().replaceChildren(card('b'));
    hashchange();
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const c of calls) {
      expect(c.options.duration).toBe(150);
      for (const f of c.keyframes) expect(Object.keys(f).filter((k) => k !== 'offset' && k !== 'easing')).toEqual(['opacity']);
    }
    const strip = h('div', { class: 'hold-strip' }, 'x');
    app().prepend(strip);
    calls = [];
    move('strip-in', strip);
    expect(calls).toHaveLength(1);
    for (const f of calls[0]!.keyframes) expect(Object.keys(f).filter((k) => k !== 'offset' && k !== 'easing')).toEqual(['opacity']);
  });

  it("strip rises only as #app's child under 1024 px", () => {
    plug();
    const keys = (c: Call) => Object.keys(c.keyframes[0]).filter((k) => k !== 'offset' && k !== 'easing').sort();
    // Under 1024 px, #app's own child: it rises.
    vi.stubGlobal('innerWidth', 500);
    const strip = h('div', { class: 'hold-strip' }, 'x');
    app().prepend(strip);
    move('strip-in', strip);
    expect(calls).toHaveLength(1);
    expect(keys(calls[0]!)).toContain('transform');
    expect(calls[0]!.keyframes[0].transform).toBe('translateY(100%)');
    expect(calls[0]!.options.duration).toBe(200);
    // Under 1024 px, inside an answer bar: it fades.
    calls = [];
    const bar = h('div', { class: 'answer-bar' });
    const inner = h('div', { class: 'hold-strip' }, 'y');
    bar.append(inner);
    app().append(bar);
    move('strip-in', inner);
    expect(keys(calls[0]!)).toEqual(['opacity']);
    // From 1024 px up, #app's own child: it fades.
    calls = [];
    vi.stubGlobal('innerWidth', 1280);
    move('strip-in', strip);
    expect(keys(calls[0]!)).toEqual(['opacity']);
    vi.unstubAllGlobals();
  });

  it('strip-out copies the strip into the layer and the copy is removed on finish', async () => {
    plug();
    vi.stubGlobal('innerWidth', 500);
    const strip = el('div', { class: 'hold-strip', id: 'strip-id' }, 'x');
    app().prepend(strip);
    move('strip-out', strip);
    expect(copies()).toBe(1);
    const copy = layer()!.firstElementChild as HTMLElement;
    expect(copy.hasAttribute('id')).toBe(false);
    expect(copy.getAttribute('aria-hidden')).toBe('true');
    expect(calls[0]!.keyframes[calls[0]!.keyframes.length - 1].transform).toBe('translateY(100%)');
    await finishAll();
    expect(copies()).toBe(0);
    vi.unstubAllGlobals();
  });

  it('no animate, no layer, nothing thrown', async () => {
    plug();
    delete (Element.prototype as any).animate;
    const a = card('a');
    app().append(a);
    expect(() => move('forward', a)).not.toThrow();
    expect(() => move('back', a)).not.toThrow();
    expect(() => move('strip-in', a)).not.toThrow();
    expect(() => move('strip-out', a)).not.toThrow();
    hashchange();
    await flush();
    expect(layer()).toBeNull();
  });

  it('unplugged, move does nothing and throws nothing', () => {
    const a = card('a');
    app().append(a);
    expect(() => move('forward', a)).not.toThrow();
    expect(attempts).toBe(0);
    expect(layer()).toBeNull();
  });

  it('a router draw mid-motion leaves the layer', async () => {
    plug();
    const a = card('a');
    app().append(a);
    move('forward', a);
    const copy = layer()!.firstElementChild;
    expect(copy).toBeTruthy();
    // Redraws replace #app's children.
    app().replaceChildren(card('b'));
    app().replaceChildren(card('c'));
    expect(layer()!.firstElementChild).toBe(copy);
    expect(copy!.isConnected).toBe(true);
  });

  it("the new card is animated after the router's draw, not before", async () => {
    plug();
    const order: string[] = [];
    // The router's own listener, added first: it draws at once.
    window.addEventListener('hashchange', () => {
      order.push('draw');
      app().replaceChildren(card('b'));
    }, { once: true });
    const a = card('a');
    app().append(a);
    move('forward', a);
    const before = calls.length;
    expect(calls.every((c) => !(c.node as HTMLElement).matches('#app *'))).toBe(true);
    hashchange();
    expect(order).toEqual(['draw']);
    expect(calls.length).toBe(before + 1);
    const rise = calls[calls.length - 1]!;
    expect(rise.inApp).toBe(true);
    expect((rise.node as HTMLElement).getAttribute('data-item')).toBe('b');
    expect(rise.node).toBe(app().querySelector('article.run-card'));
    // The card he left is not animated again.
    expect(calls.some((c) => c.node === a)).toBe(false);
  });

  it('the end card is animated when the draw is the end screen', async () => {
    plug();
    const a = card('a');
    app().append(a);
    move('forward', a);
    app().replaceChildren(h('section', { class: 'card run-end' }, h('h2', { class: 'run-end-title' }, 'done')));
    hashchange();
    expect(calls[calls.length - 1]!.node).toBe(app().querySelector('.run-end'));
  });

  it('a copy left by a hashchange that never comes is removed after 1 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    plug();
    const a = card('a');
    app().append(a);
    move('forward', a);
    expect(copies()).toBe(1);
    await vi.advanceTimersByTimeAsync(900);
    expect(copies()).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    await flush();
    expect(copies()).toBe(0);
    // The listener is gone: a late hashchange animates nothing more.
    const before = calls.length;
    app().replaceChildren(card('b'));
    hashchange();
    expect(calls.length).toBe(before);
  });

  it('a hashchange that comes in time cancels the 1 s wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    plug();
    const a = card('a');
    app().append(a);
    move('forward', a);
    app().replaceChildren(card('b'));
    hashchange();
    await vi.advanceTimersByTimeAsync(1200);
    await flush();
    // The animations have not finished, and the copy is still its own animation's to remove.
    expect(copies()).toBe(1);
    await finishAll();
    expect(copies()).toBe(0);
  });
});

// ---- a cancelled animation rejects its `finished`; no animation the motion starts may leave that unhandled ----

type Strict = { finished: Promise<void>; cancelled: boolean; done: boolean; finish(): void; cancel(): void; addEventListener(): void; removeEventListener(): void };

/** Like a real Animation: `finished` rejects with an AbortError on cancel, and nothing here handles it. */
function makeStrict(): Strict {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const finished = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const a: Strict = {
    finished,
    cancelled: false,
    done: false,
    finish() {
      if (a.done) return;
      a.done = true;
      resolve();
    },
    cancel() {
      if (a.done) return;
      a.done = true;
      a.cancelled = true;
      const e = new Error('The animation was canceled.');
      e.name = 'AbortError';
      reject(e);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return a;
}

describe.each([false, true])('a cancelled animation leaves no unhandled rejection, reduced motion %s', (isReduced) => {
  let strict: Strict[] = [];
  beforeEach(() => {
    strict = [];
    reduced = isReduced;
    Element.prototype.animate = function () {
      const a = makeStrict();
      strict.push(a);
      return a as unknown as Animation;
    } as never;
    useMotion(realMotion);
  });

  /**
   * Runs the body, then lets microtasks and two macrotasks go by (Node reports an unhandled rejection after the
   * microtasks of a tick drain), and returns every unhandled rejection Node reported meanwhile.
   */
  async function rejectionsDuring(body: () => void | Promise<void>): Promise<unknown[]> {
    const seen: unknown[] = [];
    const on = (reason: unknown) => {
      seen.push(reason);
    };
    process.on('unhandledRejection', on);
    try {
      await body();
      await flush();
      await new Promise<void>((r) => setImmediate(r));
      await new Promise<void>((r) => setImmediate(r));
    } finally {
      process.off('unhandledRejection', on);
    }
    return seen;
  }

  it('the leave ends after the new card was drawn: the incoming card animation is cancelled quietly', async () => {
    const a = card('a');
    app().append(a);
    const seen = await rejectionsDuring(async () => {
      move('forward', a);
      app().replaceChildren(card('b'));
      hashchange();
      expect(strict).toHaveLength(2);
      strict[0]!.finish();
      await flush();
      expect(strict[1]!.cancelled).toBe(true);
      expect(copies()).toBe(0);
    });
    expect(seen).toEqual([]);
  });

  it('a second move cancels the first run, and its incoming card animation, quietly', async () => {
    const a = card('a');
    app().append(a);
    const seen = await rejectionsDuring(async () => {
      move('forward', a);
      const b = card('b');
      app().replaceChildren(b);
      hashchange();
      expect(strict).toHaveLength(2);
      move('back', b);
      expect(strict[1]!.cancelled).toBe(true);
      for (const s of strict) s.finish();
      await flush();
    });
    expect(seen).toEqual([]);
  });

  it('an incoming card animation that is cancelled from outside is quiet too', async () => {
    const a = card('a');
    app().append(a);
    const seen = await rejectionsDuring(async () => {
      move('forward', a);
      app().replaceChildren(card('b'));
      hashchange();
      strict[1]!.cancel();
      await flush();
      for (const s of strict) s.finish();
    });
    expect(seen).toEqual([]);
  });

  it('a strip-in animation that is cancelled from outside is quiet', async () => {
    const strip = h('div', { class: 'hold-strip' }, 'x');
    app().prepend(strip);
    const seen = await rejectionsDuring(async () => {
      move('strip-in', strip);
      expect(strict).toHaveLength(1);
      strict[0]!.cancel();
      await flush();
    });
    expect(seen).toEqual([]);
  });
});

describe('placeStrip calls the strip moves', () => {
  const spy = () => {
    const m = vi.fn();
    useMotion({ move: m });
    return m;
  };

  it('strip-in when a strip appears, nothing when it is put again after a draw, strip-out when it goes', () => {
    placeStrip(null);
    const m = spy();
    const strip = h('div', { class: 'hold-strip' }, 'x');
    placeStrip(strip);
    expect(m).toHaveBeenCalledTimes(1);
    expect(m).toHaveBeenLastCalledWith('strip-in', strip);
    // A router draw replaces #app's children; the same strip is put back.
    app().replaceChildren();
    placeStrip(strip);
    expect(m).toHaveBeenCalledTimes(1);
    // Taken away while in the page.
    placeStrip(null);
    expect(m).toHaveBeenCalledTimes(2);
    expect(m).toHaveBeenLastCalledWith('strip-out', strip);
    expect(app().querySelector('.hold-strip')).toBeNull();
  });

  it('a strip swapped for another strip moves nothing', () => {
    placeStrip(null);
    const first = h('div', { class: 'hold-strip' }, 'a');
    placeStrip(first);
    const m = spy();
    const second = h('div', { class: 'hold-strip' }, 'b');
    placeStrip(second);
    expect(m).not.toHaveBeenCalled();
    placeStrip(null);
  });
});

// ---- the call sites, through the router ----

describe.each(MODES)('the card moves call motion, $mode', (m: Mode) => {
  let idb: ReturnType<typeof fakeIdb>;
  let net: ReturnType<typeof fakeFetch>;
  let stateNow: any;
  let handle: { refresh: () => Promise<void> } | null = null;
  const added: [EventTarget, string, any][] = [];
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
  const go = async (hash: string) => {
    if (location.hash === hash) return;
    const changed = hashChanged();
    location.hash = hash;
    await changed;
    await advance(0);
  };
  const drawnItem = () => app().querySelector('[data-item]')?.getAttribute('data-item') ?? null;
  const cardOf = () => app().querySelector('article.run-card') as HTMLElement | null;
  const onState = () => answeringState({ chat: true, holds: [], answering: { ...ANSWERING_ON, mode: m.mode } });
  const start = async (opened: string[], plugHold = true) => {
    if (plugHold) useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
    const f = await fakeDeps({
      current: { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: opened.map((id, i) => fullPreparedFor(itemById(id), m, i + 1)),
      signs: opened.map(() => SIG),
    });
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
    useAnswering(f.deps);
    handle = await load(loader, () => {}, withHold());
    await advance(0);
  };
  const answerTap = async () => {
    await advance(GUARD);
    press(confirmButton());
    const changed = hashChanged();
    await changed;
    await advance(0);
  };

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
    useNeedsYou(null);
    handle = null;
    idb = fakeIdb();
    useIdbFactory(idb.factory);
    net = fakeFetch();
    vi.stubGlobal('fetch', net.fetcher);
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    stateNow = onState();
    await go('#/');
  });
  afterEach(() => {
    resetAnnouncerForTests();
    resetHoldState();
    useHold(null);
    useMotion(null);
    resetCardState();
    resetCardLines();
    useNeedsYou(null);
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
    setVisibility('visible');
    useIdbFactory(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('the Confirm move calls forward with the leaving card, just before the hash changes', async () => {
    const spy = vi.fn();
    const seen: string[] = [];
    useMotion({
      move: (kind, node) => {
        spy(kind, node);
        seen.push(location.hash);
      },
    });
    await start([TAP, NEXT]);
    await go('#/run/v2-tap');
    const leaving = cardOf()!;
    await answerTap();
    const forwards = spy.mock.calls.filter((c) => c[0] === 'forward');
    expect(forwards).toHaveLength(1);
    expect((forwards[0]![1] as Element).getAttribute('data-item')).toBe(TAP);
    expect((forwards[0]![1] as Element).tagName).toBe('ARTICLE');
    expect(seen[spy.mock.calls.findIndex((c) => c[0] === 'forward')]).toBe('#/run/v2-tap');
    expect(drawnItem()).not.toBe(TAP);
    expect(leaving.getAttribute('data-item')).toBe(TAP);
  });

  it("the confirm move calls forward with the confirmation screen's card", async () => {
    const spy = vi.fn();
    const seen: string[] = [];
    useMotion({
      move: (kind, node) => {
        spy(kind, node);
        seen.push(location.hash);
      },
    });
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
    const forwards = spy.mock.calls.filter((c) => c[0] === 'forward');
    expect(forwards).toHaveLength(1);
    expect((forwards[0]![1] as Element).getAttribute('data-screen')).toBe('confirm');
    expect(seen[spy.mock.calls.findIndex((c) => c[0] === 'forward')]).toBe('#/confirm/v2-confirm/proposed');
    expect(drawnItem()).toBe(TAP);
  });

  it('the strip Undo move calls back with the card he is leaving', async () => {
    const spy = vi.fn();
    useMotion({ move: (kind, node) => spy(kind, node) });
    await start([MORE, TAP]);
    await go('#/run/v2-confirm');
    expect(await holdAnswer({ item: MORE, key: 'proposed', session: ID(900), signature: SIG, answer: fullPreparedFor(itemById(MORE), m, 1) as any })).toEqual({ ok: true });
    await advance(0);
    await go('#/run/v2-tap');
    await advance(GUARD);
    spy.mockClear();
    const undo = buttonIn(app().querySelector('.hold-strip')!, 'Undo');
    const changed = hashChanged();
    press(undo);
    await changed;
    await advance(0);
    expect(drawnItem()).toBe(MORE);
    const backs = spy.mock.calls.filter((c) => c[0] === 'back');
    expect(backs).toHaveLength(1);
    expect((backs[0]![1] as Element).getAttribute('data-item')).toBe(TAP);
  });

  it('a Not now move calls no motion', async () => {
    const spy = vi.fn();
    useMotion({ move: (kind, node) => spy(kind, node) });
    await start([TAP, NEXT]);
    await go('#/run/v2-tap');
    await advance(GUARD);
    await openMore();
    const notNow = buttonIn(app(), 'Not now');
    expect(notNow).toBeTruthy();
    const changed = hashChanged();
    press(notNow);
    await changed;
    await advance(0);
    expect(drawnItem()).not.toBe(TAP);
    expect(spy.mock.calls.filter((c) => c[0] === 'forward' || c[0] === 'back')).toEqual([]);
  });

  it('focus still lands on the new card with motion plugged, and the copy is never focused', async () => {
    installAnimate();
    useMotion(realMotion);
    await start([TAP, NEXT]);
    await go('#/run/v2-tap');
    await answerTap();
    expect(drawnItem()).not.toBe(TAP);
    // Motion ran: a copy is in the layer, inert.
    const copy = layer()?.firstElementChild as HTMLElement | undefined;
    expect(copy).toBeTruthy();
    expect(copy!.hasAttribute('inert')).toBe(true);
    expect(document.activeElement).toBe(cardOf());
    expect(document.activeElement?.tagName).toBe('ARTICLE');
    expect(layer()!.contains(document.activeElement)).toBe(false);
    expect(copy!.hasAttribute('tabindex')).toBe(false);
    await finishAll();
    expect(copies()).toBe(0);
  });

  it('startHold plugs the real motion when it plugs the hold', async () => {
    useMotion(null);
    useHold(null);
    startHold(stateNow);
    await advance(0);
    const a = card('a');
    app().replaceChildren(a);
    move('forward', a);
    expect(copies()).toBe(1);
    useHold(null);
  });

  it('startHold leaves motion unplugged when calls are already set', async () => {
    useMotion(null);
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
    startHold(stateNow);
    await advance(0);
    const a = card('a');
    app().replaceChildren(a);
    move('forward', a);
    expect(layer()).toBeNull();
  });
});
