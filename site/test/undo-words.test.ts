// @vitest-environment happy-dom
// An Undo that has not reached the site once its wait is over: the answer's own card goes on saying so, and it is
// spoken once. Made-up values only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { addCardLines, cancel, cardDrawsHeldLine, heldEntriesForTests,holdAnswer, lineFor, receiptLineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { W13 } from '../public/app/view-held.js';
import { resetYourAnswers } from '../public/app/view-answers.js';
import { answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';

const M = MODES[0]!;
const T0 = new Date('2026-12-02T22:00:00Z');
const A = 'v2-tap';
const B = 'v2-confirm';
const NOT_YET = 'Undo has not reached the site yet. Still trying.';
const KEEP_OPEN = ' Keep this page open until it has.';
const WITHIN = 'Undo has not reached the site yet. Try again';
const UNDOING = 'Undoing…';
const ARRIVED = 'Sent: it arrived before you cancelled';
/** Read by a path in a variable, as the look's own tests read it. */
const HOME_JS = '../public/app/look/home.js';

let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
let asked = 0;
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
const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
const withdraws = () => net.calls.filter((c) => c.url === '/api/answers/withdraw').length;
const states = () => heldEntriesForTests().map((e) => [e.item, e.state]);
const buttonIn = (root: Element | null | undefined, label: string) => [...(root?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label);
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  b!.dispatchEvent(new Event('click', { bubbles: true }));
};
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};
/** The held line drawn on the screen's card. */
const cardLine = () => app().querySelector('.answer-rows .held-line');
const cardText = () => cardLine()?.textContent ?? null;
const answer = async (item: string, waitMs?: number) => {
  asked++;
  expect(await holdAnswer(signedFor(itemById(item), 'proposed', M, asked), waitMs)).toEqual({ ok: true });
  await advance(0);
};
const on = (over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode: M.mode }, ...over });
const start = async (look: { screens: Record<string, unknown> } | null = null) => {
  useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(M), answeringChanged: vi.fn(answeringChanged) });
  const f = await fakeDeps({
    current: { session: ID(900), mode: M.mode, until: M.until },
    prepareAnswers: [A, B].map((id, i) => fullPreparedFor(itemById(id), M, i + 1)),
    signs: [A, B].map(() => SIG),
  });
  f.deps.give = holdAnswer;
  f.deps.lineFor = (item: string) => lineFor(item) ?? receiptLineFor(item);
  useAnswering(f.deps);
  page = await (load as any)(loader, () => {}, [{}, cardSlot, {}, holdSlot, answersSlot, {}], look);
  await advance(0);
};
const becomes = async (state: any) => {
  stateNow = state;
  await page.refresh();
  await advance(0);
};
/** What the announcer says from now on of an Undo that has not reached the site. */
const hears = () => {
  const said: string[] = [];
  let last = '';
  new MutationObserver(() => {
    const t = document.querySelector('.announcer')?.textContent ?? '';
    if (t !== last && t.startsWith('Undo has not')) said.push(t);
    last = t;
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  return said;
};
/** The site is not reached by any withdraw until it is told to. */
const unreached = () => net.withdraw.push(...Array(100).fill('reject'));
/** From the next call on, the site answers a withdraw with `body`. */
const siteTakes = (body: { state: string }) => {
  net.withdraw.length = withdraws();
  net.withdraw.push({ status: 200, body });
};
/** Undo on the card of the answer to A, past its guard. */
const tapCard = async () => {
  await go('#/item/v2-tap');
  await advance(600);
  press(buttonIn(cardLine(), 'Undo'));
  await advance(0);
};
/** An Undo on the card that does not reach the site, the wait then over. */
const waitedOut = async () => {
  unreached();
  await start();
  await answer(A);
  await tapCard();
  await advance(61_000);
  expect(states()).toEqual([[A, 'cancelling']]);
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
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetYourAnswers();
  useMotion(null);
  useIdbFactory(fakeIdb().factory);
  net = fakeFetch();
  asked = 0;
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  stateNow = on();
  await go('#/');
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetYourAnswers();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the wait over, the Undo still not at the site', () => {
  it('the card says so, with no Try again', async () => {
    await waitedOut();
    expect(cardText()).toBe(NOT_YET);
    expect(buttonIn(app().querySelector('.answer-rows'), 'Try again')).toBeUndefined();
  });

  it('in the new look\'s panel too, and spoken there', async () => {
    unreached();
    await start({ screens: { home: (await import(/* @vite-ignore */ HOME_JS)).mountedHome } });
    await answer(B);
    const panel = () => app().querySelector('.plain-panel')!;
    expect(panel().querySelector('article')!.getAttribute('data-item')).toBe(B);
    await advance(600);
    const said = hears();
    press(buttonIn(panel(), 'Undo'));
    await advance(61_000);
    expect(said).toEqual([NOT_YET]);
    expect(panel().querySelector('.held-line')?.textContent).toBe(NOT_YET);
    expect(buttonIn(panel(), 'Try again')).toBeUndefined();
  });

  it('an answer in this page\'s memory alone says to keep the page open', async () => {
    useIdbFactory({ open() { throw new Error('no store'); } } as never);
    const said = hears();
    await waitedOut();
    expect(cardText()).toBe(NOT_YET + KEEP_OPEN);
    expect(said).toEqual([NOT_YET + KEEP_OPEN]);
  });

  it('is spoken once, whatever retries, draws and changes of address follow', async () => {
    const said = hears();
    await waitedOut();
    expect(said).toEqual([NOT_YET]);
    const before = withdraws();
    await advance(200_000);
    expect(withdraws() - before).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < 5; i++) await page.refresh();
    for (const hash of ['#/', '#/answers', '#/item/v2-tap']) await go(hash);
    await advance(1_000);
    expect(cardText()).toBe(NOT_YET);
    expect(said).toEqual([NOT_YET]);
  });

  it('is not spoken with Home on screen as the wait ends, nor on going to the card afterwards', async () => {
    unreached();
    await start();
    await answer(A);
    await tapCard();
    await go('#/');
    const said = hears();
    await advance(61_000);
    expect(app().querySelector('.hold-strip > p')?.textContent).toBe(NOT_YET);
    await go('#/answers');
    expect(app().querySelector('.answer-entry')!.textContent).toContain(NOT_YET);
    await go('#/item/v2-tap');
    await advance(120_000);
    expect(cardText()).toBe(NOT_YET);
    expect(said).toEqual([]);
  });

  it('is not spoken with another item\'s card on screen', async () => {
    unreached();
    await start();
    await answer(A);
    await tapCard();
    await go('#/item/v2-confirm');
    const said = hears();
    await advance(120_000);
    expect(states()).toEqual([[A, 'cancelling']]);
    expect(said).toEqual([]);
  });

  it('is not spoken on its own card while the held line is hidden there', async () => {
    unreached();
    await start();
    await answer(A);
    await tapCard();
    addCardLines({ lineFor: (item) => (item === A ? { line: h('p', null, 'Made-up gate words'), confirm: false } : null), gate: true });
    await page.refresh();
    await advance(0);
    expect(cardDrawsHeldLine(A)).toBe(false);
    const said = hears();
    await advance(120_000);
    expect(states()).toEqual([[A, 'cancelling']]);
    expect(said).toEqual([]);
  });

  it('is not spoken where its own sheet is on screen with no answer rows', async () => {
    unreached();
    await start();
    await answer(A);
    await tapCard();
    await go('#/item/v2-confirm');
    // A text with a barred character cannot be answered on this page: the sheet is drawn with no answer rows.
    const barred = (text: string) => `${text}${String.fromCharCode(0x202e)}`;
    const items = exampleDisplayV2.items.map((i) => (i.id === A ? { ...i, fields: i.fields.map((f) => (f.name === 'why' ? { ...f, text: barred('Made up') } : f)) } : i));
    await becomes(on({ display: { ...exampleDisplayV2, items }, receivedAt: '2026-12-02T11:31:00Z' }));
    await go('#/item/v2-tap');
    expect(app().querySelector('article[data-item]')!.getAttribute('data-item')).toBe(A);
    expect(app().querySelector('.answer-rows')).toBeNull();
    const said = hears();
    await advance(120_000);
    expect(states()).toEqual([[A, 'cancelling']]);
    expect(said).toEqual([]);
  });

  it('is spoken once when the clock has jumped past the wait and a try fails before the wait\'s own timer', async () => {
    unreached();
    await start();
    await answer(A);
    await tapCard();
    const said = hears();
    vi.setSystemTime(T0.getTime() + 70_000);
    window.dispatchEvent(new Event('online'));
    await advance(1_000);
    expect(cardText()).toBe(NOT_YET);
    expect(said).toEqual([NOT_YET]);
    await advance(61_000);
    expect(said).toEqual([NOT_YET]);
  });

  it('a kept Undo is not spoken, within the wait or after it', async () => {
    net.withdraw.push(...Array(100).fill({ status: 404 }));
    await start();
    await answer(A);
    const said = hears();
    await tapCard();
    await advance(30_000);
    expect(cardText()).toBe(NOT_YET + ' Try again');
    await advance(120_000);
    expect(cardText()).toBe(NOT_YET + ' Try again');
    expect(said).toEqual([]);
  });

  it('is not spoken behind a lock that has fallen', async () => {
    unreached();
    await start();
    await answer(A);
    await tapCard();
    const said = hears();
    document.getElementById('app')!.removeAttribute('id');
    await advance(61_000);
    expect(states()).toEqual([[A, 'cancelling']]);
    expect(said).toEqual([]);
  });

  it('is not spoken on another person\'s page', async () => {
    unreached();
    await start();
    await answer(A);
    await tapCard();
    await becomes(on({ me: { label: 'Other', owner: false }, receivedAt: '2026-12-02T11:31:00Z' }));
    const said = hears();
    await advance(61_000);
    expect(states()).toEqual([[A, 'cancelling']]);
    expect(said).toEqual([]);
  });

  it.each([
    ['taken back', { state: 'withdrawn' }, W13],
    ['sent after all', { state: 'held' }, ARRIVED],
  ])('%s: the card then says so', async (_name, body, words) => {
    await waitedOut();
    expect(cardText()).toBe(NOT_YET);
    siteTakes(body);
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(app().querySelector('.answer-rows')!.textContent).toContain(words);
    expect(app().querySelector('.answer-rows')!.textContent).not.toContain('Still trying');
  });
});

describe('what stays as it was', () => {
  it('within the wait: the line with Try again, and nothing spoken', async () => {
    unreached();
    await start();
    await answer(A);
    const said = hears();
    await tapCard();
    await advance(30_000);
    expect(cardText()).toBe(WITHIN);
    expect(said).toEqual([]);
  });

  it('a first ask still on its way after the wait: "Undoing…" until it has failed', async () => {
    net.withdraw.push(HOLD);
    unreached();
    await start();
    await answer(A);
    await advance(59_000);
    const said = hears();
    await tapCard();
    await advance(1_000);
    expect(cardText()).toBe(UNDOING);
    expect(said).toEqual([]);
    await advance(WRITE_TIMEOUT_MS);
    expect(cardText()).toBe(NOT_YET);
    await advance(1_000);
    expect(said).toEqual([NOT_YET]);
  });

  it('an Undo a hidden page has not asked: "Undoing…" until the ask on the show has failed', async () => {
    unreached();
    await start();
    await answer(A);
    await go('#/item/v2-tap');
    await advance(600);
    press(buttonIn(cardLine(), 'Undo'));
    setVisibility('hidden');
    await advance(61_000);
    expect(withdraws()).toBe(0);
    expect(cardText()).toBe(UNDOING);
    setVisibility('visible');
    await advance(0);
    expect(cardText()).toBe(NOT_YET);
  });

  it('a Cancel keeps "Cancelling…"', async () => {
    net.answers.push('reject', 'reject', 'reject');
    unreached();
    await start();
    await answer(A, 0);
    const said = hears();
    await go('#/item/v2-tap');
    expect(await cancel(heldEntriesForTests()[0]!.id)).toBe(true);
    await advance(61_000);
    expect(cardText()).toBe('Cancelling…');
    expect(said).toEqual([]);
  });
});
