// @vitest-environment happy-dom
// A touch swipe on a run card moves to the card the chevrons go to. It never records, undoes, puts aside or presses.
// The page is driven through the router's `load` on a run card, with the real hold; Pointer Events are synthesised
// (touch, a pointer id, client coordinates). Every time value is the fake clock's.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { heldEntriesForTests, holdAnswer, lineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { answeringChanged, inFlightKey, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { closeMenu } from '../public/app/menu.js';
import { CARD_EASE, CARD_MS, useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';

// Confirm's own calls to confirmTap are watched: each call's key.
const seen = vi.hoisted(() => ({ taps: [] as { key: string }[] }));
vi.mock('../public/app/view-confirm.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../public/app/view-confirm.js')>();
  return {
    ...real,
    confirmTap: (v: any, key: string) => {
      seen.taps.push({ key });
      return real.confirmTap(v, key);
    },
  };
});


const T0 = new Date('2026-12-02T22:00:00Z');
const GUARD = 600;
const ITEM = 'v2-tap';
const NEXT = 'v2-session';
const FIRST = 'v2-confirm';
/** The card's width in the page (happy-dom lays nothing out): a third of it is 100 px. */
const WIDTH = 300;
const MID = 600;
const TOP = 300;

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** The real timer, taken before any case fakes timers: happy-dom fires hashchange from a real 0 ms timer. */
const realSetTimeout = globalThis.setTimeout;
const settle = async (label: string, cond: () => boolean) => {
  for (let rounds = 0; rounds < 50 && !cond(); rounds++) {
    await vi.advanceTimersByTimeAsync(0);
    // Equal-delay real timers run in the order they were set, so a hashchange queued before this round has fired.
    await new Promise((res) => realSetTimeout(res, 0));
  }
  expect(cond(), label).toBe(true);
};
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
const confirm = () => app().querySelector('button.confirm') as HTMLButtonElement | null;
const optionOf = (key: string) => app().querySelector(`.option[data-key="${key}"]`) as HTMLButtonElement;
const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
const states = () => heldEntriesForTests().map((e) => e.state);
const hrefOf = (sel: string) => app().querySelector(sel)?.getAttribute('href') ?? null;
const flightsNow = () => exampleDisplayV2.items.map((i) => i.id).filter((id) => inFlightKey(id) !== null);
let flightsLeft: string[] = [];

// ---- synthesised pointers and clicks ----

/** One Pointer Event, with its id and kind fixed on the event whatever the environment's own class does with them. */
function ptr(type: string, el: EventTarget, x: number, y: number, id: number, kind: string) {
  const Ctor = ((window as any).PointerEvent ?? MouseEvent) as typeof MouseEvent;
  const e = new Ctor(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: id, configurable: true });
  Object.defineProperty(e, 'pointerType', { value: kind, configurable: true });
  Object.defineProperty(e, 'isPrimary', { value: true, configurable: true });
  el.dispatchEvent(e);
}
/** The click the browser sends after a pointerup, on the element at the release point. Returns whether it was left alone. */
function click(el: Element) {
  const e = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
  el.dispatchEvent(e);
  return !e.defaultPrevented;
}
/** A click no pointer made, as some screen readers give it: it counts no presses. Returns whether it was left alone. */
function bareClick(el: Element) {
  const e = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 });
  el.dispatchEvent(e);
  return !e.defaultPrevented;
}
/** Enter on a button: the key, then the click the browser makes of it. Returns whether the click was left alone. */
function enter(el: Element) {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  return bareClick(el);
}
/** A new tap of his own: its press and release on the element, then its click. Returns whether the click was left alone. */
function tap(el: Element, x = MID, y = TOP) {
  ptr('pointerdown', el, x, y, 9, 'touch');
  ptr('pointerup', el, x, y, 9, 'touch');
  return click(el);
}
type Drag = { from?: [number, number]; by: [number, number]; steps?: number; dt?: number; kind?: string; id?: number; on?: Element; up?: boolean };
/**
 * A press on `on` (the card by default), moves of `dt` ms each on the card (the pointer's capture target once a swipe
 * owns it), and a release at the end, unless `up` is false. Returns the point it ended at.
 */
async function drag(card: Element, g: Drag): Promise<[number, number]> {
  const id = g.id ?? 1;
  const kind = g.kind ?? 'touch';
  const [x0, y0] = g.from ?? [MID, TOP];
  const steps = g.steps ?? 5;
  const dt = g.dt ?? 20;
  ptr('pointerdown', g.on ?? card, x0, y0, id, kind);
  let x = x0;
  let y = y0;
  for (let i = 1; i <= steps; i++) {
    await advance(dt);
    x = x0 + (g.by[0] * i) / steps;
    y = y0 + (g.by[1] * i) / steps;
    ptr('pointermove', card, x, y, id, kind);
  }
  if (g.up !== false) ptr('pointerup', card, x, y, id, kind);
  return [x, y];
}
/** A fast swipe well past a third of the card, to the left (Next) or the right (Back). */
const LONG = (dir: -1 | 1): Drag => ({ from: [dir < 0 ? MID : 400, TOP], by: [dir * 150, 0], steps: 5, dt: 20 });
/** A slow short swipe, owned (over 10 px) and far under a third of the card. */
const SHORT = (dir: -1 | 1): Drag => ({ from: [MID, TOP], by: [dir * 40, 0], steps: 4, dt: 150 });
/** How far the card is drawn from its place by the drag, from its `transform`. */
const shift = (card: HTMLElement) => {
  const m = /translateX\((-?[\d.]+)px\)/.exec(card.style.transform);
  return m === null ? 0 : Number(m[1]);
};

describe('a swipe on a run card, with the real hold', () => {
  let idb: ReturnType<typeof fakeIdb>;
  let net: ReturnType<typeof fakeFetch>;
  let stateNow: any;
  let f: Awaited<ReturnType<typeof fakeDeps>>;
  const added: [EventTarget, string, any][] = [];
  const captures: number[] = [];
  let reduced = false;
  const saved: Record<string, PropertyDescriptor | undefined> = {};
  const unload = () => {
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  };
  const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
  const slots = () => [{}, cardSlot, {}, holdSlot, {}, {}];
  const signs = () => f.log.filter((x) => x.startsWith('sign:'));
  const go = async (hash: string) => {
    if (location.hash === hash) return;
    const changed = hashChanged();
    location.hash = hash;
    await changed;
    await advance(0);
  };
  const tapNext = () => {
    const d = structuredClone(exampleDisplayV2) as any;
    d.items.find((i: any) => i.id === NEXT).fields.find((x: any) => x.name === 'by').text = 'tap';
    return d;
  };
  const drawnItem = () => app().querySelector('[data-item]')?.getAttribute('data-item') ?? null;
  const arrivedAt = async (id: string) => {
    await settle(`the card of ${id} is drawn`, () => drawnItem() === id);
    await advance(0);
  };
  /** A refresh with a changed state lands: the router redraws #app, and the run card is a new node. */
  let redraws = 0;
  const redraw = async () => {
    redraws++;
    stateNow = { ...stateNow, receivedAt: `2026-12-02T11:${String(30 + redraws).padStart(2, '0')}:00Z` };
    setVisibility('visible');
    await advance(0);
    await flush();
  };
  const stripUndo = () => (strips()[0] ? ([...strips()[0]!.querySelectorAll('button')] as HTMLButtonElement[]).find((b) => b.textContent === 'Undo') ?? null : null);
  const lineUndo = () => ([...app().querySelectorAll('button')] as HTMLButtonElement[]).find((b) => b.textContent === 'Undo' && b.closest('.hold-strip') === null) ?? null;

  beforeEach(async () => {
    seen.taps = [];
    captures.length = 0;
    reduced = false;
    redraws = 0;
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
    // Pointer capture is recorded: a swipe that owns a gesture asks for it.
    for (const name of ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture']) {
      saved[name] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
      Object.defineProperty(HTMLElement.prototype, name, {
        configurable: true,
        writable: true,
        value: name === 'setPointerCapture' ? (id: number) => void captures.push(id) : () => false,
      });
    }
    saved.matchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (q: string) => ({ matches: reduced && q.includes('prefers-reduced-motion'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    });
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
    await go('#/');
  });
  afterEach(() => {
    const left = flightsNow();
    closeMenu();
    resetHoldState();
    useHold(null);
    resetCardState();
    resetCardLines();
    unload();
    setVisibility('visible');
    useIdbFactory(null);
    for (const [name, d] of Object.entries(saved)) {
      const owner = name === 'matchMedia' ? window : HTMLElement.prototype;
      if (d === undefined) delete (owner as any)[name];
      else Object.defineProperty(owner, name, d);
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    flightsLeft = left;
    expect(flightsLeft, 'no tap left in flight when the case returns').toEqual([]);
  });

  /** The hold and the card plugged, the page on `hash` past the card's own guard, and the card's width given. */
  let releasePasskey: () => void = () => {};
  async function page(hash: string, o: { m?: Mode; session?: boolean; chat?: boolean; hold?: boolean } = {}) {
    const m = o.m ?? MODES[0]!;
    stateNow = answeringState({ chat: o.chat ?? false, display: tapNext(), answering: { ...ANSWERING_ON, mode: m.mode } });
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
    f = await fakeDeps({
      current: o.session === false ? null : { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: [ITEM, NEXT, ITEM, NEXT, ITEM, NEXT].map((id, i) => fullPreparedFor(itemById(id), m, 11 + i)),
      signs: Array.from({ length: 8 }, () => SIG),
    });
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
    if (o.session === false) {
      const realStart = f.deps.visitKey.start;
      f.deps.visitKey.start = (p: unknown, cred: unknown) =>
        realStart(p, cred).then((r: any) => {
          if (r && r.error === undefined) f.setCurrent({ session: ID(900), mode: m.mode, until: m.until });
          return r;
        });
    }
    releasePasskey = () => {};
    if (o.hold === true) {
      // The passkey answers only when the case lets it, so a tap stays in flight for as long as the case wants.
      const real = f.deps.credentials.get;
      f.deps.credentials.get = (opts: unknown) => {
        const p = real(opts);
        return new Promise((resolve, reject) => {
          releasePasskey = () => p.then(resolve, reject);
        });
      };
    }
    useAnswering(f.deps);
    await load(loader, () => {}, slots());
    await advance(0);
    await go(hash);
    await advance(GUARD);
    return card();
  }
  /** The run card on the page, with the width layout would give it. */
  function card() {
    const c = app().querySelector('article.run-card') as HTMLElement;
    expect(c, 'a run card is drawn').toBeTruthy();
    const rect = { left: 0, top: 0, right: WIDTH, bottom: 400, width: WIDTH, height: 400, x: 0, y: 0, toJSON: () => ({}) };
    Object.defineProperty(c, 'offsetWidth', { value: WIDTH, configurable: true });
    Object.defineProperty(c, 'clientWidth', { value: WIDTH, configurable: true });
    c.getBoundingClientRect = () => rect as DOMRect;
    return c;
  }
  /** A long swipe that must move: the control that shows the page still follows a real swipe. */
  const control = async (c: HTMLElement) => {
    const to = hrefOf('a.run-next');
    expect(to, 'Next is a link').not.toBeNull();
    await drag(c, LONG(-1));
    expect(location.hash, 'the control swipe moves to Next').toBe(to);
    await advance(0);
  };
  const stays = (hash: string) => expect(location.hash, 'the hash stays').toBe(hash);

  // ---- moving ----

  it('(S1) right-to-left past a third moves to Next, left-to-right to Back; the card follows the finger 1:1', async () => {
    const c = await page('#/run/' + ITEM);
    const next = hrefOf('a.run-next');
    const back = hrefOf('a.run-back');
    expect(next, 'Next is a link').not.toBeNull();
    expect(back, 'Back is a link').not.toBeNull();
    expect(next).not.toBe(back);
    ptr('pointerdown', c, MID, TOP, 1, 'touch');
    await advance(20);
    ptr('pointermove', c, MID - 60, TOP, 1, 'touch');
    expect(shift(c), 'the card is drawn 60 px to the left').toBeCloseTo(-60, 5);
    expect(captures, 'the swipe owns the gesture').toEqual([1]);
    ptr('pointerup', c, MID - 60, TOP, 1, 'touch');
    await advance(500);
    await drag(c, LONG(-1));
    expect(location.hash, 'right-to-left goes to Next').toBe(next);
    await advance(0);
    await go('#/run/' + ITEM);
    await advance(GUARD);
    await drag(card(), LONG(1));
    expect(location.hash, 'left-to-right goes to Back').toBe(back);
    await advance(0);
  });

  it('(S2) a short swipe moves nothing, owns the gesture and springs back', async () => {
    const c = await page('#/run/' + ITEM);
    const hash = location.hash;
    const anim = vi.fn((_frames: unknown, _o: unknown) => ({ finished: Promise.resolve(), cancel() {} }));
    Object.defineProperty(c, 'animate', { value: anim, configurable: true, writable: true });
    await drag(c, SHORT(-1));
    expect(captures, 'the swipe owned the gesture').toEqual([1]);
    stays(hash);
    // The spring-back runs from the drag's offset to its place, over the card's own curve.
    expect(anim, 'one spring-back').toHaveBeenCalledTimes(1);
    expect(anim.mock.calls[0]).toEqual([[{ transform: 'translateX(-40px)' }, { transform: 'translateX(0px)' }], { duration: CARD_MS, easing: CARD_EASE }]);
    await advance(300);
    expect(shift(c), 'the card is back in place').toBe(0);
  });

  it('(S3) a swipe starting 20 px from either edge moves nothing', async () => {
    const c = await page('#/run/' + ITEM);
    const hash = location.hash;
    await drag(c, { from: [20, TOP], by: [150, 0] });
    stays(hash);
    await drag(c, { from: [window.innerWidth - 20, TOP], by: [-150, 0] });
    stays(hash);
    expect(captures, 'no gesture was owned').toEqual([]);
    await control(c);
  });

  it('(S3) a press 25 px from either edge owns the gesture and moves', async () => {
    const c = await page('#/run/' + ITEM);
    const back = hrefOf('a.run-back');
    expect(back, 'Back is a link').not.toBeNull();
    await drag(c, { from: [25, TOP], by: [150, 0] });
    expect(captures, 'the press 25 px from the left edge is owned').toEqual([1]);
    expect(location.hash, 'it moves to Back').toBe(back);
    await advance(0);
    await go('#/run/' + ITEM);
    await advance(GUARD);
    captures.length = 0;
    const next = hrefOf('a.run-next');
    expect(next, 'Next is a link').not.toBeNull();
    await drag(card(), { from: [window.innerWidth - 25, TOP], by: [-150, 0] });
    expect(captures, 'the press 25 px from the right edge is owned').toEqual([1]);
    expect(location.hash, 'it moves to Next').toBe(next);
    await advance(0);
  });

  it('(S20) the direction is decided past 10 px: a 9 px horizontal move owns nothing; the next move, past 10 px, owns', async () => {
    const c = await page('#/run/' + ITEM);
    ptr('pointerdown', c, MID, TOP, 1, 'touch');
    await advance(20);
    ptr('pointermove', c, MID - 9, TOP, 1, 'touch');
    expect(captures, 'a 9 px move owns nothing').toEqual([]);
    expect(shift(c), 'the card is not drawn away at 9 px').toBe(0);
    await advance(20);
    ptr('pointermove', c, MID - 11, TOP, 1, 'touch');
    expect(captures, 'past 10 px the swipe owns the gesture').toEqual([1]);
    expect(shift(c), 'the card follows from the move that owns it').toBeCloseTo(-11, 5);
    ptr('pointerup', c, MID - 11, TOP, 1, 'touch');
    await advance(300);
  });

  it('(S4) a mostly vertical move moves nothing', async () => {
    const c = await page('#/run/' + ITEM);
    const hash = location.hash;
    await drag(c, { from: [MID, TOP], by: [-60, 150] });
    stays(hash);
    expect(captures, 'no gesture was owned').toEqual([]);
    expect(shift(c)).toBe(0);
    await control(c);
  });

  it('(S10) with Back disabled, left-to-right rubber-bands', async () => {
    const c = await page('#/run/' + FIRST);
    expect(app().querySelector('span.run-back[aria-disabled="true"]'), 'Back is the disabled form').not.toBeNull();
    const hash = location.hash;
    ptr('pointerdown', c, 400, TOP, 1, 'touch');
    await advance(20);
    ptr('pointermove', c, 480, TOP, 1, 'touch');
    expect(captures, 'the swipe owns the gesture').toEqual([1]);
    // x * d * .55 / (d + .55 * |x|), d the card's width: 80 px of finger is 38.37 px of card.
    expect(shift(c), 'the rubber band of 80 px').toBeCloseTo((80 * WIDTH * 0.55) / (WIDTH + 0.55 * 80), 2);
    ptr('pointerup', c, 480, TOP, 1, 'touch');
    await advance(500);
    stays(hash);
  });

  it('(S11) a mouse drag moves nothing', async () => {
    const c = await page('#/run/' + ITEM);
    const hash = location.hash;
    await drag(c, { ...LONG(-1), kind: 'mouse' });
    stays(hash);
    expect(captures).toEqual([]);
    expect(shift(c)).toBe(0);
    await control(c);
  });

  it('(S13) with Next a link and Back a span, only right-to-left moves', async () => {
    const c = await page('#/run/' + FIRST);
    expect(app().querySelector('span.run-back[aria-disabled="true"]')).not.toBeNull();
    const next = hrefOf('a.run-next');
    expect(next, 'Next is a link').not.toBeNull();
    const hash = location.hash;
    await drag(c, LONG(1));
    await advance(300);
    stays(hash);
    await drag(c, LONG(-1));
    expect(location.hash).toBe(next);
    await advance(0);
  });

  it('(S18) reduced motion: the card does not follow the finger; the move is decided on release', async () => {
    reduced = true;
    const c = await page('#/run/' + ITEM);
    const next = hrefOf('a.run-next');
    const hash = location.hash;
    expect(next).not.toBeNull();
    ptr('pointerdown', c, MID, TOP, 1, 'touch');
    for (let i = 1; i <= 5; i++) {
      await advance(20);
      ptr('pointermove', c, MID - 30 * i, TOP, 1, 'touch');
      expect(c.style.transform, 'no transform during the drag').toBe('');
      stays(hash);
    }
    ptr('pointerup', c, MID - 150, TOP, 1, 'touch');
    expect(location.hash, 'it moves on release, past a third').toBe(next);
    await advance(0);
  });

  it('(S25) a flick of 40 px in 40 ms moves to Next: the projection carries it, not the distance', async () => {
    const c = await page('#/run/' + ITEM);
    const next = hrefOf('a.run-next');
    expect(next, 'Next is a link').not.toBeNull();
    // 40 px is far under a third of the card (100 px); at 1000 px/s the projected end is about 539 px.
    await drag(c, { from: [MID, TOP], by: [-40, 0], steps: 4, dt: 10 });
    expect(captures, 'the swipe owned the gesture').toEqual([1]);
    expect(location.hash, 'the flick moves to Next').toBe(next);
    await advance(0);
  });

  it('(S26) a fast 90 px drag held still for 150 ms before the release springs back: no moves in the last 100 ms', async () => {
    const c = await page('#/run/' + ITEM);
    const hash = location.hash;
    await drag(c, { from: [MID, TOP], by: [-90, 0], steps: 3, dt: 10, up: false });
    expect(captures, 'the swipe owned the gesture').toEqual([1]);
    await advance(150);
    ptr('pointerup', c, MID - 90, TOP, 1, 'touch');
    stays(hash);
    await advance(300);
    expect(shift(c), 'the card is back in place').toBe(0);
  });

  describe('(S27) the leaving motion', () => {
    const moves: { kind: string; node: Element; hash: string }[] = [];
    const plug = () => {
      moves.length = 0;
      useMotion({ move: (kind: any, node: Element) => void moves.push({ kind, node, hash: location.hash }) });
    };

    it('(S27) a moving swipe calls move once, forward to Next and back to Back, with the card, before the hash changes; a spring-back calls none', async () => {
      const c = await page('#/run/' + ITEM);
      plug();
      const from = location.hash;
      const next = hrefOf('a.run-next');
      await drag(c, LONG(-1));
      expect(location.hash).toBe(next);
      expect(moves, 'one move, forward, with the card, before the hash changed').toEqual([{ kind: 'forward', node: c, hash: from }]);
      await advance(0);
      await go('#/run/' + ITEM);
      await advance(GUARD);
      const c2 = card();
      const back = hrefOf('a.run-back');
      moves.length = 0;
      await drag(c2, LONG(1));
      expect(location.hash).toBe(back);
      expect(moves, 'one move, back, with the card, before the hash changed').toEqual([{ kind: 'back', node: c2, hash: from }]);
      await advance(0);
      await go('#/run/' + ITEM);
      await advance(GUARD);
      moves.length = 0;
      await drag(card(), SHORT(-1));
      stays(from);
      expect(moves, 'a spring-back calls no move').toEqual([]);
      useMotion(null);
    });

    it('(S27) under reduced motion a moving swipe calls move too', async () => {
      reduced = true;
      const c = await page('#/run/' + ITEM);
      plug();
      const from = location.hash;
      const next = hrefOf('a.run-next');
      await drag(c, LONG(-1));
      expect(location.hash).toBe(next);
      expect(moves, 'one move, forward, with the card').toEqual([{ kind: 'forward', node: c, hash: from }]);
      await advance(0);
      useMotion(null);
    });
  });

  // ---- taps left behind: each touches recording, so each runs with the check on and off ----

  for (const m of MODES) {
    describe(`with the Face ID check ${m.mode}`, () => {
      it('(S5) a swipe ending over an option leaves it unselected and Confirm unpressed, with no confirmTap', async () => {
        const c = await page('#/run/' + ITEM, { m });
        const option = optionOf('option-1');
        expect(option.getAttribute('aria-pressed')).toBe('false');
        await drag(c, LONG(-1));
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        const left = click(option);
        expect(left, 'the click was swallowed').toBe(false);
        // Read on the option it ended over, before the move's redraw replaces the card.
        expect(option.getAttribute('aria-pressed'), 'the option it ended over stays unselected').toBe('false');
        await advance(0);
        expect(optionOf('option-1').getAttribute('aria-pressed'), 'the option stays unselected').toBe('false');
        expect(seen.taps).toEqual([]);
        expect(signs()).toEqual([]);
      });

      it('(S6) a swipe ending over Confirm records nothing', async () => {
        const c = await page('#/run/' + ITEM, { m });
        const button = confirm()!;
        await drag(c, LONG(-1));
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        const left = click(button);
        await advance(0);
        expect(left, 'the click was swallowed').toBe(false);
        expect(seen.taps).toEqual([]);
        expect(signs()).toEqual([]);
        expect(states()).toEqual([]);
      });

      it('(S7) a swipe ending over the strip\'s Undo undoes nothing', async () => {
        const c = await page('#/run/' + ITEM, { m });
        click(confirm()!);
        await advance(0);
        await arrivedAt(NEXT);
        await settle('the strip is placed', () => strips().length === 1);
        await advance(GUARD + 400);
        const undo = [...strips()[0]!.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!;
        expect(undo).toBeTruthy();
        const c2 = card();
        const dir: -1 | 1 = hrefOf('a.run-next') !== null ? -1 : 1;
        await drag(c2, LONG(dir));
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        const left = click(undo);
        await advance(0);
        expect(left, 'the click was swallowed').toBe(false);
        expect(states()).toEqual(['atSite']);
      });

      it('(S8) a short swipe that springs back: its own click on Confirm records nothing, and a new tap within 400 ms records; the same on Undo', async () => {
        const c = await page('#/run/' + ITEM, { m });
        await drag(c, SHORT(-1));
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        await advance(300);
        // The gesture's own click: no press of its own before it.
        const left = click(confirm()!);
        await advance(0);
        expect(left, "the gesture's own click was swallowed").toBe(false);
        expect(signs()).toEqual([]);
        expect(states()).toEqual([]);
        await advance(99);
        expect(tap(confirm()!), 'a new tap 399 ms after the release lands').toBe(true);
        await advance(0);
        expect(signs(), 'the new tap records once').toEqual(['sign:h11-proposed']);
        expect(states()).toEqual(['atSite']);
        // Undo: arrive, then a short swipe, its own click on Undo, and a new tap on Undo.
        await arrivedAt(NEXT);
        await settle('the strip is placed', () => strips().length === 1);
        await advance(GUARD + 400);
        const undo = stripUndo()!;
        expect(undo, 'the strip has an Undo').toBeTruthy();
        const c2 = card();
        captures.length = 0;
        await drag(c2, SHORT(-1));
        expect(captures, 'the second swipe owned the gesture').toEqual([1]);
        await advance(300);
        const left2 = click(undo);
        await advance(0);
        expect(left2, "the gesture's own click was swallowed").toBe(false);
        expect(states(), 'nothing is undone').toEqual(['atSite']);
        await advance(99);
        expect(tap(undo), 'a new tap on Undo 399 ms after the release lands').toBe(true);
        await settle('the answer is undone', () => states().length === 1 && states()[0] === 'undone');
      });

      it('(S9) a swipe ending over More opens nothing', async () => {
        const c = await page('#/run/' + ITEM, { m, chat: true });
        const more = app().querySelector('button.menu-more') as HTMLElement;
        expect(more).toBeTruthy();
        await drag(c, LONG(-1));
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        const left = click(more);
        await advance(0);
        expect(left, 'the click was swallowed').toBe(false);
        expect(document.querySelector('.menu')).toBeNull();
      });

      it('(S12) a swipe starting while More\'s menu is open closes the menu and moves nothing; one click swallowed, not two', async () => {
        const c = await page('#/run/' + ITEM, { m, chat: true });
        const hash = location.hash;
        (app().querySelector('button.menu-more') as HTMLElement).dispatchEvent(new Event('click', { bubbles: true }));
        await flush();
        await advance(GUARD);
        const layer = document.querySelector('.menu-layer') as HTMLElement;
        expect(layer, 'the menu is open').toBeTruthy();
        await drag(c, { ...LONG(-1), on: layer });
        expect(captures, 'the swipe never owned it').toEqual([]);
        expect(document.querySelector('.menu'), 'the menu is closed').toBeNull();
        stays(hash);
        await advance(0);
        expect(click(confirm()!), 'the first click is swallowed').toBe(false);
        await advance(GUARD);
        // The second click reaches its target: Confirm records, the card moves on.
        expect(click(confirm()!), 'the second click is left alone').toBe(true);
        await advance(0);
        expect(signs()).toEqual(['sign:h11-proposed']);
        await arrivedAt(NEXT);
        await advance(GUARD);
        await control(card());
      });

      it('(S14) a swipe while a Confirm is in flight moves, and the answer lands once, on the strip; no second give', async () => {
        const c = await page('#/run/' + ITEM, { m, session: false, hold: true });
        click(confirm()!);
        expect(f.calls, 'the passkey is asked once by the tap').toHaveLength(1);
        expect(inFlightKey(ITEM), 'the tap is in flight').not.toBeNull();
        const next = hrefOf('a.run-next');
        await drag(c, LONG(-1));
        expect(location.hash, 'the swipe moves while the tap is in flight').toBe(next);
        expect(states(), 'nothing is held yet: the tap is still in flight').toEqual([]);
        releasePasskey();
        await settle('the answer is held', () => states().length === 1 && states()[0] === 'atSite');
        await settle('the strip is placed', () => strips().length === 1);
        expect(signs()).toHaveLength(1);
        expect(states()).toEqual(['atSite']);
      });

      it('(S15) after a swipe that springs back, Confirm is where it was; its own click records nothing, and a new tap within 400 ms records', async () => {
        const c = await page('#/run/' + ITEM, { m });
        const button = confirm()!;
        const bar = button.closest('.answer-bar')!;
        const before = button.getBoundingClientRect();
        expect(bar.parentElement, 'the bar is a sibling of div.deck').toBe(c.closest('div.deck')!.parentElement);
        const place = [...bar.parentElement!.children].indexOf(bar);
        await drag(c, SHORT(-1));
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        await advance(300);
        // happy-dom lays nothing out, so this box check is vacuous here (all zeros before and after); the structural
        // checks below (the bar a sibling of div.deck, in its place) carry the claim, and the box is left to the phone.
        expect(confirm()!.getBoundingClientRect()).toEqual(before);
        expect([...bar.parentElement!.children].indexOf(bar), 'the bar keeps its place').toBe(place);
        expect(bar.parentElement, 'the bar is still a sibling of div.deck').toBe(c.closest('div.deck')!.parentElement);
        const left = click(confirm()!);
        await advance(0);
        expect(left, "the gesture's own click was swallowed").toBe(false);
        expect(signs()).toEqual([]);
        await advance(99);
        expect(tap(confirm()!), 'a new tap 399 ms after the release lands').toBe(true);
        await advance(0);
        expect(signs(), 'the new tap records once').toEqual(['sign:h11-proposed']);
        expect(states()).toEqual(['atSite']);
      });

      it('(S16) a second touch while a swipe owns the gesture is ignored', async () => {
        const c = await page('#/run/' + ITEM, { m });
        const hash = location.hash;
        ptr('pointerdown', c, MID, TOP, 1, 'touch');
        await advance(20);
        ptr('pointermove', c, MID - 40, TOP, 1, 'touch');
        expect(captures).toEqual([1]);
        ptr('pointerdown', c, 400, TOP, 2, 'touch');
        for (let i = 1; i <= 5; i++) {
          await advance(20);
          ptr('pointermove', c, 400 - 40 * i, TOP, 2, 'touch');
        }
        ptr('pointerup', c, 200, TOP, 2, 'touch');
        stays(hash);
        expect(captures, 'only the first pointer is captured').toEqual([1]);
        expect(shift(c), 'the card still follows the first finger').toBeCloseTo(-40, 5);
        await advance(500);
        ptr('pointerup', c, MID - 40, TOP, 1, 'touch');
        await advance(300);
        stays(hash);
        expect(signs()).toEqual([]);
      });

      it('(S17) a swipe that springs back: its own click selects nothing and presses no Confirm; a new tap within 400 ms selects', async () => {
        const c = await page('#/run/' + ITEM, { m });
        const option = optionOf('option-1');
        await drag(c, SHORT(-1));
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        await advance(100);
        expect(click(option), "the gesture's own click was swallowed").toBe(false);
        await advance(0);
        expect(optionOf('option-1').getAttribute('aria-pressed'), 'no option is selected').toBe('false');
        expect(seen.taps).toEqual([]);
        expect(signs()).toEqual([]);
        expect(states()).toEqual([]);
        await advance(100);
        expect(tap(optionOf('option-1')), 'a new tap 200 ms after the release lands').toBe(true);
        await advance(0);
        expect(optionOf('option-1').getAttribute('aria-pressed'), 'the new tap selects the option').toBe('true');
        expect(seen.taps).toEqual([]);
        expect(signs()).toEqual([]);
        expect(states()).toEqual([]);
      });

      it('(S19) a new tap on Confirm 401 ms after an owned release records once', async () => {
        const c = await page('#/run/' + ITEM, { m });
        await drag(c, SHORT(-1));
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        await advance(401);
        expect(tap(confirm()!), 'the new tap at 401 ms is left alone').toBe(true);
        await advance(0);
        expect(signs()).toEqual(['sign:h11-proposed']);
        expect(states()).toEqual(['atSite']);
      });

      it("(S19) the gesture's own click is swallowed, then a new tap reaches its target", async () => {
        const c = await page('#/run/' + ITEM, { m });
        await drag(c, SHORT(-1));
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        await advance(100);
        expect(click(confirm()!), "the gesture's own click is swallowed").toBe(false);
        await advance(100);
        expect(tap(confirm()!), 'the new tap is left alone').toBe(true);
        await advance(0);
        expect(signs()).toEqual(['sign:h11-proposed']);
        expect(states()).toEqual(['atSite']);
      });

      it('(S19) two clicks within 400 ms: the first is swallowed, the second reaches its target', async () => {
        const c = await page('#/run/' + ITEM, { m });
        await drag(c, SHORT(-1));
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        await advance(100);
        expect(click(confirm()!), 'the first click is swallowed').toBe(false);
        await advance(100);
        expect(click(confirm()!), 'the second click is left alone').toBe(true);
        await advance(0);
        expect(signs()).toEqual(['sign:h11-proposed']);
        expect(states()).toEqual(['atSite']);
      });

      it('(S20) a short drag that ends under 10 px, followed by its click: the click reaches its target', async () => {
        const c = await page('#/run/' + ITEM, { m });
        const option = optionOf('option-1');
        await drag(c, { by: [-6, 2], steps: 2, dt: 20 });
        expect(captures, 'the swipe never owned it').toEqual([]);
        expect(click(option), 'the click is left alone').toBe(true);
        await advance(0);
        expect(optionOf('option-1').getAttribute('aria-pressed'), 'the option is selected, as an ordinary tap would').toBe('true');
        await control(c);
      });

      it('(S21) pointercancel after an owned swipe: no move, the card springs back, and the next click (no press before it) is swallowed, at any delay', async () => {
        const c = await page('#/run/' + ITEM, { m });
        const hash = location.hash;
        await drag(c, { ...LONG(-1), up: false });
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        ptr('pointercancel', c, MID - 150, TOP, 1, 'touch');
        stays(hash);
        await advance(300);
        expect(shift(c), 'the card is back in place').toBe(0);
        await advance(700);
        const left = click(confirm()!);
        await advance(0);
        expect(left, 'the click 1000 ms after the cancel was swallowed').toBe(false);
        expect(signs()).toEqual([]);
        stays(hash);
      });

      it('(S22) the card it lands on is guarded: a new tap on its Confirm 401 and 599 ms after the release records nothing; at 650 ms it records once', async () => {
        const c = await page('#/run/' + ITEM, { m });
        const next = hrefOf('a.run-next');
        await drag(c, LONG(-1));
        const released = Date.now();
        expect(location.hash, 'the swipe moves to Next').toBe(next);
        await advance(0);
        await arrivedAt(NEXT);
        const at = (ms: number) => advance(ms - (Date.now() - released));
        await at(401);
        expect(tap(confirm()!), 'the new tap at 401 ms is not swallowed').toBe(true);
        await advance(0);
        expect(signs(), "held by the new card's own guard at 401 ms").toEqual([]);
        await at(599);
        expect(tap(confirm()!), 'the new tap at 599 ms is not swallowed').toBe(true);
        await advance(0);
        expect(signs(), "held by the new card's own guard at 599 ms").toEqual([]);
        expect(states()).toEqual([]);
        await at(650);
        expect(tap(confirm()!), 'the new tap at 650 ms is not swallowed').toBe(true);
        await settle('the answer is held', () => states().length === 1 && states()[0] === 'atSite');
        expect(signs(), 'past its guard it records once').toHaveLength(1);
      });

      it("(S23) a redraw replaces the card while a swipe owns it: nothing moves, and the click left behind records nothing; the same on the strip's Undo", async () => {
        const c = await page('#/run/' + ITEM, { m });
        const hash = location.hash;
        const [x, y] = await drag(c, { ...LONG(-1), up: false });
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        await redraw();
        const c2 = app().querySelector('article.run-card') as HTMLElement;
        expect(c2, 'a card is drawn').toBeTruthy();
        expect(c2 === c, 'the card was replaced').toBe(false);
        // The capture died with the old card: the release is hit-tested onto the new one.
        ptr('pointerup', c2, x, y, 1, 'touch');
        await advance(50);
        stays(hash);
        const left = click(confirm()!);
        await advance(0);
        expect(left, 'the click left behind is swallowed').toBe(false);
        expect(seen.taps).toEqual([]);
        expect(signs()).toEqual([]);
        expect(states()).toEqual([]);
        // Undo: record, arrive, then an owned swipe, a redraw inside it, the release, and its click on the strip's Undo.
        await advance(GUARD);
        expect(tap(confirm()!), 'a new tap is left alone').toBe(true);
        await advance(0);
        expect(signs()).toEqual(['sign:h11-proposed']);
        await arrivedAt(NEXT);
        await settle('the strip is placed', () => strips().length === 1);
        await advance(GUARD + 400);
        const c3 = card();
        captures.length = 0;
        const [x2, y2] = await drag(c3, { ...SHORT(-1), up: false });
        expect(captures, 'the second swipe owned the gesture').toEqual([1]);
        await redraw();
        const c4 = app().querySelector('article.run-card') as HTMLElement;
        expect(c4, 'a card is drawn').toBeTruthy();
        expect(c4 === c3, 'the card was replaced').toBe(false);
        ptr('pointerup', c4, x2, y2, 1, 'touch');
        await advance(50);
        const undo = stripUndo();
        expect(undo, 'the strip has an Undo').toBeTruthy();
        const left2 = click(undo!);
        await advance(0);
        expect(left2, 'the click left behind is swallowed').toBe(false);
        expect(states(), 'nothing is undone').toEqual(['atSite']);
      });

      it('(S24) two owned swipes in quick succession, the first one\'s click after the second release: both clicks swallowed; a third click past the guard records once', async () => {
        const c = await page('#/run/' + ITEM, { m });
        const hash = location.hash;
        // Slow short swipes: each is owned and springs back.
        const slow = (id: number): Drag => ({ from: [MID, TOP], by: [-30, 0], steps: 2, dt: 150, id });
        await drag(c, slow(1));
        await drag(c, slow(2));
        expect(captures, 'both swipes owned their gestures').toEqual([1, 2]);
        stays(hash);
        await advance(10);
        expect(click(c), "the first swipe's click, arriving late, is swallowed").toBe(false);
        expect(click(confirm()!), "the second swipe's click is swallowed").toBe(false);
        await advance(0);
        expect(seen.taps).toEqual([]);
        expect(signs()).toEqual([]);
        expect(states()).toEqual([]);
        await advance(GUARD);
        expect(click(confirm()!), 'a third click is left alone').toBe(true);
        await advance(0);
        expect(signs(), 'the third click records once').toEqual(['sign:h11-proposed']);
        expect(states()).toEqual(['atSite']);
      });

      it('(S28) a release with no click (pointercancel) leaves the swallower armed; the next press ends it, so that tap lands', async () => {
        const c = await page('#/run/' + ITEM, { m });
        const hash = location.hash;
        await drag(c, { ...LONG(-1), up: false });
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        ptr('pointercancel', c, MID - 150, TOP, 1, 'touch');
        stays(hash);
        await advance(100);
        expect(tap(confirm()!), 'the new tap 100 ms after the cancel lands').toBe(true);
        await advance(0);
        expect(signs(), 'it records once').toEqual(['sign:h11-proposed']);
        expect(states()).toEqual(['atSite']);
      });

      it('(S29) a late click with no press before it, 800 ms after a moving release, is swallowed and does not reach Undo on the card it lands on', async () => {
        await page('#/run/' + ITEM, { m });
        expect(click(confirm()!), 'Confirm records').toBe(true);
        await advance(0);
        await arrivedAt(NEXT);
        await settle('the strip is placed', () => strips().length === 1);
        await advance(GUARD + 400);
        expect(states()).toEqual(['atSite']);
        const back = hrefOf('a.run-back');
        expect(back, 'Back is a link').not.toBeNull();
        await drag(card(), LONG(1));
        const released = Date.now();
        expect(location.hash, 'the swipe moves to Back').toBe(back);
        await advance(0);
        await arrivedAt(ITEM);
        const undo = lineUndo() ?? stripUndo();
        expect(undo, 'an Undo is drawn on the card it lands on').not.toBeNull();
        await advance(800 - (Date.now() - released));
        const left = click(undo!);
        await advance(0);
        expect(left, 'the late click is swallowed').toBe(false);
        expect(states(), 'nothing is undone').toEqual(['atSite']);
      });

      it("(S31) Enter after an owned swipe reaches its target; the gesture's own click, coming after it, is still swallowed", async () => {
        const c = await page('#/run/' + ITEM, { m });
        await drag(c, SHORT(-1));
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        await advance(100);
        expect(enter(optionOf('option-1')), 'the click of Enter is left alone').toBe(true);
        await advance(0);
        expect(optionOf('option-1').getAttribute('aria-pressed'), 'Enter selects the option').toBe('true');
        // Past the guard the selection starts, so that only the swallower can stop the late click.
        await advance(GUARD);
        expect(click(confirm()!), "the gesture's own click is swallowed").toBe(false);
        await advance(0);
        expect(signs()).toEqual([]);
        expect(states()).toEqual([]);
      });

      it('(S32) a click without a press, as some screen readers give it, reaches its target after a swipe that left no click', async () => {
        const c = await page('#/run/' + ITEM, { m });
        await drag(c, { ...LONG(-1), up: false });
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        ptr('pointercancel', c, MID - 150, TOP, 1, 'touch');
        await advance(100);
        expect(bareClick(confirm()!), 'the click is left alone').toBe(true);
        await advance(0);
        expect(signs(), 'it records once').toEqual(['sign:h11-proposed']);
        expect(states()).toEqual(['atSite']);
      });

      it("(S33) two owned swipes with an Enter between them: Enter lands, each gesture's own click is swallowed, and what comes after them lands", async () => {
        const c = await page('#/run/' + ITEM, { m });
        const hash = location.hash;
        const slow = (id: number): Drag => ({ from: [MID, TOP], by: [-30, 0], steps: 2, dt: 150, id });
        await drag(c, slow(1));
        await advance(50);
        expect(enter(optionOf('option-1')), 'the Enter between them is left alone').toBe(true);
        await advance(0);
        expect(optionOf('option-1').getAttribute('aria-pressed'), 'it selects the option').toBe('true');
        await advance(GUARD);
        await drag(c, slow(2));
        expect(captures, 'both swipes owned their gestures').toEqual([1, 2]);
        stays(hash);
        await advance(10);
        expect(click(confirm()!), "the first swipe's click, arriving late, is swallowed").toBe(false);
        expect(click(confirm()!), "the second swipe's click is swallowed").toBe(false);
        await advance(0);
        expect(signs()).toEqual([]);
        expect(states()).toEqual([]);
        expect(tap(confirm()!), 'a new tap is left alone').toBe(true);
        await advance(0);
        expect(signs(), 'it records once').toEqual(['sign:h11-option-1']);
        expect(states()).toEqual(['atSite']);
      });

      it('(S34) two owned swipes with an Enter between them, and no click of either: a tap on the target lands at once', async () => {
        const c = await page('#/run/' + ITEM, { m });
        const slow = (id: number): Drag => ({ from: [MID, TOP], by: [-30, 0], steps: 2, dt: 150, id });
        await drag(c, slow(1));
        await advance(50);
        expect(enter(optionOf('option-1')), 'the Enter between them is left alone').toBe(true);
        await advance(GUARD);
        await drag(c, slow(2));
        expect(captures, 'both swipes owned their gestures').toEqual([1, 2]);
        await advance(10);
        expect(tap(confirm()!), 'the tap is left alone').toBe(true);
        await advance(0);
        expect(signs(), 'it records once').toEqual(['sign:h11-option-1']);
      });

      it("(S35) two Enters after an owned swipe both land, and the gesture's own click is swallowed though it counts as a second press", async () => {
        const c = await page('#/run/' + ITEM, { m });
        await drag(c, SHORT(-1));
        expect(captures, 'the swipe owned the gesture').toEqual([1]);
        await advance(100);
        expect(enter(optionOf('option-1')), 'the first Enter is left alone').toBe(true);
        await advance(GUARD);
        expect(enter(optionOf('proposed')), 'the second Enter is left alone').toBe(true);
        await advance(0);
        expect(optionOf('proposed').getAttribute('aria-pressed'), 'it selects its option').toBe('true');
        await advance(GUARD);
        const late = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 });
        confirm()!.dispatchEvent(late);
        expect(late.defaultPrevented, "the gesture's own click is swallowed").toBe(true);
        await advance(0);
        expect(signs()).toEqual([]);
        expect(states()).toEqual([]);
      });

      it('(S36) an Enter while two swipes wait for their clicks: it lands, both clicks are swallowed, and the third is left alone', async () => {
        const c = await page('#/run/' + ITEM, { m });
        const slow = (id: number): Drag => ({ from: [MID, TOP], by: [-30, 0], steps: 2, dt: 150, id });
        await drag(c, slow(1));
        await drag(c, slow(2));
        expect(captures, 'both swipes owned their gestures').toEqual([1, 2]);
        expect(enter(optionOf('option-1')), 'the Enter is left alone').toBe(true);
        await advance(GUARD);
        expect(click(confirm()!), "the first swipe's click is swallowed").toBe(false);
        expect(click(confirm()!), "the second swipe's click is swallowed").toBe(false);
        await advance(0);
        expect(signs()).toEqual([]);
        expect(click(confirm()!), 'the third click is left alone').toBe(true);
        await advance(0);
        expect(signs(), 'it records once').toEqual(['sign:h11-option-1']);
      });
    });
  }
});

describe('the touch rule', () => {
  it('(S30) app.css has a .run-card rule whose touch-action is pan-y, and neither swipe.js nor view-run.js sets it inline', () => {
    const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
    const css = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
      selectors: m[1]!.split(',').map((s) => squash(s)),
      body: squash(m[2]!),
    }));
    const own = rules.filter((r) => r.selectors.includes('.run-card') && /(^|;\s*)touch-action:\s*pan-y\s*;?\s*($|;)/.test(r.body));
    expect(own.length, 'a .run-card rule with touch-action: pan-y').toBeGreaterThan(0);
    for (const file of ['swipe.js', 'view-run.js']) {
      const source = readFileSync(process.cwd() + '/site/public/app/' + file, 'utf8');
      expect(source, file + ' sets no touchAction').not.toMatch(/touchAction/);
      expect(source, file + ' sets no touch-action').not.toMatch(/touch-action/);
    }
  });
});
