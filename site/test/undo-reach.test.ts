// @vitest-environment happy-dom
// An answer that can still be taken back shows its Undo, and the Undo works, whatever else changes on the page:
// answering switched off, the display gone, a newer answer's word on the strip. Made-up values only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { outboxAtSiteDone, outboxCancel, outboxCancelDone, outboxClaim, outboxSettle, useIdbFactory } from '../public/app/device-key.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { cancel, heldEntriesForTests, holdAnswer, lineFor, receiptLineFor, resendHeld, resetCardLines, resetHoldState, undo, useHold } from '../public/app/answer.js';
import { W13 } from '../public/app/view-held.js';
import { W14, deps as answersDeps, resetYourAnswers } from '../public/app/view-answers.js';
import { answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';

const M = MODES[0]!;
const T0 = new Date('2026-12-02T22:00:00Z');
const ONE = '1 more can still be undone';
const A = 'v2-tap';
const B = 'v2-confirm';

let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
/** Read by a path in a variable, as the look's own tests read it. */
const HOME_JS = '../public/app/look/home.js';
let asked = 0;
let page: { refresh: () => Promise<void> };
/** For each send that left the page: whether an Undo was on the screen as it left. */
let sends: boolean[] = [];
const added: [EventTarget, string, any][] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** In place of a state: the read of it finds no net. */
const NO_NET = 'no net';
/** With no state to give, the read fails. */
const loader = async (url: string) => {
  if (url === '/api/state' && stateNow === NO_NET) throw new Error('down');
  return url === '/api/state' && stateNow === null
    ? { ok: false, status: 500, json: async () => ({}) }
    : { ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) };
};
const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
const undoIn = (root: Element) => [...root.querySelectorAll('button')].find((b) => b.textContent === 'Undo');
/** The strip's own Undo. */
const stripUndo = () => strips().map(undoIn).find((b) => b !== undefined);
const more = () => app().querySelector('.hold-strip > .hold-more')?.textContent ?? null;
/** The line of the strip's own words: null with no strip. */
const word = () => strips()[0]?.querySelector(':scope > p')?.textContent ?? null;
const rowUndos = () => app().querySelectorAll('.answer-entry button.held-undo');
const states = () => heldEntriesForTests().map((e) => [e.item, e.state]);
const posts = (url: string) => net.calls.filter((c) => c.url === url).length;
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
const answer = async (item: string, waitMs?: number) => {
  asked++;
  expect(await holdAnswer(signedFor(itemById(item), 'proposed', M, asked), waitMs)).toEqual({ ok: true });
  await advance(0);
};

/** While it is set, every call waits for it, and is answered as things stand then. */
let slow: Promise<void> | null = null;
const fetcher = async (url: string, init?: any): Promise<any> => {
  if (url === '/api/answers') sends.push(stripUndo() !== undefined);
  if (slow !== null) await slow;
  return net.fetcher(url, init);
};
/** Every call waits from now on, until what this gives is called. */
const slowly = () => {
  let done = () => {};
  slow = new Promise<void>((resolve) => (done = resolve));
  return async () => {
    done();
    slow = null;
    await advance(0);
  };
};

const on = () => answeringState({ answering: { ...ANSWERING_ON, mode: M.mode } });
const start = async (look: { screens: Record<string, unknown> } | null = null) => {
  useHold({ fetcher, visitKey: fakeVisitKey(M), answeringChanged: vi.fn(answeringChanged) });
  const f = await fakeDeps({
    current: { session: ID(900), mode: M.mode, until: M.until },
    prepareAnswers: [A, B].map((id, i) => fullPreparedFor(itemById(id), M, i + 1)),
    signs: [A, B].map(() => SIG),
  });
  f.deps.give = holdAnswer;
  // As the page plugs it: the entry's own line first, then the receipt's.
  f.deps.lineFor = (item: string) => lineFor(item) ?? receiptLineFor(item);
  useAnswering(f.deps);
  page = await (load as any)(loader, () => {}, [{}, cardSlot, {}, holdSlot, answersSlot, {}], look);
  await advance(0);
};
/** The next read of the state gives this one. */
const becomes = async (state: any) => {
  stateNow = state;
  await page.refresh();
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
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetYourAnswers();
  useMotion(null);
  useIdbFactory(fakeIdb().factory);
  net = fakeFetch();
  asked = 0;
  sends = [];
  slow = null;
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

/** Where each kind of answer is when the state changes. */
const WHERE = [
  ['at the site', 'atSite', () => {}],
  ['on the phone, its send failed', 'waiting', () => net.answers.push('reject', 'reject', 'reject', 'reject')],
] as const;

describe.each([
  ['answering switched off', () => answeringState({ answering: null, receivedAt: '2026-12-02T11:31:00Z' })],
  ['the display gone', () => answeringState({ answering: { ...ANSWERING_ON, mode: M.mode }, display: null, receivedAt: null })],
])('%s during the wait', (_name, changed) => {
  describe.each(WHERE)('an answer %s', (_where, state, arrange) => {
    it('one: its Undo stays on the screen', async () => {
      arrange();
      await start();
      await answer(A);
      expect(states()).toEqual([[A, state]]);
      await becomes(changed());
      expect(stripUndo()).toBeDefined();
    });

    it('two: the newest one\'s Undo and the line that counts the other', async () => {
      arrange();
      await start();
      await answer(A);
      await answer(B);
      await becomes(changed());
      expect(stripUndo()).toBeDefined();
      expect(more()).toBe(ONE);
    });

    it('two: Your answers shows an Undo for each', async () => {
      arrange();
      await start();
      await answer(A);
      await answer(B);
      await becomes(changed());
      await go('#/answers');
      expect(rowUndos()).toHaveLength(2);
    });

    it('the page hidden and shown in between', async () => {
      arrange();
      await start();
      await answer(A);
      await becomes(changed());
      setVisibility('hidden');
      await advance(5_000);
      setVisibility('visible');
      await advance(0);
      expect(stripUndo()).toBeDefined();
    });

    it('back again inside the wait: the strip and its Undo are there', async () => {
      arrange();
      await start();
      await answer(A);
      await becomes(changed());
      await advance(5_000);
      await becomes(on());
      expect(stripUndo()).toBeDefined();
    });
  });

  it('an answer held on a hidden phone is not sent on the next show with no Undo on the screen', async () => {
    await start();
    setVisibility('hidden');
    await answer(A);
    expect(states()).toEqual([[A, 'held']]);
    await becomes(changed());
    setVisibility('visible');
    await advance(0);
    expect(sends).toEqual([true]);
  });

  it('a send tried again during the wait leaves only with an Undo on the screen', async () => {
    net.answers.push('reject');
    await start();
    await answer(A);
    await becomes(changed());
    sends = [];
    await advance(4_000);
    expect(sends).toEqual([true]);
  });

  it('the page loaded again in this state: the lock sends what waits, and its Undo is on the screen', async () => {
    await start();
    await answer(A);
    await loadedAgain(changed());
    expect(states()).toEqual([[A, 'atSite']]);
    expect(stripUndo()).toBeDefined();
  });
});

it('the first read of the state fails: what the lock sends has its Undo on the screen', async () => {
  await start();
  await answer(A);
  await loadedAgain(null);
  expect(states()).toEqual([[A, 'atSite']]);
  expect(stripUndo()).toBeDefined();
});

describe('what the Undo does in these states', () => {
  it('the display gone: the Undo of an answer at the site takes it back', async () => {
    await start();
    await answer(A);
    await becomes(answeringState({ display: null, receivedAt: null }));
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(posts('/api/answers/withdraw')).toBe(1);
    expect(states()).toEqual([[A, 'undone']]);
  });

  it('answering off: the site takes no withdraw, and Your answers says the Undo has not reached it', async () => {
    net.withdraw.push({ status: 404 }, { status: 404 }, { status: 404 }, { status: 404 });
    await start();
    await answer(A);
    await becomes(answeringState({ answering: null }));
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[A, 'cancelling']]);
    await go('#/answers');
    expect(app().textContent).toContain('Undo has not reached the site yet.');
  });
});

describe('the wait ends with answering off', () => {
  it('an answer at the site is marked sent by the page; no call is made that could hold it back', async () => {
    await start();
    await answer(A);
    await becomes(answeringState({ answering: null }));
    const before = net.calls.length;
    await advance(61_000);
    expect(states()).toEqual([[A, 'sent']]);
    expect(net.calls.length).toBe(before);
  });

  it('answering off: a send tried again is refused by the site, so nothing leaves', async () => {
    net.answers.push('reject', { status: 404 });
    await start();
    await answer(A);
    await becomes(answeringState({ answering: null }));
    await advance(4_000);
    expect(states()).toEqual([[A, 'refused']]);
  });
});

it('a newer answer\'s "Undone" on the strip: the line counts the older one, and its Undo there works', async () => {
  await start();
  await answer(A);
  await answer(B);
  await advance(600);
  press(stripUndo());
  await advance(0);
  expect(word()).toBe(W13);
  expect(more()).toBe(ONE);
  await go('#/answers');
  await advance(600);
  const q = (itemById(A) as any).fields.find((f: any) => f.name === 'question').text as string;
  const row = [...app().querySelectorAll('.answer-entry')].find((e) => e.textContent!.includes(q))!;
  press(undoIn(row));
  await advance(0);
  expect(states()[0]).toEqual([A, 'undone']);
});

const NOT_YET = 'Undo has not reached the site yet. Still trying.';
const LATE_ALONE = 'Sent: the Undo reached the site too late.';
const LATE = LATE_ALONE + ' To change it, tell the coordinator.';
/** The words of the answer's own card with answering on, and of a Cancel. */
const ARRIVED = 'Sent: it arrived before you cancelled';
const REFUSED = 'Not delivered: the site refused it (answering is switched off)';
const off = () => answeringState({ answering: null, receivedAt: '2026-12-02T11:31:00Z' });
const backOn = () => answeringState({ answering: { ...ANSWERING_ON, mode: M.mode }, receivedAt: '2026-12-02T11:32:00Z' });
/** The site takes no withdraw until it is told to. */
const refuses = () => net.withdraw.push(...Array(100).fill({ status: 404 }));
/** From the next call on, the site answers a withdraw with `body`. */
const siteTakes = (body: { state: string }) => {
  net.withdraw.length = posts('/api/answers/withdraw');
  net.withdraw.push({ status: 200, body });
};
/** A page loaded again: the lock resends what waits, then the page reads the state. */
const loadedAgain = async (state: any) => {
  resetHoldState();
  resetYourAnswers();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  stateNow = state;
  document.body.firstElementChild!.replaceChildren();
  useHold({ fetcher, visitKey: fakeVisitKey(M), answeringChanged: vi.fn(answeringChanged) });
  await resendHeld();
  // The lock is on the page for a moment before it opens.
  await advance(1);
  await start();
  await advance(0);
};

/** One answer at the site, answering switched off, and Undo tapped on the strip. */
const tappedWhileOff = async () => {
  refuses();
  await start();
  await answer(A);
  await becomes(off());
  await advance(600);
  press(stripUndo());
  await advance(0);
  expect(states()).toEqual([[A, 'cancelling']]);
};

describe('an Undo tapped while the site takes none', () => {
  it('is said not to have reached the site, never "Undone", also after the wait', async () => {
    await tappedWhileOff();
    expect(word()).toBe(NOT_YET);
    await advance(3_000);
    await advance(10_000);
    await advance(61_000);
    expect(word()).toBe(NOT_YET);
    expect(app().textContent).not.toContain(W13);
    await go('#/answers');
    expect(app().querySelector('.answer-entry')!.textContent).toContain(NOT_YET);
  });

  it('is the first call when answering is back, with no tap; "Undone" follows the site\'s word', async () => {
    await tappedWhileOff();
    const before = net.calls.length;
    await becomes(backOn());
    expect(net.calls.slice(before).map((c) => c.url)[0]).toBe('/api/answers/withdraw');
    // Refused still: the strip goes on saying so, nothing says "Undone", and it is asked again.
    expect(word()).toBe(NOT_YET);
    expect(app().textContent).not.toContain(W13);
    siteTakes({ state: 'withdrawn' });
    await advance(61_000);
    expect(states()).toEqual([[A, 'undone']]);
  });

  it('taken back once answering is back: the strip says "Undone"', async () => {
    await tappedWhileOff();
    siteTakes({ state: 'withdrawn' });
    await becomes(backOn());
    expect(states()).toEqual([[A, 'undone']]);
    expect(word()).toBe(W13);
  });

  it('too late: the strip, the card and Your answers say it was sent and how to correct it', async () => {
    await tappedWhileOff();
    await advance(61_000);
    siteTakes({ state: 'held' });
    await becomes(backOn());
    await advance(0);
    expect(states()).toEqual([[A, 'sent']]);
    expect(word()).toBe(LATE);
    expect(lineFor(A)?.line.textContent).toBe(LATE);
    // Past the strip's time, so only the list can say it.
    await advance(3_000);
    expect(word()).toBeNull();
    await go('#/answers');
    expect(app().textContent).toContain(LATE);
    // The site's own row takes the place of this phone's: the line stays with it.
    const listed = { id: heldEntriesForTests()[0]!.id, item: A, kind: 'tap', choice: 'proposed', text: 'Made up', day: '2026-12-03', at: '2026-12-02T22:00:00Z', sessionFrom: null, receipt: null };
    await becomes(answeringState({ answering: { ...ANSWERING_ON, mode: M.mode }, yourAnswers: [listed], receivedAt: '2026-12-02T11:33:00Z' }));
    await go('#/');
    await go('#/answers');
    expect(app().textContent).toContain(LATE);
  });

  it.each([
    ['taken back', { state: 'withdrawn' }, W13],
    ['too late', { state: 'held' }, LATE],
  ])('the page closed and opened again meanwhile: the kept Undo is tried, and the outcome shows (%s)', async (_name, body, said) => {
    await tappedWhileOff();
    siteTakes(body);
    await loadedAgain(backOn());
    expect(word()).toBe(said);
  });

  it('the display gone after a new opening: the Undo is asked, not only kept', async () => {
    await start();
    await answer(A);
    await loadedAgain(answeringState({ display: null, receivedAt: null }));
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[A, 'undone']]);
    expect(word()).toBe(W13);
  });
});

describe('the strip and the list with answering off', () => {
  it('a strip the answer buttons leave takes no tap for 600 ms', async () => {
    await start();
    await answer(A);
    await go('#/run/v2-confirm');
    await advance(5_000);
    expect(strips()[0]!.parentElement!.classList.contains('answer-bar')).toBe(true);
    await becomes(off());
    expect(app().querySelector('.answer-rows')).toBeNull();
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[A, 'atSite']]);
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(states()).not.toEqual([[A, 'atSite']]);
  });

  it('a strip that stays where it is with the same answer is not guarded anew', async () => {
    await start();
    await answer(A);
    await advance(5_000);
    await becomes(off());
    press(stripUndo());
    await advance(0);
    expect(states()).not.toEqual([[A, 'atSite']]);
  });

  it('on the answer\'s own card, which draws no held line then, the strip has its Undo', async () => {
    await start();
    await answer(A);
    await becomes(off());
    await go('#/item/v2-tap');
    expect(stripUndo()).toBeDefined();
  });

  it('Your answers lists what can be taken back and nothing else', async () => {
    const other = { id: ID(77), item: B, kind: 'confirmed', choice: 'proposed', text: 'Made up', day: '2026-12-03', at: '2026-12-02T10:00:00Z', sessionFrom: null, receipt: null };
    await start();
    await answer(A);
    await becomes(answeringState({ answering: null, yourAnswers: [other] }));
    await go('#/answers');
    expect(app().querySelectorAll('.answer-entry')).toHaveLength(1);
    expect(rowUndos()).toHaveLength(1);
  });

  it('Your answers says "Nothing here." once the last one has ended, and the strip said how it ended', async () => {
    await start();
    await answer(A);
    await becomes(off());
    await go('#/answers');
    await advance(60_000);
    expect(word()).toBe(W14.sent);
    expect(app().textContent).toContain('Nothing here.');
    expect(app().querySelector('.list-title')).toBeNull();
  });

  it('an Undo that came too late stays listed, also when the list is opened again', async () => {
    siteTakes({ state: 'held' });
    await start();
    await answer(A);
    await becomes(noDisplay());
    await go('#/answers');
    await advance(600);
    press(rowUndos()[0]);
    await advance(3_000);
    expect(word()).toBeNull();
    expect(app().querySelector('.answer-entry')!.textContent).toContain(LATE);
    await go('#/');
    await go('#/answers');
    expect(app().querySelector('.answer-entry')!.textContent).toContain(LATE);
  });

  it('the list open while answering comes back reads the window\'s own list', async () => {
    const read = vi.spyOn(answersDeps, 'ownList');
    await start();
    await answer(A);
    await becomes(off());
    await go('#/answers');
    expect(read).not.toHaveBeenCalled();
    await becomes(backOn());
    expect(read).toHaveBeenCalledTimes(1);
    await page.refresh();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('nothing to undo: no strip, and "Nothing here." alone', async () => {
    await start();
    await answer(A);
    await advance(70_000);
    await becomes(off());
    expect(strips()).toEqual([]);
    await go('#/answers');
    expect(app().textContent).toBe('HomeNothing here.');
  });

  it('a strip that goes back above the answer buttons takes no tap for 600 ms', async () => {
    await start();
    await answer(A);
    await go('#/run/v2-confirm');
    await becomes(off());
    await advance(5_000);
    await becomes(backOn());
    expect(strips()[0]!.parentElement!.classList.contains('answer-bar')).toBe(true);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[A, 'atSite']]);
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[A, 'undone']]);
  });
});

const MORE_PAGE_OPEN = ' Keep this page open until it has.';
const noDisplay = () => answeringState({ display: null, receivedAt: null });
const otherPerson = () => answeringState({ me: { label: 'Other', owner: false }, answering: null, receivedAt: '2026-12-02T11:31:30Z' });
const withdraws = () => posts('/api/answers/withdraw');
/** What the announcer says from now on, but for the seconds of a new answer. */
const hears = () => {
  const said: string[] = [];
  new MutationObserver(() => {
    const t = document.querySelector('.announcer')?.textContent ?? '';
    if (t !== '' && !t.startsWith('Sending in') && said.at(-1) !== t) said.push(t);
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  return said;
};
/** Undo of the strip's answer, past its guard. */
const tapStrip = async () => {
  await advance(600);
  press(stripUndo());
  await advance(0);
};

describe('every end is said while no card can say it', () => {
  it.each([
    ['its wait is over', () => {}, 60_000, W14.sent],
    ['the site refuses it', () => net.answers.push('reject', { status: 404 }), 3_000, REFUSED],
  ])('answering off, %s: the strip says so for 3 s, then goes', async (_name, arrange, ms, said) => {
    arrange();
    await start();
    await answer(A);
    await becomes(off());
    await advance(ms);
    expect(word()).toBe(said);
    await advance(2_900);
    expect(word()).toBe(said);
    await advance(100);
    expect(strips()).toEqual([]);
  });

  it('no state at all: the strip says it was sent', async () => {
    await start();
    await answer(A);
    await loadedAgain(null);
    await advance(60_000);
    expect(word()).toBe(W14.sent);
  });

  it('an Undo in Your answers: the strip says "Undone" and goes, also when only the lock\'s resend began the page', async () => {
    await start();
    await answer(A);
    await loadedAgain(noDisplay());
    await go('#/answers');
    await advance(600);
    press(rowUndos()[0]);
    await advance(0);
    expect(word()).toBe(W13);
    await advance(3_000);
    expect(strips()).toEqual([]);
  });

  it('an Undo on a run card stays there, and the strip says "Undone"', async () => {
    await start();
    await answer(A);
    await go('#/run/v2-confirm');
    await becomes(noDisplay());
    await tapStrip();
    expect(location.hash).toBe('#/run/v2-confirm');
    expect(word()).toBe(W13);
  });

  it('answering off, an Undo on a run card stays there', async () => {
    refuses();
    await start();
    await answer(A);
    await go('#/run/v2-confirm');
    await becomes(off());
    await tapStrip();
    expect(location.hash).toBe('#/run/v2-confirm');
    expect(word()).toBe(NOT_YET);
  });

  it('on the card of an answer still held, the end of another is said, over that card\'s own Undo', async () => {
    net.answers.push({ status: 201, body: { id: ID(1), wait: 10 } });
    await start();
    await answer(B, 10_000);
    await answer(A);
    await becomes(off());
    await go('#/item/v2-tap');
    await advance(10_000);
    expect([word(), more()]).toEqual([W14.sent, ONE]);
    await advance(3_000);
    expect(stripUndo()).toBeDefined();
  });

  it('of two ends the later one is said', async () => {
    net.answers.push({ status: 201, body: { id: ID(1) } }, { status: 201, body: { id: ID(2), wait: 10 } });
    await start();
    await answer(A);
    await answer(B, 10_000);
    await becomes(noDisplay());
    await advance(10_000);
    expect(word()).toBe(W14.sent);
    await go('#/answers');
    await advance(600);
    press(rowUndos()[0]);
    await advance(0);
    expect(word()).toBe(W13);
  });

  it('another tab takes back an answer the site holds: the strip says "Undone"', async () => {
    await start();
    await answer(A);
    await becomes(off());
    const id = heldEntriesForTests()[0]!.id;
    expect(await outboxCancel(id)).toBe('cancelling');
    expect(await outboxCancelDone(id, Date.now())).toBe(true);
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(word()).toBe(W13);
  });

  it('another tab\'s Undo of a kept one: the strip says "Undone"', async () => {
    await tappedWhileOff();
    expect(await outboxCancelDone(heldEntriesForTests()[0]!.id, Date.now())).toBe(true);
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(word()).toBe(W13);
  });

  it('two kept Undos, one too late and one taken back: "too late" stands, whichever comes last', async () => {
    refuses();
    await start();
    await answer(A);
    await answer(B);
    await becomes(off());
    await tapStrip();
    await go('#/answers');
    await advance(600);
    press(rowUndos()[0]);
    await advance(0);
    siteTakes({ state: 'held' });
    net.withdraw.push({ status: 200, body: { state: 'withdrawn' } });
    await becomes(backOn());
    expect(states().map((s) => s[1]).sort()).toEqual(['sent', 'undone']);
    expect(word()).toBe(LATE);
  });

  it('"too late" stands over a newer answer\'s Undo', async () => {
    await tappedWhileOff();
    await becomes(backOn());
    await answer(B);
    siteTakes({ state: 'held' });
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(word()).toBe(LATE);
    expect(more()).toBe(ONE);
  });

  it('"too late" is spoken once, and not as "Sent" before', async () => {
    await tappedWhileOff();
    siteTakes({ state: 'held' });
    const said = hears();
    await becomes(backOn());
    await advance(2_000);
    expect(said.filter((t) => t.startsWith('Sent'))).toEqual([LATE]);
  });

  it('with no coordinator known, "too late" is the first sentence alone', async () => {
    await tappedWhileOff();
    siteTakes({ state: 'held' });
    await loadedAgain(noDisplay());
    expect(word()).toBe(LATE_ALONE);
  });
});

describe('what a late Undo leaves beside other lines', () => {
  const listed = (receipt: unknown) => ({ id: heldEntriesForTests()[0]!.id, item: A, kind: 'tap', choice: 'proposed', text: 'Made up', day: '2026-12-03', at: '2026-12-02T22:00:00Z', sessionFrom: null, receipt });
  const late = async () => {
    await tappedWhileOff();
    siteTakes({ state: 'held' });
    await becomes(backOn());
    await advance(3_000);
  };

  it('its card says it, over the line of an answer the site holds', async () => {
    await late();
    await becomes({ ...backOn(), liveAnswers: [{ item: A, at: '2026-12-02T22:00:00Z' }], receivedAt: '2026-12-02T11:34:00Z' });
    await go('#/item/v2-tap');
    expect(app().querySelector('.answer-rows')!.textContent).toContain(LATE);
  });

  it('a row and a card that say "Not delivered" do not say "Sent" too', async () => {
    await late();
    await becomes({ ...backOn(), yourAnswers: [listed({ state: 'not-recorded', commit: null, reason: 'changed', by: null, at: '2026-12-02T22:03:00Z' })], receivedAt: '2026-12-02T11:35:00Z' });
    await go('#/answers');
    const row = app().querySelector('.answer-entry')!.textContent!;
    expect(row).toContain('Not delivered');
    expect(row).not.toContain('Sent');
    await go('#/item/v2-tap');
    const card = app().querySelector('.answer-rows')!.textContent!;
    expect(card).toContain('Not delivered');
    expect(card).not.toContain('Sent');
    await advance(600);
    press([...app().querySelectorAll('.answer-rows button')].find((b) => b.textContent === 'Dismiss')!);
    await advance(0);
    expect(app().querySelector('.answer-rows')!.textContent).not.toMatch(/Not delivered|Sent/);
  });
});

describe('an Undo the site refuses before the page has read that answering is off', () => {
  it('is said on the strip at once, asked first on the return, and its outcome said', async () => {
    refuses();
    await start();
    await answer(A);
    await tapStrip();
    expect(word()).toBe(NOT_YET);
    await advance(61_000);
    expect(word()).toBe(NOT_YET);
    await becomes(off());
    siteTakes({ state: 'held' });
    const before = net.calls.length;
    await becomes(backOn());
    expect(net.calls[before]!.url).toBe('/api/answers/withdraw');
    expect(word()).toBe(LATE);
  });

  it('one that failed before is kept too, and its card offers Try again on the return', async () => {
    net.withdraw.push(...Array(100).fill('reject'));
    await start();
    await answer(A);
    await advance(600);
    await go('#/item/v2-tap');
    press(undoIn(app()));
    await advance(61_000);
    await becomes(off());
    expect(word()).toBe(NOT_YET);
    const before = withdraws();
    await becomes(backOn());
    expect(withdraws()).toBe(before + 1);
    const line = app().querySelector('.answer-rows')!.textContent!;
    expect(line).toContain(NOT_YET);
    expect(line).toContain('Try again');
    // Its own card says it, so the strip does not.
    expect(strips()).toEqual([]);
  });
});

describe('a kept Undo', () => {
  it('held in this page\'s memory alone says to keep the page open', async () => {
    useIdbFactory({ open() { throw new Error('no store'); } } as never);
    await tappedWhileOff();
    expect(word()).toBe(NOT_YET + MORE_PAGE_OPEN);
    expect(app().textContent).not.toContain('will lose');
  });

  it.each([
    ['online', () => window.dispatchEvent(new Event('online'))],
    ['shown again', () => { setVisibility('hidden'); setVisibility('visible'); }],
  ])('%s: it is asked once', async (_name, happens) => {
    await tappedWhileOff();
    const before = withdraws();
    happens();
    await advance(100);
    expect(withdraws()).toBe(before + 1);
  });

  it('goes out before a send that waits', async () => {
    net.answers.push('reject');
    await start();
    await answer(B);
    await answer(A);
    refuses();
    await becomes(off());
    await tapStrip();
    const before = net.calls.length;
    net.answers.push(...Array(5).fill('reject'));
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(net.calls.slice(before).map((c) => c.url)).toEqual(['/api/answers/withdraw', '/api/answers']);
  });

  it('is asked at once when a page opened again draws its first state, whatever that state is', async () => {
    await tappedWhileOff();
    const before = withdraws();
    siteTakes({ state: 'withdrawn' });
    await loadedAgain(noDisplay());
    expect(withdraws()).toBe(before + 1);
    expect(word()).toBe(W13);
  });

  it('gives way to the Undo of the card on the screen, and counts', async () => {
    refuses();
    await start();
    await answer(B);
    await answer(A);
    await becomes(off());
    await tapRow(A);
    expect(states()).toEqual([[B, 'atSite'], [A, 'cancelling']]);
    await go('#/item/v2-confirm');
    expect(stripUndo()).toBeDefined();
    expect(more()).toBe(ONE);
  });
});

describe('the first read fails after a new opening, two answers waiting', () => {
  const opened = async () => {
    await start();
    await answer(A);
    await answer(B);
    await go('#/');
    await loadedAgain(null);
  };

  it('the line leads to both, beside the error card, and nothing is counted twice there', async () => {
    await opened();
    expect(more()).toBe(ONE);
    await go('#/answers');
    expect(app().querySelector('[role="alert"]')).not.toBeNull();
    expect(app().querySelector('[role="alert"] .answer-entry')).toBeNull();
    expect(rowUndos()).toHaveLength(2);
    expect(more()).toBeNull();
    expect(app().textContent).not.toContain('no longer on the dashboard');
    await advance(600);
    press(rowUndos()[1]);
    await advance(0);
    // The site can be reached, whatever the read of the state gave: it is asked at once.
    expect(states().map((s) => s[1]).sort()).toEqual(['atSite', 'undone']);
    expect(word()).toBe(W13);
    expect(more()).toBeNull();
  });

  it('nothing to take back: the error card alone', async () => {
    await start();
    await go('#/answers');
    await loadedAgain(null);
    expect(app().textContent).toBe("Can't reach the dashboard right now.Retry");
  });
});

describe.each([['the site gives an error for it', null], ['there is no net for it', NO_NET]])('the state cannot be read: %s', (_name, none) => {
  it.each([
    ['taken back', { state: 'withdrawn' }, W13],
    ['too late', { state: 'held' }, LATE_ALONE],
  ])('an Undo tapped then is asked at once, and its end said (%s)', async (_end, body, said) => {
    await start();
    await answer(A);
    await loadedAgain(none);
    siteTakes(body);
    await tapStrip();
    expect(withdraws()).toBe(1);
    expect(word()).toBe(said);
  });

  it('an Undo kept from before the closing is asked at once, and once', async () => {
    await tappedWhileOff();
    const before = withdraws();
    siteTakes({ state: 'withdrawn' });
    await loadedAgain(none);
    expect(withdraws()).toBe(before + 1);
    expect(word()).toBe(W13);
    await advance(61_000);
    expect(withdraws()).toBe(before + 1);
  });

  it('the site not reached either: the Undo goes out at the next try, with no state read', async () => {
    await start();
    await answer(A);
    await loadedAgain(none);
    net.withdraw.push('reject');
    await tapStrip();
    expect(word()).toBe(NOT_YET);
    await advance(3_000);
    expect(states()).toEqual([[A, 'undone']]);
    expect(word()).toBe(W13);
  });
});

describe('another person on the page', () => {
  it('nothing of the owner\'s answers is shown, counted or can be taken back; the owner has them again, guarded afresh', async () => {
    await start();
    await answer(A);
    await answer(B);
    await advance(5_000);
    await becomes(otherPerson());
    const nothing = async () => {
      expect(holdSlot.header!(otherPerson())).toBeNull();
      expect(strips()).toEqual([]);
      expect(app().textContent).not.toContain('Undo');
    };
    await nothing();
    await go('#/answers');
    await nothing();
    expect(app().textContent).toBe('HomeNothing here.');
    await go('#/');
    await becomes(backOn());
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[A, 'atSite'], [B, 'atSite']]);
  });

  it('an answer whose wait ends then is not said on the strip', async () => {
    await start();
    await answer(A);
    await becomes(otherPerson());
    await advance(60_500);
    expect(states()).toEqual([[A, 'sent']]);
    expect(strips()).toEqual([]);
  });
});

describe('answering on: an Undo that did not reach the site', () => {
  const unreached = () => net.withdraw.push(...Array(100).fill('reject'));

  it('is said on every screen but the answer\'s own card until the site has answered', async () => {
    unreached();
    await start();
    await answer(A);
    await tapStrip();
    for (const hash of ['#/', '#/run/v2-confirm', '#/item/v2-confirm', '#/answers']) {
      await go(hash);
      expect(word(), hash).toBe(NOT_YET);
      expect(more(), hash).toBeNull();
    }
    expect(app().querySelector('.answer-entry')!.textContent).toContain(NOT_YET);
    await go('#/item/v2-tap');
    expect(strips()).toEqual([]);
    expect(app().querySelector('.answer-rows')!.textContent).toContain('Undo has not reached the site yet.');
    await advance(61_000);
    await go('#/answers');
    expect(word()).toBe(NOT_YET);
    expect(app().querySelector('.answer-entry')!.textContent).toContain(NOT_YET);
    siteTakes({ state: 'withdrawn' });
    await advance(60_000);
    expect(states()).toEqual([[A, 'undone']]);
  });

  it.each([
    ['taken back', { state: 'withdrawn' }, W13],
    ['sent after all', { state: 'held' }, LATE],
  ])('%s: the strip says so for its 3 s, wherever Undo was pressed', async (_name, body, said) => {
    unreached();
    await start();
    await answer(A);
    await go('#/item/v2-tap');
    await advance(600);
    press(undoIn(app()));
    await advance(0);
    await go('#/');
    expect(word()).toBe(NOT_YET);
    siteTakes(body);
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(word()).toBe(said);
    await advance(3_000);
    expect(strips()).toEqual([]);
  });

  it('its strip stays the same one through the tries and a new draw', async () => {
    unreached();
    await start();
    await answer(A);
    await tapStrip();
    const strip = strips()[0];
    const before = withdraws();
    await advance(20_000);
    await page.refresh();
    await advance(0);
    expect(withdraws()).toBeGreaterThan(before);
    expect(strips()[0]).toBe(strip);
  });

  it('one that fails after the wait is over is said too', async () => {
    net.withdraw.push(HOLD);
    unreached();
    await start();
    await answer(A);
    await advance(59_000);
    await tapStrip();
    expect(strips()).toEqual([]);
    await advance(WRITE_TIMEOUT_MS);
    expect(word()).toBe(NOT_YET);
  });

  it('one the site refuses because answering is off there, too late as it comes back: the words for an Undo too late', async () => {
    refuses();
    await start();
    await answer(A);
    await tapStrip();
    siteTakes({ state: 'held' });
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(word()).toBe(LATE);
  });

  it('a Cancel that did not reach the site keeps its own word', async () => {
    net.answers.push('reject', 'reject', 'reject');
    unreached();
    await start();
    await answer(A, 0);
    expect(await cancel(heldEntriesForTests()[0]!.id)).toBe(true);
    await advance(3_000);
    expect(states()).toEqual([[A, 'cancelling']]);
    expect(strips()).toEqual([]);
  });

  it('one just asked shows nothing new', async () => {
    net.withdraw.push(HOLD);
    await start();
    await answer(A);
    await tapStrip();
    expect(states()).toEqual([[A, 'cancelling']]);
    expect(strips()).toEqual([]);
  });

  it('two: the strip says one, the line counts the other, and the count falls with each answer of the site', async () => {
    unreached();
    await start();
    await answer(A);
    await answer(B);
    await tapStrip();
    await tapRow(A);
    expect(states()).toEqual([[A, 'cancelling'], [B, 'cancelling']]);
    await go('#/');
    expect([word(), more()]).toEqual([NOT_YET, ONE]);
    net.withdraw.length = withdraws();
    net.withdraw.push({ status: 200, body: { state: 'withdrawn' } }, 'reject');
    window.dispatchEvent(new Event('online'));
    await advance(3_000);
    expect(states().map((s) => s[1]).sort()).toEqual(['cancelling', 'undone']);
    expect([word(), more()]).toEqual([NOT_YET, null]);
  });

  it('beside one still held: one stands on the strip and the line counts the other', async () => {
    unreached();
    await start();
    await answer(A);
    await answer(B);
    await tapStrip();
    expect([word(), more()]).toEqual([NOT_YET, ONE]);
    // On the card of the one still held, which shows its Undo.
    await go('#/item/v2-tap');
    expect([word(), more()]).toEqual([NOT_YET, null]);
    // On the card of the other, which says it.
    await go('#/item/v2-confirm');
    expect(stripUndo()).toBeDefined();
    expect(more()).toBeNull();
  });
});

describe('on the new home, in its panel', () => {
  const panel = () => app().querySelector('.plain-panel')!;
  const said = () => panel().textContent!;
  /** The new home, its panel on B, with an answer to `item` whose Undo has not reached the site. */
  const unreachedAtHome = async (item: string) => {
    net.withdraw.push(...Array(100).fill('reject'));
    await start({ screens: { home: (await import(/* @vite-ignore */ HOME_JS)).mountedHome } });
    await answer(item);
    expect(panel().querySelector('article')!.getAttribute('data-item')).toBe(B);
    await advance(600);
    press(undoIn(panel()));
    await advance(0);
    expect(states()).toEqual([[item, 'cancelling']]);
  };
  const again = async () => {
    window.dispatchEvent(new Event('online'));
    await advance(0);
  };

  describe.each([
    ['the answer of the decision in it', B],
    ['another answer', A],
  ])('%s', (_name, item) => {
    it('waiting: it says that the Undo has not reached the site', async () => {
      await unreachedAtHome(item);
      expect(said()).toContain('Undo has not reached the site yet.');
      await page.refresh();
      await advance(1_000);
      expect(said()).toContain('Undo has not reached the site yet.');
    });

    it('undone: it says "Undone"', async () => {
      await unreachedAtHome(item);
      siteTakes({ state: 'withdrawn' });
      await again();
      expect(said()).toContain(W13);
    });

    it('too late: it says so', async () => {
      await unreachedAtHome(item);
      siteTakes({ state: 'held' });
      await again();
      const words = item === B ? ARRIVED : LATE;
      expect(said()).toContain(words);
      // The next state lists the answer.
      await advance(1_000);
      await becomes(listing(item));
      expect(said()).toContain(words);
      expect(said()).not.toContain('holds your answer');
    });
  });

  it('lost, the wait over and the site still not reached: it goes on saying so', async () => {
    await unreachedAtHome(A);
    await advance(61_000);
    expect(said()).toContain(NOT_YET);
  });

  /** The new home with one answer at the site, and then a state of another kind. */
  const atHomeThen = async (state: any) => {
    await start({ screens: { home: (await import(/* @vite-ignore */ HOME_JS)).mountedHome } });
    await answer(A);
    await becomes(state);
  };
  let less = 100;
  /** A width other than the last one: the panel draws itself again, and nothing else is drawn. */
  const drawnAlone = () => {
    const wide = window.innerWidth;
    less = 300 - less;
    window.innerWidth = wide - less;
    try {
      window.dispatchEvent(new Event('resize'));
    } finally {
      window.innerWidth = wide;
    }
  };

  it('answering off: the strip stays through each draw of the panel alone', async () => {
    await atHomeThen(off());
    const drawn = new MutationObserver(() => {});
    drawn.observe(panel(), { childList: true, subtree: true });
    for (let i = 0; i < 3; i++) {
      drawnAlone();
      expect(drawn.takeRecords().length, 'drawn again').toBeGreaterThan(0);
      expect(stripUndo()).toBeDefined();
    }
    drawn.disconnect();
  });

  it('answering off, Undo tapped: the strip stays, and says neither "Undone" nor "Sent" before the site has', async () => {
    refuses();
    await atHomeThen(off());
    await tapStrip();
    for (let i = 0; i < 70; i++) {
      expect(word()).toBe(NOT_YET);
      expect(app().textContent).not.toMatch(/Undone|Sent/);
      drawnAlone();
      await advance(1_000);
    }
    siteTakes({ state: 'withdrawn' });
    await becomes(backOn());
    expect(word()).toBe(W13);
  });

  it('answering off, Undo tapped, too late as it comes back: the panel says so', async () => {
    refuses();
    await atHomeThen(off());
    await tapStrip();
    siteTakes({ state: 'held' });
    await becomes(backOn());
    expect(said()).toContain(LATE);
  });

  it('another person: nothing of the owner\'s answers, through a draw of the panel alone too', async () => {
    await atHomeThen(otherPerson());
    expect(strips()).toEqual([]);
    drawnAlone();
    expect(strips()).toEqual([]);
  });
});

describe('answering on: an Undo too late stays said', () => {
  /** An Undo tapped in time whose first word from the site is that it was sent. The wait is over by then. */
  const late = async (where: string) => {
    net.withdraw.push(...Array(100).fill('reject'));
    await start();
    await answer(A);
    await go(where);
    await advance(600);
    press(undoIn(app()));
    await advance(61_000);
    siteTakes({ state: 'held' });
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(states()).toEqual([[A, 'sent']]);
  };

  it('on its own card, also once a state lists the answer', async () => {
    await late('#/item/v2-tap');
    const card = () => app().querySelector('.answer-rows')!.textContent;
    expect(card()).toContain(ARRIVED);
    await becomes(listing(A));
    expect(card()).toContain(ARRIVED);
    expect(app().textContent).not.toContain('holds your answer');
    await advance(10_000);
    await go('#/');
    await go('#/item/v2-tap');
    expect(card()).toContain(ARRIVED);
  });

  it('in Your answers, in this phone\'s row and in the site\'s', async () => {
    await late('#/');
    await advance(3_000);
    expect(strips()).toEqual([]);
    await go('#/answers');
    expect(app().querySelector('.answer-entry')!.textContent).toContain(LATE);
    await becomes(listing(A));
    expect(app().querySelectorAll('.answer-entry')).toHaveLength(1);
    expect(app().querySelector('.answer-entry')!.textContent).toContain(LATE);
  });

  it('not beside "Not delivered"', async () => {
    await late('#/item/v2-tap');
    await becomes(listing(A, { state: 'not-recorded', commit: null, reason: 'changed', by: null, at: '2026-12-02T22:03:00Z' }));
    const card = app().querySelector('.answer-rows')!.textContent;
    expect(card).toContain('Not delivered');
    expect(card).not.toContain('Sent');
  });
});

describe('an Undo tapped in time, the site\'s word only after the wait', () => {
  /** Said on the strip of another card, on its own card and in Your answers. */
  const saidEverywhere = async (card: string) => {
    expect(states()[0]).toEqual([A, 'sent']);
    expect(word()).toBe(LATE);
    await advance(3_000);
    await becomes(listing(A));
    await go('#/item/v2-tap');
    expect(app().querySelector('.answer-rows')!.textContent).toContain(card);
    await go('#/answers');
    expect(app().querySelector('.answer-entry')!.textContent).toContain(LATE);
  };

  it('its own call is under way as the wait ends: "too late", never "Sent" alone', async () => {
    await start();
    await answer(A);
    await go('#/item/v2-confirm');
    const said = hears();
    await advance(55_000);
    const answered = slowly();
    siteTakes({ state: 'held' });
    await tapStrip();
    await advance(6_000);
    expect(strips()).toEqual([]);
    await answered();
    await advance(1_000);
    expect(said).toEqual([LATE]);
    await saidEverywhere(ARRIVED);
  });

  /** The answer's second try is under way as Undo is tapped, 9 s into a wait of 10 s. */
  const tappedAsItIsSent = async () => {
    net.answers.push('reject');
    await start();
    await answer(A, 10_000);
    await go('#/item/v2-confirm');
    const answered = slowly();
    await advance(8_400);
    expect(states()).toEqual([[A, 'sending']]);
    await tapStrip();
    await advance(2_000);
    return answered;
  };

  it('the answer is being sent, arrives after the wait, and the site says "held": "too late"', async () => {
    const answered = await tappedAsItIsSent();
    net.answers.push({ status: 201, body: { id: ID(1), wait: 10 } });
    siteTakes({ state: 'held' });
    const said = hears();
    await answered();
    await advance(1_000);
    expect(withdraws()).toBe(1);
    expect(said).toEqual([LATE]);
    await saidEverywhere(ARRIVED);
  });

  it('the answer is being sent, arrives after the wait, and the site says "withdrawn": "Undone"', async () => {
    const answered = await tappedAsItIsSent();
    net.answers.push({ status: 201, body: { id: ID(1), wait: 10 } });
    const said = hears();
    await answered();
    await advance(1_000);
    expect(withdraws()).toBe(1);
    expect(states()).toEqual([[A, 'undone']]);
    expect(said).toEqual([W13]);
  });

  it('the answer is being sent, arrives after the wait, and the site is not reached: the Undo is kept, and no end is said', async () => {
    const answered = await tappedAsItIsSent();
    net.answers.push({ status: 201, body: { id: ID(1), wait: 10 } });
    net.withdraw.push('reject', 'reject');
    const said = hears();
    await answered();
    await advance(1_000);
    expect(states()).toEqual([[A, 'cancelling']]);
    expect(word()).toBe(NOT_YET);
    for (const hash of ['#/item/v2-tap', '#/answers', '#/item/v2-confirm']) {
      await go(hash);
      expect(app().textContent).not.toMatch(/too late|arrived before/);
    }
    expect(said.filter((t) => t === W13 || t.startsWith('Sent'))).toEqual([]);
    await advance(20_000);
    expect(withdraws()).toBe(3);
    expect(states()).toEqual([[A, 'undone']]);
  });

  it('the answer is being sent, and does not arrive: it is taken back, and not tried again', async () => {
    const answered = await tappedAsItIsSent();
    net.answers.push('reject');
    await answered();
    expect(states()).toEqual([[A, 'undone']]);
    expect(word()).toBe(W13);
    const before = posts('/api/answers');
    await advance(61_000);
    expect(posts('/api/answers')).toBe(before);
  });
});

it('an Undo tapped as the phone wakes, still on the screen though the wait is over: it is asked, and the answer does not go', async () => {
  net.answers.push('reject');
  await start();
  await answer(A);
  await advance(600);
  expect(states()).toEqual([[A, 'waiting']]);
  const said = hears();
  vi.setSystemTime(T0.getTime() + 70_000);
  press(stripUndo());
  await advance(4_000);
  expect(states()).toEqual([[A, 'undone']]);
  expect(said).toEqual([W13]);
  expect(posts('/api/answers')).toBe(1);
});

describe('the phone wakes past the wait with an Undo still drawn, and it is tapped', () => {
  let idb: ReturnType<typeof fakeIdb>;
  beforeEach(() => {
    idb = fakeIdb();
    useIdbFactory(idb.factory);
  });
  /** The clock goes on by more than the wait, and nothing on the page has been drawn since. */
  const sleeps = () => vi.setSystemTime(Date.now() + 70_000);
  /** Hidden as the first send takes the answer: it is given back, and no request has gone out. */
  const neverTried = async (item: string) => {
    setVisibility('hidden');
    await answer(item);
    const writes = () => idb.transactions.filter((t) => t.mode === 'readwrite').length;
    const before = writes();
    setVisibility('visible');
    while (writes() === before) await Promise.resolve();
    setVisibility('hidden');
    await advance(600);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    expect(posts('/api/answers')).toBe(0);
  };
  /** Where Undo is drawn: the answer given, the screen, and the button there. */
  const PLACES: [string, string, string, () => Element | undefined][] = [
    ['today\'s page, the strip', A, '#/', stripUndo],
    ['today\'s page, the card\'s line', A, '#/item/v2-tap', () => undoIn(app().querySelector('.answer-rows')!)],
    ['today\'s page, Your answers', A, '#/answers', () => undoIn(app().querySelector('.answer-entry')!)],
    ['the new home, the strip', A, '#/', stripUndo],
    ['the new home, the card\'s line', B, '#/', () => undoIn(app().querySelector('.plain-panel .answer-rows')!)],
    ['the new home, Your answers', B, '#/answers', () => undoIn(app().querySelector('.answer-entry')!)],
  ];

  describe.each(PLACES)('%s', (name, item, hash, button) => {
    const opened = async () => start(name.startsWith('today') ? null : { screens: { home: (await import(/* @vite-ignore */ HOME_JS)).mountedHome } });
    /** Taps after the sleep. What is said from then on, and a look that no send of the answer has left since. */
    const wakes = async () => {
      await go(hash);
      await advance(600);
      sleeps();
      const said = hears();
      const before = sends.length;
      press(button());
      await advance(0);
      return async () => {
        await advance(130_000);
        expect(sends).toHaveLength(before);
        // After "too late" the panel goes on to the next decision, and names it.
        const next = (itemById(A) as any).fields.find((f: any) => f.name === 'question').text as string;
        return said.filter((t) => t !== next);
      };
    };

    it('never tried: "Undone", and the site is not asked', async () => {
      await opened();
      await neverTried(item);
      expect(states()).toEqual([[item, 'waiting']]);
      const rest = await wakes();
      expect(states()).toEqual([[item, 'undone']]);
      expect(await rest()).toEqual([W13]);
      expect(withdraws()).toBe(0);
    });

    it.each([['withdrawn', 'undone', W13], ['held', 'sent', LATE]])('tried once, and the site says "%s"', async (state, ends, words) => {
      net.answers.push('reject');
      siteTakes({ state });
      await opened();
      await answer(item);
      const rest = await wakes();
      expect(withdraws()).toBe(1);
      expect(states()).toEqual([[item, ends]]);
      expect(await rest()).toEqual([words]);
    });

    it.each([['withdrawn', 'undone', W13], ['held', 'sent', LATE]])('its send under way, and the site says "%s"', async (state, ends, words) => {
      siteTakes({ state });
      await opened();
      const answered = slowly();
      await answer(item);
      const rest = await wakes();
      expect(withdraws()).toBe(0);
      await answered();
      expect(withdraws()).toBe(1);
      expect(states()).toEqual([[item, ends]]);
      expect(await rest()).toEqual([words]);
    });

    it('its send under way, and lost: the site is asked, and nothing is sent again', async () => {
      net.answers.push('reject');
      await opened();
      const answered = slowly();
      await answer(item);
      const rest = await wakes();
      await answered();
      expect(withdraws()).toBe(1);
      expect(await rest()).toEqual([W13]);
    });
  });

  it('from a run card, by the strip: back to the card of the answer', async () => {
    net.answers.push('reject');
    await start();
    await answer(A);
    await go('#/run/v2-confirm');
    await advance(600);
    sleeps();
    press(stripUndo());
    await advance(0);
    expect(location.hash).toBe('#/run/v2-tap');
  });

  it('as its next try takes it: the try does not leave', async () => {
    net.answers.push('reject');
    await start();
    await answer(A);
    await advance(600);
    // The next try is due, and takes the answer: that is not stored yet.
    const letGo = idb.stallNext();
    await advance(2_500);
    sleeps();
    press(stripUndo());
    letGo();
    await advance(0);
    expect(states()).toEqual([[A, 'undone']]);
    await advance(130_000);
    expect(posts('/api/answers')).toBe(1);
  });

  it('while another tab sends it: the site is asked at once, as inside the wait', async () => {
    net.answers.push('reject');
    await start();
    await answer(A);
    await go('#/item/v2-tap');
    await advance(600);
    sleeps();
    expect(await outboxClaim(ID(1), 'another-tab', Date.now(), () => true)).not.toBeNull();
    press(undoIn(app()));
    await advance(0);
    expect(app().textContent).not.toContain('Undo did not work');
    expect(withdraws()).toBe(1);
    expect(states()).toEqual([[A, 'undone']]);
  });

  it('an answer given with no wait has no Undo then either', async () => {
    net.answers.push('reject');
    await start();
    await answer(A, 0);
    sleeps();
    for (const hash of ['#/', '#/item/v2-tap', '#/answers']) {
      await go(hash);
      expect(undoIn(app())).toBeUndefined();
    }
    expect(await undo(ID(1))).toBe(false);
    expect(withdraws()).toBe(0);
  });
});

describe('an Undo is asked at once, whatever a send is doing', () => {
  let idb: ReturnType<typeof fakeIdb>;
  beforeEach(() => {
    idb = fakeIdb({ ordered: true });
    useIdbFactory(idb.factory);
  });
  const VERDICTS = [['withdrawn', 'undone', W13], ['held', 'sent', LATE]] as const;
  /** The answer's own card, past the strip's guard. */
  const onCard = async () => {
    await go('#/item/v2-tap');
    await advance(600);
  };
  /** Undo on the card, and all that it does before any time passes. */
  const tapCard = async () => {
    press(undoIn(app().querySelector('.answer-rows')!));
    await advance(0);
  };
  const stored = () => (idb.dump('held') as any[]).map((r) => r.state);
  /** The network gone for every kind of call; back again with what this gives. */
  const cut = () => {
    const real = net;
    net = { ...real, fetcher: (url: string, init?: any) => (real.calls.push({ url, init, body: null }), Promise.reject(new Error('down'))) } as typeof net;
    return () => {
      net = real;
      window.dispatchEvent(new Event('online'));
      return advance(0);
    };
  };

  describe.each([['inside the wait', 0], ['past it, as the phone wakes', 70_000]])('tapped %s', (_when, asleep) => {
    const sleeps = () => vi.setSystemTime(Date.now() + asleep);

    describe.each(VERDICTS)('the site says "%s"', (state, ends, words) => {
      it.each([['taken', undefined], ['refused as withdrawn', { status: 409, body: { error: 'withdrawn' } }], ['lost', 'reject' as const]])('its send under way: the reply that comes behind changes nothing (%s)', async (_name, reply) => {
        siteTakes({ state });
        await start();
        await onCard();
        const first = net;
        let answered = () => {};
        const late = new Promise<void>((resolve) => (answered = resolve));
        net = { ...first, fetcher: async (url: string, init?: any) => {
          if (url !== '/api/answers') return first.fetcher(url, init);
          first.calls.push({ url, init, body: null });
          await late;
          if (reply === 'reject') throw new Error('down');
          return { ok: reply === undefined, status: reply?.status ?? 201, type: 'basic', json: async () => reply?.body ?? { id: ID(1) } };
        } } as typeof net;
        await answer(A);
        await advance(600);
        sleeps();
        const said = hears();
        await tapCard();
        expect(withdraws()).toBe(1);
        expect(states()).toEqual([[A, ends]]);
        answered();
        await advance(130_000);
        expect(states()).toEqual([[A, ends]]);
        expect(said.filter((t) => t === W13 || t.startsWith('Sent'))).toEqual([words]);
        expect(posts('/api/answers')).toBe(1);
        expect(stored().filter((s) => s !== 'withdrawn')).toEqual([]);
      });

      it('its send answered "used", and the check after it under way', async () => {
        net.answers.push({ status: 409, body: { error: 'used' } });
        net.held.push(HOLD);
        siteTakes({ state });
        await start();
        await onCard();
        await answer(A);
        await advance(600);
        sleeps();
        await tapCard();
        expect(withdraws()).toBe(1);
        net.release(1);
        await advance(130_000);
        expect(states()).toEqual([[A, ends]]);
        expect(posts('/api/answers')).toBe(1);
      });

      it('another tab is sending it', async () => {
        net.answers.push('reject');
        siteTakes({ state });
        await start();
        await onCard();
        await answer(A);
        await advance(600);
        expect(await outboxClaim(ID(1), 'another-tab', Date.now(), () => true)).not.toBeNull();
        sleeps();
        await tapCard();
        expect(withdraws()).toBe(1);
        expect(states()).toEqual([[A, ends]]);
        // That tab's send is lost: it finds nothing to put back, and nothing to send again.
        expect(await outboxSettle(ID(1), 'another-tab', 'waiting')).toBe(false);
        expect(await outboxClaim(ID(1), 'another-tab', Date.now(), () => true)).toBeNull();
        await advance(130_000);
        expect(posts('/api/answers')).toBe(1);
      });
    });

    it('the store handing out its send: no send leaves after the tap', async () => {
      net.answers.push('reject');
      await start();
      await onCard();
      await answer(A);
      await advance(600);
      const letGo = idb.stallNext();
      await advance(2_500);
      sleeps();
      press(undoIn(app().querySelector('.answer-rows')!));
      letGo();
      await advance(0);
      expect(withdraws()).toBe(1);
      expect(states()).toEqual([[A, 'undone']]);
      await advance(130_000);
      expect(posts('/api/answers')).toBe(1);
    });

    it('the page closed in the midst of its send, and opened: asked, with no wait for that send to go stale', async () => {
      await start();
      slowly();
      await answer(A);
      await advance(1_000);
      slow = null;
      await loadedAgain(on());
      expect(states()).toEqual([[A, 'sending']]);
      await onCard();
      sleeps();
      await tapCard();
      expect(withdraws()).toBe(1);
      expect(states()).toEqual([[A, 'undone']]);
      await advance(130_000);
      expect(posts('/api/answers')).toBe(0);
    });

    it('the site cannot be reached: the answer is not sent again by itself, and the Undo is asked once it can be', async () => {
      const back = cut();
      await start();
      await onCard();
      await answer(A);
      await advance(600);
      expect(states()).toEqual([[A, 'waiting']]);
      sleeps();
      await tapCard();
      expect(states()).toEqual([[A, 'cancelling']]);
      await advance(90_000);
      window.dispatchEvent(new Event('online'));
      await advance(0);
      expect(posts('/api/answers')).toBe(1);
      await back();
      expect(states()).toEqual([[A, 'undone']]);
      await advance(130_000);
      expect(posts('/api/answers')).toBe(1);
    });

    it('the site cannot be reached, and the page is closed and opened: the Undo is asked, and the answer does not go', async () => {
      const back = cut();
      await start();
      await onCard();
      await answer(A);
      await advance(600);
      sleeps();
      await tapCard();
      await loadedAgain(on());
      expect(states()).toEqual([[A, 'cancelling']]);
      await back();
      expect(states()).toEqual([[A, 'undone']]);
      await advance(130_000);
      expect(posts('/api/answers')).toBe(1);
    });
  });

  describe.each<[string, string, () => Element | undefined]>([
    ['the strip', '#/', stripUndo],
    ['the card\'s line', '#/item/v2-tap', () => undoIn(app().querySelector('.answer-rows')!)],
    ['Your answers', '#/answers', () => undoIn(app().querySelector('.answer-entry')!)],
  ])('the page is ending the wait of an answer at the site as its Undo is tapped: %s', (_name, hash, button) => {
    /** Asleep past the wait; the page wakes and deletes the record, and that is not stored yet. */
    const ending = async () => {
      await start();
      await answer(A);
      await go(hash);
      await advance(600);
      vi.setSystemTime(Date.now() + 70_000);
      const letGo = idb.stallNext();
      await advance(60_000);
      expect(states()).toEqual([[A, 'atSite']]);
      return letGo;
    };

    it.each(VERDICTS)('the site says "%s"', async (state, ends, words) => {
      siteTakes({ state });
      const letGo = await ending();
      const said = hears();
      press(button());
      await flush();
      letGo();
      await advance(0);
      expect(withdraws()).toBe(1);
      expect(states()).toEqual([[A, ends]]);
      await advance(130_000);
      expect(states()).toEqual([[A, ends]]);
      expect(said.filter((t) => t === W13 || t.startsWith('Sent'))).toEqual([words]);
      expect(posts('/api/answers')).toBe(1);
    });

    it('another tab has ended it', async () => {
      siteTakes({ state: 'held' });
      await start();
      await answer(A);
      await go(hash);
      await advance(600);
      vi.setSystemTime(Date.now() + 70_000);
      expect(await outboxAtSiteDone(ID(1))).toBe(true);
      const said = hears();
      press(button());
      await advance(0);
      expect(withdraws()).toBe(1);
      expect(states()).toEqual([[A, 'sent']]);
      await advance(1_000);
      expect(said[0]).toBe(LATE);
    });

    it('the page is closed before the site has answered: the Undo is asked by the next one', async () => {
      const letGo = await ending();
      const back = cut();
      press(button());
      await flush();
      letGo();
      await advance(0);
      expect(stored()).toEqual(['cancelling']);
      await loadedAgain(on());
      await back();
      expect(states()).toEqual([[A, 'undone']]);
      expect(posts('/api/answers')).toBe(1);
    });
  });

  describe.each(VERDICTS)('another page of the phone asks too, and ends the record first; the site says "%s"', (state, ends, words) => {
    it.each([['as its own answer comes', false], ['and then again as its own answer comes', true]])('this page finds the record gone %s: it says how the Undo ended', async (_name, reads) => {
      siteTakes({ state });
      await start();
      await answer(A);
      const answered = slowly();
      const said = hears();
      await tapStrip();
      expect(await outboxCancelDone(ID(1), state === 'withdrawn' ? Date.now() : undefined)).toBe(true);
      if (reads) window.dispatchEvent(new Event('online'));
      await advance(0);
      await answered();
      expect(states()).toEqual([[A, ends]]);
      expect(word()).toBe(words);
      await advance(3_000);
      expect(said).toEqual([words]);
      await go('#/item/v2-tap');
      expect(app().querySelector('.answer-rows')!.textContent).toContain(state === 'held' ? ARRIVED : W13);
    });
  });

  it.each([
    ['taken', undefined],
    ['withdrawn', { status: 409, body: { error: 'withdrawn' } }],
    ['refused', { status: 400, body: { error: 'kind' } }],
    ['lost', 'reject' as const],
  ])('the reply to its send (%s) being stored as Undo is tapped', async (_name, reply) => {
    if (reply !== undefined) net.answers.push(reply);
    await start();
    await onCard();
    const answered = slowly();
    await answer(A);
    await advance(600);
    const letGo = idb.stallNext();
    await answered();
    await tapCard();
    letGo();
    await advance(0);
    expect(withdraws()).toBe(1);
    expect(states()).toEqual([[A, 'undone']]);
    await advance(130_000);
    expect(states()).toEqual([[A, 'undone']]);
    expect(posts('/api/answers')).toBe(1);
  });

  it.each([
    ['taken back by another tab', 0, async () => {
      expect(await outboxCancel(ID(1))).toBe('cancelling');
      expect(await outboxCancelDone(ID(1), Date.now())).toBe(true);
    }],
    ['refused by the site in another tab', 1, async () => {
      expect(await outboxClaim(ID(1), 'another-tab', Date.now(), () => true)).not.toBeNull();
      expect(await outboxSettle(ID(1), 'another-tab', 'refused', 'kind')).toBe(true);
    }],
  ])('%s, and this tab has not read it: "Undone" is said', async (_name, asked, elsewhere) => {
    net.answers.push('reject');
    await start();
    await answer(A);
    await advance(600);
    const said = hears();
    await elsewhere();
    press(stripUndo());
    await advance(0);
    expect(withdraws()).toBe(asked);
    expect(states()).toEqual([[A, 'undone']]);
    expect(word()).toBe(W13);
    await advance(1_000);
    expect(said).toEqual([W13]);
  });

  it('tapped twice before it is stored: one Undo', async () => {
    await start();
    setVisibility('hidden');
    await answer(A);
    await advance(600);
    await go('#/item/v2-tap');
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    const letGo = idb.stallNext();
    await tapCard();
    await tapCard();
    letGo();
    await advance(0);
    expect(withdraws()).toBe(0);
    expect(states()).toEqual([[A, 'undone']]);
  });

  it('the page ends the wait and the store then refuses the Undo: "Sent", and not that the Undo came too late', async () => {
    await start();
    await answer(A);
    await advance(600);
    const letGo = idb.stallNext();
    await advance(60_000);
    expect(states()).toEqual([[A, 'atSite']]);
    const said = hears();
    // A put that fails is tried once more.
    idb.failNext('put');
    idb.failNext('put');
    press(stripUndo());
    await flush();
    letGo();
    await advance(1_000);
    expect(withdraws()).toBe(0);
    expect(states()).toEqual([[A, 'sent']]);
    expect(said.some((t) => t.includes('too late'))).toBe(false);
  });

  it('the store does not answer the Undo of an answer at the site, and the wait ends meanwhile: once it does, the site is asked', async () => {
    siteTakes({ state: 'held' });
    await start();
    await onCard();
    await answer(A);
    await advance(58_000);
    const letGo = idb.stallNext();
    await tapCard();
    await advance(WRITE_TIMEOUT_MS);
    expect(app().querySelector('.answer-rows')!.textContent).toContain('Undo did not work. Try again.');
    await advance(61_000);
    letGo();
    await advance(130_000);
    expect(withdraws()).toBe(1);
    expect(states()).toEqual([[A, 'sent']]);
  });

  it('the store does not answer the Undo, tapped as the phone wakes: that ends with a word', async () => {
    net.answers.push('reject');
    await start();
    await onCard();
    await answer(A);
    await advance(600);
    vi.setSystemTime(Date.now() + 70_000);
    const letGo = idb.stallNext();
    await tapCard();
    await advance(WRITE_TIMEOUT_MS);
    expect(app().querySelector('.answer-rows')!.textContent).toContain('Undo did not work. Try again.');
    // Away from its card, the strip says it.
    await go('#/');
    expect(word()).toBe('Undo did not work. Try again.');
    expect(withdraws()).toBe(0);
    letGo();
    // It was stored after all: the page finds it with no other tap, and asks.
    await advance(5_000);
    expect(withdraws()).toBe(1);
    expect(states()).toEqual([[A, 'undone']]);
    expect(posts('/api/answers')).toBe(1);
  });

  it('a send that another tab left under way, taken by this page and given back unsent: the site is asked', async () => {
    net.answers.push('reject');
    await start();
    // Given on a hidden page: this one has not tried it.
    setVisibility('hidden');
    await answer(A);
    expect(await outboxClaim(ID(1), 'another-tab', Date.now(), () => true)).not.toBeNull();
    await advance(25_000);
    const letGo = idb.stallNext();
    // Shown, with the claim of the page's own under way, and hidden before that is stored.
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    void resendHeld();
    await advance(0);
    setVisibility('hidden');
    letGo();
    await advance(0);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await undo(ID(1));
    await advance(0);
    expect(withdraws()).toBe(1);
  });
});

it('two tabs, no Undo: another tab took the answer over and failed while the check of this one was under way, and it is sent again', async () => {
  net.answers.push({ status: 409, body: { error: 'used' } }, { status: 409, body: { error: 'used' } });
  net.held.push(HOLD, { status: 200, body: { held: [ID(1)] } });
  await start();
  const answered = slowly();
  await answer(A);
  await advance(14_000);
  await answered();
  await advance(7_000);
  expect(await outboxClaim(ID(1), 'another-tab', Date.now(), () => true)).not.toBeNull();
  expect(await outboxSettle(ID(1), 'another-tab', 'waiting')).toBe(true);
  window.dispatchEvent(new Event('online'));
  await advance(5_000);
  // The check of this page ends with no word: the answer goes again.
  net.release(1);
  await advance(60_000);
  expect(posts('/api/answers')).toBe(2);
  expect(states()).toEqual([[A, 'sent']]);
});

describe('"Undone. Nothing was sent." without asking the site: only when no request for the answer has gone out', () => {
  const VERDICTS = [['held', 'sent', LATE], ['withdrawn', 'undone', W13]];

  describe.each(['used', 'read-back'])('kept in the page\'s memory alone, its send answered "%s"', (error) => {
    it.each(VERDICTS)('the check after it under way, the Undo is asked at once, and the site says "%s"', async (state, ends, words) => {
      useIdbFactory({ open() { throw new Error('no store'); } } as never);
      net.answers.push({ status: 409, body: { error } });
      net.held.push(...Array(5).fill(HOLD));
      siteTakes({ state });
      await start();
      await answer(A);
      const said = hears();
      expect(withdraws()).toBe(0);
      await tapStrip();
      expect(withdraws()).toBe(1);
      expect(states()).toEqual([[A, ends]]);
      // The check ends after the site's word on the Undo, and changes nothing.
      net.release(1);
      await advance(130_000);
      expect(states()).toEqual([[A, ends]]);
      expect(said).toEqual([words]);
      expect(posts('/api/answers')).toBe(1);
    });
  });

  /** The page closed with a send under way, opened again, and hidden as its next try takes the answer. */
  const givenBack = async () => {
    const idb = fakeIdb();
    useIdbFactory(idb.factory);
    await start();
    const answered = slowly();
    await answer(A);
    resetHoldState();
    await answered();
    setVisibility('hidden');
    await advance(25_000);
    await loadedAgain(on());
    const writes = () => idb.transactions.filter((t) => t.mode === 'readwrite').length;
    const before = writes();
    setVisibility('visible');
    while (writes() === before) await Promise.resolve();
    setVisibility('hidden');
    await advance(600);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    expect(states()).toEqual([[A, 'waiting']]);
    expect(posts('/api/answers')).toBe(1);
  };

  it('kept in the store, and the check outlasts the Undo: the site is asked at once, and what the check says changes nothing', async () => {
    net.answers.push({ status: 409, body: { error: 'used' } });
    net.held.push(...Array(5).fill({ status: 200, body: { held: [ID(1)] } }));
    await start();
    const answered = slowly();
    await answer(A, 10_000);
    await go('#/item/v2-tap');
    await advance(600);
    // The send is answered, and the check after it hangs.
    const sent = answered();
    const checked = slowly();
    await sent;
    slow = null;
    press(undoIn(app()));
    await advance(0);
    expect(withdraws()).toBe(1);
    expect(app().textContent).not.toContain('Undo did not work');
    await advance(7_000);
    await checked();
    await advance(60_000);
    expect(states()).toEqual([[A, 'undone']]);
    expect(posts('/api/answers')).toBe(1);
  });

  it('opened again past the wait, the answer has Cancel and no Undo', async () => {
    net.answers.push(...Array(20).fill('reject'));
    await start();
    await answer(A);
    await advance(70_000);
    await loadedAgain(on());
    await go('#/item/v2-tap');
    expect(undoIn(app())).toBeUndefined();
    expect(await undo(ID(1))).toBe(false);
    expect(withdraws()).toBe(0);
  });

  it.each(VERDICTS)('sent before the page was closed, and Undo tapped: the site is asked, and says "%s"', async (state, ends, words) => {
    await givenBack();
    siteTakes({ state });
    const said = hears();
    await tapStrip();
    await advance(1_000);
    expect(withdraws()).toBe(1);
    expect(states()).toEqual([[A, ends]]);
    expect(said).toEqual([words]);
  });

  it('sent before the page was closed, and Cancel tapped past the wait: the site is asked', async () => {
    await givenBack();
    vi.setSystemTime(T0.getTime() + 70_000);
    siteTakes({ state: 'held' });
    expect(await cancel(ID(1))).toBe(true);
    await advance(0);
    expect(withdraws()).toBe(1);
    expect(states()).toEqual([[A, 'sent']]);
  });
});

it('the site answers that answering is off before the page has read it: the card goes on saying that the Undo is kept', async () => {
  refuses();
  await start();
  await answer(A);
  await go('#/item/v2-tap');
  await advance(600);
  press(undoIn(app()));
  await advance(61_000);
  expect(app().querySelector('.answer-rows')!.textContent).toContain(NOT_YET);
});

describe('"too late" is said of nothing else', () => {
  it.each([['answering on', on], ['answering off', off]])('%s: an answer nobody took back is "Sent"', async (_name, state) => {
    await start();
    await answer(A);
    await becomes(state());
    await advance(60_000);
    expect(word()).toBe(W14.sent);
    await go('#/item/v2-tap');
    expect(app().textContent).not.toContain(ARRIVED);
    await becomes(listing(A));
    for (const hash of ['#/item/v2-tap', '#/answers']) {
      await go(hash);
      expect(app().textContent).toContain('Sent');
      expect(app().textContent).not.toContain('too late');
    }
  });

  it('an Undo the site took after the wait is "Undone"', async () => {
    net.withdraw.push(...Array(100).fill('reject'));
    await start();
    await answer(A);
    const said = hears();
    await tapStrip();
    await advance(61_000);
    siteTakes({ state: 'withdrawn' });
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(word()).toBe(W13);
    await advance(1_000);
    await becomes(backOn());
    for (const hash of ['#/item/v2-tap', '#/answers']) {
      await go(hash);
      expect(app().textContent).not.toContain('too late');
    }
    expect(said).toEqual([W13]);
  });

  it.each([['given with a wait', undefined], ['given with none', 0]])('a Cancel, answering off meanwhile, that the answer was ahead of keeps its own words (%s)', async (_name, wait) => {
    net.answers.push(...Array(20).fill('reject'));
    net.withdraw.push(...Array(100).fill('reject'));
    await start();
    await answer(A, wait);
    await advance(61_000);
    expect(await cancel(heldEntriesForTests()[0]!.id)).toBe(true);
    await becomes(off());
    siteTakes({ state: 'held' });
    await becomes(backOn());
    expect(word()).toBe(ARRIVED);
    await go('#/answers');
    expect(app().querySelector('.answer-entry')!.textContent).toContain(ARRIVED);
    expect(app().textContent).not.toContain('too late');
  });

  it('a Cancel the site answers at once, the answer ahead of it: "Sent" on the strip, its own words on the card', async () => {
    net.answers.push(...Array(20).fill('reject'));
    await start();
    await answer(A);
    await advance(61_000);
    siteTakes({ state: 'held' });
    expect(await cancel(heldEntriesForTests()[0]!.id)).toBe(true);
    await advance(0);
    expect(word()).toBe(W14.sent);
    await go('#/item/v2-tap');
    expect(app().querySelector('.answer-rows')!.textContent).toContain(ARRIVED);
  });

  it('a Cancel of an answer given with no wait, the page closed meanwhile, keeps its own words', async () => {
    net.answers.push(...Array(20).fill('reject'));
    net.withdraw.push(...Array(100).fill('reject'));
    await start();
    await answer(A, 0);
    expect(await cancel(heldEntriesForTests()[0]!.id)).toBe(true);
    await advance(0);
    siteTakes({ state: 'held' });
    await loadedAgain(backOn());
    expect(word()).toBe(ARRIVED);
  });

  it('an Undo the page said did not work, and nobody tapped again, ends as "Sent"', async () => {
    await start();
    await answer(A);
    await advance(600);
    const store = fakeIdb().factory;
    useIdbFactory({ open() { throw new Error('no store'); } } as never);
    press(stripUndo());
    await advance(0);
    expect(app().textContent).toContain('Undo did not work. Try again.');
    useIdbFactory(store);
    await advance(WRITE_TIMEOUT_MS + 60_000);
    expect(app().textContent).not.toContain('too late');
  });

  it('another tab\'s Undo, too late: this tab says it as that one does', async () => {
    refuses();
    await start();
    await answer(A);
    await becomes(off());
    expect(await outboxCancel(heldEntriesForTests()[0]!.id)).toBe('cancelling');
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(word()).toBe(NOT_YET);
    siteTakes({ state: 'held' });
    await becomes(backOn());
    expect(word()).toBe(LATE);
  });
});

describe('what is not spoken', () => {
  /** The lock has fallen and taken the page: its root is then without the page's id. */
  const fallen = () => document.getElementById('app')!.removeAttribute('id');
  const announced = () => document.querySelector('.announcer')?.textContent ?? '';

  it('nothing on a lock that has fallen: a send refused there', async () => {
    net.answers.push({ status: 404 });
    await start();
    const answered = slowly();
    await answer(A);
    const said = hears();
    fallen();
    await answered();
    await advance(1_000);
    expect(states()).toEqual([[A, 'refused']]);
    expect(said).toEqual([]);
  });

  it.each([['with a wait', undefined], ['with none, in memory alone', 0]])('nothing on a lock that has fallen: an answer kept there, %s', async (_name, wait) => {
    await start();
    if (wait === 0) useIdbFactory({ open() { throw new Error('no store'); } } as never);
    fallen();
    await answer(A, wait);
    await advance(150);
    expect(announced()).toBe('');
  });

  it('nothing of an Undo to another person', async () => {
    await start();
    await answer(A);
    const answered = slowly();
    await tapStrip();
    await becomes(otherPerson());
    const said = hears();
    await answered();
    await advance(1_000);
    expect(states()).toEqual([[A, 'undone']]);
    expect(said).toEqual([]);
  });
});

/** The site's next state, which lists the answer to `item` as its own, with its receipt. */
function listing(item: string, receipt: unknown = null) {
  const at = '2026-12-02T22:00:00Z';
  return answeringState({
    answering: { ...ANSWERING_ON, mode: M.mode },
    liveAnswers: receipt === null ? [{ item, at }] : [],
    yourAnswers: [{ id: heldEntriesForTests().find((e) => e.item === item)!.id, item, kind: 'tap', choice: 'proposed', text: 'Made up', day: '2026-12-03', at, sessionFrom: null, receipt }],
    receivedAt: '2026-12-02T11:36:00Z',
  });
}

/** Undo in the row of an item in Your answers. */
async function tapRow(item: string) {
  await go('#/answers');
  await advance(600);
  const q = (itemById(item) as any).fields.find((f: any) => f.name === 'question').text as string;
  press(undoIn([...app().querySelectorAll('.answer-entry')].find((e) => e.textContent!.includes(q))!));
  await advance(0);
}
