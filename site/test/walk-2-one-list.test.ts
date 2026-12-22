// @vitest-environment happy-dom
// An answer on Your answers is always in exactly one row: held, sending, and the moment its 201 arrives (drawn as sending
// until its Sent row is drawn), then Sent, and the Worker's own row once a state lists it. Reached through the router.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { DAY, HOLD, ID, MODES, fakeFetch, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { WORDS, holdAnswer, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { resetCardState } from '../public/app/view-confirm.js';
import { resetYourAnswers } from '../public/app/view-answers.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
let down = false;
let page: { refresh: () => Promise<void> };
const added: [EventTarget, string, any][] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const waitFor = async (label: string, cond: () => boolean, step: number) => {
  for (let rounds = 0; rounds < 50 && !cond(); rounds++) await advance(step);
  expect(cond(), label).toBe(true);
};
const pageFetch = (url: string, init?: any): Promise<any> => {
  if (down && url.startsWith('/api/')) return Promise.reject(new TypeError('Failed to fetch'));
  return net.fetcher(url, init);
};
const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  location.hash = hash;
  await changed;
  await advance(0);
};
const sendIndex = () => net.calls.findIndex((c) => c.url === '/api/answers');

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
  down = false;
  resetAnnouncerForTests();
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetYourAnswers();
  resetVisitKey();
  useMotion(null);
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', pageFetch);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  setVisibility('visible');
});
afterEach(() => {
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetYourAnswers();
  resetVisitKey();
  useMotion(null);
  resetAnnouncerForTests();
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  location.hash = '';
});

describe.each(MODES)('F10: the answer is in exactly one row of Your answers, $mode', (m: Mode) => {
  const CHOICE = (fullPreparedFor(itemById(ITEM), m, 1) as any).offers.proposed.text as string;
  /** The rows of Your answers on screen that carry his answer. */
  const rows = () => [...app().querySelectorAll('[data-screen="answers"] section.answer-entry')].filter((c) => c.querySelector('.capsule')?.textContent === CHOICE);
  const one = (step: string) => {
    expect(app().querySelector('[data-screen="answers"]'), step + ': Your answers is on screen').not.toBeNull();
    expect(rows().length, step + ': in exactly one row').toBe(1);
  };
  type Says = 'held' | 'waiting' | 'sending' | 'cancelling' | 'sent' | 'arrived';
  /** Exactly one row, and the words it says at this step. */
  const says = (step: string, what: Says) => {
    one(step);
    const row = rows()[0]!;
    const text = row.textContent ?? '';
    const buttons = [...row.querySelectorAll('button')].map((b) => b.textContent);
    const label = `${step}: the row says ${what} (${text})`;
    if (what === 'held') {
      expect(text, label).toContain('Sending in');
      expect(buttons, label).toContain('Undo');
    } else if (what === 'waiting' || what === 'sending') {
      expect(text, label).toContain(WORDS.waiting);
      expect(buttons.includes(WORDS.cancel), label).toBe(what === 'waiting');
    } else if (what === 'cancelling') {
      expect(text, label).toContain(WORDS.cancelling);
    } else if (what === 'arrived') {
      expect(text, label).toContain(WORDS.arrived);
    } else {
      expect(text, label).toMatch(/(^|[^:\w])Sent( ·|$)/);
      expect(text, label).not.toContain(WORDS.arrived);
    }
    if (what === 'sent' || what === 'arrived') {
      expect(text, label + ': never waiting after the verdict').not.toContain(WORDS.waiting);
      expect(text, label + ': never cancelling after the verdict').not.toContain(WORDS.cancelling);
      expect(buttons, label + ': no Cancel, Undo or Dismiss').toEqual([]);
    }
  };
  /** The Worker's own row for the answer, as a later state lists it. */
  const workerRow = () => ({
    id: ID(1), item: ITEM, kind: m.mode === 'on' ? 'tap' : 'tap-off', choice: 'proposed', text: CHOICE, day: DAY,
    at: new Date(T0.getTime() + 61_000).toISOString(), sessionFrom: null, receipt: null,
  });
  const start = async (hash: string) => {
    stateNow = answeringState({ answering: { ...ANSWERING_ON, mode: m.mode } });
    location.hash = hash;
    await flush();
    page = await load(loader, () => {}, [{}, cardSlot, {}, holdSlot, answersSlot, {}]);
    await advance(0);
  };
  /** A state from the site, listing the Worker's row or not. */
  const stateSays = async (listed: boolean) => {
    stateNow = { ...stateNow, yourAnswers: listed ? [workerRow()] : [] };
    await page.refresh();
    await advance(0);
  };
  /**
   * The 201 is held back, released, then a state lists the Worker's row, then one leaves it out: one row at every step,
   * Sent from the 201 on, never waiting again.
   */
  const sendAndSettle = async () => {
    await waitFor('the send is on its way', () => sendIndex() >= 0, 1_000);
    says('while sending', 'sending');
    await advance(1_000);
    says('while the reply is out', 'sending');
    net.release(sendIndex());
    await advance(0);
    says('the moment the 201 arrives', 'sent');
    await advance(5_000);
    says('5 s after the 201', 'sent');
    await stateSays(true);
    says('once a state lists the Worker\'s row', 'sent');
    await stateSays(false);
    says('once a later state leaves the Worker\'s row out', 'sent');
    await advance(60_000);
    says('a minute later', 'sent');
  };

  it('(b) held after Your answers was opened, then sent: Sent at once', async () => {
    net.answers[0] = HOLD;
    await start('#/answers');
    // Confirm sends at once: the page is offline for the minute, so the first try that reaches the site is after it.
    down = true;
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    await advance(0);
    says('held', 'held');
    await advance(30_000);
    says('half way through the minute', 'held');
    await advance(30_000);
    down = false;
    window.dispatchEvent(new Event('online'));
    await sendAndSettle();
  });

  it('(a) Your answers opened while the answer is held, then sent: the row reads Sent', async () => {
    net.answers[0] = HOLD;
    await start('#/list');
    // Confirm sends at once: the page is offline for the minute, so the first try that reaches the site is after it.
    down = true;
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    await advance(10_000);
    await go('#/answers');
    says('held, opened', 'held');
    await advance(50_000);
    down = false;
    window.dispatchEvent(new Event('online'));
    await sendAndSettle();
  });

  it('held on a list, waiting offline, Your answers opened, then back online and sent', async () => {
    await start('#/list');
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    down = true;
    await advance(65_000);
    await go('#/answers');
    says('waiting to send', 'waiting');
    net.answers[0] = HOLD;
    down = false;
    window.dispatchEvent(new Event('online'));
    await sendAndSettle();
  });

  it('(d) Cancel loses the race: one row, the arrived line through and after the verdict, never waiting again', async () => {
    await start('#/answers');
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    down = true;
    await advance(65_000);
    says('waiting to send', 'waiting');
    await advance(1_000);
    const cancel = [...rows()[0]!.querySelectorAll('button')].find((b) => b.textContent === WORDS.cancel)!;
    cancel.click();
    await advance(1_000);
    says('cancelling, offline', 'cancelling');
    net.withdraw[0] = { status: 200, body: { state: 'held' } };
    down = false;
    window.dispatchEvent(new Event('online'));
    await waitFor('the withdraw was asked', () => net.calls.some((c) => c.url === '/api/answers/withdraw'), 100);
    await advance(0);
    says('the moment the site says it arrived', 'arrived');
    await advance(5_000);
    says('5 s after the verdict', 'arrived');
    await stateSays(false);
    says('a state that does not list it yet', 'arrived');
    await stateSays(true);
    says('once a state lists the Worker\'s row', 'sent');
    await stateSays(false);
    says('once a later state leaves the Worker\'s row out', 'arrived');
    expect(net.calls.filter((c) => c.url === '/api/answers'), 'it was not sent again').toHaveLength(0);
  });

  /** The old page goes, its 201 had and its record settled; a new page opens at Your answers over the same store. */
  const reload = async () => {
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
    resetHoldState();
    useHold(null);
    resetCardState();
    resetCardLines();
    resetYourAnswers();
    resetVisitKey();
    useMotion(null);
    location.hash = '#/answers';
    await flush();
    page = await load(loader, () => {}, [{}, cardSlot, {}, holdSlot, answersSlot, {}]);
    await advance(0);
  };
  /** Held and sent in the first load: the 201 came and the record was settled there. */
  const sentInOldPage = async () => {
    await start('#/answers');
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    await advance(60_000);
    await waitFor('the send arrived', () => sendIndex() >= 0, 1_000);
    await advance(1_000);
    expect((idb.dump('held') as any[]).some((r) => r.id === ID(1)), 'its record settled in the old page').toBe(false);
  };

  it.skip('known residual: across a reload a just-sent answer can be missing until a state lists it (follow-up): sent by the old page, then a reload whose first state does not list it yet', async () => {
    await sentInOldPage();
    await reload();
    one('the new load, before a state lists it');
    await advance(30_000);
    one('30 s into the new load');
    stateNow = { ...stateNow, yourAnswers: [workerRow()] };
    await page.refresh();
    await advance(0);
    one('once a state lists the Worker\'s row');
    expect(rows()[0]!.textContent ?? '', 'it reads Sent').toContain('Sent');
  });

  it('sent by the old page, then a reload whose first state lists it: one row, Sent', async () => {
    await sentInOldPage();
    stateNow = { ...stateNow, yourAnswers: [workerRow()] };
    await reload();
    says('the new load', 'sent');
  });

  it('held in memory alone, Your answers opened, then sent', async () => {
    net.answers[0] = HOLD;
    await start('#/list');
    idb.failNext('put');
    // Confirm sends at once: the page is offline for the minute, so the first try that reaches the site is after it.
    down = true;
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    await advance(0);
    await go('#/answers');
    says('held in memory', 'held');
    await advance(60_000);
    down = false;
    window.dispatchEvent(new Event('online'));
    await sendAndSettle();
  });
});
