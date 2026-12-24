// @vitest-environment happy-dom
// The second tap: an answer the site holds is sent at once, and the page draws only what the site has said.
// Made-up values only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import {
  HELD_STORE, outboxAtSite, outboxAtSiteDone, outboxCancel, outboxCancelDone, outboxClaim, outboxDismiss, outboxNow, outboxReleased, outboxSettle,
  outboxUnstored, useIdbFactory,
} from '../public/app/device-key.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import {
  answerPhase, cancel, dismiss, heldEntriesForTests, holdAnswer, lineFor, nowPhase, outboxRowsOfLoad, receiptLineFor, resendHeld,
  resetCardLines, resetHoldState, sendNow, startHold, undo, useHold,
} from '../public/app/answer.js';
import { NOW, W13, W37 } from '../public/app/view-held.js';
import { W14, resetYourAnswers } from '../public/app/view-answers.js';
import { answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';
import { sendNowOn } from '../public/app/model.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';

/** Every word handed to the announcer, in order. */
const said = vi.hoisted(() => [] as string[]);
vi.mock('../public/app/announce.js', async (original) => {
  const real = await original<typeof import('../public/app/announce.js')>();
  return {
    ...real,
    announce: (text: string) => {
      said.push(text);
      real.announce(text);
    },
  };
});

const M = MODES[0]!;
const T0 = new Date('2026-12-02T22:00:00Z');
const ONE = '1 more can still be undone';
const NOT_SOONER = 'Could not send it sooner. It goes by itself.';
const UNSTORED = 'Not delivered: the site could not store it. Answer again.';
const A = 'v2-tap';
const B = 'v2-confirm';
const LOSE = 'Closing this page will lose this answer.';
const NOW_URL = '/api/answers/now';

type Reply = { status: number; body?: unknown; type?: string };
/** `hold` is settled by the test through `held`, `unreadable` is a 200 whose body cannot be read. */
type NowEntry = Reply | 'reject' | 'hold' | 'unreadable';

let fake: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
let asked = 0;
let page: { refresh: () => Promise<void> };
let nowReplies: NowEntry[] = [];
/** What the site replies once `nowReplies` is used up. */
let nowElse: NowEntry;
let nowCalls: { init: any; records: any[] }[] = [];
let pending: ((r: Reply) => void)[] = [];
const added: [EventTarget, string, any][] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
const undoIn = (root: Element) => [...root.querySelectorAll('button')].find((b) => b.textContent === 'Undo');
const stripUndo = () => strips().map(undoIn).find((b) => b !== undefined);
const more = () => app().querySelector('.hold-strip > .hold-more')?.textContent ?? null;
const word = () => strips()[0]?.querySelector(':scope > p')?.textContent ?? null;
const line = (item = A) => lineFor(item)?.line.textContent ?? null;
const lineUndo = (item = A) => {
  const got = lineFor(item);
  return got === null ? undefined : undoIn(got.line as Element);
};
const rows = () => [...app().querySelectorAll('.answer-entry')] as HTMLElement[];
const rowUndos = () => app().querySelectorAll('.answer-entry button.held-undo');
const states = () => heldEntriesForTests().map((e) => [e.item, e.state]);
const idOf = (item = A) => heldEntriesForTests().find((e) => e.item === item)!.id;
const records = () => fake.dump(HELD_STORE) as any[];
const record = (item = A) => records().find((r) => r.id === idOf(item));
const posts = (url: string) => net.calls.filter((c) => c.url === url).length;
const spoken = (words: string) => said.filter((w) => w === words).length;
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
const answer = async (item = A, waitMs?: number) => {
  asked++;
  expect(await holdAnswer(signedFor(itemById(item), 'proposed', M, asked), waitMs)).toEqual({ ok: true });
  await advance(0);
};
/** The second tap, and what follows it at once. */
const tap = async (item = A) => {
  const took = sendNow(item);
  await advance(0);
  return took;
};
/** The page shown again. */
const shownAgain = async () => {
  setVisibility('hidden');
  setVisibility('visible');
  await advance(0);
};

const respond = (r: Reply) => ({ ok: r.status >= 200 && r.status < 300, status: r.status, type: r.type ?? 'basic', json: async () => r.body });
const fetcher = (url: string, init?: any): Promise<any> => {
  if (url !== NOW_URL) return net.fetcher(url, init);
  nowCalls.push({ init, records: records() });
  const entry = nowReplies.shift() ?? nowElse;
  if (entry === 'reject') return Promise.reject(new Error('down'));
  if (entry === 'hold') return new Promise((resolve) => pending.push((r) => resolve(respond(r))));
  if (entry === 'unreadable') {
    return Promise.resolve({ ok: true, status: 200, type: 'basic', json: async () => Promise.reject(new Error('cut')) });
  }
  return Promise.resolve(respond(entry));
};
const says = (state: string): Reply => ({ status: 200, body: { state } });
const release = async (r: Reply) => {
  pending.shift()!(r);
  await advance(0);
};
/** The send of the answer is left pending; what this gives brings its 201. */
const slowSend = () => {
  const at = net.calls.length;
  net.answers.push('hold');
  return async () => {
    net.release(at);
    await advance(0);
  };
};

/** The answer reaches the site, and the record of that is not written: it stays `sending` under this page's claim. */
const answerUnwritten = async () => {
  const arrive = slowSend();
  await answer();
  fake.failNext('put');
  await arrive();
  expect(states()).toEqual([[A, 'atSite']]);
  expect(record()).toMatchObject({ state: 'sending' });
};
/** Another tab sends the answer, and the site holds it. */
const sentElsewhere = async (id: string) => {
  expect(await outboxClaim(id, 'tok-b', Date.now(), () => true)).not.toBeNull();
  expect(await outboxAtSite(id, 'tok-b')).toBe(true);
};
/** What the card is told from here on: the phase it finds each time. */
const cardTold = () => {
  const phases: (string | null)[] = [];
  useHold({ fetcher, visitKey: fakeVisitKey(M), answeringChanged: () => phases.push(nowPhase(A)) });
  return phases;
};

const on = (over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode: M.mode }, sendNow: true, ...over });
const off = () => answeringState({ answering: null, receivedAt: '2026-12-02T11:31:00Z' });
const otherPerson = () => on({ me: { label: 'Them', owner: false } });
const plug = () => useHold({ fetcher, visitKey: fakeVisitKey(M), answeringChanged: vi.fn(answeringChanged) });
const start = async () => {
  plug();
  const f = await fakeDeps({
    current: { session: ID(900), mode: M.mode, until: M.until },
    prepareAnswers: [A, B].map((id, i) => fullPreparedFor(itemById(id), M, i + 1)),
    signs: [A, B].map(() => SIG),
  });
  f.deps.give = holdAnswer;
  f.deps.lineFor = (item: string) => lineFor(item) ?? receiptLineFor(item);
  useAnswering(f.deps);
  page = await (load as any)(loader, () => {}, [{}, cardSlot, {}, holdSlot, answersSlot, {}], null);
  await advance(0);
};
const becomes = async (state: any) => {
  stateNow = state;
  await page.refresh();
  await advance(0);
};
/** The page closed and opened again: the lock first. `open` gives false to stay behind it. */
const reload = async (state: any = on(), open = true) => {
  resetHoldState();
  resetYourAnswers();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  stateNow = state;
  app().replaceChildren();
  plug();
  await resendHeld();
  await advance(1);
  if (!open) return;
  await start();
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
  fake = fakeIdb();
  useIdbFactory(fake.factory);
  net = fakeFetch();
  asked = 0;
  nowReplies = [];
  nowElse = says('released');
  nowCalls = [];
  pending = [];
  said.length = 0;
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

/** Gone from the line, the strip and Your answers: no Undo anywhere, and "Sending now" where the answer stands. */
const nowhereUndo = async () => {
  expect(lineUndo()).toBeUndefined();
  expect(stripUndo()).toBeUndefined();
  const was = location.hash;
  await go('#/answers');
  expect(rowUndos()).toHaveLength(0);
  await go(was);
};
const sending = async (words = NOW) => {
  expect(nowPhase(A)).toBe('going');
  expect(line()).toBe(words);
  expect(answerPhase(A)).toBe('sending');
  expect(spoken(W14.sent)).toBe(0);
  await nowhereUndo();
  const was = location.hash;
  await go('#/answers');
  expect(rows()).toHaveLength(1);
  expect(rows()[0]!.textContent).toContain(words);
  expect(rows()[0]!.querySelectorAll('button')).toHaveLength(0);
  await go(was);
};
const isSent = async () => {
  expect(states()).toEqual([[A, 'sent']]);
  expect(nowPhase(A)).toBeNull();
  expect(spoken(W14.sent)).toBe(1);
  await go('#/answers');
  expect(rows()[0]!.textContent).toContain(W14.sent);
  expect(rowUndos()).toHaveLength(0);
};
/** The seconds go on, with the words that it could not be sent sooner, and Undo is back. */
const secondsAgain = (marked = false) => {
  expect(states()).toEqual([[A, 'atSite']]);
  expect(line()).toContain('Sending in ');
  expect(line()).toContain(NOT_SOONER);
  expect(lineUndo()).toBeDefined();
  expect(stripUndo()).toBeDefined();
  expect(word()).toContain(NOT_SOONER);
  if (!marked) expect(record()).not.toHaveProperty('now');
};

describe('where it is offered', () => {
  it('sendNowOn: only the owner, answering on, and sendNow true', () => {
    expect(sendNowOn(on())).toBe(true);
    for (const over of [{ sendNow: false }, { sendNow: 1 }, { sendNow: 'on' }, { sendNow: undefined }, { answering: null }, { me: { owner: false } }]) {
      expect(sendNowOn(on(over)), JSON.stringify(over)).toBe(false);
    }
    expect(sendNowOn(null as never)).toBe(false);
  });

  it('an answer at the site offers it; the second tap is taken once', async () => {
    await start();
    expect(nowPhase(A)).toBeNull();
    expect(sendNow(A)).toBe(false);
    await answer();
    expect(nowPhase(A)).toBe('again');
    nowElse = 'hold';
    expect(await tap()).toBe(true);
    expect(await tap()).toBe(false);
    expect(await tap()).toBe(false);
    expect(nowCalls).toHaveLength(1);
    expect(spoken(NOW)).toBe(1);
  });

  it('the call names the one answer and nothing else, kept alive, and the record is marked before it', async () => {
    await start();
    await answer();
    const id = idOf();
    nowElse = 'hold';
    await tap();
    const { init, records: then } = nowCalls[0]!;
    expect(JSON.parse(init.body)).toEqual({ id });
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', redirect: 'manual', keepalive: true });
    expect(then).toEqual([expect.objectContaining({ id, state: 'atSite', now: true })]);
  });

  it('with Off, and after the wait, nothing is offered', async () => {
    await start();
    net.answers.push({ status: 201, body: { wait: 0 } });
    await answer(A, 0);
    expect(nowPhase(A)).toBeNull();
    expect(sendNow(A)).toBe(false);
    await answer(B);
    await advance(61_000);
    expect(nowPhase(B)).toBeNull();
    expect(sendNow(B)).toBe(false);
    expect(nowCalls).toHaveLength(0);
  });

  it('with sendNow missing, a normal answer: no offer, no call, no field in any record', async () => {
    stateNow = on({ sendNow: undefined });
    await start();
    const step = () => {
      expect(nowPhase(A)).toBeNull();
      expect(sendNow(A)).toBe(false);
      for (const r of records()) expect(r).not.toHaveProperty('now');
    };
    step();
    const arrive = slowSend();
    await answer();
    step();
    await arrive();
    step();
    await shownAgain();
    step();
    await advance(61_000);
    step();
    expect(states()).toEqual([[A, 'sent']]);
    expect(nowCalls).toHaveLength(0);
  });
});

describe('the answer has not reached the site yet', () => {
  it('the tap is remembered: seconds and Undo stay, one call after the 201, never before', async () => {
    await start();
    const arrive = slowSend();
    await answer();
    expect(states()).toEqual([[A, 'sending']]);
    expect(await tap()).toBe(true);
    expect(await tap()).toBe(false);
    expect(nowPhase(A)).toBe('going');
    expect(line()).toContain('Sending in ');
    expect(lineUndo()).toBeDefined();
    expect(stripUndo()).toBeDefined();
    expect(spoken(NOW)).toBe(1);
    expect(record()).not.toHaveProperty('now');
    await advance(2_000);
    expect(nowCalls).toHaveLength(0);
    await arrive();
    expect(nowCalls).toHaveLength(1);
    await isSent();
    expect(spoken(NOW)).toBe(1);
  });

  it('no network: Undo takes the answer back and nothing is asked', async () => {
    net.answers.push('reject', 'reject', 'reject');
    await start();
    await answer();
    expect(await tap()).toBe(true);
    await advance(600);
    press(stripUndo());
    await advance(61_000);
    expect(nowCalls).toHaveLength(0);
    expect(nowPhase(A)).toBeNull();
    expect(app().textContent).not.toContain(NOW);
  });

  it('no network, then the site has it: asked then', async () => {
    net.answers.push('reject');
    await start();
    await answer();
    await tap();
    await advance(3_000);
    expect(nowCalls).toHaveLength(1);
    expect(states()).toEqual([[A, 'sent']]);
  });

  it('Undo while the first send is in flight, then the tap: no call after the 201', async () => {
    await start();
    const arrive = slowSend();
    await answer();
    const done = undo(idOf());
    expect(sendNow(A)).toBe(false);
    await arrive();
    expect(await done).toBe(true);
    await advance(61_000);
    expect(nowCalls).toHaveLength(0);
  });

  it('Cancel forgets a remembered tap, and shuts the next', async () => {
    net.answers.push('reject');
    await start();
    await answer();
    await tap();
    const done = cancel(idOf());
    expect(sendNow(A)).toBe(false);
    expect(await done).toBe(true);
    await advance(61_000);
    expect(nowCalls).toHaveLength(0);
  });

  it('the 201 comes when the wait is over: Sent as today, one call, its reply ignored', async () => {
    net.answers.push('reject', 'reject', 'reject', 'reject');
    nowElse = { status: 404 };
    await start();
    await answer();
    await tap();
    await advance(61_000);
    expect(nowPhase(A)).toBeNull();
    expect(nowCalls).toHaveLength(0);
    await advance(60_000);
    expect(nowCalls).toHaveLength(1);
    await advance(120_000);
    expect(nowCalls).toHaveLength(1);
    expect(states()).toEqual([[A, 'sent']]);
    expect(app().textContent).not.toContain(NOT_SOONER);
    expect(spoken(W14.sent)).toBe(1);
  });
});

describe('the site says nothing yet, or released', () => {
  it('nothing yet: "Sending now" and no Undo, by the line, the strip, the count and the list', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    await tap();
    await sending();
    expect(strips()).toEqual([]);
    expect(record()).toMatchObject({ state: 'atSite', now: true });
  });

  it('released: "Sent", a marker in place of the record, and then as after any Sent', async () => {
    await start();
    await answer();
    const id = idOf();
    await tap();
    expect(word()).toBe(W14.sent);
    expect(records()).toEqual([{ id, state: 'released', at: T0.getTime() }]);
    expect(lineUndo()).toBeUndefined();
    await isSent();
    await advance(61_000);
    expect(nowCalls).toHaveLength(1);
    expect(spoken(W14.sent)).toBe(1);
  });

  it('released, and the marker cannot be written: "Sent" all the same, and the next load asks again', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    await tap();
    fake.failNext('put');
    fake.failNext('put');
    await release(says('released'));
    expect(states()).toEqual([[A, 'sent']]);
    expect(record()).toMatchObject({ now: true });
    nowElse = says('released');
    await reload();
    expect(nowCalls).toHaveLength(2);
    expect(states()).toEqual([[A, 'sent']]);
  });

  it('two answers wait and the newer is let go: the older keeps its Undo, and the count is right at once', async () => {
    nowElse = 'hold';
    await start();
    await answer(A);
    await answer(B);
    await go('#/answers');
    await go('#/');
    expect(more()).toBe(ONE);
    await tap(B);
    expect(stripUndo()).toBeDefined();
    expect(more()).toBeNull();
    await release(says('released'));
    expect(word()).toBe(W14.sent);
    expect(more()).toBe(ONE);
  });

  it('the older one let go is said "Sent" though a newer answer waits', async () => {
    await start();
    await answer(A);
    await advance(1_000);
    await answer(B);
    await tap(A);
    expect(spoken(W14.sent)).toBe(1);
  });

  it('an answer held in memory alone is asked with no record', async () => {
    await start();
    fake.failNext('commit');
    fake.failNext('commit');
    await answer();
    expect(records()).toEqual([]);
    expect(states()).toEqual([[A, 'atSite']]);
    await tap();
    expect(nowCalls).toHaveLength(1);
    expect(states()).toEqual([[A, 'sent']]);
  });
});

/** Every reply that is not clear. */
const UNCLEAR: [string, NowEntry][] = [
  ['no network', 'reject'],
  ['503', { status: 503, body: { error: 'busy' } }],
  ['500', { status: 500 }],
  ['a 200 that cannot be read', 'unreadable'],
  ['a 200 with no state', { status: 200, body: {} }],
  ['no reply in 15 seconds', 'hold'],
];

describe('no clear reply', () => {
  it.each(UNCLEAR)('%s: "Sending now" stays, with no Undo', async (_name, entry) => {
    nowElse = entry;
    await start();
    await answer();
    await tap();
    await advance(WRITE_TIMEOUT_MS + 1_000);
    await sending();
  });

  it('asked again after 3, 10 and 30 seconds, then no more; the wait ends and it is "Sent"', async () => {
    nowElse = 'reject';
    await start();
    await answer();
    await tap();
    for (const [ms, n] of [[2_999, 1], [1, 2], [9_999, 2], [1, 3], [29_999, 3], [1, 4], [16_000, 4]] as const) {
      await advance(ms);
      expect(nowCalls, `after ${ms}`).toHaveLength(n);
    }
    await sending();
    await advance(1_000);
    await isSent();
    await advance(120_000);
    expect(nowCalls).toHaveLength(4);
  });

  it('the wait runs out while the call is out: "Sent", and a later reply changes nothing', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    await advance(50_000);
    await tap();
    await advance(10_000);
    expect(states()).toEqual([[A, 'sent']]);
    expect(word()).toBe(W14.sent);
    await release({ status: 404 });
    expect(states()).toEqual([[A, 'sent']]);
    expect(app().textContent).not.toContain(NOT_SOONER);
    expect(spoken(W14.sent)).toBe(1);
  });

  it('a call that is out is the only one, over shows and taps', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    await tap();
    await shownAgain();
    await shownAgain();
    await tap();
    expect(nowCalls).toHaveLength(1);
  });
});

const CLEAR_NO: [string, Reply][] = [
  ['404', { status: 404 }],
  ['401', { status: 401 }],
  ['403', { status: 403 }],
  ['a redirect', { status: 0, type: 'opaqueredirect' }],
  ['400', { status: 400, body: { error: 'bad-request' } }],
];

describe('a clear no, no call in doubt', () => {
  it.each(CLEAR_NO)('%s: the seconds go on, counted as before, and Undo is back', async (_name, reply) => {
    nowElse = reply;
    await start();
    await answer();
    await advance(5_000);
    await tap();
    secondsAgain();
    expect(line()).toContain('Sending in 55 s');
    await advance(1_000);
    expect(line()).toContain('Sending in 54 s');
    expect(nowPhase(A)).toBe(reply.status === 404 ? null : 'again');
    await advance(60_000);
    expect(nowCalls).toHaveLength(1);
    expect(states()).toEqual([[A, 'sent']]);
  });

  it('Undo is back dead for its first 600 ms, on the strip and on the line', async () => {
    nowElse = { status: 401 };
    await start();
    await answer();
    await advance(5_000);
    await tap();
    await advance(599);
    press(stripUndo());
    press(lineUndo());
    await advance(0);
    expect(states()).toEqual([[A, 'atSite']]);
    await advance(1);
    press(lineUndo());
    await advance(0);
    expect(states()).toEqual([[A, 'undone']]);
  });

  it('the strip\'s Undo works after its 600 ms, and Your answers has one', async () => {
    nowElse = { status: 401 };
    await start();
    await answer();
    await tap();
    await go('#/answers');
    expect(rowUndos()).toHaveLength(1);
    expect(rows()[0]!.textContent).toContain(NOT_SOONER);
    await go('#/');
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[A, 'undone']]);
  });

  it('a second tap is taken again, and the words go', async () => {
    nowReplies = [{ status: 401 }];
    nowElse = 'hold';
    await start();
    await answer();
    await tap();
    expect(await tap()).toBe(true);
    await sending();
    expect(app().textContent).not.toContain(NOT_SOONER);
    expect(nowCalls).toHaveLength(2);
  });

  it('after a 404 the offer is gone until another state is drawn', async () => {
    nowElse = { status: 404 };
    await start();
    await answer();
    await tap();
    await shownAgain();
    expect(nowPhase(A)).toBeNull();
    expect(sendNow(A)).toBe(false);
    await becomes(on({ receivedAt: '2026-12-02T11:33:00Z' }));
    expect(nowPhase(A)).toBe('again');
  });

  it('a reload after it shows the seconds and Undo', async () => {
    nowElse = { status: 401 };
    await start();
    await answer();
    await tap();
    await reload();
    expect(line()).toContain('Sending in ');
    expect(lineUndo()).toBeDefined();
    expect(nowCalls).toHaveLength(1);
  });

  it('the mark cannot be taken off: Undo comes back all the same and stays; a reload shows "Sending now"', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    await tap();
    fake.failNext('put');
    fake.failNext('put');
    await release({ status: 401 });
    expect(lineUndo()).toBeDefined();
    await shownAgain();
    expect(lineUndo()).toBeDefined();
    expect(nowCalls).toHaveLength(1);
    await reload();
    expect(line()).toBe(NOW);
    expect(lineUndo()).toBeUndefined();
  });
});

describe('a no after a call in doubt', () => {
  it.each(CLEAR_NO)('%s: "Sending now" stays until the wait is over', async (_name, reply) => {
    nowReplies = ['reject'];
    nowElse = reply;
    await start();
    await answer();
    await tap();
    await advance(3_000);
    expect(nowCalls).toHaveLength(2);
    await sending();
    await advance(60_000);
    await isSent();
  });

  it('a lost reply, a reload, then a 404: Undo does not come back', async () => {
    nowReplies = ['reject'];
    nowElse = { status: 404 };
    await start();
    await answer();
    await tap();
    await reload();
    expect(nowCalls).toHaveLength(2);
    await sending();
  });
});

describe('withdrawn', () => {
  it('"Undone. Nothing was sent.", on the strip and spoken once', async () => {
    nowElse = says('withdrawn');
    await start();
    await answer();
    const id = idOf();
    await tap();
    expect(states()).toEqual([[A, 'undone']]);
    expect(word()).toBe(W13);
    expect(line()).toBe(W13);
    expect(spoken(W13)).toBe(1);
    expect(records()).toEqual([{ id, state: 'withdrawn', at: T0.getTime() }]);
    await advance(61_000);
    expect(spoken(W14.sent)).toBe(0);
    expect(posts('/api/answers/withdraw')).toBe(0);
  });

  it('the phone has no record of it any more: "Undone" all the same', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    await tap();
    await outboxAtSiteDone(idOf());
    await release(says('withdrawn'));
    expect(states()).toEqual([[A, 'undone']]);
    expect(line()).toBe(W13);
    expect(spoken(W13)).toBe(1);
  });

  it('no record, and the site did not know at first: "Undone", not asked for ever', async () => {
    nowReplies = [says('not-stored')];
    nowElse = says('withdrawn');
    net.held.push('reject');
    await start();
    await answer();
    await tap();
    await outboxAtSiteDone(idOf());
    await advance(3_000);
    expect(states()).toEqual([[A, 'undone']]);
    await advance(120_000);
    expect(nowCalls).toHaveLength(2);
  });

  it('a store that fails is tried again, also past the end of the wait, and it is never "Sent"', async () => {
    nowReplies = ['reject', 'reject', 'reject'];
    nowElse = says('withdrawn');
    await start();
    await answer();
    await tap();
    await advance(13_000);
    fake.failNext('put');
    fake.failNext('put');
    await advance(30_000);
    expect(nowCalls).toHaveLength(4);
    expect(states()).toEqual([[A, 'atSite']]);
    await advance(60_000);
    expect(states()).toEqual([[A, 'undone']]);
    expect(spoken(W14.sent)).toBe(0);
  });

  it('a store that can be neither written nor read is not taken for one without the record', async () => {
    nowReplies = ['hold'];
    nowElse = says('withdrawn');
    await start();
    await answer();
    const id = idOf();
    await tap();
    for (const op of ['put', 'put', 'getAll', 'getAll'] as const) fake.failNext(op);
    await release(says('withdrawn'));
    await sending();
    await advance(3_000);
    expect(states()).toEqual([[A, 'undone']]);
    expect(records()).toEqual([{ id, state: 'withdrawn', at: T0.getTime() + 3_000 }]);
  });

  it.each([0, 61_000])('another tab was told so while the site may not hold it (%i ms on): "Undone" when shown again', async (ms) => {
    nowElse = says('not-stored');
    for (let i = 0; i < 20; i++) net.held.push('reject');
    await start();
    await answer();
    await tap();
    await advance(ms);
    expect(await outboxCancel(idOf())).toBe('cancelling');
    expect(await outboxCancelDone(idOf(), Date.now())).toBe(true);
    await shownAgain();
    expect(states()).toEqual([[A, 'undone']]);
    expect(line()).toBe(W13);
    expect(spoken(W13)).toBe(1);
    expect(spoken(W14.sent)).toBe(0);
  });
});

describe('not-stored', () => {
  const holds = () => ({ status: 200, body: { held: [idOf()] } });

  it('the site holds it: asked again at the next gap', async () => {
    nowReplies = [says('not-stored')];
    await start();
    await answer();
    net.held.push(holds());
    await tap();
    expect(posts('/api/answers/held')).toBe(1);
    await sending();
    await advance(3_000);
    expect(nowCalls).toHaveLength(2);
    await isSent();
  });

  it('the site does not hold it: "Not delivered", and the record says so', async () => {
    nowElse = says('not-stored');
    await start();
    await answer();
    await tap();
    expect(states()).toEqual([[A, 'refused']]);
    expect(line()).toContain(UNSTORED);
    expect(record()).toMatchObject({ state: 'refused', reason: 'unstored, once held' });
    expect(record()).not.toHaveProperty('now');
    expect(nowPhase(A)).toBeNull();
    await advance(61_000);
    expect(spoken(W14.sent)).toBe(0);
  });

  it('that refusal is the same line after a reload, and its Dismiss leaves a marker for another tab', async () => {
    nowElse = says('not-stored');
    await start();
    await answer();
    await tap();
    const words = line();
    expect(words).toContain(UNSTORED);
    await reload();
    expect(states()).toEqual([[A, 'refused']]);
    expect(line()).toBe(words);
    const id = idOf();
    expect(await dismiss(id)).toBe(true);
    expect(states()).toEqual([[A, 'gone']]);
    expect(records()).toEqual([{ id, state: 'dismissed', at: Date.now() }]);
  });

  it('a send refused because the site could not store it leaves the records it always left', async () => {
    net.answers.push({ status: 409, body: { error: 'used' } });
    await start();
    await answer();
    expect(record()).toMatchObject({ state: 'refused', reason: 'unstored' });
    expect(line()).toContain(UNSTORED);
    expect(await dismiss(idOf())).toBe(true);
    expect(records()).toEqual([]);
  });

  it('not known by the end of the wait: "No reply yet. Checking…", asked every minute, never "Sent"', async () => {
    nowElse = says('not-stored');
    await start();
    await answer();
    for (let i = 0; i < 20; i++) net.held.push('reject');
    await tap();
    await sending();
    await advance(61_000);
    expect(states()).toEqual([[A, 'atSite']]);
    await sending(W37);
    expect(strips()).toEqual([]);
    const before = nowCalls.length;
    await advance(60_000);
    expect(nowCalls.length).toBe(before + 1);
    await shownAgain();
    expect(states()).toEqual([[A, 'atSite']]);
    expect(spoken(W14.sent)).toBe(0);
    nowElse = says('released');
    await advance(60_000);
    await isSent();
  });

  it('the record finished by another tab while the site may not hold it: still not "Sent", and asked on', async () => {
    nowElse = says('not-stored');
    await start();
    await answer();
    for (let i = 0; i < 20; i++) net.held.push('reject');
    await tap();
    await advance(61_000);
    await outboxAtSiteDone(idOf());
    await shownAgain();
    expect(states()).toEqual([[A, 'atSite']]);
    expect(spoken(W14.sent)).toBe(0);
    const before = nowCalls.length;
    await advance(60_000);
    expect(nowCalls.length).toBeGreaterThan(before);
  });

  it('a later no does not give Undo back', async () => {
    nowReplies = [says('not-stored')];
    nowElse = { status: 404 };
    await start();
    await answer();
    net.held.push('reject');
    await tap();
    await advance(3_000);
    expect(nowCalls).toHaveLength(2);
    await sending();
  });

  it('the site holds it only after the wait: "Sent"', async () => {
    nowElse = says('not-stored');
    await start();
    await answer();
    net.held.push('reject', 'reject', 'reject', 'reject', holds());
    await tap();
    await advance(61_000);
    await sending(W37);
    await advance(60_000);
    await isSent();
  });

  it('the reply comes while the end of the wait is being written: no "Sent", asked on in memory, then "Not delivered"', async () => {
    nowReplies = ['hold'];
    nowElse = says('not-stored');
    net.held.push('reject');
    await start();
    await answer();
    await advance(50_000);
    await tap();
    const written = fake.stallNext();
    await advance(10_000);
    await release(says('not-stored'));
    written();
    await advance(0);
    expect(records()).toEqual([]);
    expect(states()).toEqual([[A, 'atSite']]);
    expect(spoken(W14.sent)).toBe(0);
    expect(line()).toBe(`${W37} ${LOSE}`);
    await advance(3_000);
    expect(nowCalls).toHaveLength(2);
    expect(states()).toEqual([[A, 'refused']]);
    await shownAgain();
    expect(states()).toEqual([[A, 'refused']]);
    expect(line()).toContain(UNSTORED);
    expect(spoken(W14.sent)).toBe(0);
  });

  it('a hidden page does not ask whether the site holds it; it asks when shown', async () => {
    nowReplies = ['hold'];
    nowElse = says('not-stored');
    await start();
    await answer();
    await tap();
    setVisibility('hidden');
    await release(says('not-stored'));
    await advance(5_000);
    expect(posts('/api/answers/held')).toBe(0);
    expect(states()).toEqual([[A, 'atSite']]);
    setVisibility('visible');
    await advance(0);
    expect(posts('/api/answers/held')).toBe(1);
    expect(states()).toEqual([[A, 'refused']]);
  });

  it('held, then a clear no: Undo is back, and a new tap counts its gaps afresh', async () => {
    nowReplies = [says('not-stored'), { status: 401 }];
    nowElse = 'reject';
    await start();
    await answer();
    net.held.push(holds());
    await tap();
    await advance(3_000);
    secondsAgain();
    expect(await tap()).toBe(true);
    expect(nowCalls).toHaveLength(3);
    await advance(3_000);
    expect(nowCalls).toHaveLength(4);
  });
});

describe('the record first', () => {
  const notAsked = (marked = false) => {
    expect(nowCalls).toHaveLength(0);
    secondsAgain(marked);
    expect(nowPhase(A)).toBe('again');
  };

  it('a store that fails: nothing is asked', async () => {
    await start();
    await answer();
    await advance(1_000);
    fake.failNext('put');
    fake.failNext('put');
    await tap();
    notAsked();
  });

  it('a store that hangs: nothing is asked', async () => {
    await start();
    await answer();
    fake.stallNext();
    await tap();
    expect(line()).toBe(NOW);
    await advance(WRITE_TIMEOUT_MS);
    // The fake applies a stalled write at once and only holds back its end, as a write that lands late does.
    notAsked(true);
    await shownAgain();
    expect(nowCalls).toHaveLength(0);
    expect(lineUndo()).toBeDefined();
  });

  it('a store that hangs past the end of the wait: the answer is "Sent" all the same', async () => {
    await start();
    await answer();
    await advance(55_000);
    fake.stallNext();
    await tap();
    await advance(WRITE_TIMEOUT_MS);
    expect(nowCalls).toHaveLength(0);
    expect(states()).toEqual([[A, 'sent']]);
  });

  it('another tab took it back first: that is drawn and nothing is asked', async () => {
    await start();
    await answer();
    await outboxCancel(idOf());
    await tap();
    expect(nowCalls).toHaveLength(0);
    expect(states()).toEqual([[A, 'undone']]);
  });

  it('a record still `sending` under this page\'s own claim is marked, and gives way to the marker', async () => {
    nowElse = 'hold';
    await start();
    await answerUnwritten();
    const id = idOf();
    await tap();
    expect(nowCalls).toHaveLength(1);
    expect(record()).toMatchObject({ state: 'sending', now: true });
    await release(says('released'));
    expect(records()).toEqual([{ id, state: 'released', at: T0.getTime() }]);
    await isSent();
  });

  it('a clear no takes the mark off such a record too', async () => {
    nowElse = { status: 401 };
    await start();
    await answerUnwritten();
    await tap();
    expect(nowCalls[0]!.records[0]).toMatchObject({ state: 'sending', now: true });
    expect(record()).toMatchObject({ state: 'sending' });
    secondsAgain();
  });

  it('a store that cannot be read when the page is shown: nothing is asked by it, but for an answer held in memory alone', async () => {
    nowElse = 'reject';
    await start();
    await answer(A);
    await tap(A);
    fake.failNext('commit');
    fake.failNext('commit');
    await answer(B);
    await tap(B);
    expect(records()).toHaveLength(1);
    const idB = idOf(B);
    nowCalls = [];
    // The answers' read twice, and the held check's once.
    for (let i = 0; i < 3; i++) fake.failNext('getAll');
    await shownAgain();
    expect(nowCalls.map((c) => JSON.parse(c.init.body).id)).toEqual([idB]);
  });

  it('an answer held in memory alone says that closing the page loses it', async () => {
    nowElse = 'hold';
    await start();
    fake.failNext('commit');
    fake.failNext('commit');
    await answer();
    await tap();
    expect(line()).toBe(`${NOW} ${LOSE}`);
    await go('#/answers');
    expect(rows()[0]!.textContent).toContain(NOW);
    expect(rows()[0]!.textContent).toContain(LOSE);
  });
});

describe('Undo and the second tap', () => {
  it('Undo first, the tap in the same tick: the answer is taken back and nothing is asked', async () => {
    await start();
    await answer();
    const done = undo(idOf());
    expect(sendNow(A)).toBe(false);
    expect(await done).toBe(true);
    await advance(0);
    expect(nowCalls).toHaveLength(0);
    expect(states()).toEqual([[A, 'undone']]);
  });

  it('the tap first, Undo in the same tick: it is sent and Undo is refused', async () => {
    await start();
    await answer();
    expect(sendNow(A)).toBe(true);
    expect(await undo(idOf())).toBe(false);
    await advance(0);
    expect(posts('/api/answers/withdraw')).toBe(0);
    expect(states()).toEqual([[A, 'sent']]);
  });

  it('an asked answer: an Undo pressed by a button left on the screen, or called, takes nothing and keeps nothing', async () => {
    nowElse = 'reject';
    await start();
    await answer();
    await advance(600);
    const strip = stripUndo();
    const inLine = lineUndo();
    await go('#/answers');
    const row = undoIn(rows()[0]!);
    await advance(600);
    await tap();
    press(strip);
    press(inLine);
    press(row);
    await advance(0);
    expect(await undo(idOf(), 'line')).toBe(false);
    expect(await cancel(idOf())).toBe(false);
    expect(states()).toEqual([[A, 'atSite']]);
    expect(posts('/api/answers/withdraw')).toBe(0);
    expect(app().textContent).not.toContain('did not work');
    await reload();
    expect(await undo(idOf())).toBe(false);
    expect(states()).toEqual([[A, 'atSite']]);
    expect(posts('/api/answers/withdraw')).toBe(0);
  });

  it('a kept Undo: the tap is not offered, before and after each of its tries', async () => {
    for (let i = 0; i < 20; i++) net.withdraw.push('reject');
    await start();
    await answer();
    await advance(600);
    press(stripUndo());
    await advance(0);
    for (const ms of [0, 3_000, 10_000, 30_000, 60_000]) {
      await advance(ms);
      expect(states()).toEqual([[A, 'cancelling']]);
      expect(nowPhase(A)).toBeNull();
      expect(sendNow(A)).toBe(false);
    }
    expect(nowCalls).toHaveLength(0);
  });

  it('an Undo the store did not take, then the tap: "Sent", never "too late"', async () => {
    await start();
    await answer();
    fake.failNext('put');
    fake.failNext('put');
    expect(await undo(idOf())).toBe(false);
    expect(await tap()).toBe(true);
    await isSent();
    expect(said.join()).not.toContain('too late');
    expect(app().textContent).not.toContain('too late');
  });
});

describe('an Undo is asked at once, whatever a send or a second tap is doing', () => {
  beforeEach(() => {
    fake = fakeIdb({ ordered: true });
    useIdbFactory(fake.factory);
  });
  const TOO_LATE = 'the Undo reached the site too late';
  const NO_UNDO = 'did not work';
  const withdraws = () => posts('/api/answers/withdraw');
  const readAgain = async () => {
    window.dispatchEvent(new Event('online'));
    await advance(0);
  };
  /** Taken back, and it stays so: nothing goes at once, now or later, and the answer is not sent again. */
  const staysUndone = async () => {
    const sends = posts('/api/answers');
    await advance(130_000);
    expect(nowCalls).toHaveLength(0);
    expect(posts('/api/answers')).toBe(sends);
    expect(states()).toEqual([[A, 'undone']]);
    expect(spoken(W13)).toBe(1);
    expect(spoken(W14.sent)).toBe(0);
  };
  const inMemory = async () => {
    fake.failNext('commit');
    fake.failNext('commit');
    await answer();
    expect(records()).toEqual([]);
  };

  it('while the Undo is being stored: the tap before it is forgotten, and none is offered', async () => {
    await start();
    const arrive = slowSend();
    await answer();
    await tap();
    await advance(600);
    const letGo = fake.stallNext();
    press(stripUndo());
    await advance(0);
    expect(nowPhase(A)).toBeNull();
    expect(sendNow(A)).toBe(false);
    await arrive();
    expect(states()).toEqual([[A, 'sending']]);
    expect(withdraws()).toBe(0);
    letGo();
    await advance(0);
    expect(withdraws()).toBe(1);
    await staysUndone();
  });

  it('the store does not answer the Undo, then a second tap, then the store does: the Undo stands, and nothing is asked', async () => {
    await start();
    await answer();
    await advance(600);
    const letGo = fake.stallNext();
    press(stripUndo());
    await advance(WRITE_TIMEOUT_MS - 1);
    expect(nowPhase(A)).toBeNull();
    expect(sendNow(A)).toBe(false);
    await advance(1);
    expect(line()).toContain(NO_UNDO);
    expect(await tap()).toBe(true);
    letGo();
    await advance(0);
    expect(withdraws()).toBe(1);
    await staysUndone();
  });

  /** Where the answer is as Undo is tapped, with the second tap remembered; what each gives lets what was under way go on. */
  const UNDER_WAY: [string, () => Promise<() => unknown>][] = [
    ['its send under way, and it arrives', async () => {
      const arrive = slowSend();
      await answer();
      return arrive;
    }],
    ['its send under way, and never answered', async () => {
      slowSend();
      await answer();
      return () => {};
    }],
    ['its send answered "used", and the check after it under way', async () => {
      net.answers.push({ status: 409, body: { error: 'used' } });
      net.held.push('hold');
      await answer();
      return () => net.release(1);
    }],
    ['its arrival being stored', async () => {
      const arrive = slowSend();
      await answer();
      const letGo = fake.stallNext();
      await arrive();
      return letGo;
    }],
    ['its send lost, and it waits', async () => {
      net.answers.push('reject');
      await answer();
      return () => {};
    }],
    ['its next try being stored', async () => {
      net.answers.push('reject');
      await answer();
      await advance(2_000);
      const letGo = fake.stallNext();
      await advance(1_000);
      return letGo;
    }],
  ];
  describe.each(UNDER_WAY)('the tap is remembered, %s', (_name, begin) => {
    it.each([['inside the wait', 0], ['past it, as the phone wakes', 70_000]])('Undo %s: it ends the tap for good', async (_when, asleep) => {
      await start();
      const goesOn = await begin();
      expect(await tap()).toBe(true);
      await advance(600);
      vi.setSystemTime(Date.now() + asleep);
      const done = undo(idOf());
      expect(sendNow(A)).toBe(false);
      await flush();
      goesOn();
      expect(await done).toBe(true);
      await advance(0);
      expect(withdraws()).toBe(1);
      await staysUndone();
    });
  });

  it('the tap is being written down as Undo is pressed: Undo is refused, and it is "Sent"', async () => {
    await start();
    await answer();
    await advance(600);
    const strip = stripUndo();
    const letGo = fake.stallNext();
    await tap();
    press(strip);
    expect(await undo(idOf(), 'line')).toBe(false);
    expect(await cancel(idOf())).toBe(false);
    expect(line()).toBe(NOW);
    letGo();
    await advance(0);
    expect(nowCalls).toHaveLength(1);
    expect(withdraws()).toBe(0);
    await isSent();
    expect(said.join()).not.toContain('too late');
  });

  it.each([['withdrawn', 'undone', W13], ['held', 'sent', TOO_LATE]])('another tab has asked, and Undo is tapped here: the site is asked, and says "%s"', async (state, ends, words) => {
    net.withdraw.push(says(state));
    await start();
    await answer();
    await advance(600);
    expect(await outboxNow(idOf(), true)).toBe(true);
    press(stripUndo());
    await advance(0);
    expect(withdraws()).toBe(1);
    expect(states()).toEqual([[A, ends]]);
    expect(word()).toContain(words);
    expect(nowCalls).toHaveLength(0);
  });

  it('the same with the site not reached, and the page opened again: the Undo is still there, and asked', async () => {
    net.withdraw.push('reject');
    await start();
    await answer();
    await advance(600);
    await outboxNow(idOf(), true);
    press(stripUndo());
    await advance(0);
    expect(record()).toMatchObject({ state: 'cancelling' });
    expect(record()).not.toHaveProperty('now');
    expect(withdraws()).toBe(1);
    await reload();
    expect(withdraws()).toBeGreaterThan(1);
    expect(states()).toEqual([[A, 'undone']]);
    expect(nowCalls).toHaveLength(0);
  });

  describe.each([['inside the wait', 0], ['past it, as the phone wakes', 70_000]])('what another tab was told is not read here yet, and Undo is tapped %s', (_when, asleep) => {
    const tapped = async (elsewhere: () => Promise<unknown>) => {
      await start();
      await answer();
      await advance(600);
      expect(await elsewhere()).toBe(true);
      const before = records();
      vi.setSystemTime(Date.now() + asleep);
      press(stripUndo());
      await advance(0);
      expect(records()).toEqual(before);
      expect(app().textContent).not.toContain(NO_UNDO);
      await advance(130_000);
      expect(withdraws()).toBe(0);
      expect(nowCalls).toHaveLength(0);
      expect(app().textContent).not.toContain(NO_UNDO);
    };

    it('it has gone: "Sent", and that the Undo came too late', async () => {
      await tapped(() => outboxReleased(idOf(), Date.now()));
      expect(states()).toEqual([[A, 'sent']]);
      expect(said.filter((w) => w.includes(TOO_LATE))).toHaveLength(1);
      expect(spoken(W14.sent)).toBe(0);
      expect(line()).toMatch(/arrived before you cancelled|too late/);
    });

    it('the site did not hold it: "Not delivered"', async () => {
      await tapped(() => outboxUnstored(idOf()));
      expect(states()).toEqual([[A, 'refused']]);
      expect(line()).toContain(UNSTORED);
    });

    it('its end was dismissed there: it goes quietly', async () => {
      await tapped(async () => (await outboxUnstored(idOf())) && outboxDismiss(idOf(), Date.now()));
      expect(states()).toEqual([[A, 'gone']]);
      expect(line()).toBeNull();
    });
  });

  it('another tab has asked, and the store does not take the Undo tapped here: "Sending now", and no "try again"', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    await advance(600);
    await outboxNow(idOf(), true);
    fake.failNext('put');
    fake.failNext('put');
    press(stripUndo());
    await advance(0);
    await sending();
    expect(strips()).toEqual([]);
    await go('#/answers');
    expect(app().textContent).not.toContain(NO_UNDO);
  });

  it.each(['released', 'not-stored', 'withdrawn'])('another tab takes it back while the call is out, and that is answered "%s": only the Undo says how it ended', async (reply) => {
    nowElse = 'hold';
    net.withdraw.push('hold');
    await start();
    await answer();
    await tap();
    const id = idOf();
    expect(await outboxCancel(id)).toBe('cancelling');
    await readAgain();
    said.length = 0;
    await release(says(reply));
    expect(states()).toEqual([[A, 'cancelling']]);
    expect(said).toEqual([]);
    expect(posts('/api/answers/held')).toBe(0);
    net.release(net.calls.findIndex((c) => c.url === '/api/answers/withdraw'));
    await advance(0);
    expect(states()).toEqual([[A, 'undone']]);
    expect(said).toEqual([W13]);
    expect(records()).toEqual([{ id, state: 'withdrawn', at: Date.now() }]);
  });

  it('"not-stored", and another tab takes it back before that is written down: the Undo ends it, never "Not delivered"', async () => {
    nowReplies = [says('not-stored')];
    net.held.push('hold');
    await start();
    await answer();
    await tap();
    expect(await outboxCancel(idOf())).toBe('cancelling');
    net.release(net.calls.findIndex((c) => c.url === '/api/answers/held'));
    await advance(0);
    expect(withdraws()).toBe(1);
    expect(states()).toEqual([[A, 'undone']]);
    expect(said.join()).not.toContain('Not delivered');
    expect(records()).toEqual([{ id: idOf(), state: 'withdrawn', at: Date.now() }]);
  });

  it.each(['released', 'not-stored', 'withdrawn'])('the page is reset while "%s" is written down: it draws and says nothing more', async (reply) => {
    nowElse = 'hold';
    await start();
    await answer();
    await tap();
    const letGo = fake.stallNext();
    await release(says(reply));
    expect(states()).toEqual([[A, 'atSite']]);
    resetHoldState();
    said.length = 0;
    letGo();
    await advance(0);
    expect(said).toEqual([]);
    expect(states()).toEqual([]);
  });

  it('the wait ran out here, the site gave it a longer one, and then said a clear no: Undo is back, and works', async () => {
    nowElse = { status: 401 };
    await start();
    const arrive = slowSend();
    await answer(A, 10_000);
    await tap();
    await advance(12_000);
    expect(lineUndo()).toBeUndefined();
    expect(await undo(idOf())).toBe(false);
    await arrive();
    expect(nowCalls).toHaveLength(0);
    expect(states()).toEqual([[A, 'atSite']]);
    expect(await tap()).toBe(true);
    secondsAgain();
    await advance(600);
    press(lineUndo());
    await advance(0);
    expect(withdraws()).toBe(1);
    expect(states()).toEqual([[A, 'undone']]);
  });

  it('the mark goes elsewhere, and is read only when the wait is over: no Undo is drawn again', async () => {
    await start();
    await answer();
    sendNow(A);
    setVisibility('hidden');
    await advance(0);
    expect(await outboxNow(idOf(), false)).toBe(true);
    vi.setSystemTime(Date.now() + 70_000);
    const undos: boolean[] = [];
    useHold({ fetcher, visitKey: fakeVisitKey(M), answeringChanged: () => undos.push(lineUndo() !== undefined) });
    setVisibility('visible');
    await advance(0);
    expect(states()).toEqual([[A, 'sent']]);
    expect(undos).not.toContain(true);
    expect(nowCalls).toHaveLength(0);
  });

  it('held in memory alone, its send out and the tap remembered: Undo asks the site', async () => {
    await start();
    const arrive = slowSend();
    await inMemory();
    await tap();
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(withdraws()).toBe(1);
    await arrive();
    await staysUndone();
  });

  it('held in memory alone, its send lost and the tap remembered: Cancel asks the site', async () => {
    net.answers.push('reject');
    await start();
    await inMemory();
    await tap();
    expect(await cancel(idOf())).toBe(true);
    await advance(130_000);
    expect(withdraws()).toBe(1);
    expect(nowCalls).toHaveLength(0);
    expect(states()).toEqual([[A, 'gone']]);
  });

  it('another tab asked while its own send was not yet stored, and was closed: this one takes the send over, says "Sending now", and has no Undo', async () => {
    nowElse = 'hold';
    await start();
    setVisibility('hidden');
    await answer();
    const id = idOf();
    expect(await outboxClaim(id, 'tok-b', Date.now(), () => true)).not.toBeNull();
    setVisibility('visible');
    await advance(0);
    expect(states()).toEqual([[A, 'sending']]);
    expect(await outboxNow(id, true, 'tok-b')).toBe(true);
    const arrive = slowSend();
    await advance(21_000);
    expect(posts('/api/answers')).toBe(1);
    expect(line()).toBe(NOW);
    expect(stripUndo()).toBeUndefined();
    expect(await undo(id)).toBe(false);
    await arrive();
    expect(nowCalls).toHaveLength(1);
    await sending();
  });
});

describe('two windows in sight at once', () => {
  /** A second window of the same phone, with its own memory: it has read the store once, as it opened. */
  let other: typeof import('../public/app/answer.js') | null = null;
  const secondWindow = async () => {
    vi.resetModules();
    const store = await import('../public/app/device-key.js');
    store.useIdbFactory(fake.factory);
    other = await import('../public/app/answer.js');
    other.useHold({ fetcher, visitKey: fakeVisitKey(M), answeringChanged: vi.fn() });
    other.startHold(on() as never);
    await advance(0);
    return other;
  };
  const there = () => other!.lineFor(A)?.line.textContent ?? null;
  beforeEach(() => {
    fake = fakeIdb({ ordered: true });
    useIdbFactory(fake.factory);
  });
  afterEach(() => {
    other?.resetHoldState();
    other?.useHold(null);
    other = null;
  });

  it('this one\'s call is lost, then Undo in the other, its withdraw lost too: no second call, and both say "Undone. Nothing was sent."', async () => {
    nowReplies = ['reject'];
    net.withdraw.push('reject');
    await start();
    await answer();
    const two = await secondWindow();
    await tap();
    expect(nowCalls).toHaveLength(1);
    await advance(700);
    expect(there()).toContain('Undo');
    expect(await two.undo(idOf(), 'line')).toBe(true);
    await advance(130_000);
    expect(nowCalls).toHaveLength(1);
    expect(states()).toEqual([[A, 'undone']]);
    expect(line()).toBe(W13);
    expect(there()).toBe(W13);
    expect(spoken(W14.sent)).toBe(0);
  });

  it('the same with this one opened again before its next call', async () => {
    nowReplies = ['reject'];
    await start();
    await answer();
    await secondWindow();
    await tap();
    nowElse = 'reject';
    await reload();
    expect(nowCalls).toHaveLength(2);
    net.withdraw.push('reject', 'reject', 'reject');
    expect(await other!.undo(idOf(), 'line')).toBe(true);
    nowElse = says('released');
    await advance(130_000);
    expect(nowCalls).toHaveLength(2);
    expect(states()).toEqual([[A, 'undone']]);
    expect(there()).toBe(W13);
  });

  it('the store does not say how it stands, inside the wait: no call, and asked once it does', async () => {
    nowReplies = ['reject'];
    await start();
    await answer();
    await tap();
    const letGo = fake.stallNext();
    await advance(3_000 + WRITE_TIMEOUT_MS);
    expect(nowCalls).toHaveLength(1);
    await sending();
    letGo();
    await advance(10_000);
    expect(nowCalls).toHaveLength(2);
    await isSent();
  });

  it('the same, and it never does: the wait ends it', async () => {
    nowReplies = ['reject'];
    await start();
    await answer();
    await tap();
    for (let i = 0; i < 400; i++) fake.failNext('getAll');
    await advance(59_000);
    expect(nowCalls).toHaveLength(1);
    expect(states()).toEqual([[A, 'atSite']]);
    await advance(20_000);
    expect(nowCalls).toHaveLength(1);
    await isSent();
  });

  it('the same past the wait of one the site may not hold: no call, the site is asked what it holds, and that ends it', async () => {
    nowReplies = [says('not-stored')];
    net.held.push('reject');
    await start();
    await answer();
    net.held.push({ status: 200, body: { held: [idOf()] } });
    await tap();
    for (let i = 0; i < 400; i++) fake.failNext('getAll');
    await advance(59_000);
    expect(nowCalls).toHaveLength(1);
    await advance(70_000);
    expect(nowCalls).toHaveLength(1);
    expect(posts('/api/answers/held')).toBe(2);
    await isSent();
  });

  it('Undo in the other while this one\'s send is out past the wait, the tap remembered: no call after the 201', async () => {
    net.withdraw.push('reject');
    await start();
    let arrive = () => {};
    const slow = (url: string, init?: any) => (url !== '/api/answers' ? fetcher(url, init) : new Promise((resolve) => (arrive = () => resolve(respond({ status: 201, body: { wait: 10 } })))));
    useHold({ fetcher: slow, visitKey: fakeVisitKey(M), answeringChanged: vi.fn(answeringChanged) });
    await answer(A, 10_000);
    await tap();
    const two = await secondWindow();
    await advance(9_000);
    expect(there()).toContain('Undo');
    expect(await two.undo(idOf(), 'line')).toBe(true);
    await advance(1_500);
    expect(nowCalls).toHaveLength(0);
    arrive();
    await advance(130_000);
    expect(nowCalls).toHaveLength(0);
    expect(there()).toBe(W13);
  });
});

describe('an end the store does not take, and a question left open', () => {
  const failsTwice = () => {
    fake.failNext('put');
    fake.failNext('put');
  };

  it('"Not delivered" that cannot be written stays "Not delivered", never "Sent", and is written when the store takes it', async () => {
    nowReplies = [says('not-stored')];
    nowElse = 'reject';
    net.held.push('hold');
    await start();
    await answer();
    await tap();
    failsTwice();
    net.release(net.calls.findIndex((c) => c.url === '/api/answers/held'));
    await advance(0);
    expect(states()).toEqual([[A, 'refused']]);
    const words = line();
    expect(words).toContain(UNSTORED);
    await shownAgain();
    expect(states()).toEqual([[A, 'refused']]);
    await advance(3_000);
    expect(record()).toMatchObject({ state: 'refused', reason: 'unstored, once held' });
    await advance(61_000);
    await shownAgain();
    expect(states()).toEqual([[A, 'refused']]);
    expect(line()).toBe(words);
    expect(spoken(W14.sent)).toBe(0);
    expect(nowCalls).toHaveLength(1);
    expect(await dismiss(idOf())).toBe(true);
  });

  it.each([
    ['a 404', 'holds it: "Sent"', { status: 404 }, true],
    ['a 404', 'does not: "Not delivered"', { status: 404 }, false],
    ['no reply', 'holds it: "Sent"', 'reject', true],
  ] as [string, string, NowEntry, boolean][])('"not-stored", the held question lost, then only %s to each call: the question is asked again, and the site %s', async (_name, _ends, entry, holds) => {
    nowReplies = [says('not-stored')];
    nowElse = entry;
    net.held.push('reject');
    await start();
    await answer();
    if (holds) net.held.push({ status: 200, body: { held: [idOf()] } });
    await tap();
    await advance(180_000);
    expect(posts('/api/answers/held')).toBe(2);
    expect(states()).toEqual([[A, holds ? 'sent' : 'refused']]);
    const calls = nowCalls.length;
    await advance(180_000);
    expect(nowCalls).toHaveLength(calls);
  });

  it('"Sent", and the marker cannot be written: it is written at the next gap that takes it, and a new answer is not busy', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    const id = idOf();
    await tap();
    failsTwice();
    await release(says('released'));
    expect(states()).toEqual([[A, 'sent']]);
    failsTwice();
    await advance(3_000);
    expect(record()).toMatchObject({ state: 'atSite', now: true });
    await advance(10_000);
    expect(records()).toEqual([{ id, state: 'released', at: Date.now() }]);
    expect(spoken(W14.sent)).toBe(1);
    await answer();
  });

  it('the same, and the record goes elsewhere meanwhile: nothing is written over it', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    await tap();
    failsTwice();
    await release(says('released'));
    expect(await outboxAtSiteDone(idOf())).toBe(true);
    await advance(180_000);
    expect(records()).toEqual([]);
    expect(states()).toEqual([[A, 'sent']]);
  });
});

describe('what a second tap and a clear no leave unsaid', () => {
  it('an answer read as taken back elsewhere, then found at the site after all, then the tap: "Sent", never "too late"', async () => {
    net.withdraw.push('hold');
    await start();
    await answer();
    const at = record();
    expect(await outboxCancel(idOf())).toBe('cancelling');
    await shownAgain();
    expect(states()).toEqual([[A, 'cancelling']]);
    // No page of this version puts such a record back: written by hand.
    const put = (store: any) => store.put(at);
    await new Promise<void>((resolve) => {
      const open = fake.factory.open('answering', 1);
      open.addEventListener('success', () => {
        const tx = open.result.transaction(HELD_STORE, 'readwrite');
        tx.addEventListener('complete', () => resolve());
        put(tx.objectStore(HELD_STORE));
      });
    });
    await shownAgain();
    expect(states()).toEqual([[A, 'atSite']]);
    expect(await tap()).toBe(true);
    await isSent();
    expect(said.join()).not.toContain('too late');
    expect(app().textContent).not.toContain('too late');
  });

  it('a 404, and the wait ends while the mark is taken off: "Sending now" until "Sent", and the other answer keeps its offer', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    await advance(40_000);
    await answer(B);
    await advance(10_000);
    await tap();
    await advance(5_000);
    const lines: unknown[] = [];
    useHold({ fetcher, visitKey: fakeVisitKey(M), answeringChanged: () => lines.push([states()[0]![1], line()]) });
    const letGo = fake.stallNext();
    await release({ status: 404 });
    await advance(6_000);
    expect(states()[0]).toEqual([A, 'atSite']);
    letGo();
    await advance(0);
    expect(states()[0]).toEqual([A, 'sent']);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines).not.toContainEqual(['atSite', null]);
    expect(nowPhase(B)).toBe('again');
  });
});

describe('the card is told when an Undo or a Cancel shuts or opens the offer', () => {
  it('an Undo forgets a remembered tap: told at once, while the send is still out', async () => {
    await start();
    const arrive = slowSend();
    await answer();
    await tap();
    const phases = cardTold();
    const done = undo(idOf());
    expect(phases).toEqual([null]);
    await arrive();
    expect(await done).toBe(true);
  });

  it('a Cancel forgets it: told at once', async () => {
    net.answers.push('reject');
    await start();
    await answer();
    await tap();
    const phases = cardTold();
    const done = cancel(idOf());
    expect(phases).toEqual([null]);
    expect(await done).toBe(true);
  });

  it.each([['Undo', undo], ['Cancel', cancel]] as const)('%s did not work: the offer is back, and the card is told', async (_name, act) => {
    net.answers.push('reject');
    await start();
    await answer();
    fake.failNext('put');
    fake.failNext('put');
    fake.failNext('delete');
    fake.failNext('delete');
    const phases = cardTold();
    expect(await act(idOf())).toBe(false);
    expect(nowPhase(A)).toBe('again');
    expect(phases[0]).toBeNull();
    expect(phases.at(-1)).toBe('again');
  });

  it('with sendNow missing it is told as often as before: once for an Undo that did not work, and as today for one that did', async () => {
    stateNow = on({ sendNow: undefined });
    await start();
    await answer();
    const phases = cardTold();
    fake.failNext('put');
    fake.failNext('put');
    expect(await undo(idOf())).toBe(false);
    await advance(0);
    expect(phases).toEqual([null]);
    phases.length = 0;
    expect(await undo(idOf())).toBe(true);
    await advance(0);
    expect(states()).toEqual([[A, 'undone']]);
    expect(phases).toEqual([null, null, null]);
  });
});

describe('said aloud once', () => {
  it('"Sending now" once and "Sent" once, over a tap before the 201, two retries and five draws', async () => {
    nowReplies = ['reject', 'reject'];
    await start();
    const arrive = slowSend();
    await answer();
    await tap();
    await arrive();
    await advance(3_000);
    for (let i = 0; i < 5; i++) await becomes(on({ receivedAt: `2026-12-02T11:4${i}:00Z` }));
    await advance(10_000);
    expect(nowCalls).toHaveLength(3);
    for (let i = 0; i < 5; i++) await becomes(on({ receivedAt: `2026-12-02T11:5${i}:00Z` }));
    expect(spoken(NOW)).toBe(1);
    expect(spoken(W14.sent)).toBe(1);
  });
});

describe('a reload, and a second tab', () => {
  it('the record marked: no Undo, one call, "Sent"', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    await tap();
    nowElse = says('released');
    nowCalls = [];
    said.length = 0;
    await reload();
    expect(nowCalls).toHaveLength(1);
    expect(lineUndo()).toBeUndefined();
    expect(spoken(NOW)).toBe(0);
    await isSent();
  });

  it('nothing is asked behind the lock, and it is asked when the page opens', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    await tap();
    nowCalls = [];
    await reload(on(), false);
    expect(nowCalls).toHaveLength(0);
    expect(nowPhase(A)).toBeNull();
    expect(sendNow(A)).toBe(false);
    await start();
    expect(nowCalls).toHaveLength(1);
    await sending();
  });

  it('the pocket right after the tap, and opened again inside the wait: no Undo, "Sent" follows', async () => {
    await start();
    await answer();
    sendNow(A);
    setVisibility('hidden');
    await advance(0);
    expect(nowCalls).toHaveLength(0);
    expect(record()).toMatchObject({ now: true });
    resetHoldState();
    setVisibility('visible');
    await reload();
    expect(nowCalls).toHaveLength(1);
    await isSent();
  });

  it('the other tab let it go: "Sent" when shown again, never the answers', async () => {
    await start();
    await answer();
    const id = idOf();
    await outboxNow(id, true);
    await outboxReleased(id, Date.now());
    await shownAgain();
    expect(answerPhase(A)).toBe('answered');
    expect(lineFor(A)?.confirm ?? false).toBe(false);
    expect(nowCalls).toHaveLength(0);
    await isSent();
  });

  it.each([['shown again inside the wait', 0], ['at the end of the wait', 61_000]])('its marker dismissed there, %s: it goes quietly, never "Sent"', async (_name, ms) => {
    await start();
    await answer();
    await outboxReleased(idOf(), Date.now());
    expect(await outboxDismiss(idOf(), Date.now())).toBe(true);
    if (ms === 0) await shownAgain();
    else await advance(ms);
    expect(states()).toEqual([[A, 'gone']]);
    expect(line()).toBeNull();
    expect(strips()).toEqual([]);
    expect(spoken(W14.sent)).toBe(0);
  });

  it.each([['shown again inside the wait', 0], ['at the end of the wait', 61_000]])('not stored after all there, and dismissed, %s: it goes quietly, never "Sent"', async (_name, ms) => {
    await start();
    await answer();
    await outboxNow(idOf(), true);
    expect(await outboxUnstored(idOf())).toBe(true);
    expect(await outboxDismiss(idOf(), Date.now())).toBe(true);
    if (ms === 0) await shownAgain();
    else await advance(ms);
    expect(states()).toEqual([[A, 'gone']]);
    expect(line()).toBeNull();
    expect(strips()).toEqual([]);
    expect(spoken(W14.sent)).toBe(0);
  });

  it.each([['shown again inside the wait', 0, 'gone'], ['at the end of the wait', 61_000, 'sent']])('with sendNow missing a dismissed marker is read as before, %s', async (_name, ms, state) => {
    stateNow = on({ sendNow: undefined });
    await start();
    await answer();
    await outboxReleased(idOf(), Date.now());
    await outboxDismiss(idOf(), Date.now());
    if (ms === 0) await shownAgain();
    else await advance(ms);
    expect(states()).toEqual([[A, state]]);
  });

  it('the other tab sent it and let it go while this one had it waiting: "Sent"', async () => {
    net.answers.push('reject');
    await start();
    await answer();
    expect(states()).toEqual([[A, 'waiting']]);
    await sentElsewhere(idOf());
    await outboxReleased(idOf(), Date.now());
    await shownAgain();
    await isSent();
  });

  it('the same while this one held it, hidden', async () => {
    await start();
    setVisibility('hidden');
    await answer();
    expect(states()).toEqual([[A, 'held']]);
    await sentElsewhere(idOf());
    await outboxReleased(idOf(), Date.now());
    setVisibility('visible');
    await advance(0);
    await isSent();
  });

  it('the same while this one read it as being sent there', async () => {
    await start();
    setVisibility('hidden');
    await answer();
    const id = idOf();
    await outboxClaim(id, 'tok-b', Date.now(), () => true);
    setVisibility('visible');
    await advance(0);
    expect(states()).toEqual([[A, 'sending']]);
    await outboxAtSite(id, 'tok-b');
    await outboxReleased(id, Date.now());
    await shownAgain();
    await isSent();
  });

  it('the end of the wait finds the marker: "Sent"', async () => {
    await start();
    await answer();
    await outboxReleased(idOf(), Date.now());
    await advance(61_000);
    expect(states()).toEqual([[A, 'sent']]);
  });

  it('the other tab asked: this one says "Sending now", takes Undo away and asks too', async () => {
    nowElse = { status: 404 };
    await start();
    await answer();
    await outboxNow(idOf(), true);
    await shownAgain();
    expect(nowCalls).toHaveLength(1);
    await sending();
  });

  it('a tab that marked and never asked takes it back when the other removed the mark', async () => {
    await start();
    await answer();
    sendNow(A);
    setVisibility('hidden');
    await advance(0);
    await outboxNow(idOf(), false);
    await advance(600);
    setVisibility('visible');
    await advance(0);
    expect(nowCalls).toHaveLength(0);
    expect(line()).toContain('Sending in ');
    expect(lineUndo()).toBeDefined();
    expect(nowPhase(A)).toBe('again');
  });

  it('the other tab had marked it: a clear no here leaves that mark, and gives no Undo back', async () => {
    nowElse = { status: 401 };
    await start();
    await answer();
    expect(await outboxNow(idOf(), true)).toBe(true);
    await tap();
    expect(nowCalls).toHaveLength(1);
    expect(record()).toMatchObject({ state: 'atSite', now: true });
    await sending();
  });

  it.each([['out', 'hold'], ['lost', 'reject']] as const)('the mark goes elsewhere while this page\'s call is %s: no Undo', async (_name, entry) => {
    nowElse = entry;
    await start();
    await answer();
    await tap();
    await outboxNow(idOf(), false);
    await shownAgain();
    expect(record()).not.toHaveProperty('now');
    await sending();
  });

  it('read as still being sent, marked, with no network: "Sending now" only for its wait, no Cancel, and it ends', async () => {
    nowElse = 'reject';
    await start();
    await answerUnwritten();
    await tap();
    expect(record()).toMatchObject({ state: 'sending', now: true });
    for (let i = 0; i < 20; i++) net.answers.push('reject');
    await reload();
    expect(states()).toEqual([[A, 'sending']]);
    expect(line()).toBe(NOW);
    expect(await cancel(idOf())).toBe(false);
    await advance(61_000);
    expect(line()).toBe(W37);
    expect(await cancel(idOf())).toBe(false);
    expect((lineFor(A)!.line as Element).querySelectorAll('button')).toHaveLength(0);
    await go('#/answers');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.textContent).toContain(W37);
    expect(rows()[0]!.querySelectorAll('button')).toHaveLength(0);
    await go('#/');
    expect(spoken(W14.sent)).toBe(0);
    net.answers.length = 0;
    await advance(60_000);
    await isSent();
  });

  /** Marked, its record still `sending`, and the page opened again: the send is taken over once its claim is stale. */
  const reloadedSending = async () => {
    nowElse = 'reject';
    await start();
    await answerUnwritten();
    await tap();
    await reload();
    expect(states()).toEqual([[A, 'sending']]);
    expect(record()).toMatchObject({ state: 'sending', now: true });
    nowCalls = [];
  };

  it('read as still being sent, marked: asked at once when the site has it', async () => {
    await reloadedSending();
    nowElse = 'hold';
    await advance(30_000);
    expect(states()).toEqual([[A, 'atSite']]);
    expect(nowCalls).toHaveLength(1);
    expect(nowCalls[0]!.records[0]).toMatchObject({ state: 'atSite', now: true });
    await sending();
    await release(says('released'));
    await isSent();
  });

  it('the same with a send that failed in between: the mark is in the record again before the call', async () => {
    await reloadedSending();
    nowElse = 'hold';
    net.answers.push('reject');
    await advance(30_000);
    expect(states()).toEqual([[A, 'atSite']]);
    expect(nowCalls).toHaveLength(1);
    expect(nowCalls[0]!.records[0]).toMatchObject({ state: 'atSite', now: true });
  });

  /** The send that was taken over fails once: the answer waits, and the call before the reload may have been heard. */
  const reloadedWaiting = async () => {
    await reloadedSending();
    net.answers.push('reject');
    await advance(21_000);
    expect(states()).toEqual([[A, 'waiting']]);
  };

  it('that send failed, and a second reload: still "Sending now", no Undo, no Cancel, no second tap, and it ends', async () => {
    await reloadedWaiting();
    for (let i = 0; i < 20; i++) net.answers.push('reject');
    await reload();
    expect(states()).toEqual([[A, 'waiting']]);
    expect(record()).toMatchObject({ state: 'waiting', now: true });
    const nothingOffered = async (words: string) => {
      expect(line()).toBe(words);
      expect((lineFor(A)!.line as Element).querySelectorAll('button')).toHaveLength(0);
      expect(strips()).toEqual([]);
      expect(nowPhase(A)).toBeNull();
      expect(sendNow(A)).toBe(false);
      expect(await undo(idOf())).toBe(false);
      expect(await cancel(idOf())).toBe(false);
      await go('#/answers');
      expect(rows()).toHaveLength(1);
      expect(rows()[0]!.textContent).toContain(words);
      expect(rows()[0]!.querySelectorAll('button')).toHaveLength(0);
      await go('#/');
    };
    await nothingOffered(NOW);
    await advance(61_000);
    await nothingOffered(W37);
    expect(posts('/api/answers/withdraw')).toBe(0);
    expect(spoken(W14.sent)).toBe(0);
    net.answers.length = 0;
    await advance(60_000);
    await isSent();
  });

  it('that send failed, the next reaches the site while the store takes nothing: asked, and no Undo comes back', async () => {
    await reloadedWaiting();
    const arrive = slowSend();
    await advance(3_000);
    for (let i = 0; i < 3; i++) fake.failNext('put');
    await arrive();
    expect(states()).toEqual([[A, 'atSite']]);
    expect(nowCalls).toHaveLength(1);
    expect(nowCalls[0]!.records[0]).toMatchObject({ now: true });
    expect(line()).not.toContain(NOT_SOONER);
    await sending();
  });

  /** Taken over by a tab of an older page, which gave it back with no try counted; this page is hidden and has read it. */
  const reloadedUntried = async () => {
    await reloadedSending();
    setVisibility('hidden');
    await advance(21_000);
    expect(await outboxClaim(idOf(), 'tok-b', Date.now(), () => false)).not.toBeNull();
    expect(await outboxSettle(idOf(), 'tok-b', 'waiting', undefined, true)).toBe(true);
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(states()).toEqual([[A, 'waiting']]);
    expect(record()).toMatchObject({ state: 'waiting', tries: 0 });
  };
  const again = () => holdAnswer(signedFor(itemById(A), 'proposed', M, ++asked));

  it('waiting with no try counted, a new answer to the item is busy: the older one stays', async () => {
    await reloadedUntried();
    const id = idOf();
    expect(await again()).toEqual({ busy: true });
    expect(states()).toEqual([[A, 'waiting']]);
    expect(records().map((r) => [r.id, r.now])).toEqual([[id, true]]);
  });

  it('the same with a new answer the store does not take: the older one is not dropped', async () => {
    await reloadedUntried();
    const id = idOf();
    fake.failNext('commit');
    fake.failNext('commit');
    expect(await again()).toEqual({ ok: true });
    await advance(0);
    expect(states()[0]).toEqual([A, 'waiting']);
    expect(records().map((r) => [r.id, r.now])).toEqual([[id, true]]);
  });

  it('its own line stands over the site\'s: the site may hold it', async () => {
    await reloadedUntried();
    expect(line()).toBe(NOW);
    expect(lineFor(A)!.own).toBe(true);
  });

  it('cancelled in another tab: the site is asked, and it is undone', async () => {
    await reloadedUntried();
    expect(await outboxCancel(idOf())).toBe('cancelling');
    setVisibility('visible');
    await advance(0);
    expect(posts('/api/answers/withdraw')).toBe(1);
    expect(states()).toEqual([[A, 'undone']]);
  });

  it('the same with the page hidden when the site has it: asked when shown, once', async () => {
    await reloadedSending();
    nowElse = 'hold';
    const arrive = slowSend();
    await advance(30_000);
    setVisibility('hidden');
    await arrive();
    expect(states()).toEqual([[A, 'atSite']]);
    expect(nowCalls).toHaveLength(0);
    setVisibility('visible');
    await advance(0);
    expect(nowCalls).toHaveLength(1);
  });

  it.each(['hold', 'reject'] as const)('the show that finds it at the site makes one call, not two (%s)', async (entry) => {
    await reloadedSending();
    nowElse = entry;
    setVisibility('hidden');
    await advance(30_000);
    await sentElsewhere(idOf());
    expect(states()).toEqual([[A, 'sending']]);
    setVisibility('visible');
    await advance(0);
    expect(states()).toEqual([[A, 'atSite']]);
    expect(nowCalls).toHaveLength(1);
  });
});

describe('nothing is asked by a page that may not', () => {
  it('a hidden page asks when shown, if the wait still runs', async () => {
    await start();
    const arrive = slowSend();
    await answer();
    await tap();
    setVisibility('hidden');
    await arrive();
    expect(nowCalls).toHaveLength(0);
    await advance(5_000);
    setVisibility('visible');
    await advance(0);
    expect(nowCalls).toHaveLength(1);
    await isSent();
  });

  it('a hidden page asks nothing at a retry, and nothing once the wait is over', async () => {
    nowElse = 'reject';
    await start();
    await answer();
    await tap();
    setVisibility('hidden');
    await advance(61_000);
    setVisibility('visible');
    await advance(0);
    expect(nowCalls).toHaveLength(1);
    expect(states()).toEqual([[A, 'sent']]);
  });

  it('the 201 comes after the wait to a hidden page: "Sent", and nothing is asked', async () => {
    net.answers.push('reject', 'reject', 'reject', 'reject', 'hold');
    await start();
    await answer();
    await tap();
    await advance(103_000);
    expect(states()).toEqual([[A, 'sending']]);
    setVisibility('hidden');
    net.release(net.calls.length - 1);
    await advance(0);
    expect(states()).toEqual([[A, 'sent']]);
    setVisibility('visible');
    await advance(0);
    expect(nowCalls).toHaveLength(0);
  });

  it.each([['a retry', 'reject'], ['a call', 'hold']] as const)('a reset leaves no timer of %s behind', async (_name, entry) => {
    nowElse = entry;
    // Without the page's loader, whose own timer would stay.
    plug();
    startHold(on());
    await advance(0);
    await answer();
    await tap();
    expect(nowCalls).toHaveLength(1);
    resetHoldState();
    resetAnnouncerForTests();
    await flush();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('on another person\'s page nothing is asked, shown or spoken', async () => {
    nowElse = 'reject';
    await start();
    await answer(A);
    await answer(B);
    await tap(A);
    await becomes(otherPerson());
    said.length = 0;
    expect(nowPhase(A)).toBeNull();
    expect(nowPhase(B)).toBeNull();
    expect(sendNow(B)).toBe(false);
    await advance(3_000);
    await shownAgain();
    expect(nowCalls).toHaveLength(1);
    expect(app().textContent).not.toContain(NOW);
    await go('#/answers');
    expect(app().textContent).not.toContain(NOW);
    await advance(61_000);
    expect(said).toEqual([]);
  });
});

describe('answering goes off while an answer is asked', () => {
  it('the row stays with no button, the strip says nothing until the end, and never "too late"', async () => {
    nowElse = 'reject';
    await start();
    await answer();
    await tap();
    await becomes(off());
    expect(strips()).toEqual([]);
    await go('#/answers');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.textContent).toContain(NOW);
    expect(rows()[0]!.querySelectorAll('button')).toHaveLength(0);
    await go('#/');
    await advance(60_000);
    expect(states()).toEqual([[A, 'sent']]);
    expect(word()).toBe(W14.sent);
    expect(said.join()).not.toContain('too late');
    expect(app().textContent).not.toContain('too late');
    expect(outboxRowsOfLoad()[0]!.words).toBeNull();
  });

  it('answering comes back: it is asked at once, not at the next gap', async () => {
    nowElse = 'reject';
    await start();
    await answer();
    await tap();
    await becomes(off());
    expect(nowCalls).toHaveLength(1);
    await becomes(on({ receivedAt: '2026-12-02T11:33:00Z' }));
    expect(nowCalls).toHaveLength(2);
  });

  it('the site does not hold it: the strip says so', async () => {
    nowElse = 'hold';
    await start();
    await answer();
    await tap();
    await becomes(off());
    await release(says('not-stored'));
    expect(states()).toEqual([[A, 'refused']]);
    expect(word()).toContain(UNSTORED);
  });
});
