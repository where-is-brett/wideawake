// @vitest-environment happy-dom
// The answer outbox, as he sees it and as the Worker records it (red tests, written before the code).
// These pin what is drawn and what is sent, never how: no store state names, no route shapes, no internal calls.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { heldList, heldPut, outboxAll, useIdbFactory } from '../public/app/device-key.js';
import {
  holdAnswer, keepState, lineFor, needsYou, receiptLineFor, refusedOfLoad, resetCardLines, resetHoldState, sendHeld, setCoordinatorForTests, startHold, undo, useHold,
} from '../public/app/answer.js';
import { runOrder, offers } from '../public/app/model.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { beginDraw, confirmFace, confirmTap, openView, resetCardState, showFace, useAnswering, useCountRefresh } from '../public/app/view-confirm.js';
import { deps as answersDeps, openYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { waitingOf } from '../public/app/view-run.js';
import '../public/app/slots/hold.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';
import { h } from '../public/app/h.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const ASKED = '/api/answers/held';
const COORD = exampleDisplayV2.vocab.coordinator;
const ON = MODES[0]!;

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let vk: ReturnType<typeof fakeVisitKey>;
let reach: { up: boolean };
let mode: Mode;
let others: { stop: () => void }[];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** Waits on a condition in at most 50 rounds of `step` ms, and ends in a labelled expect. */
const waitFor = async (label: string, cond: () => boolean, step = 1000) => {
  for (let rounds = 0; rounds < 50 && !cond(); rounds++) await advance(step);
  expect(cond(), label).toBe(true);
};
const sends = () => net.calls.filter((c) => c.url === '/api/answers');
const withdrawsAsked = () => net.calls.filter((c) => c.url === '/api/answers/withdraw');
const lineText = (l: { line: Node } | null | undefined) => l?.line.textContent ?? '';
const pageEvent = (type: string, persisted: boolean) => {
  const ev = new Event(type);
  Object.defineProperty(ev, 'persisted', { value: persisted });
  return ev;
};
const KEY = (offers(itemById(ITEM) as any) as any[])[0].key as string;
const CHOICE = (fullPreparedFor(itemById(ITEM), ON, 1) as any).offers[KEY].text as string;

/** The one fetch every tab shares: while the Worker is unreachable nothing reaches it, and nothing is logged. */
const fetcher = (url: string, init?: any): Promise<any> => (reach.up ? net.fetcher(url, init) : Promise.reject(new Error('down')));
const deps = () => ({ fetcher, visitKey: vk, answeringChanged: vi.fn() });
const hold = (n = 1, item = ITEM) => {
  const it = itemById(item);
  const key = (offers(it as any) as any[])[0].key as string;
  return holdAnswer(signedFor(it, key, mode, n));
};
const display = () => ({ ...exampleDisplayV2, items: exampleDisplayV2.items.map((i) => ({ ...i, answerAt: `${i.id} desk` })) });
const stateOf = (over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode: mode.mode }, display: display(), ...over });
const without = (item: string) => {
  const d = display();
  return stateOf({ display: { ...d, items: d.items.filter((i) => i.id !== item) } });
};
/** A state drawn: the hold slot's beforeDraw, then the answers slot's. */
const draw = async (state: unknown = stateOf()) => {
  startHold(state as never);
  keepState(state as never);
  await advance(0);
};
/** The old page is gone and a new one opens over the same stored records. */
const freshLoad = async (state: unknown = stateOf()) => {
  resetHoldState();
  resetYourAnswers();
  useHold(deps());
  setCoordinatorForTests(COORD);
  await draw(state);
};
/** Every line the card shows for the item: the hold's own and the receipt's. */
const cardWords = (item = ITEM) => [lineFor(item), receiptLineFor(item)].map((x) => (x === null ? '' : (x.line.textContent ?? ''))).join(' | ');
const cardLine = (item = ITEM) => (lineFor(item)?.line ?? null) as HTMLElement | null;
const buttonIn = (root: Element | null, label: string) => (root === null ? undefined : [...root.querySelectorAll('button')].find((b) => b.textContent === label));
const yourAnswers = async (state: unknown = stateOf()) => {
  answersDeps.post = async () => ({ status: 200, body: { held: [] } }) as never;
  openYourAnswers();
  const node = renderYourAnswers(state as never) as Element;
  app().replaceChildren(node);
  await advance(0);
  return node;
};
const allWords = async (state: unknown = stateOf()) => cardWords() + ' || ' + ((await yourAnswers(state)).textContent ?? '');

/** Another tab of the same phone: its own copy of the page's code, over the same stored records and the same Worker. */
async function otherTab() {
  vi.resetModules();
  const dk = await import('../public/app/device-key.js');
  const ans = await import('../public/app/answer.js');
  dk.useIdbFactory(idb.factory);
  ans.useHold(deps());
  ans.setCoordinatorForTests(COORD);
  others.push({
    stop: () => {
      ans.resetHoldState();
      ans.useHold(null);
      dk.useIdbFactory(null);
    },
  });
  ans.startHold(stateOf() as never);
  await advance(0);
  return ans;
}

/**
 * A write the store never answers and never applies: the next readwrite transaction is dropped, with no event and no
 * change to the stored records (the fake's own stall shows the write before it commits). Reads go through as ever.
 */
function hangNextWrite() {
  let armed = true;
  const never = () => ({ addEventListener() {}, removeEventListener() {} });
  const dropped = () => ({
    addEventListener() {},
    abort() {},
    objectStore: () => ({ get: never, getAll: never, put: never, delete: never }),
  });
  const dbs = new WeakMap<object, unknown>();
  const wrapDb = (db: any) => {
    const known = dbs.get(db);
    if (known) return known;
    const wrapped = new Proxy(db, {
      get(t, p) {
        if (p === 'transaction') {
          return (names: unknown, mode: string, options?: unknown) => {
            if (armed && mode === 'readwrite') {
              armed = false;
              return dropped();
            }
            return t.transaction(names, mode, options);
          };
        }
        const v = t[p];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    dbs.set(db, wrapped);
    return wrapped;
  };
  const factory = {
    open(name: string, version?: number) {
      const real: any = (idb.factory as any).open(name, version);
      return new Proxy(real, {
        get(t, p) {
          if (p === 'result') return t.result ? wrapDb(t.result) : t.result;
          const v = t[p];
          return typeof v === 'function' ? v.bind(t) : v;
        },
      });
    },
  };
  useIdbFactory(factory as never);
  return { restore: () => useIdbFactory(idb.factory) };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
  others = [];
  reach = { up: true };
  mode = ON;
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  for (const o of others.splice(0)) o.stop();
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const setup = (m: Mode) => {
  mode = m;
  vk = fakeVisitKey(m);
  useHold(deps());
  setCoordinatorForTests(COORD);
};

describe.each(MODES)('the outbox, $mode', (m: Mode) => {
  beforeEach(() => setup(m));

  it('O1: locking and coming back sends nothing more: Confirm sent it once, at once; Undo works at +59 s, asks the site to withdraw it, and then nothing is ever sent again', async () => {
    await hold();
    await advance(0);
    expect(sends(), 'Confirm sent it at once').toHaveLength(1);
    await advance(5_000);
    setVisibility('hidden');
    await advance(0);
    expect(sends(), 'nothing more sent on lock').toHaveLength(1);
    await advance(15_000);
    setVisibility('visible');
    await advance(0);
    expect(sends(), 'nothing more sent on return at +20 s').toHaveLength(1);
    expect(cardLine()?.textContent ?? '', 'the held line shows the time left').toContain('Sending in 40 s');
    await advance(39_000);
    expect(sends(), 'nothing more sent at +59 s').toHaveLength(1);
    expect(buttonIn(cardLine(), 'Undo'), 'Undo is still there at +59 s').toBeTruthy();
    expect(await undo(ID(1))).toBe(true);
    await advance(10 * 60_000);
    expect(sends(), 'nothing is ever sent after Undo').toHaveLength(1);
    expect(withdrawsAsked(), 'the site was asked to withdraw it once').toHaveLength(1);
  });

  it('O1: pagehide and a fresh load at +20 s: nothing more sent, the held line shows the time left from Confirm, and Undo works', async () => {
    await hold();
    await advance(0);
    expect(sends(), 'Confirm sent it at once').toHaveLength(1);
    await advance(5_000);
    window.dispatchEvent(pageEvent('pagehide', false));
    await advance(0);
    expect(sends(), 'nothing more sent on pagehide').toHaveLength(1);
    await advance(15_000);
    await freshLoad();
    expect(sends(), 'nothing more sent on opening at +20 s').toHaveLength(1);
    expect(cardLine()?.textContent ?? '', 'the held line after the reload').toContain('Sending in 40 s');
    await advance(39_000);
    const undoButton = buttonIn(cardLine(), 'Undo');
    expect(undoButton, 'Undo on the reloaded line').toBeTruthy();
    undoButton!.click();
    await advance(10 * 60_000);
    expect(sends(), 'nothing is ever sent after Undo').toHaveLength(1);
    expect(withdrawsAsked(), 'the site was asked to withdraw it once').toHaveLength(1);
  });

  it('O2: locked through the due time with every timer frozen: sent once at the show, never twice', async () => {
    // Confirm on a hidden page claims nothing (a shown page sends at once): the answer waits, with no try.
    setVisibility('hidden');
    await hold();
    await advance(5_000);
    await advance(0);
    expect(sends(), 'nothing sent while locked').toHaveLength(0);
    vi.setSystemTime(T0.getTime() + 300_000);
    await advance(0);
    expect(sends(), 'nothing sent while still locked').toHaveLength(0);
    setVisibility('visible');
    await waitFor('sent at the show', () => sends().length === 1);
    await advance(10 * 60_000);
    expect(sends(), 'sent once only').toHaveLength(1);
    expect(sends()[0]!.body.answer.id).toBe(ID(1));
  });

  it('O4: a held answer past due, never sent, then a fresh load with the Worker unreachable: Waiting to send with Cancel; it is sent once when the Worker answers, and reads Sent', async () => {
    // Confirm on a hidden page claims nothing (a shown page sends at once): the answer is held, never sent.
    setVisibility('hidden');
    await hold();
    await advance(5_000);
    resetHoldState();
    setVisibility('visible');
    vi.setSystemTime(T0.getTime() + 120_000);
    reach.up = false;
    await freshLoad();
    await advance(5_000);
    const card = cardLine();
    expect(card?.textContent ?? '', 'the card says it waits').toContain('Waiting to send');
    expect(card?.textContent ?? '', 'the card shows his choice').toContain(CHOICE);
    expect(buttonIn(card, 'Cancel'), 'the card offers Cancel').toBeTruthy();
    const list = await yourAnswers();
    expect(list.textContent, 'Your answers says it waits').toContain('Waiting to send');
    expect(list.textContent, 'Your answers shows his choice').toContain(CHOICE);
    expect(buttonIn(list, 'Cancel'), 'Your answers offers Cancel').toBeTruthy();
    expect(sends(), 'nothing has reached the Worker').toHaveLength(0);
    reach.up = true;
    window.dispatchEvent(new Event('online'));
    await waitFor('sent when the Worker answers', () => sends().length === 1);
    await advance(10 * 60_000);
    expect(sends(), 'sent once only').toHaveLength(1);
    expect(sends()[0]!.body.answer.id).toBe(ID(1));
    expect(cardWords(), 'the card reads Sent').toContain('Sent');
    expect(cardWords()).not.toContain('Waiting to send');
    expect(net.calls.every((c) => c.url === '/api/answers' || c.url === ASKED), 'no Face ID, no new ids asked').toBe(true);
  });

  it('O5: Cancel on Waiting to send: nothing is ever sent, and the card offers Confirm again', async () => {
    // Confirm on a hidden page claims nothing (a shown page sends at once): the answer is held, never sent.
    setVisibility('hidden');
    await hold();
    await advance(5_000);
    resetHoldState();
    setVisibility('visible');
    vi.setSystemTime(T0.getTime() + 120_000);
    reach.up = false;
    await freshLoad();
    await advance(5_000);
    const cancel = buttonIn(cardLine(), 'Cancel');
    expect(cancel, 'the card offers Cancel').toBeTruthy();
    cancel!.click();
    await advance(1_000);
    reach.up = true;
    window.dispatchEvent(new Event('online'));
    setVisibility('hidden');
    setVisibility('visible');
    await advance(10 * 60_000);
    expect(sends(), 'nothing is ever sent').toHaveLength(0);
    expect(cardWords()).not.toContain('Waiting to send');
    const line = lineFor(ITEM);
    expect(line === null || line.confirm, 'the card offers Confirm again').toBe(true);
    await freshLoad();
    await advance(10 * 60_000);
    expect(sends(), 'nothing is sent after a reload either').toHaveLength(0);
  });

  it('O6: a real refusal stays as Not delivered with its reason on the card and in Your answers, across a reload, until he dismisses it', async () => {
    net.answers[0] = { status: 422, body: { error: 'barred' } };
    await hold();
    await draw();
    await advance(60_000);
    await waitFor('the refusal is drawn', () => cardWords().includes('Not delivered'));
    expect(cardWords()).toMatch(/Not delivered: \S/);
    expect(((await yourAnswers()).textContent ?? '')).toMatch(/Not delivered: \S/);
    await freshLoad();
    expect(cardWords(), 'still there after a reload').toMatch(/Not delivered: \S/);
    expect(((await yourAnswers()).textContent ?? '')).toMatch(/Not delivered: \S/);
    await advance(10 * 60_000);
    expect(cardWords(), 'it stays until dismissed').toContain('Not delivered');
    const dismiss = buttonIn(cardLine(), 'Dismiss');
    expect(dismiss, 'the card offers Dismiss').toBeTruthy();
    dismiss!.click();
    await advance(1_000);
    expect(cardWords(), 'gone once dismissed').not.toContain('Not delivered');
    await freshLoad();
    expect(cardWords(), 'stays gone after a reload').not.toContain('Not delivered');
    expect(((await yourAnswers()).textContent ?? '')).not.toContain('Not delivered');
    expect(sends(), 'sent once').toHaveLength(1);
  });

  it('O7: answered elsewhere (422 rev, the next state no longer lists the item): no Not delivered anywhere, not in the not-recorded list, nothing after a reload', async () => {
    net.answers[0] = { status: 422, body: { error: 'rev' } };
    await hold();
    await draw();
    await advance(60_000);
    await waitFor('the send was made', () => sends().length === 1);
    await draw(without(ITEM));
    await advance(1_000);
    const gone = async (label: string, state: unknown) => {
      const words = await allWords(state);
      expect(words, label).not.toContain('Not delivered');
      expect(words, label).not.toContain('Not recorded');
      expect(needsYou().map((x) => x.item), label + ': not in the not-recorded list').not.toContain(ITEM);
      expect(refusedOfLoad().map((x) => x.item), label + ': not refused').not.toContain(ITEM);
    };
    await gone('after the next state', without(ITEM));
    await freshLoad(without(ITEM));
    await gone('after a reload', without(ITEM));
  });

  it('O8: a second answer (409 live) reads as already answered on another device, not the bare word, and stays until dismissed', async () => {
    net.answers[0] = { status: 409, body: { error: 'live' } };
    await hold();
    await draw();
    await advance(60_000);
    await waitFor('the refusal is drawn', () => cardWords().includes('Not delivered'));
    const said = (s: string) => s.toLowerCase().includes('already answered on another device');
    expect(said(cardWords()), 'the card says why').toBe(true);
    expect(said((await yourAnswers()).textContent ?? ''), 'Your answers says why').toBe(true);
    await freshLoad();
    await advance(10 * 60_000);
    expect(said(cardWords()), 'still said after a reload').toBe(true);
    const dismiss = buttonIn(cardLine(), 'Dismiss');
    expect(dismiss, 'the card offers Dismiss').toBeTruthy();
    dismiss!.click();
    await advance(1_000);
    expect(cardWords()).not.toContain('Not delivered');
  });

  it.each([
    ['422 barred', { status: 422, body: { error: 'barred' } }],
    ['422 text', { status: 422, body: { error: 'text' } }],
    ['409 live', { status: 409, body: { error: 'live' } }],
    ['409 ended', { status: 409, body: { error: 'ended' } }],
  ])('O12: %s shows Not delivered and never Not recorded, on the card and in Your answers', async (_name, reply) => {
    net.answers[0] = reply;
    await hold();
    await draw();
    await advance(60_000);
    await waitFor('the refusal is drawn', () => cardWords().includes('Not delivered'));
    const words = await allWords();
    expect(words).toContain('Not delivered');
    expect(words).not.toContain('Not recorded');
  });

  it('O12: 401 sign-in keeps waiting, on the card and in Your answers, never Not delivered; a resend after sign-in reads Sent', async () => {
    // Confirm sends at once, and so do the retries at +3, +13 and +43 s: each is a 401, so the minute ends with four
    // tries made and the answer still waiting.
    for (let i = 0; i < 4; i++) net.answers[i] = { status: 401, body: {} };
    await hold();
    await draw();
    await advance(60_000);
    await waitFor('the four sends were made', () => sends().length === 4);
    await waitFor('the card waits', () => cardWords().includes('Waiting to send'));
    const words = await allWords();
    expect(words).toContain('Waiting to send');
    expect(words).not.toContain('Not delivered');
    expect(words).not.toContain('Not recorded');
    window.dispatchEvent(new Event('online'));
    await waitFor('resent after sign-in', () => sends().length === 5);
    await advance(0);
    expect(sends()[4]!.body.answer.id, 'the same id').toBe(sends()[0]!.body.answer.id);
    expect(cardWords(), 'it reads Sent').toContain('Sent');
    expect(cardWords()).not.toContain('Waiting to send');
  });

  it('O9: a page killed mid-send and a fresh load: the resend uses the same id, 409 used reads as Sent, and no Not delivered shows', async () => {
    net.answers[0] = HOLD;
    net.answers[1] = { status: 409, body: { error: 'used' } };
    // The first send arrived: the site holds the answer.
    net.held[0] = { status: 200, body: { held: [ID(1)] } };
    net.held[1] = { status: 200, body: { held: [ID(1)] } };
    net.held[2] = { status: 200, body: { held: [ID(1)] } };
    await hold();
    await waitFor('the first copy is on its way', () => sends().length === 1);
    // The page is killed with the send unanswered; the minute passes before a fresh load finds its claim stale.
    resetHoldState();
    await advance(60_000);
    await freshLoad();
    await waitFor('the same answer is sent again', () => sends().length === 2, 1_000);
    expect(sends()[1]!.body.answer.id).toBe(sends()[0]!.body.answer.id);
    await advance(WRITE_TIMEOUT_MS);
    const words = await allWords();
    expect(words, 'no Not delivered').not.toContain('Not delivered');
    expect(words, 'no Not recorded').not.toContain('Not recorded');
    expect(cardWords(), 'it reads Sent').toContain('Sent');
    expect(sends(), 'sent twice at most, once more only').toHaveLength(2);
  });

  it('O13: a held answer counts in Home\'s sending while held and while waiting; the count drops the moment the 201 arrives, with no new state drawn', async () => {
    const order = runOrder(exampleDisplayV2, null);
    const state = stateOf();
    const counted = () => waitingOf(state as never, order).sending;
    // Confirm on a hidden page claims nothing (a shown page sends at once): the answer is held, never sent.
    setVisibility('hidden');
    await hold();
    await draw(state);
    expect(counted(), 'counted while held').toBe(1);
    await advance(30_000);
    expect(counted(), 'counted at +30 s').toBe(1);
    resetHoldState();
    setVisibility('visible');
    vi.setSystemTime(T0.getTime() + 120_000);
    reach.up = false;
    await freshLoad(state);
    await advance(5_000);
    expect(cardWords(), 'it waits to send').toContain('Waiting to send');
    expect(counted(), 'counted while waiting to send').toBe(1);
    reach.up = true;
    window.dispatchEvent(new Event('online'));
    await waitFor('sent', () => sends().length === 1);
    await advance(0);
    expect(counted(), 'dropped when the 201 arrives, no new state drawn').toBe(0);
    expect(waitingOf(state as never, order).checking).toBe(0);
  });

  it('O13: a 409 used that settles it as Sent drops it from Home\'s sending at once, with no Not delivered', async () => {
    const order = runOrder(exampleDisplayV2, null);
    const state = stateOf();
    net.answers[0] = { status: 409, body: { error: 'used' } };
    // The first send arrived: the site holds the answer.
    net.held[0] = { status: 200, body: { held: [ID(1)] } };
    net.held[1] = { status: 200, body: { held: [ID(1)] } };
    await hold();
    await draw(state);
    expect(waitingOf(state as never, order).sending, 'counted while held').toBe(1);
    await advance(60_000);
    await waitFor('the send was made', () => sends().length === 1);
    await advance(0);
    expect(waitingOf(state as never, order).sending, 'dropped at once').toBe(0);
    const words = await allWords(state);
    expect(words).not.toContain('Not delivered');
    expect(words).not.toContain('Not recorded');
    expect(cardWords(), 'it reads Sent').toContain('Sent');
  });
});

describe('the outbox, the last minute and the tabs', () => {
  it('O3: a session with until 30 s away: Confirm draws the held line with Undo, sends it once at once and nothing more, and Undo at +59 s asks the site to withdraw it', async () => {
    setup({ ...ON, until: new Date(T0.getTime() + 30_000).toISOString() });
    await hold();
    await advance(0);
    expect(cardLine()?.textContent ?? '', 'the held line').toContain('Sending in 60 s');
    expect(cardLine()?.textContent ?? '').not.toContain('Sending now');
    expect(buttonIn(cardLine(), 'Undo'), 'Undo is drawn').toBeTruthy();
    expect(sends(), 'Confirm sent it at once').toHaveLength(1);
    await advance(5_000);
    expect(sends(), 'nothing more sent at +5 s').toHaveLength(1);
    await advance(54_000);
    expect(sends(), 'nothing more sent at +59 s').toHaveLength(1);
    expect(await undo(ID(1))).toBe(true);
    await advance(10 * 60_000);
    expect(sends(), 'nothing is ever sent after Undo').toHaveLength(1);
    expect(withdrawsAsked(), 'the site was asked to withdraw it once').toHaveLength(1);
  });

  it('O9: two tabs over the same stored records, both visible when the answer falls due: exactly one send reaches the Worker, and both tabs read Sent', async () => {
    // The two tabs' store orders overlapping read-write transactions as a real database does.
    idb = fakeIdb({ ordered: true });
    useIdbFactory(idb.factory);
    setup(ON);
    // Confirmed on a hidden page: nothing is claimed, and the answer waits for the next show.
    setVisibility('hidden');
    await hold();
    await advance(10_000);
    expect(sends(), 'nothing sent while hidden').toHaveLength(0);
    keepState(stateOf() as never);
    // The second tab opens hidden too, over the same stored records.
    const second = await otherTab();
    second.keepState(stateOf() as never);
    expect(sends(), 'nothing sent by the hidden second tab').toHaveLength(0);
    // Guard against a pass for the wrong reason: the second tab shows the same held answer.
    expect(second.lineFor(ITEM)?.line.textContent ?? '','the second tab shows the held answer').toContain('Sending in 50 s');
    expect((await outboxAll()).map((r) => r.state), 'held, claimed by neither').toEqual(['held']);
    // Both tabs are shown in the same tick: each claims it, and only one claim can win.
    setVisibility('visible');
    await advance(0);
    expect(sends(), 'exactly one send reaches the Worker').toHaveLength(1);
    await advance(50_000);
    const secondWords = () => lineText(second.lineFor(ITEM)) + ' | ' + lineText(second.receiptLineFor(ITEM));
    await waitFor('both tabs read Sent', () => /\bSent\b/.test(cardWords()) && /\bSent\b/.test(secondWords()));
    await advance(10 * 60_000);
    expect(sends(), 'exactly one send reaches the Worker').toHaveLength(1);
  });

  it('O10: Undo in one tab at +59 s while the other tab\'s timer is due at +60 s: nothing more is sent, the site is asked to withdraw it, and neither tab reads Sent', async () => {
    setup(ON);
    await hold();
    await advance(10_000);
    expect(sends(), 'Confirm sent it at once').toHaveLength(1);
    keepState(stateOf() as never);
    const second = await otherTab();
    second.keepState(stateOf() as never);
    expect(second.lineFor(ITEM)?.line.textContent ?? '','the second tab shows the held answer').toContain('Sending in 50 s');
    await advance(49_000);
    expect(await undo(ID(1))).toBe(true);
    await advance(10 * 60_000);
    expect(sends(), 'nothing more is sent').toHaveLength(1);
    expect(withdrawsAsked(), 'the site was asked to withdraw it once').toHaveLength(1);
    expect(cardWords(), 'the first tab never reads Sent').not.toMatch(/\bSent\b/);
  });

  // Added with the held-at-site build: C-rule "a withdrawn answer is never shown Sent", across tabs. Red at the build's
  // head: the second tab's record of the held answer is gone at the minute's end, and loadOutbox reads that as "another
  // tab finished it" (answer.js, the atSite branch of loadOutbox), though it was withdrawn.
  it('O10: the other tab, which still held it at the site, never reads Sent for an answer that was withdrawn', async () => {
    setup(ON);
    await hold();
    await advance(10_000);
    keepState(stateOf() as never);
    const second = await otherTab();
    second.keepState(stateOf() as never);
    await advance(49_000);
    expect(await undo(ID(1))).toBe(true);
    await advance(10 * 60_000);
    expect(lineText(second.lineFor(ITEM)) + ' | ' + lineText(second.receiptLineFor(ITEM)), 'the second tab never reads Sent').not.toMatch(/\bSent\b/);
  });

  it('O11: after until, Confirm signs nothing and sends nothing', async () => {
    const until = T0.getTime() + 10_000;
    const f = await fakeDeps({
      current: { session: ID(900), mode: 'on', until: new Date(until).toISOString() },
      starts: [{ error: 'used' }],
      signs: Array.from({ length: 4 }, () => 'A'.repeat(86)),
    });
    f.setCurrent(() => (Date.now() < until ? { session: ID(900), mode: 'on', until: new Date(until).toISOString() } : null));
    useAnswering(f.deps);
    const s = answeringState({ answering: { ...ANSWERING_ON, mode: 'on' } });
    beginDraw(s);
    const v = openView(s, ITEM, { key: 'item:' + ITEM, from: null }) as any;
    await flush();
    showFace(confirmFace(v));
    await advance(700);
    await advance(10_000);
    await confirmTap(v, KEY);
    await flush();
    expect(f.log.filter((x) => x.startsWith('sign:')), 'nothing signed').toEqual([]);
    expect(f.log.filter((x) => x.startsWith('give:')), 'nothing given to the hold').toEqual([]);
    await advance(10 * 60_000);
    expect(net.calls.filter((c) => c.url === '/api/answers'), 'nothing sent').toEqual([]);
  });
});

describe('the outbox, frozen pages, busy items and Undo across tabs', () => {
  const withdraws = () => net.calls.filter((c) => c.url === '/api/answers/withdraw');
  const textOf = (l: { line: Node } | null | undefined) => l?.line.textContent ?? '';
  /** An answer due while the Worker is unreachable, then a fresh load: it waits to send, after a failed try. */
  const waitingAfterATry = async () => {
    setup(ON);
    // Confirm on a hidden page claims nothing (a shown page sends at once): the answer is held, never sent.
    setVisibility('hidden');
    await hold();
    await advance(5_000);
    resetHoldState();
    setVisibility('visible');
    vi.setSystemTime(T0.getTime() + 120_000);
    reach.up = false;
    await freshLoad();
    await advance(5_000);
    expect(cardWords(), 'it waits to send').toContain('Waiting to send');
  };

  it('C1: a page frozen mid-send wakes after another page took the claim and cancelled: it writes nothing, never resends, and the card reads cancelled', async () => {
    setup(ON);
    net.answers[0] = HOLD;
    net.answers[1] = HOLD;
    await hold();
    // Page A claims and fetches, then freezes: its write timeout does not run until it wakes.
    const frozen: (() => void)[] = [];
    const real = globalThis.setTimeout;
    (globalThis as any).setTimeout = (fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === WRITE_TIMEOUT_MS) {
        frozen.push(fn);
        return 0;
      }
      return (real as any)(fn, ms, ...rest);
    };
    try {
      await advance(60_000);
      await waitFor('A has sent', () => sends().length === 1);
    } finally {
      (globalThis as any).setTimeout = real;
    }
    expect(frozen.length, 'A\'s write timeout is frozen').toBeGreaterThan(0);
    // Page B retakes the stale claim and times out: the record goes to waiting.
    const second = await otherTab();
    await waitFor('B retakes the stale claim and sends', () => sends().length === 2);
    reach.up = false;
    await advance(WRITE_TIMEOUT_MS);
    // Cancel offline moves it to cancelling.
    await waitFor('B offers Cancel', () => {
      const b = buttonIn((second.lineFor(ITEM)?.line ?? null) as Element | null, 'Cancel');
      return b !== undefined && !(b as HTMLButtonElement).disabled;
    }, 500);
    await advance(1_000);
    buttonIn((second.lineFor(ITEM)?.line ?? null) as Element | null, 'Cancel')!.click();
    await waitFor('B reads Cancelling…', () => textOf(second.lineFor(ITEM)).includes('Cancelling…'), 500);
    // A wakes and times out: nothing is written and nothing is resent.
    for (const f of frozen) f();
    await advance(0);
    expect(textOf(second.lineFor(ITEM)), 'still cancelling after A wakes').toContain('Cancelling…');
    expect(sends(), 'A never resends').toHaveLength(2);
    // The withdraw answers withdrawn: he sees cancelled.
    reach.up = true;
    window.dispatchEvent(new Event('online'));
    await waitFor('the withdraw was asked', () => withdraws().length >= 1);
    await advance(10 * 60_000);
    expect(textOf(second.lineFor(ITEM)), 'not cancelling any more').not.toContain('Cancelling…');
    expect(textOf(second.lineFor(ITEM)), 'not waiting').not.toContain('Waiting to send');
    expect(textOf(second.lineFor(ITEM)), 'never Sent').not.toMatch(/\bSent\b/);
    const line = second.lineFor(ITEM);
    expect(line === null || line.confirm, 'the card offers Confirm again').toBe(true);
    expect(cardWords(), 'A never reads Sent').not.toMatch(/\bSent\b/);
    expect(sends(), 'nothing was ever resent').toHaveLength(2);
  });

  it('C2: a second page drawn earlier taps Confirm while the item is sending in the first: the busy line, and nothing is held', async () => {
    setup(ON);
    net.answers[0] = HOLD;
    const second = await otherTab();
    await hold();
    await waitFor('the first send is in flight', () => sends().length === 1);
    const f = await fakeDeps({ current: { session: ID(900), mode: 'on', until: new Date(T0.getTime() + 3_600_000).toISOString() } });
    f.deps.give = (signed: any) => second.holdAnswer(signedFor(itemById(ITEM), signed.key, mode, 2));
    useAnswering(f.deps);
    const s = answeringState({ answering: { ...ANSWERING_ON, mode: 'on' } });
    beginDraw(s);
    const v = openView(s, ITEM, { key: 'item:' + ITEM, from: null }) as any;
    await flush();
    showFace(confirmFace(v));
    await advance(700);
    await confirmTap(v, KEY);
    await flush();
    expect(v.line, 'the busy line').toBe('An earlier answer to this item is still being sent.');
    // Sending inside its minute draws the pill, so the second page now shows the first answer's own line (59 s left); a
    // new hold would read 60 s and add a record.
    expect(textOf(second.lineFor(ITEM)), 'nothing new is held on the second page').not.toContain('Sending in 60 s');
    expect((await outboxAll()).map((r: any) => r.id), 'the store holds only the first answer').toEqual([ID(1)]);
    expect(sends(), 'nothing new was sent').toHaveLength(1);
  });

  it('C3: a waiting answer that has had a try withholds Confirm until it settles; a new hold is refused while it waits', async () => {
    await waitingAfterATry();
    expect(lineFor(ITEM)?.confirm, 'Confirm is withheld').toBe(false);
    expect(await hold(2), 'a new hold is refused').toEqual({ busy: true });
    expect(cardWords(), 'the answer is still waiting').toContain('Waiting to send');
    expect(sends(), 'nothing reached the Worker').toHaveLength(0);
    reach.up = true;
    window.dispatchEvent(new Event('online'));
    await waitFor('sent', () => sends().length === 1);
    await advance(10 * 60_000);
    expect(sends()[0]!.body.answer.id, 'the first answer, once').toBe(ID(1));
    expect(sends(), 'sent once only').toHaveLength(1);
    expect(cardWords(), 'it reads Sent').toContain('Sent');
    expect(await hold(2), 'a new hold is taken once it has settled').toEqual({ ok: true });
  });

  it('C5: a withdraw answered 503 stays cancelling and retries; the next answer, withdrawn, ends it as cancelled', async () => {
    net.withdraw[0] = { status: 503, body: { error: 'guard' } };
    await waitingAfterATry();
    const cancel = buttonIn(cardLine(), 'Cancel');
    expect(cancel, 'the card offers Cancel').toBeTruthy();
    cancel!.click();
    await advance(1_000);
    reach.up = true;
    window.dispatchEvent(new Event('online'));
    await waitFor('the first withdraw was asked', () => withdraws().length === 1);
    await advance(0);
    expect(cardWords(), 'still cancelling after the 503').toContain('Cancelling…');
    expect(cardWords(), 'never back to waiting').not.toContain('Waiting to send');
    await waitFor('the withdraw is retried', () => withdraws().length >= 2, 5_000);
    await advance(0);
    expect(cardWords(), 'cancelled once withdrawn').not.toContain('Cancelling…');
    expect(cardWords()).not.toMatch(/\bSent\b/);
    const line = lineFor(ITEM);
    expect(line === null || line.confirm, 'the card offers Confirm again').toBe(true);
    await advance(10 * 60_000);
    expect(sends(), 'nothing was ever sent').toHaveLength(0);
  });

  it('R6: when the store will not keep it, it is held in memory for the full minute with Undo and a warning; it is sent once, at Confirm, and nothing more is sent; the minute ends it', async () => {
    setup(ON);
    useIdbFactory(null);
    await hold();
    await advance(5_000);
    expect(textOf(lineFor(ITEM)), 'the held line').toContain('Sending in 55 s');
    expect(textOf(lineFor(ITEM)), 'the warning').toContain('Closing this page will lose this answer.');
    expect(buttonIn(cardLine(), 'Undo'), 'Undo is drawn').toBeTruthy();
    expect(sends(), 'Confirm sent it at once').toHaveLength(1);
    await advance(54_000);
    expect(sends(), 'nothing more sent at +59 s').toHaveLength(1);
    await advance(1_000);
    await advance(10 * 60_000);
    expect(sends(), 'sent once').toHaveLength(1);
    expect(textOf(lineFor(ITEM)), 'the pill is gone once the minute has ended').not.toContain('Sending in');
    expect(cardWords(), 'the warning is gone once it is sent').not.toContain('Closing this page');
  });

  it('an answer that falls due while the hold is unplugged reads Waiting to send with Cancel and sends nothing; plugging the hold again sends it', async () => {
    setup(ON);
    // Confirm on a hidden page claims nothing (a shown page sends at once): the answer is held, never sent.
    setVisibility('hidden');
    await hold();
    useHold(null);
    await advance(60_000);
    expect(textOf(lineFor(ITEM)), 'it waits').toContain('Waiting to send');
    expect(buttonIn(cardLine(), 'Cancel'), 'the card offers Cancel').toBeTruthy();
    await advance(10 * 60_000);
    expect(sends(), 'nothing is sent while unplugged').toHaveLength(0);
    setVisibility('visible');
    useHold(deps());
    await waitFor('sent once plugged again', () => sends().length === 1);
    await advance(10 * 60_000);
    expect(sends(), 'sent once only').toHaveLength(1);
    expect(sends()[0]!.body.answer.id).toBe(ID(1));
  });

  it('Cancel on an answer that waits only in memory (hold unplugged) removes its record, offers Confirm again, and sends nothing', async () => {
    setup(ON);
    // Confirm on a hidden page claims nothing (a shown page sends at once): the answer is held, never sent.
    setVisibility('hidden');
    await hold();
    useHold(null);
    await advance(60_000);
    expect(textOf(lineFor(ITEM)), 'it waits').toContain('Waiting to send');
    const cancel = buttonIn(cardLine(), 'Cancel');
    expect(cancel, 'the card offers Cancel').toBeTruthy();
    await advance(1_000);
    cancel!.click();
    await advance(1_000);
    expect(await outboxAll(), 'the store is empty').toHaveLength(0);
    expect(cardWords(), 'never says Cancel did not work').not.toContain('Cancel did not work');
    const line = lineFor(ITEM);
    expect(line === null || line.confirm, 'the card offers Confirm again').toBe(true);
    useHold(deps());
    await advance(10 * 60_000);
    expect(sends(), 'nothing was ever sent').toHaveLength(0);
  });

  describe('later cases 1', () => {
    it('C-1: a store read that fails twice after a lock is not an empty store: the due answer is still drawn and is sent at the show', async () => {
      setup(ON);
      // Confirm on a hidden page claims nothing (a shown page sends at once): the answer is held, never sent.
      setVisibility('hidden');
      await hold();
      await advance(20_000);
      await advance(70_000);
      expect(sends(), 'nothing is sent while hidden').toHaveLength(0);
      // Enough failures that the flush's read, its second try and the held check's own read all fail, and the first
      // retry's two tries do too: the store is unreadable until the fifth read.
      for (let i = 0; i < 5; i++) idb.failNext('getAll');
      setVisibility('visible');
      await advance(1_000);
      expect(lineFor(ITEM), 'the answer is still drawn, not gone').not.toBeNull();
      expect(lineFor(ITEM)!.confirm, 'Confirm is not offered').toBe(false);
      expect(buttonIn(cardLine(), 'Undo') ?? buttonIn(cardLine(), 'Cancel'), 'Undo, or Cancel when past due, is offered').toBeTruthy();
      expect(sends(), 'nothing was sent while the store cannot be read').toHaveLength(0);
      expect(idb.dump('held'), 'the record is still stored').toHaveLength(1);
      // The flush's read really returned null (both of outboxRead's tries failed): the next read is the retry timer's,
      // at RETRY_GAPS_MS[0] = 3 s after the show, so nothing is sent before then. A read that merely failed once and
      // was retried at once would have sent already.
      await advance(1_900);
      expect(sends(), 'still nothing at 2.9 s: the retry waits for its timer').toHaveLength(0);
      await waitFor('sent once after the store heals', () => sends().length === 1);
      await advance(10 * 60_000);
      expect(sends(), 'sent once only').toHaveLength(1);
      expect(sends()[0]!.body.answer.id).toBe(ID(1));
    });

    it('C-1: a read that fails twice inside the minute does not take his Undo away', async () => {
      setup(ON);
      await hold();
      await advance(20_000);
      idb.failNext('getAll');
      idb.failNext('getAll');
      window.dispatchEvent(new Event('online'));
      await advance(0);
      expect(lineFor(ITEM), 'still drawn').not.toBeNull();
      expect(buttonIn(cardLine(), 'Undo'), 'Undo is still offered').toBeTruthy();
      expect(await outboxAll(), 'the record is still stored').toHaveLength(1);
      await advance(10 * 60_000);
      expect(sends(), 'sent once, when due').toHaveLength(1);
    });

    it('I-1: a settle whose transaction fails does not leave the answer sending under its own claim: it is tried again without a reload', async () => {
      setup(ON);
      net.answers[0] = HOLD;
      await hold();
      await waitFor('the first send is in flight', () => sends().length === 1);
      idb.failNext('put');
      await waitFor('it is sent again', () => sends().length >= 2);
      // Inside the minute the pill draws sending and waiting alike: the check is made after it.
      await advance(61_000);
      expect(cardWords(), 'no longer waiting').not.toContain('Waiting to send');
      expect(sends().length, 'sent again once, not over and over').toBe(2);
    });

    it('I-2: a store whose Cancel write never lands: after the write timeout the line says Cancel did not work, never Cancelling, and the next Cancel takes', async () => {
      await waitingAfterATry();
      const cancel = buttonIn(cardLine(), 'Cancel');
      expect(cancel, 'the card offers Cancel').toBeTruthy();
      await advance(1_000);
      const hang = hangNextWrite();
      cancel!.click();
      await advance(WRITE_TIMEOUT_MS + 1_000);
      expect(cardWords(), 'it says so').toContain('Cancel did not work. Try again.');
      expect(cardWords(), 'the record is still waiting, so it is not said to be sending').not.toContain('already being sent');
      expect(cardWords(), 'never Cancelling: the write never landed').not.toContain('Cancelling');
      expect(cardWords(), 'never drawn Sent').not.toMatch(/\bSent\b/);
      expect((await outboxAll()).map((r: any) => r.state), 'the record is still waiting').toEqual(['waiting']);
      const again = buttonIn(cardLine(), 'Cancel');
      expect(again, 'Cancel is offered again').toBeTruthy();
      await advance(1_000);
      again!.click();
      await advance(1_000);
      expect(cardWords(), 'the second Cancel took').toContain('Cancelling…');
      expect(cardWords(), 'with no notice that it did not work').not.toContain('did not work');
      expect((await outboxAll()).map((r: any) => r.state), 'the record is cancelling').toEqual(['cancelling']);
      hang.restore();
    });

    it('N-1: a Cancel that took but answered late reads what the store has: Cancelling, with no notice that it did not work', async () => {
      await waitingAfterATry();
      const cancel = buttonIn(cardLine(), 'Cancel');
      expect(cancel, 'the card offers Cancel').toBeTruthy();
      await advance(1_000);
      const release = idb.stallNext();
      cancel!.click();
      await advance(WRITE_TIMEOUT_MS + 1_000);
      expect(cardWords(), 'it reads what the store has').toContain('Cancelling…');
      expect(cardWords(), 'it does not say Cancel did not work').not.toContain('did not work');
      expect(cardWords(), 'it does not say it is being sent').not.toContain('already being sent');
      release();
      await advance(1_000);
      expect(cardWords(), 'never drawn Sent').not.toMatch(/\bSent\b/);
    });

    it('N-1: another tab cancelled a moment earlier: this tab\'s Cancel finds it cancelling and reads Cancelling, with no notice that it did not work', async () => {
      await waitingAfterATry();
      const second = await otherTab();
      await advance(1_000);
      expect(await second.cancel(ID(1)), 'the second tab\'s Cancel took').toBe(true);
      const cancel = buttonIn(cardLine(), 'Cancel');
      expect(cancel, 'this tab still offers Cancel').toBeTruthy();
      cancel!.click();
      await advance(1_000);
      expect(cardWords(), 'it reads what the store has').toContain('Cancelling…');
      expect(cardWords(), 'it does not say Cancel did not work').not.toContain('did not work');
      expect(cardWords(), 'it does not say it is being sent').not.toContain('already being sent');
    });

    it('M-2: the page hides while the claim is committing: nothing is fetched, the record goes back to waiting with no try, and the show sends it', async () => {
      setup(ON);
      // Confirm claims at once, so the transaction to stall is the claim that follows the hold's own two (a read, then
      // the write): it is made after those.
      const held = hold();
      for (let i = 0; i < 200 && idb.transactions.length < 2; i++) await Promise.resolve();
      const release = idb.stallNext();
      await held;
      await advance(1_000);
      setVisibility('hidden');
      release();
      await advance(1_000);
      expect(sends(), 'no fetch while hidden').toHaveLength(0);
      const stored = (await outboxAll()) as any[];
      expect(stored[0]?.state, 'the record is waiting again').toBe('waiting');
      expect(stored[0]?.tries, 'no try was counted').toBe(0);
      setVisibility('visible');
      await waitFor('the show sends it', () => sends().length === 1);
      await advance(10 * 60_000);
      expect(sends(), 'sent once').toHaveLength(1);
    });

    it('M-3: a claim the store never answers counts as failed after the write timeout, and the answer is tried again', async () => {
      setup(ON);
      // Confirm claims at once, so the claim to stall is the one that follows the hold's own two transactions.
      const held = hold();
      for (let i = 0; i < 200 && idb.transactions.length < 2; i++) await Promise.resolve();
      idb.stallNext();
      await held;
      await advance(1_000);
      expect(sends(), 'nothing is sent while the claim is out').toHaveLength(0);
      await advance(WRITE_TIMEOUT_MS + 1_000);
      await waitFor('it is sent after the failed claim', () => sends().length === 1);
      await advance(10 * 60_000);
      expect(sends(), 'sent once').toHaveLength(1);
    });

    it('M-3: a flush whose read the store never answers counts as failed after the write timeout, and the read is tried again', async () => {
      setup(ON);
      // Confirm on a hidden page claims nothing (a shown page sends at once): the answer is held, never sent.
      setVisibility('hidden');
      await hold();
      await advance(20_000);
      await advance(70_000);
      expect(sends(), 'nothing is sent while hidden').toHaveLength(0);
      idb.stallNext();
      setVisibility('visible');
      await advance(WRITE_TIMEOUT_MS + 1_000);
      await waitFor('sent after the hung read', () => sends().length === 1);
      await advance(10 * 60_000);
      expect(sends(), 'sent once').toHaveLength(1);
    });

    it('M-4: plugging the hold again wakes a waiting answer whose retry fell while it was unplugged', async () => {
      await waitingAfterATry();
      useHold(null);
      await advance(5 * 60_000);
      expect(sends(), 'nothing is sent while unplugged').toHaveLength(0);
      reach.up = true;
      useHold(deps());
      await waitFor('sent once plugged again', () => sends().length === 1);
      await advance(10 * 60_000);
      expect(sends(), 'sent once only').toHaveLength(1);
    });

    it('M-5: an old-shape sending record younger than the undo minute and its grace makes the item busy and is kept; an older one is deleted', async () => {
      setup(ON);
      await heldPut({ id: ID(5), item: ITEM, choice: 'proposed', text: 'No, email only.', at: Date.now() - 30_000, state: 'sending' } as never);
      expect(await hold(1), 'a young old-shape record in flight').toEqual({ busy: true });
      expect((await heldList()).map((r: any) => r.id), 'it is kept').toContain(ID(5));
      expect(textOf(lineFor(ITEM)), 'nothing is held').not.toContain('Sending in');
      await advance(10 * 60_000);
      expect(sends(), 'nothing was sent').toHaveLength(0);
      await heldPut({ id: ID(6), item: ITEM, choice: 'proposed', text: 'No, email only.', at: Date.now() - 10 * 60_000, state: 'sending' } as never);
      expect(await hold(2), 'an old record does not block').toEqual({ ok: true });
      expect((await heldList()).map((r: any) => r.id), 'the old ones are deleted').not.toContain(ID(6));
    });

    it('R6, lost on reload: an answer the store would not keep is not there after a reload, and nothing is sent', async () => {
      setup(ON);
      useIdbFactory(null);
      // Confirm on a hidden page claims nothing (a shown page sends at once): the answer is held in memory, never sent.
      setVisibility('hidden');
      await hold();
      await advance(5_000);
      expect(textOf(lineFor(ITEM)), 'held in memory').toContain('Closing this page will lose this answer.');
      resetHoldState();
      setVisibility('visible');
      useIdbFactory(idb.factory);
      await freshLoad();
      await advance(10 * 60_000);
      expect(lineFor(ITEM), 'nothing is drawn').toBeNull();
      expect(sends(), 'nothing is sent').toHaveLength(0);
    });

    it('R6, lost on reload, shown at Confirm: it was sent once at Confirm, and a reload sends nothing more and draws nothing', async () => {
      setup(ON);
      useIdbFactory(null);
      await hold();
      await advance(5_000);
      expect(sends(), 'Confirm sent it at once').toHaveLength(1);
      resetHoldState();
      useIdbFactory(idb.factory);
      await freshLoad();
      await advance(10 * 60_000);
      expect(lineFor(ITEM), 'nothing is drawn').toBeNull();
      expect(sends(), 'nothing more is sent').toHaveLength(1);
    });

    it('R6, sent when due only while open: hidden at due, nothing is sent; shown, it is sent once', async () => {
      setup(ON);
      useIdbFactory(null);
      // Confirm on a hidden page claims nothing (a shown page sends at once): the answer is held in memory, never sent.
      setVisibility('hidden');
      await hold();
      await advance(30_000);
      await advance(40_000);
      expect(sends(), 'nothing is sent while hidden').toHaveLength(0);
      setVisibility('visible');
      await waitFor('sent once shown', () => sends().length === 1);
      await advance(10 * 60_000);
      expect(sends(), 'sent once only').toHaveLength(1);
    });
  });

  it('a store that hangs on Undo: after the write timeout the line says Undo did not work, and nothing was undone as far as he is told', async () => {
    setup(ON);
    // Confirm on a hidden page claims nothing (a shown page sends at once): the answer is held, never sent.
    setVisibility('hidden');
    await hold();
    await advance(5_000);
    const release = idb.stallNext();
    let result: boolean | undefined;
    void undo(ID(1)).then((v) => {
      result = v;
    });
    await advance(WRITE_TIMEOUT_MS);
    expect(result, 'Undo answered').toBe(false);
    expect(textOf(lineFor(ITEM)), 'it says so').toContain('Undo did not work. Try again.');
    expect(textOf(lineFor(ITEM)), 'the record is still held, so it is not said to be sending').not.toContain('already being sent');
    expect(buttonIn(cardLine(), 'Undo'), 'Undo is still offered').toBeTruthy();
    expect(sends(), 'nothing is sent').toHaveLength(0);
    release();
  });

  it('a store whose write never lands on Undo of an answer held at the site: after the write timeout the line says Undo did not work, never Undoing, and the site is not asked', async () => {
    setup(ON);
    await hold();
    await advance(5_000);
    expect(sends(), 'Confirm sent it at once').toHaveLength(1);
    const hang = hangNextWrite();
    let result: boolean | undefined;
    void undo(ID(1)).then((v) => {
      result = v;
    });
    await advance(WRITE_TIMEOUT_MS);
    expect(result, 'Undo answered').toBe(false);
    expect(textOf(lineFor(ITEM)), 'it says so').toContain('Undo did not work. Try again.');
    expect(textOf(lineFor(ITEM)), 'never Undoing: the write never landed').not.toContain('Undoing');
    expect(buttonIn(cardLine(), 'Undo'), 'Undo is still offered').toBeTruthy();
    expect(withdrawsAsked(), 'the site was not asked').toHaveLength(0);
    expect(sends(), 'nothing more is sent').toHaveLength(1);
    hang.restore();
  });

  it('a store that hangs on the switch: sendHeld(switch) still settles within the write timeout', async () => {
    setup(ON);
    await hold();
    await advance(5_000);
    const release = idb.stallNext();
    let done = false;
    void sendHeld('switch').then(() => {
      done = true;
    });
    await advance(WRITE_TIMEOUT_MS + 1_000);
    expect(done, 'the switch is not held up').toBe(true);
    release();
  });

  it('the run count follows an answer while it is being written, not only once it is held', async () => {
    setup(ON);
    const changed = vi.fn();
    useHold({ fetcher, visitKey: vk, answeringChanged: changed });
    const count = vi.fn();
    useCountRefresh(count);
    const release = idb.stallNext();
    void hold();
    await advance(1_000);
    // Only the count is refreshed while the write is out: piece 7 is not told, as no line is drawn yet.
    expect(count, 'the count is refreshed while the write is out').toHaveBeenCalled();
    expect(changed, 'piece 7 is not told while writing').not.toHaveBeenCalled();
    useCountRefresh(null);
    release();
  });

  it('R6: a stored hold carries no warning', async () => {
    setup(ON);
    await hold();
    await advance(5_000);
    expect(textOf(lineFor(ITEM)), 'the held line').toContain('Sending in 55 s');
    expect(textOf(lineFor(ITEM)), 'no warning').not.toContain('Closing this page');
  });

  it('Undo after another tab\'s claim: the second tab\'s Undo asks the site at once, nothing is sent again, and neither tab is ever drawn Sent', async () => {
    setup(ON);
    net.answers[0] = HOLD;
    await hold();
    await advance(10_000);
    const second = await otherTab();
    expect(textOf(second.lineFor(ITEM)), 'the second tab shows the held answer').toContain('Sending in 50 s');
    // Confirm sent it at once and the send is still unanswered (HOLD): the first tab holds the claim.
    await waitFor('one tab has claimed and sent', () => sends().length === 1);
    expect(await second.undo(ID(1)), 'the Undo is taken').toBe(true);
    await advance(0);
    expect(net.calls.filter((c) => c.url === '/api/answers/withdraw'), 'the site is asked at once').toHaveLength(1);
    expect(textOf(second.lineFor(ITEM)), 'it says so').toContain('Undone. Nothing was sent.');
    // The first tab's send is answered only now, and the wait passes: it sends nothing again.
    net.release(net.calls.findIndex((c) => c.url === '/api/answers'));
    await advance(120_000);
    expect(sends(), 'sent once').toHaveLength(1);
    expect(textOf(second.lineFor(ITEM)), 'never Sent').not.toMatch(/\bSent\b/);
    expect(cardWords(), 'the first tab never reads Sent either').not.toMatch(/\bSent\b/);
  });

  it('two pages ask about one Undo, too late, and the other hears it first: the page it was tapped on says so as well', async () => {
    setup(ON);
    const held = { status: 200, body: { state: 'held' } };
    net.withdraw.push(held, held);
    let heard = () => {};
    const late = new Promise<void>((resolve) => (heard = resolve));
    // The site's word on the Undo is slow to reach this page alone.
    useHold({ ...deps(), fetcher: async (url: string, init?: any) => {
      const reply = await fetcher(url, init);
      if (url === '/api/answers/withdraw') await late;
      return reply;
    } });
    await hold();
    await advance(10_000);
    const second = await otherTab();
    void undo(ID(1));
    await advance(0);
    // The other page finds the Undo in the store, asks too, and ends the record.
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(withdrawsAsked(), 'each page asked').toHaveLength(2);
    expect(await outboxAll(), 'the record is gone').toEqual([]);
    expect(textOf(second.lineFor(ITEM)), 'the other page').toContain('Sent: it arrived before you cancelled');
    heard();
    await advance(0);
    expect(textOf(lineFor(ITEM)), 'the page it was tapped on').toContain('Sent: it arrived before you cancelled');
  });
});
