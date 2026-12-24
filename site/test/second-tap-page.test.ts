// @vitest-environment happy-dom
// The second tap on today's card: the chosen answer says "Tap again to send", and only a press that begins long enough
// after that sends it. Made-up values only.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rulesOf } from './css-rules.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { h } from '../public/app/h.js';
import { HELD_STORE, useIdbFactory } from '../public/app/device-key.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import {
  RETRY_GAPS_MS, addCardLines, holdAnswer, lineFor, needsYou, nowPhase, receiptLineFor, resetCardLines, resetHoldState, sendNow, useHold,
} from '../public/app/answer.js';
import { NOW, aboveMoved } from '../public/app/view-held.js';
import { answeringChanged, resetCardState, tapOk, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as switchSlot } from '../public/app/slots/switch.js';
import { useNeedsYou } from '../public/app/view-run.js';
import { plugSwitch } from '../public/app/view-switch.js';
import { againFace, againMoved, pressesOf, tapAgain, useSendAgain } from '../public/app/send-again.js';

const M = MODES[0]!;
const T0 = new Date('2026-12-02T22:00:00Z');
const AGAIN = 'Tap again to send';
const A = 'v2-tap';
const B = 'v2-confirm';
const C = 'v2-tap-next';
const NONE = 'None of these';
const NOW_URL = '/api/answers/now';

type Reply = { status: number; body?: unknown };

/** The made-up display, with a second tap decision after the first and "None of these" on the first. */
const display = (() => {
  const d = structuredClone(exampleDisplayV2) as any;
  const tap = d.items.find((i: any) => i.id === A);
  tap.offersNone = true;
  tap.fields.push({ name: 'option', text: NONE });
  d.items.push({ ...structuredClone(tap), id: C, order: 3, offersNone: false });
  d.vocab.noneOption = NONE;
  return d;
})();
const itemOf = (id: string) => display.items.find((i: any) => i.id === id);

let fake: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
let asked = 0;
let page: { refresh: () => Promise<void> };
let nowReplies: (Reply | Promise<Reply>)[] = [];
let nowCalls: unknown[] = [];
let slots: any[] = [];
const added: [EventTarget, string, any][] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** Whether the reads of the state fail. */
let readFails = false;
const loader = async (url: string) => {
  if (url === '/api/state' && readFails) throw new Error('down');
  return { ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) };
};
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};

const options = () => app().querySelector('.options')!;
const choices = () => [...options().querySelectorAll('button')] as HTMLButtonElement[];
const choice = (key = 'proposed') => options().querySelector(`button[data-key="${key}"]`) as HTMLButtonElement;
const noneButton = () => options().querySelector('button[data-none]') as HTMLButtonElement;
const wordsIn = (b: Element) => b.querySelector(':scope > .again-words');
const words = (key = 'proposed') => wordsIn(choice(key))?.textContent ?? null;
const records = () => fake.dump(HELD_STORE) as any[];

const pointer = (b: Element, type: string, x = 0) => b.dispatchEvent(new MouseEvent(type, { clientX: x, bubbles: true }));
const click = (b: Element) => b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
/** A whole tap: the press and its click, at one time. */
const tap = async (b: Element = choice()) => {
  pointer(b, 'pointerdown');
  pointer(b, 'pointerup');
  click(b);
  await advance(0);
};
const keydown = (b: Element, key: string, repeat = false) => {
  const e = new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true });
  b.dispatchEvent(e);
  return e;
};
/** What a browser does with a key on a focused button: Enter clicks at each keydown that is not cancelled, Space as it lifts. */
const keyDown = async (key: 'Enter' | ' ', repeat = false) => {
  if (!keydown(choice(), key, repeat).defaultPrevented && key === 'Enter') click(choice());
  await advance(0);
};
const spaceUp = async () => {
  choice().dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }));
  click(choice());
  await advance(0);
};
/** The answer held, as a tap on Confirm leaves it, without moving the page. */
const answer = async (id = A, key = 'proposed', waitMs?: number) => {
  asked++;
  expect(await holdAnswer(signedFor(itemOf(id), key, M, asked), waitMs)).toEqual({ ok: true });
  await advance(0);
};

const on = (over: Record<string, unknown> = {}) =>
  answeringState({ answering: { ...ANSWERING_ON, mode: M.mode }, sendNow: true, chat: true, display, ...over });
const fetcher = (url: string, init?: any): Promise<any> => {
  if (url !== NOW_URL) return net.fetcher(url, init);
  nowCalls.push(JSON.parse(init.body));
  const reply = nowReplies.shift() ?? { status: 200, body: { state: 'released' } };
  return Promise.resolve(reply).then((r) => ({ ok: r.status >= 200 && r.status < 300, status: r.status, type: 'basic', json: async () => r.body }));
};
/** A no that comes when it is called for. */
const lateNo = () => {
  let come = () => {};
  nowReplies.push(new Promise((resolve) => (come = () => resolve({ status: 403 }))));
  return async () => {
    come();
    await advance(0);
  };
};
const start = async (hash = '#/item/' + A) => {
  await go(hash);
  useHold({ fetcher, visitKey: fakeVisitKey(M), answeringChanged: vi.fn(answeringChanged) });
  const f = await fakeDeps({
    current: { session: ID(900), mode: M.mode, until: M.until },
    signs: [SIG, SIG, SIG, SIG],
  });
  let n = 100;
  f.deps.prepareAnswer = async (id: string) => fullPreparedFor(itemOf(id), M, ++n);
  f.deps.give = holdAnswer;
  f.deps.lineFor = (item: string) => lineFor(item) ?? receiptLineFor(item);
  useAnswering(f.deps);
  page = await (load as any)(loader, () => {}, slots, null);
  await advance(0);
};
const becomes = async (state: any) => {
  stateNow = state;
  await page.refresh();
  await advance(0);
};
/** The card with its answer held, the words just come. */
const held = async (hash = '#/item/' + A) => {
  await start(hash);
  await answer();
  expect(words()).toBe(AGAIN);
};
/** `past` ms after the time started again: a tap does nothing now, nor at 599 ms, and one at 600 ms sends. */
const startsAgain = async (b: () => Element = () => choice(), past = 0) => {
  const before = nowCalls.length;
  await tap(b());
  await advance(599 - past);
  await tap(b());
  expect(nowCalls).toHaveLength(before);
  await advance(1);
  await tap(b());
  expect(nowCalls).toHaveLength(before + 1);
};
/** 80 ms after a move a tap does nothing. */
const tooSoon = async () => {
  await advance(80);
  await tap();
  expect(nowCalls).toHaveLength(0);
};

const OFF_FROM = '2026-12-02T20:00:00Z';
/** The Face ID check off in this window, which holds its key: its notice stands above the card until Continue. */
const faceOff = (over: Record<string, unknown> = {}) =>
  on({ answering: { ...ANSWERING_ON, mode: 'off', offOffered: true, switchFrom: OFF_FROM }, ...over });
const notice = () => app().querySelector('.switch-head .notice');
const heldUnderNotice = async (hash: string) => {
  const none = async () => null;
  plugSwitch({
    post: none, sha256: none, sendHeld: none, answeringChanged,
    credentials: { get: none }, visitKey: { drop: () => {} }, card: { take: () => null, hold: () => {} },
    deviceKeys: { make: none, get: async () => ({ from: OFF_FROM }), remove: none },
  } as any);
  slots[5] = switchSlot;
  stateNow = faceOff();
  await held(hash);
  expect(notice()).not.toBeNull();
};
const goOn = () => (notice()!.querySelector('button') as HTMLButtonElement).click();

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
  resetHoldState();
  resetCardState();
  resetCardLines();
  useMotion(null);
  fake = fakeIdb();
  useIdbFactory(fake.factory);
  net = fakeFetch();
  asked = 0;
  readFails = false;
  nowReplies = [];
  nowCalls = [];
  slots = [{}, cardSlot, {}, holdSlot, {}, {}];
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  stateNow = on();
  await go('#/');
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  plugSwitch(null);
  useNeedsYou(needsYou);
  resetCardState();
  resetCardLines();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('what the chosen answer shows', () => {
  it('held: it alone is live and says the words, last in its name; the others stay disabled and do nothing', async () => {
    await held();
    expect(choice().disabled).toBe(false);
    expect(choice().lastElementChild!.className).toBe('again-words');
    expect(choice().textContent!.endsWith(AGAIN)).toBe(true);
    const others = choices().filter((b) => b !== choice());
    expect(others.length).toBeGreaterThan(1);
    expect(others.map((b) => b.disabled)).toEqual(others.map(() => true));
    expect(others.map(wordsIn)).toEqual(others.map(() => null));
    await advance(1_000);
    for (const b of others) await tap(b);
    expect(nowCalls).toHaveLength(0);
    expect(words()).toBe(AGAIN);
  });

  it('tapped: "Sending now", aria-disabled; "Sent" follows, with no second call for a further tap', async () => {
    await held();
    net.answers.push('hold');
    nowReplies.push({ status: 503 });
    await advance(600);
    await tap();
    expect(words()).toBe(NOW);
    expect(choice().getAttribute('aria-disabled')).toBe('true');
    expect(choice().disabled).toBe(false);
    await advance(1_000);
    await tap();
    await keyDown('Enter');
    expect(nowCalls).toHaveLength(1);
    expect(choice().getAttribute('aria-pressed')).toBe('true');
  });

  it('the second tap by a key leaves the focus on the answer, as it is sent and when a no brings the offer back', async () => {
    await held();
    choice().focus();
    const no = lateNo();
    await advance(600);
    const tapped = choice();
    await keyDown('Enter');
    expect(words()).toBe(NOW);
    expect(choice()).not.toBe(tapped);
    expect(document.activeElement).toBe(choice());
    await no();
    expect(words()).toBe(AGAIN);
    expect(choice().hasAttribute('aria-disabled')).toBe(false);
    expect(document.activeElement).toBe(choice());
  });

  it('the focus elsewhere, or nowhere, is not taken to the answer', async () => {
    await held();
    const no = lateNo();
    await advance(600);
    const more = app().querySelector('button.menu-more') as HTMLElement;
    more.focus();
    await tap();
    expect(words()).toBe(NOW);
    expect(document.activeElement).toBe(more);
    more.blur();
    await no();
    expect(words()).toBe(AGAIN);
    expect(document.activeElement).toBe(document.body);
  });

  it.each([
    ['sendNow missing', undefined],
    ['sendNow on, before the words come', true],
  ])('an answer picked by a key, %s: the focus falls to the page, as it did before the second tap', async (_name, sendNowIs) => {
    stateNow = on({ sendNow: sendNowIs });
    await start();
    await advance(600);
    const picked = choice('option-1');
    picked.focus();
    expect(document.activeElement).toBe(picked);
    keydown(picked, 'Enter');
    click(picked);
    await advance(0);
    expect(choice('option-1').getAttribute('aria-pressed')).toBe('true');
    expect(app().querySelector('.again-words')).toBeNull();
    expect(document.activeElement === document.body).toBe(true);
  });

  it('"None of these": its text has a span of its own only where the words stand', async () => {
    await start();
    const bare = [...noneButton().childNodes];
    expect(bare.map((n) => [n.nodeType, n.textContent])).toEqual([[Node.TEXT_NODE, NONE]]);
    await answer(A, 'option-2');
    nowReplies.push({ status: 503 });
    const parts = () => [...noneButton().childNodes].map((n) => [(n as Element).className, n.textContent]);
    expect(parts()).toEqual([['selected-mark', '✓'], ['option-text', NONE], ['again-words', AGAIN]]);
    await advance(600);
    await tap(noneButton());
    expect(parts()).toEqual([['selected-mark', '✓'], ['option-text', NONE], ['again-words', NOW]]);
  });

  it.each([
    ['today\'s sheets', ['slots/card.css', '../app.css']],
    ['look/base.css', ['look/base.css']],
  ])('"None of these" with the words, by %s: one line for tick and text, clear of the ring, "Sending now" at full strength', async (_name, sheets) => {
    const style = document.createElement('style');
    style.textContent = sheets.map((s) => readFileSync('site/public/app/' + s, 'utf8').replace(/@import[^;]*;/g, '')).join('\n');
    document.head.append(style);
    try {
      await start();
      const px = (v: string) => parseFloat(v) || 0;
      const RING = 3;
      expect(px(getComputedStyle(noneButton()).paddingTop)).toBe(0);
      await answer(A, 'option-2');
      const look = () => getComputedStyle(noneButton());
      expect(look().boxShadow).toContain(`${RING}px`);
      for (const side of [look().paddingTop, look().paddingBottom]) expect(px(side)).toBeGreaterThanOrEqual(RING + 8);
      expect(look().flexWrap).toBe('wrap');
      // The text's own width never sends it to a line under the tick.
      const text = getComputedStyle(noneButton().querySelector('.option-text')!);
      expect([text.flexGrow, text.flexShrink, text.flexBasis]).toEqual(['0', '1', 'auto']);
      // Room for the tick, about 14 px, and the gap of 6.
      expect(Number(/^calc\(100% - ([\d.]+)px\)$/.exec(text.maxWidth)?.[1])).toBeGreaterThanOrEqual(24);
      nowReplies.push({ status: 503 });
      await advance(600);
      await tap(noneButton());
      expect(wordsIn(noneButton())?.textContent).toBe(NOW);
      expect(look().opacity).toBe('1');
    } finally {
      style.remove();
    }
  });

  it('a paint that finds the same face leaves the button and its words as they stand, focus too', async () => {
    await held();
    const button = choice();
    const span = wordsIn(button);
    button.focus();
    answeringChanged();
    await advance(1_000);
    answeringChanged();
    expect(choice()).toBe(button);
    expect(wordsIn(choice())).toBe(span);
    expect(document.activeElement).toBe(button);
    expect(choices().map((b) => b.dataset.key)).toEqual(['proposed', 'option-1', 'option-2']);
    // The kept button still takes the tap.
    await tap(button);
    expect(nowCalls).toHaveLength(1);
  });

  it.each(['slots/card.css', 'look/base.css'])('"Sending now" pressed shows nothing, by a rule heavier than the press\'s own: %s', (sheet) => {
    const pressed = 'button[data-key][aria-disabled="true"]:has(> .again-words):active';
    const rule = rulesOf(readFileSync('site/public/app/' + sheet, 'utf8')).find((r) => r.ctx.length === 0 && r.selectors.includes(pressed));
    expect([rule?.decls.get('transform'), rule?.decls.get('opacity')]).toEqual(['none', '1']);
  });

  it('sendNow missing and sendNow false draw one and the same card, with no words and no listener but the click', async () => {
    const heard: string[] = [];
    const real = HTMLElement.prototype.addEventListener;
    vi.spyOn(HTMLElement.prototype, 'addEventListener').mockImplementation(function (this: HTMLElement, ...args: any[]) {
      if (this.matches('button[data-key]')) heard.push(args[0]);
      return (real as any).apply(this, args);
    } as any);
    stateNow = on({ sendNow: undefined });
    await start();
    await answer();
    expect(records()).toHaveLength(1);
    const missing = app().querySelector('article')!.cloneNode(true);
    await becomes(on({ sendNow: false }));
    expect(app().querySelector('article')!.isEqualNode(missing)).toBe(true);
    expect([...new Set(heard)]).toEqual(['click']);
    const drawn = app().querySelector('article')!.cloneNode(true);
    expect(app().querySelector('.again-words')).toBeNull();
    expect(choices().map((b) => b.disabled)).toEqual(choices().map(() => true));
    useSendAgain(null);
    answeringChanged();
    expect(app().querySelector('article')!.isEqualNode(drawn)).toBe(true);
    useSendAgain({ phase: nowPhase, send: sendNow });
  });

  it('with the engine taken away nothing is offered, though the state says sendNow', async () => {
    await held();
    useSendAgain(null);
    answeringChanged();
    expect(app().querySelector('.again-words')).toBeNull();
    expect(choice().disabled).toBe(true);
    await advance(600);
    await tap();
    expect(nowCalls).toHaveLength(0);
    useSendAgain({ phase: nowPhase, send: sendNow });
  });

  it('a confirming decision takes it on its card; its screen draws and takes nothing', async () => {
    await start('#/item/' + B);
    await answer(B);
    expect(words()).toBe(AGAIN);
    await go('#/confirm/' + B + '/proposed');
    await advance(1_000);
    const screen = app().querySelector('[data-screen="confirm"]')!;
    expect(screen).not.toBeNull();
    expect(screen.querySelector('.again-words')).toBeNull();
    for (const n of screen.querySelectorAll('.option, .answer-chosen')) await tap(n);
    expect(nowCalls).toHaveLength(0);
    await go('#/item/' + B);
    await startsAgain();
  });
});

describe('the clock', () => {
  it('599 ms is too soon, 600 ms is not', async () => {
    await held();
    // With no clear reply the button goes on saying that it is being sent.
    nowReplies.push({ status: 503 });
    await advance(599);
    await tap();
    expect(nowCalls).toHaveLength(0);
    await advance(1);
    await tap();
    expect(nowCalls).toHaveLength(1);
    expect(words()).toBe(NOW);
  });

  it('a press begun at 599 ms and lifted at 3,000 does nothing', async () => {
    await held();
    await advance(599);
    pointer(choice(), 'pointerdown');
    await advance(2_401);
    pointer(choice(), 'pointerup');
    click(choice());
    await advance(0);
    expect(nowCalls).toHaveLength(0);
    await tap();
    expect(nowCalls).toHaveLength(1);
  });

  it('a double tap of 80 ms does nothing', async () => {
    await held();
    await tap();
    await advance(80);
    await tap();
    expect(nowCalls).toHaveLength(0);
  });

  it('Enter counts from 600 ms; a held Enter repeats no click', async () => {
    await held();
    await advance(599);
    expect(keydown(choice(), 'Enter').defaultPrevented).toBe(false);
    click(choice());
    await advance(1);
    expect(keydown(choice(), 'Enter', true).defaultPrevented).toBe(true);
    expect(keydown(choice(), ' ', true).defaultPrevented).toBe(true);
    expect(nowCalls).toHaveLength(0);
    keydown(choice(), 'Enter');
    click(choice());
    await advance(0);
    expect(nowCalls).toHaveLength(1);
  });

  it('Space down at 599 ms and lifted at 3,000 does nothing, its repeats and another key between; the next one sends', async () => {
    await held();
    await advance(599);
    await keyDown(' ');
    for (let i = 0; i < 24; i++) {
      await advance(100);
      await keyDown(' ', true);
    }
    keydown(choice(), 'Shift');
    await advance(1);
    await spaceUp();
    expect(nowCalls).toHaveLength(0);
    await keyDown(' ');
    await spaceUp();
    expect(nowCalls).toHaveLength(1);
  });

  it('Enter held from 599 ms to 3,000 does nothing; the next one sends', async () => {
    await held();
    await advance(599);
    await keyDown('Enter');
    for (let i = 0; i < 24; i++) {
      await advance(100);
      await keyDown('Enter', true);
    }
    expect(nowCalls).toHaveLength(0);
    await keyDown('Enter');
    expect(nowCalls).toHaveLength(1);
  });

  it.each(['Enter', 'a tap'])('Space down at 100 ms, %s at 200, Space lifted at 700: nothing is sent; the next Space sends', async (between) => {
    await held();
    await advance(100);
    await keyDown(' ');
    await advance(100);
    if (between === 'Enter') await keyDown('Enter');
    else await tap();
    await advance(500);
    await spaceUp();
    expect(nowCalls).toHaveLength(0);
    await keyDown(' ');
    await spaceUp();
    expect(nowCalls).toHaveLength(1);
  });

  it('a finger down while Space is held keeps its own beginning when Space lifts first', async () => {
    await held();
    await keyDown(' ');
    await advance(300);
    pointer(choice(), 'pointerdown');
    await advance(200);
    await spaceUp();
    await advance(200);
    pointer(choice(), 'pointerup');
    click(choice());
    await advance(0);
    expect(nowCalls).toHaveLength(0);
  });

  it('Space down and the focus gone: the next click, with no press of its own, sends', async () => {
    await held();
    choice().focus();
    await advance(100);
    await keyDown(' ');
    choice().blur();
    await advance(500);
    click(choice());
    await advance(0);
    expect(nowCalls).toHaveLength(1);
  });

  it('a click with no press counts as begun now, whatever an earlier press did', async () => {
    await held();
    pointer(choice(), 'pointerdown');
    await advance(600);
    // A key's click has no press of its own.
    keydown(choice(), 'Enter');
    click(choice());
    await advance(0);
    expect(nowCalls).toHaveLength(1);
  });

  it('a click alone counts', async () => {
    await held();
    await advance(600);
    click(choice());
    await advance(0);
    expect(nowCalls).toHaveLength(1);
  });

  it('a finger that moved 10 px is no tap; 9 px is one', async () => {
    await held();
    await advance(600);
    pointer(choice(), 'pointerdown');
    pointer(choice(), 'pointerup', 10);
    click(choice());
    await advance(0);
    expect(nowCalls).toHaveLength(0);
    pointer(choice(), 'pointerdown');
    pointer(choice(), 'pointerup', 9);
    click(choice());
    await advance(0);
    expect(nowCalls).toHaveLength(1);
  });

  it('a press held across a paint of the same face is still measured from its beginning', async () => {
    await held();
    await advance(100);
    pointer(choice(), 'pointerdown');
    await advance(700);
    answeringChanged();
    pointer(choice(), 'pointerup');
    click(choice());
    await advance(0);
    expect(nowCalls).toHaveLength(0);
  });
});

describe('what starts the 600 ms again', () => {
  it('a line put in above the answers', async () => {
    await held();
    await advance(10_000);
    aboveMoved();
    await startsAgain();
  });

  it.each(['#/item/' + A, '#/run/alpha/' + A])('the Face ID notice gone at Continue: %s', async (hash) => {
    await heldUnderNotice(hash);
    await advance(5_000);
    goOn();
    expect(notice()).toBeNull();
    await tooSoon();
    await startsAgain(undefined, 80);
  });

  it.each(['#/item/' + A, '#/run/alpha/' + A])('the Face ID notice come back above the answers: %s', async (hash) => {
    await heldUnderNotice(hash);
    await advance(1_000);
    goOn();
    await advance(5_000);
    // A page restored by Back is a new visit: the notice is due again.
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    await becomes(faceOff({ receivedAt: '2026-12-02T11:31:00Z' }));
    expect(notice()).not.toBeNull();
    expect(words()).toBe(AGAIN);
    await tooSoon();
    await startsAgain(undefined, 80);
  });

  it.each(['come', 'gone'])('the run head\'s "not delivered" %s with a newer state', async (way) => {
    const need = [{ item: C, at: 1 }];
    let now = way === 'come' ? [] : need;
    useNeedsYou(() => now);
    await held('#/run/alpha/' + A);
    const control = () => app().querySelector('a.run-attention');
    expect(control() === null).toBe(way === 'come');
    await advance(5_000);
    now = way === 'come' ? need : [];
    await becomes(on({ receivedAt: '2026-12-02T11:31:00Z' }));
    expect(control() === null).toBe(way === 'gone');
    expect(words()).toBe(AGAIN);
    await tooSoon();
    await startsAgain(undefined, 80);
  });

  it('not a newer state that moves nothing', async () => {
    await held('#/run/alpha/' + A);
    await advance(500);
    await becomes(on({ receivedAt: '2026-12-02T11:31:00Z' }));
    await advance(100);
    await tap();
    expect(nowCalls).toHaveLength(1);
  });

  it('not the send settling at its second try, though the shared guard starts again', async () => {
    await start();
    net.answers.push({ status: 503 });
    await answer();
    expect(words()).toBe(AGAIN);
    await advance(RETRY_GAPS_MS[0]! - 1);
    expect(tapOk()).toBe(true);
    await advance(1);
    expect(tapOk()).toBe(false);
    expect(words()).toBe(AGAIN);
    await advance(100);
    await tap();
    expect(nowCalls).toHaveLength(1);
  });

  it('a double tap that leaves for the decision, the sheet and a run card gone back to', async () => {
    for (const hash of ['#/item/' + A, '#/run/alpha/' + A]) {
      if (hash === '#/item/' + A) await held(hash);
      await advance(5_000);
      await go('#/');
      await advance(80);
      await go(hash);
      expect(words()).toBe(AGAIN);
      await advance(80);
      await startsAgain(undefined, 80);
      if (hash === '#/item/' + A) {
        // The next round needs an answer that can still take it.
        resetHoldState();
        useHold({ fetcher, visitKey: fakeVisitKey(M), answeringChanged });
        fake = fakeIdb();
        useIdbFactory(fake.factory);
        await becomes(on({ receivedAt: '2026-12-02T11:31:00Z' }));
        await answer();
      }
    }
  });

  it('the page hidden and shown', async () => {
    await held();
    await advance(5_000);
    setVisibility('hidden');
    setVisibility('visible');
    await advance(0);
    await startsAgain();
  });

  it('a double tap that closes the More menu over it', async () => {
    await held();
    await advance(5_000);
    (app().querySelector('button.menu-more') as HTMLElement).click();
    await advance(1_000);
    expect(app().querySelector('.menu')).not.toBeNull();
    pointer(choice(), 'pointerdown');
    expect(app().querySelector('.menu')).toBeNull();
    pointer(choice(), 'pointerup');
    click(choice());
    await advance(80);
    await startsAgain(undefined, 80);
  });

  /** A second failed read, 700 ms after the More menu was opened over the card: the page is drawn without the menu. */
  const menuTaken = async () => {
    readFails = true;
    await page.refresh();
    await advance(700);
    const more = () => app().querySelector('button.menu-more') as HTMLElement;
    more().click();
    await advance(700);
    expect(app().querySelector('.menu')).not.toBeNull();
    await page.refresh();
    expect(app().querySelector('.menu, .menu-layer')).toBeNull();
    expect(more().getAttribute('aria-expanded')).toBe('false');
  };

  it.each(['#/item/' + A, '#/run/alpha/' + A])('an open More menu that a draw of the page takes away: %s', async (hash) => {
    await held(hash);
    await menuTaken();
    await startsAgain();
  });

  it.each(['#/item/' + A, '#/run/alpha/' + A])('and without sendNow such a draw is as before, the shared guard too: %s', async (hash) => {
    stateNow = on({ sendNow: undefined });
    await start(hash);
    await answer();
    await menuTaken();
    expect([words(), tapOk()]).toEqual([null, false]);
    await tap();
    await advance(599);
    expect(tapOk()).toBe(false);
    await advance(1);
    expect(tapOk()).toBe(true);
    await tap();
    expect([words(), choice().disabled, nowCalls.length]).toEqual([null, true, 0]);
  });

  it('the offer come back at once after a no', async () => {
    await held();
    nowReplies.push({ status: 403 });
    await advance(600);
    await tap();
    expect(nowCalls).toHaveLength(1);
    expect(words()).toBe(AGAIN);
    await startsAgain();
  });

  it('the offer come back with a newer state after a 404', async () => {
    await held();
    nowReplies.push({ status: 404 });
    await advance(600);
    await tap();
    expect(words()).toBeNull();
    await advance(5_000);
    await becomes(on({ receivedAt: '2026-12-02T11:31:00Z' }));
    expect(words()).toBe(AGAIN);
    await startsAgain();
  });

  it('the words come back after a line that hid the chosen answer', async () => {
    let closed = false;
    await held();
    addCardLines({ gate: true, lineFor: () => (closed ? { line: h('p', null, 'closed for now'), confirm: false } : null) });
    closed = true;
    answeringChanged();
    expect(app().querySelector('.again-words')).toBeNull();
    await advance(5_000);
    closed = false;
    answeringChanged();
    expect(words()).toBe(AGAIN);
    await startsAgain();
  });

  it('not the send settling', async () => {
    await start();
    const at = net.calls.length;
    net.answers.push('hold');
    await answer();
    expect(words()).toBe(AGAIN);
    await advance(500);
    net.release(at);
    await advance(100);
    await tap();
    await advance(0);
    expect(nowCalls).toHaveLength(1);
  });

  it('not the strip coming', async () => {
    await held();
    await advance(500);
    const strips = () => app().querySelectorAll('.hold-strip').length;
    expect(strips()).toBe(0);
    await answer(B);
    expect(strips()).toBe(1);
    await advance(100);
    await tap();
    expect(nowCalls).toHaveLength(1);
  });
});

describe('where the second tap never reaches', () => {
  it('a double tap on Confirm holds once, and neither sends it sooner nor answers the next card', async () => {
    await start('#/run/alpha/' + A);
    await advance(600);
    const confirm = () => app().querySelector('button.confirm') as HTMLButtonElement;
    // The next card is drawn when the address change is heard.
    const moved = hashChanged();
    confirm().click();
    await advance(80);
    await moved;
    await advance(0);
    expect(location.hash).toBe('#/run/alpha/' + C);
    confirm().click();
    await advance(1_000);
    expect(records()).toHaveLength(1);
    expect(nowCalls).toHaveLength(0);
    // Back on the answered card the second tap is its own, and the next card gets none of it.
    await go('#/run/alpha/' + A);
    await advance(600);
    await tap();
    await tap();
    await advance(2_000);
    expect(nowCalls).toHaveLength(1);
    expect(records()).toHaveLength(1);
  });

  it('"None of these", gone back to from its chat, waits the 600 ms again', async () => {
    await start();
    await answer(A, 'option-2');
    expect(wordsIn(noneButton())?.textContent).toBe(AGAIN);
    expect(noneButton().disabled).toBe(false);
    expect(choices().filter((b) => !b.disabled)).toEqual([noneButton()]);
    await go('#/chat/' + A);
    await advance(5_000);
    await go('#/item/' + A);
    nowReplies.push({ status: 503 });
    await startsAgain(noneButton);
    expect(wordsIn(noneButton())?.textContent).toBe(NOW);
    expect(noneButton().getAttribute('aria-disabled')).toBe('true');
    expect(noneButton().disabled).toBe(false);
  });
});

describe('send-again.js with a made-up engine', () => {
  let phase: null | 'again' | 'going';
  const send = vi.fn(() => true);
  const hand = { phase: () => phase, send };
  beforeEach(() => {
    phase = 'again';
    send.mockClear();
    useSendAgain(hand);
  });
  afterEach(() => useSendAgain({ phase: nowPhase, send: sendNow }));

  it('tapAgain asks the phase itself, and trusts no paint', () => {
    expect(againFace('x', 'card')).toBe('again');
    phase = 'going';
    expect(tapAgain('x', Date.now() + 600)).toBe(false);
    phase = null;
    expect(tapAgain('x', Date.now() + 600)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    phase = 'again';
    expect(tapAgain('x', Date.now() + 600)).toBe(true);
    expect(send).toHaveBeenCalledWith('x');
  });

  it('nothing painted is nothing to tap; a later paint of "again" keeps the time; againMoved starts it now', () => {
    expect(tapAgain('x', Date.now() + 600)).toBe(false);
    againFace('x', 'card');
    vi.setSystemTime(Date.now() + 1_000);
    againFace('x', 'card');
    expect(tapAgain('x', Date.now())).toBe(true);
    againMoved();
    expect(tapAgain('x', Date.now() + 599)).toBe(false);
    expect(tapAgain('x', Date.now() + 600)).toBe(true);
  });

  it('a paint at another place starts the time anew, and one with no place ends it', () => {
    againFace('x', 'card');
    vi.setSystemTime(Date.now() + 5_000);
    expect(againFace('x', 'card with control')).toBe('again');
    expect(tapAgain('x', Date.now() + 599)).toBe(false);
    expect(againFace('x', null)).toBeNull();
    expect(tapAgain('x', Date.now() + 5_000)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('a paint under an open menu starts the time now, and offers nothing by itself', () => {
    againFace('x', 'card');
    const layer = h('div', { class: 'menu-layer' });
    app().append(layer);
    vi.setSystemTime(Date.now() + 5_000);
    expect(againFace('x', 'card')).toBe('again');
    expect(tapAgain('x', Date.now() + 599)).toBe(false);
    phase = null;
    expect(againFace('x', 'card')).toBeNull();
    phase = 'again';
    expect(tapAgain('x', Date.now() + 5_000)).toBe(false);
    againFace('x', 'card');
    layer.remove();
    vi.setSystemTime(Date.now() + 600);
    againFace('x', 'card');
    expect(tapAgain('x', Date.now())).toBe(true);
  });

  it('the page hidden, and shown again, each starts the time now', () => {
    againFace('x', 'card');
    for (const seen of ['hidden', 'visible'] as const) {
      vi.setSystemTime(Date.now() + 5_000);
      setVisibility(seen);
      expect(tapAgain('x', Date.now() + 599), seen).toBe(false);
    }
    expect(send).not.toHaveBeenCalled();
    expect(tapAgain('x', Date.now() + 600)).toBe(true);
  });

  it('it says false when the engine does, and an engine that throws reads as null', () => {
    againFace('x', 'card');
    send.mockReturnValueOnce(false);
    expect(tapAgain('x', Date.now() + 600)).toBe(false);
    const bad = () => {
      throw new Error('broke');
    };
    send.mockImplementationOnce(bad);
    expect(tapAgain('x', Date.now() + 600)).toBe(false);
    useSendAgain({ phase: bad, send });
    expect(againFace('x', 'card')).toBeNull();
    expect(tapAgain('x', Date.now() + 600)).toBe(false);
  });
});

describe('pressesOf', () => {
  const made = (ok = true) => {
    const presses = pressesOf(() => ok);
    const view = {};
    const b = document.createElement('button');
    presses.on(b, view, 'a');
    return { b, take: (key = 'a', timeStamp?: number) => {
      const e = new MouseEvent('click');
      if (timeStamp !== undefined) Object.defineProperty(e, 'timeStamp', { value: timeStamp });
      return presses.take(e, view, key);
    } };
  };
  const at = (b: Element, type: string, timeStamp: number, x = 0) => {
    const e = new MouseEvent(type, { clientX: x });
    Object.defineProperty(e, 'timeStamp', { value: timeStamp });
    b.dispatchEvent(e);
  };

  it('gives when the press began and whether the guard let a tap through then, and forgets a press that is up', () => {
    const { b, take } = made(false);
    at(b, 'pointerdown', 0);
    vi.setSystemTime(T0.getTime() + 300);
    at(b, 'pointerup', 0);
    expect(take()).toEqual({ begun: T0.getTime(), early: true, far: false });
    expect(take()).toEqual({ begun: T0.getTime() + 300, early: false, far: false });
  });

  it.each(['Enter', ' '])('a key %j is a press from its first keydown, never early, and one click takes it', (key) => {
    const { b, take } = made(false);
    const t0 = T0.getTime();
    keydown(b, key);
    vi.setSystemTime(t0 + 300);
    keydown(b, key, true);
    expect(take()).toEqual({ begun: t0, early: false, far: false });
    keydown(b, key, true);
    vi.setSystemTime(t0 + 600);
    expect(take()).toEqual({ begun: t0 + 600, early: false, far: false });
  });

  it('the focus going ends a key\'s press, not a finger\'s', () => {
    const { b, take } = made();
    const t0 = T0.getTime();
    keydown(b, ' ');
    b.dispatchEvent(new FocusEvent('blur'));
    vi.setSystemTime(t0 + 300);
    expect(take().begun).toBe(t0 + 300);
    at(b, 'pointerdown', 0);
    vi.setSystemTime(t0 + 600);
    b.dispatchEvent(new FocusEvent('blur'));
    expect(take().begun).toBe(t0 + 300);
  });

  it('a key that is neither Enter nor Space leaves a finger\'s press alone', () => {
    const { b, take } = made();
    at(b, 'pointerdown', 0);
    vi.setSystemTime(T0.getTime() + 300);
    keydown(b, 'Shift');
    expect(take().begun).toBe(T0.getTime());
  });

  it('a finger that lifts elsewhere while a key is down does not make the key\'s press a far one', () => {
    const { b, take } = made();
    at(b, 'pointerdown', 0, 50);
    vi.setSystemTime(T0.getTime() + 300);
    keydown(b, ' ');
    at(b, 'pointerup', 100, 50);
    expect(take('a', 200)).toEqual({ begun: T0.getTime() + 300, early: false, far: false });
  });

  it('keeps a press still down, and keeps another answer\'s from this one', () => {
    const { b, take } = made();
    at(b, 'pointerdown', 0);
    vi.setSystemTime(T0.getTime() + 300);
    expect(take('b').begun).toBe(T0.getTime() + 300);
    at(b, 'pointerdown', 0);
    vi.setSystemTime(T0.getTime() + 600);
    expect(take().begun).toBe(T0.getTime() + 300);
    expect(take().begun).toBe(T0.getTime() + 300);
  });

  it('a press that went far takes only the click within 500 ms of its end; a cancelled press is forgotten', () => {
    const { b, take } = made();
    const far = () => {
      at(b, 'pointerdown', 900);
      at(b, 'pointerup', 1000, 10);
    };
    far();
    expect(take('a', 1499).far).toBe(true);
    far();
    vi.setSystemTime(T0.getTime() + 2_000);
    expect(take('a', 1500)).toEqual({ begun: T0.getTime() + 2_000, early: false, far: false });
    at(b, 'pointerdown', 0);
    vi.setSystemTime(T0.getTime() + 3_000);
    at(b, 'pointercancel', 0);
    expect(take().begun).toBe(T0.getTime() + 3_000);
  });
});
