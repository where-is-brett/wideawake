// @vitest-environment happy-dom
// The switch's header: W23 moves into the open sheet, W25 leaves the header on answering screens, Continue restarts
// the guard, and a Continue with no face recorded still works. The router's `load` runs the real slots over a fetcher that
// gives made-up owner states; `switchDeps()` is plugged.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceKeyMake, useIdbFactory } from '../public/app/device-key.js';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { plugAnswering, resetCardLines, resetHoldState } from '../public/app/answer.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { answeringChanged, guardHeld, resetCardState, tapOk, useAnswering } from '../public/app/view-confirm.js';
import { SESSION_TITLE, W25, plugSwitch, resetSwitchState, switchHeader } from '../public/app/view-switch.js';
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

const app = () => document.getElementById('app')!;
const text = () => app().textContent ?? '';
const heads = () => [...app().querySelectorAll('.switch-head')] as HTMLElement[];
const w23Count = () => [...app().querySelectorAll('h2')].filter((n) => n.textContent === SESSION_TITLE).length;
const w25Nodes = () => [...app().querySelectorAll('p')].filter((p) => p.textContent === W25);
const continueButtons = () => [...app().querySelectorAll('button')].filter((b) => b.textContent === 'Continue') as HTMLButtonElement[];
const press = (b: Element) => click(b, () => {});
const go = async (hash: string) => {
  location.hash = hash;
  await settle();
};
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const stateOf = (mode: 'on' | 'off', answering: Record<string, unknown> = {}, over: Record<string, unknown> = {}) =>
  answeringState({ answering: { ...ANSWERING_ON, mode, offOffered: true, ...answering }, chat: true, ...over });
type Feed = { state: any };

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
    if (l !== undefined && t === 'visibilitychange') added.push([document, t, l]);
    realDocAdd(t, l, o);
  }) as any);
});
afterEach(() => {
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

const realSlots = () => SLOTS.map((s) => (s === holdSlot ? {} : s));

/** Plugs a fresh switch fake, optionally keeps a device key from `keep`, and loads the page on a hash over the real slots. */
async function page(hash: string, state: unknown, o: { keep?: string } = {}) {
  // The card's own plug, so an answer bar is drawn, and its redraw reaches the switch.
  const f2 = await fakeDeps();
  useAnswering(f2.deps);
  const f = await switchDeps();
  f.deps.answeringChanged = answeringChanged;
  if (o.keep !== undefined) {
    const made = await deviceKeyMake();
    expect(await made!.keep(o.keep)).toBe(true);
  }
  plugSwitch(f.deps as any);
  const feed: Feed = { state };
  location.hash = hash;
  const fetcher = async (url: string) => ok(url === '/api/state' ? feed.state : {});
  const handle = await load(fetcher as any, undefined, realSlots() as any);
  await settle();
  return { ...f, handle, feed };
}

/** The page with W23 due: the mode off, a device key of this window's own. */
const w23Page = (hash: string) => page(hash, stateOf('off', { switchFrom: FROM }), { keep: FROM });

describe('W23 moves into the open sheet', () => {
  it('after the router\'s draw, the switch-head is the next sibling of .sheet-head, and the page holds one switch-head and one W23', async () => {
    await w23Page('#/item/v2-confirm');
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await settle();
    const sheetHead = app().querySelector('article.sheet > .sheet-body > .sheet-head')!;
    expect(sheetHead).not.toBeNull();
    expect(sheetHead.nextElementSibling?.classList.contains('switch-head')).toBe(true);
    expect(heads().length).toBe(1);
    expect(w23Count()).toBe(1);
  });

  it('the scrim stays the sheet\'s first child, with the close link\'s href, and W23\'s link goes to #/switch', async () => {
    await w23Page('#/item/v2-confirm');
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await settle();
    const sheet = app().querySelector('article.sheet')!;
    const scrim = sheet.firstElementChild as HTMLAnchorElement;
    expect(scrim.classList.contains('scrim')).toBe(true);
    const close = sheet.querySelector('a.close') as HTMLAnchorElement;
    expect(scrim.getAttribute('href')).toBe(close.getAttribute('href'));
    const link = [...heads()[0]!.querySelectorAll('a')].find((a) => a.textContent === 'Switch the Face ID check on')!;
    expect(link.getAttribute('href')).toBe('#/switch');
  });

  it('with no sheet (Home) the header stays where the router put it, above the screen', async () => {
    await w23Page('#/');
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await settle();
    expect(heads().length).toBe(1);
    expect(heads()[0]!.parentElement).toBe(app());
    // the screen is drawn after the headers: the header is not the last thing in the page
    expect(app().lastElementChild).not.toBe(heads()[0]);
    expect(w23Count()).toBe(1);
  });

  it('two draws before one microtask: one switch-head, the current one, beside the sheet-head', async () => {
    const p = await w23Page('#/item/v2-confirm');
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await settle();
    const sheet = app().querySelector('article.sheet')!;
    // Both draws happen before a microtask runs, the first node left lying in the page as a stale one.
    sheet.querySelector('.switch-head')?.remove();
    const first = switchHeader(p.feed.state) as HTMLElement;
    app().prepend(first);
    const second = switchHeader(p.feed.state) as HTMLElement;
    app().prepend(second);
    await flush();
    expect(heads()).toEqual([second]);
    expect(second.previousElementSibling?.classList.contains('sheet-head')).toBe(true);
  });

  it('the chat: the move is done before the chat scrolls to its end, with W23 in the chat\'s body', async () => {
    // Every write to a scrollTop records whether the switch-head was already in the chat's body.
    let proto: object | null = HTMLElement.prototype;
    let desc: PropertyDescriptor | undefined;
    while (proto !== null && desc === undefined) {
      desc = Object.getOwnPropertyDescriptor(proto, 'scrollTop');
      if (desc === undefined) proto = Object.getPrototypeOf(proto);
    }
    expect(desc?.set).toBeTypeOf('function');
    const seen: boolean[] = [];
    Object.defineProperty(proto!, 'scrollTop', {
      configurable: true,
      get: desc!.get,
      set(this: Element, v: number) {
        seen.push(document.querySelector('article.sheet.chat > .sheet-body > .switch-head') !== null);
        desc!.set!.call(this, v);
      },
    });
    try {
      await w23Page('#/chat/v2-confirm');
      expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
      await settle();
    } finally {
      Object.defineProperty(proto!, 'scrollTop', desc!);
    }
    const sheetHead = app().querySelector('article.sheet.chat > .sheet-body > .sheet-head')!;
    expect(sheetHead.nextElementSibling?.classList.contains('switch-head')).toBe(true);
    expect(w23Count()).toBe(1);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((x) => x)).toBe(true);
  });
});

describe('Continue', () => {
  it('past the guard it empties the node in place, no W23 on the next draw, and a tap on what is under it within 600 ms does nothing', async () => {
    const p = await w23Page('#/item/v2-confirm');
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await settle();
    await advance(700);
    const node = heads()[0]!;
    // what slides up under Continue is the decision's options
    const options = [...app().querySelectorAll('.option[data-key]')] as HTMLButtonElement[];
    const other = options.find((o) => o.getAttribute('aria-pressed') !== 'true');
    expect(options.length).toBeGreaterThan(1);
    expect(other).toBeDefined();
    const pressed = () => options.map((o) => o.getAttribute('aria-pressed'));
    const before = pressed();
    expect(tapOk()).toBe(true);
    press(continueButtons()[0]!);
    // in place: the same node, empty
    expect(heads()).toEqual([node]);
    expect(node.childNodes.length).toBe(0);
    expect(w23Count()).toBe(0);
    // the guard starts again: what slid up under his finger takes no tap
    expect(tapOk()).toBe(false);
    // a tap on an option within the guard changes no selection
    press(other!);
    await settle();
    expect([...app().querySelectorAll('.option[data-key]')].map((o) => o.getAttribute('aria-pressed'))).toEqual(before);
    expect(tapOk()).toBe(false);
    await advance(599);
    expect(tapOk()).toBe(false);
    await advance(1);
    expect(tapOk()).toBe(true);
    // the next draws do not bring it back
    p.feed.state = stateOf('off', { switchFrom: FROM }, { receivedAt: '2026-12-05T10:01:00Z' });
    await p.handle.refresh();
    await settle();
    expect(w23Count()).toBe(0);
    expect(text()).not.toContain(SESSION_TITLE);
  });

  it('a Continue tapped within 600 ms of W23 being drawn does nothing', async () => {
    await w23Page('#/item/v2-confirm');
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await settle();
    press(continueButtons()[0]!);
    expect(w23Count()).toBe(1);
  });

  it('with no face recorded (a view dropped under it) it still works past 600 ms', async () => {
    const p = await w23Page('#/item/v2-confirm');
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    expect(guardHeld()).toBe(true);
    // The card is left: the draw after the first one that does not draw it drops its view, and the guard holds no face.
    // W23 is unchanged, so the redraw records none.
    await go('#/chat/v2-confirm');
    p.feed.state = stateOf('off', { switchFrom: FROM }, { receivedAt: '2026-12-05T10:01:00Z' });
    await p.handle.refresh();
    await settle();
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await advance(700);
    // (Before the fix the guard held no face here, so Continue did nothing; the draw now records one.)
    expect(guardHeld()).toBe(true);
    expect(continueButtons().length).toBe(1);
    press(continueButtons()[0]!);
    expect(w23Count()).toBe(0);
    expect(text()).not.toContain(SESSION_TITLE);
  });

  it('W23 going with the offer restarts the guard', async () => {
    const p = await w23Page('#/item/v2-confirm');
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await settle();
    await advance(700);
    expect(tapOk()).toBe(true);
    // a draw whose state offers no switch: W23 goes
    // (the mode being off does not drop the card; the owner's flag off, or `answering` not an object, would. Here answering
    // stays on, so the card stays and its options slide up.)
    p.feed.state = stateOf('off', { switchFrom: FROM, offOffered: false }, { receivedAt: '2026-12-05T10:01:00Z' });
    await p.handle.refresh();
    await settle();
    expect(w23Count()).toBe(0);
    // what slid up takes no tap: the guard restarted at that draw
    expect(tapOk()).toBe(false);
    await advance(599);
    expect(tapOk()).toBe(false);
    await advance(1);
    expect(tapOk()).toBe(true);
  });

  // The offer ends but this window keeps its key, on a screen with no card view (Home): the guard is not reset by a card.
  const OFFER_ENDS: [string, () => unknown][] = [
    ['answering null', () => answeringState({ answering: null, receivedAt: '2026-12-05T10:01:00Z' })],
    ['the owner flag off', () => stateOf('off', { switchFrom: FROM }, { receivedAt: '2026-12-05T10:01:00Z', me: { label: 'Other', owner: false } })],
  ];
  it.each(OFFER_ENDS)('W23 back after the offer ended (%s) on Home takes a fresh 600 ms: Continue within it does nothing, past it works', async (_name, ended) => {
    const p = await w23Page('#/');
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await settle();
    await advance(700);
    // the offer ends: W23 goes, the key is kept
    p.feed.state = ended();
    await p.handle.refresh();
    await settle();
    expect(w23Count()).toBe(0);
    await advance(700);
    // the offer returns with W23 still due
    p.feed.state = stateOf('off', { switchFrom: FROM }, { receivedAt: '2026-12-05T10:02:00Z' });
    await p.handle.refresh();
    await settle();
    expect(w23Count()).toBe(1);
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

  // A poll that redraws W23 unchanged is not a new draw of it: the guard is left alone.
  it('an unchanged W23 redraw on Home leaves the guard alone: Continue at once still works', async () => {
    const p = await w23Page('#/');
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await settle();
    await advance(700);
    // the same state again, with a new receivedAt, as a poll gives
    p.feed.state = stateOf('off', { switchFrom: FROM }, { receivedAt: '2026-12-05T10:01:00Z' });
    await p.handle.refresh();
    await settle();
    expect(w23Count()).toBe(1);
    expect(tapOk()).toBe(true);
    press(continueButtons()[0]!);
    expect(w23Count()).toBe(0);
  });

  it('placeHeader moves a node only if it is connected: an empty header from a later draw is not put into the sheet', async () => {
    const p = await w23Page('#/item/v2-confirm');
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await settle();
    const sheet = app().querySelector('article.sheet')!;
    // a fresh screen: the old moved header goes with the old screen
    sheet.querySelector('.switch-head')?.remove();
    const first = switchHeader(p.feed.state) as HTMLElement;
    app().prepend(first);
    // a second draw, before the microtask, whose header comes out empty (the mode on, the record read): detached, never added
    expect(switchHeader(stateOf('on', { switchFrom: FROM }))).toBeNull();
    await flush();
    expect(heads().filter((n) => n.childNodes.length === 0)).toEqual([]);
  });

  it('a back-forward restore is a new visit: W23 is drawn again, in the sheet', async () => {
    const p = await w23Page('#/item/v2-confirm');
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await settle();
    await advance(700);
    press(continueButtons()[0]!);
    expect(w23Count()).toBe(0);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    p.feed.state = stateOf('off', { switchFrom: FROM }, { receivedAt: '2026-12-05T10:02:00Z' });
    await p.handle.refresh();
    await settle();
    expect(w23Count()).toBe(1);
    const sheetHead = app().querySelector('article.sheet > .sheet-body > .sheet-head')!;
    expect(sheetHead.nextElementSibling?.classList.contains('switch-head')).toBe(true);
  });
});

describe('W25', () => {
  const ANSWERING_SCREENS = ['#/item/v2-confirm', '#/confirm/v2-confirm/option-2'];
  it.each(ANSWERING_SCREENS)('on an answering screen (%s), the mode off and no current key: W25 once, in the bar, none in the header', async (hash) => {
    await page(hash, stateOf('off', { switchFrom: FROM }));
    expect(await until(() => text().includes(W25))).toBe(true);
    await settle();
    expect(w25Nodes().length).toBe(1);
    expect(w25Nodes()[0]!.closest('.answer-bar, .strip, .screen, article')).not.toBeNull();
    for (const head of heads()) expect(head.textContent).not.toContain(W25);
    expect(app().querySelector('.switch-head p')).toBeNull();
  });

  it('on the item sheet W25 sits inside the answer bar', async () => {
    await page('#/item/v2-confirm', stateOf('off', { switchFrom: FROM }));
    expect(await until(() => text().includes(W25))).toBe(true);
    await settle();
    expect(w25Nodes().length).toBe(1);
    expect(w25Nodes()[0]!.closest('.answer-bar')).not.toBeNull();
  });

  it('on a run with the mode off and no key: nowhere on a session-kind card, once in the bar on the next tap-kind card', async () => {
    await page('#/run/beta/v2-session', stateOf('off', { switchFrom: FROM }));
    await until(() => document.querySelector('.answer-bar') !== null);
    await settle();
    expect(app().querySelector('.answer-bar')).not.toBeNull();
    expect(text()).not.toContain(W25);
    await go('#/run/alpha/v2-tap');
    expect(await until(() => text().includes(W25))).toBe(true);
    await settle();
    expect(w25Nodes().length).toBe(1);
    expect(w25Nodes()[0]!.closest('.answer-bar')).not.toBeNull();
  });

  it('at Home W25 is in the header', async () => {
    await page('#/', stateOf('off', { switchFrom: FROM }));
    expect(await until(() => text().includes(W25))).toBe(true);
    await settle();
    expect(w25Nodes().length).toBe(1);
    expect(w25Nodes()[0]!.closest('.switch-head')).not.toBeNull();
  });
});

describe('switch.css', () => {
  const css = readFileSync(process.cwd() + '/site/public/app/slots/switch.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const flat = css.replace(/\s+/g, ' ').trim();
  it('an emptied header takes no room', () => {
    expect(flat).toContain('.switch-head:empty { display: none; }');
  });
  it('a notice inside a sheet body keeps its page background, so it reads as a box', () => {
    expect(flat).toContain('.sheet-body > .switch-head .notice { background: var(--bg); }');
  });
  it('the notice\'s Continue and link have their spacing', () => {
    expect(flat).toContain('.notice .button + .plain-link { margin-left: 12px; }');
  });
});
