// @vitest-environment happy-dom
// Walk fixes for answering: a live refusal shown where it was made (F1), a remembered hold settled at once (F2),
// W36 at a card's opening and its Confirm back on a newer state (F3), the held line's stop (F4).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD as NET_HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, HOLD as CARD_HOLD, answeringState, fakeDeps, rejects, setVisibility } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import { h } from '../public/app/h.js';
import { heldPut, useIdbFactory } from '../public/app/device-key.js';
import {
  checkHeld, heldEntriesForTests, holdAnswer, lineFor, needsYou, refusedOfLoad, resetCardLines, resetHoldState, sendHeld, setCoordinatorForTests, useHold,
} from '../public/app/answer.js';
import { runOrder } from '../public/app/model.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { W35, W36, answeringChanged, beginDraw, confirmFace, confirmTap, inFlightKey, openView, resetCardState, showFace, useAnswering } from '../public/app/view-confirm.js';
import { W13, heldLine, w12, w12First, w31 } from '../public/app/view-held.js';
import { deps as answersDeps, openYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { isAnswered, waitingOf } from '../public/app/view-run.js';
import { renderHome } from '../public/app/view-home.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';

// The router's draws are watched through beginDraw: the state last drawn is kept, so a case can draw that very state again.
const seen = vi.hoisted(() => ({ last: null as unknown }));
vi.mock('../public/app/view-confirm.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../public/app/view-confirm.js')>();
  return {
    ...real,
    beginDraw: (state: Parameters<typeof real.beginDraw>[0]) => {
      seen.last = state;
      return real.beginDraw(state);
    },
  };
});


const T0 = new Date('2026-12-02T20:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const ASKED = '/api/answers/held';
const COORD = exampleDisplayV2.vocab.coordinator;
const W31_TEXT = w31(COORD);
const NOT_RECORDED = 'Not delivered';
const LIVE_LINE = 'Not delivered: this was already answered on another device Dismiss';
const W30_START = 'This dashboard holds your answer to this item';

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
const added: [EventTarget, string, any][] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const text = (n: Element) => n.textContent ?? '';
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  click(b!, () => {});
};
const confirm = () => app().querySelector('button.confirm') as HTMLButtonElement | null;
const optionOf = (key: string) => app().querySelector(`.option[data-key="${key}"]`) as HTMLButtonElement | null;
const ticked = () => [...app().querySelectorAll('.option[aria-pressed="true"]')].map((o) => o.getAttribute('data-key'));
const sends = () => net.calls.filter((c) => c.url === '/api/answers');
const asks = () => net.calls.filter((c) => c.url === ASKED);
const askedIds = () => asks().map((c) => c.body.ids);
const isW31 = (item: string) => lineFor(item)?.line.textContent === W31_TEXT;
const entries = () => heldEntriesForTests().map((e) => [e.id, e.state]);
/** Waits on a condition in at most 50 rounds, or for `ms` of real time, and ends in a labelled expect. */
const until = async (label: string, cond: () => boolean, ms?: number) => {
  const limit = performance.now() + (ms ?? 0);
  for (let rounds = 0; !cond() && (ms === undefined ? rounds < 50 : performance.now() < limit); rounds++) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((res) => setImmediate(res));
  }
  expect(cond(), label).toBe(true);
};
/** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};
const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
/** A record written straight into the store, as an earlier load or another tab leaves it; the next put is another load's. */
async function record(n: number, item: string, at: number, state: 'held' | 'sending' = 'held') {
  const ok = await heldPut({ id: ID(n), item, choice: 'proposed', text: 'No, email only.', at, state });
  useIdbFactory(idb.factory);
  return ok;
}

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
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  await go('#/');
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ---- the card, the hold and the router together ----

describe.each(MODES)('walk fixes on the page, $mode', (m: Mode) => {
  let f: Awaited<ReturnType<typeof fakeDeps>>;
  let r: Awaited<ReturnType<typeof load>>;
  let fresh = 0;
  const full = (n: number, item = ITEM) => fullPreparedFor(itemById(item), m, n);
  const onState = (over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode: m.mode }, ...over });
  const workerRow = (id: string, over: Record<string, unknown> = {}) => ({
    id, item: ITEM, kind: m.tap, choice: 'proposed', text: 'Yes', day: '2026-12-03', at: '2026-12-02T20:30:00Z', sessionFrom: null, receipt: null, ...over,
  });
  const plug = async (o: { prepareAnswers?: unknown[]; prepares?: unknown[]; starts?: unknown[]; session?: boolean } = {}) => {
    stateNow = stateNow ?? onState();
    f = await fakeDeps({
      current: o.session === false ? null : { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: o.prepareAnswers ?? [1, 2, 3, 4].map((n) => full(n)),
      prepares: o.prepares,
      starts: o.starts,
      signs: Array.from({ length: 8 }, () => SIG),
    });
    useAnswering({ ...f.deps, give: holdAnswer, lineFor });
    useHold({ fetcher: net.fetcher, visitKey: f.deps.visitKey, answeringChanged: vi.fn(answeringChanged) });
    setCoordinatorForTests(COORD);
  };
  const open = async (hash: string) => {
    await go(hash);
    r = await load(loader, () => {}, [{}, cardSlot, {}, holdSlot, answersSlot, {}]);
    await advance(0);
  };
  /** A newer state: the router's refresh draws it. */
  const refreshed = async (over: Record<string, unknown> = {}) => {
    fresh++;
    stateNow = { ...stateNow, ...over, receivedAt: `2026-12-02T11:${String(30 + fresh).padStart(2, '0')}:00Z` };
    await r.refresh();
    await advance(0);
  };
  const prepareAsks = () => f.log.filter((x) => x === 'prepare').length;
  const idsAsks = () => f.log.filter((x) => x === 'prepareAnswer').length;
  /** His own answer to ITEM on its card, held, then refused `live` at its send. */
  const refusedLive = async () => {
    await plug();
    await open('#/item/' + ITEM);
    net.answers[0] = { status: 409, body: { error: 'live' } };
    await advance(600);
    press(confirm());
    await advance(0);
    // Confirm sends at once, so the 409 lands inside the minute.
    expect(entries()).toEqual([[ID(1), 'refused']]);
    expect(sends()).toHaveLength(1);
    await advance(60_000);
    expect(entries()).toEqual([[ID(1), 'refused']]);
  };

  beforeEach(() => {
    fresh = 0;
    stateNow = onState();
  });

  it('W1: a held answer whose send gets 409 live shows "Not recorded", Confirm withheld, his option ticked', async () => {
    await refusedLive();
    const got = lineFor(ITEM);
    expect(got?.line.textContent).toBe(LIVE_LINE);
    expect((got!.line as HTMLElement).classList.contains('tone-trouble')).toBe(true);
    expect(got!.confirm).toBe(false);
    expect(got!.key).toBe('proposed');
    expect(got!.line.isConnected).toBe(true);
    expect(confirm()).toBeNull();
    expect(ticked()).toEqual(['proposed']);
  });

  it('W2: nothing records twice: no Confirm, options locked, no second send in two more minutes, not in needsYou', async () => {
    await refusedLive();
    expect(confirm()).toBeNull();
    optionOf('option-1')!.click();
    await advance(0);
    expect(ticked()).toEqual(['proposed']);
    await advance(120_000);
    expect(sends()).toHaveLength(1);
    expect(confirm()).toBeNull();
    expect(needsYou().map((x) => x.item)).not.toContain(ITEM);
  });

  it('W3: the run counts it answered, neither sending nor being checked, and Home says no "sending"', async () => {
    await plug();
    await open('#/item/' + ITEM);
    const order = runOrder(exampleDisplayV2, null);
    const before = waitingOf(stateNow, order);
    net.answers[0] = { status: 409, body: { error: 'live' } };
    await advance(600);
    press(confirm());
    await advance(60_000);
    expect(entries()).toEqual([[ID(1), 'refused']]);
    const after = waitingOf(stateNow, order);
    expect(after.left).toBe(before.left - 1);
    expect(after.sending).toBe(0);
    expect(after.checking).toBe(0);
    const hero = renderHome(stateNow, T0).querySelector('.hero')!;
    expect(text(hero)).not.toContain('sending');
    expect(text(hero)).not.toContain('being checked');
  });

  it('W4: refusedOfLoad lists it, and Your answers draws two rows: the Worker\'s and his, "Not recorded" in trouble tone', async () => {
    await refusedLive();
    expect(refusedOfLoad().map((x) => x.id)).toEqual([ID(1)]);
    answersDeps.ownList = async () => [];
    answersDeps.post = async () => ({ status: 200, body: { held: [] } });
    const display = { ...exampleDisplayV2, items: exampleDisplayV2.items.map((i) => ({ ...i, answerAt: `${i.id} desk` })) };
    const state = onState({ display, yourAnswers: [workerRow(ID(7))] });
    openYourAnswers();
    const node = renderYourAnswers(state) as Element;
    app().replaceChildren(node);
    await advance(0);
    const cards = [...node.querySelectorAll('section.card')];
    expect(cards).toHaveLength(2);
    const byText = (t: string) => cards.find((c) => c.querySelector('p.answer-text > span.capsule')?.textContent === t)!;
    expect(byText('Yes').querySelector('p.answer-status')?.textContent).toMatch(/^Sent/);
    const his = byText('No, email only.').querySelector('p.answer-status')!;
    expect(his.classList.contains('tone-trouble')).toBe(true);
    expect(his.textContent).toBe('Not delivered: this was already answered on another device Dismiss · 09:00');
  });

  it('W5: once a drawn state lists the item live, lineFor is null: W30 alone, nothing ticked, no Confirm', async () => {
    await refusedLive();
    expect(lineFor(ITEM)?.line.textContent).toBe(LIVE_LINE);
    await refreshed({ liveAnswers: [{ item: ITEM, at: '2026-12-02T20:30:00Z' }], yourAnswers: [workerRow(ID(7))] });
    expect(lineFor(ITEM)).toBeNull();
    expect(text(app())).toContain(W30_START);
    expect(text(app())).not.toContain(NOT_RECORDED);
    expect(ticked()).toEqual([]);
    expect(confirm()).toBeNull();
  });

  it.each([['an error word', { error: 'down' }], ['a rejection', rejects()]] as [string, unknown][])('W12: an untapped card whose opening ids ask is refused (%s) shows W36, never W35', async (_name, entry) => {
    await plug({ prepareAnswers: [entry] });
    await open('#/item/' + ITEM);
    await until('W36 is drawn', () => text(app()).includes(W36));
    expect(text(app())).not.toContain(W35);
    expect(f.log.filter((x) => x === 'give:proposed')).toEqual([]);
  });

  it.each([['an error result', { error: 'down' }], ['a rejection', rejects()]] as [string, unknown][])('W13: an opening prepare refused (%s) shows W36', async (_name, entry) => {
    await plug({ session: false, prepares: [entry] });
    await open('#/item/' + ITEM);
    await until('W36 is drawn', () => text(app()).includes(W36));
    expect(text(app())).not.toContain(W35);
    expect(prepareAsks()).toBe(1);
  });

  describe('W14: a tap whose start is refused', () => {
    const tapRefused = async (prepares: unknown[]) => {
      await plug({ session: false, prepares, starts: [{ error: 'used' }] });
      await open('#/item/' + ITEM);
      await advance(600);
      expect(confirm()?.disabled).toBe(false);
      press(confirm());
      await until('W36 is drawn', () => text(app()).includes(W36), 5000);
      await advance(0);
      expect(confirm()).not.toBeNull();
      expect(confirm()!.disabled).toBe(true);
      expect(prepareAsks()).toBe(2);
    };

    it('draws W36 with a dead Confirm; a newer state with the site now good asks once, and Confirm is enabled and W36 gone', async () => {
      await tapRefused([{ tag: 'p1' }, { error: 'down' }, { tag: 'p3' }, { tag: 'p4' }]);
      await refreshed();
      expect(prepareAsks()).toBe(3);
      expect(text(app())).not.toContain(W36);
      expect(confirm()!.disabled).toBe(false);
    });

    it('with the site still refusing: one ask per newer state, no more; the same state drawn again asks nothing', async () => {
      await tapRefused([{ tag: 'p1' }, { error: 'down' }, { error: 'down' }, { error: 'down' }, { error: 'down' }]);
      await refreshed();
      expect(prepareAsks()).toBe(3);
      await refreshed();
      expect(prepareAsks()).toBe(4);
      expect(text(app())).toContain(W36);
      expect(confirm()!.disabled).toBe(true);
      const same = seen.last as any;
      beginDraw(same);
      openView(same, ITEM, { key: 'item:' + ITEM, from: '#/item/' + ITEM });
      await advance(0);
      expect(prepareAsks()).toBe(4);
    });
  });

  it('W15: an untapped card whose ids failed at opening asks ids again on a newer state; good ids bring Confirm back', async () => {
    await plug({ prepareAnswers: [{ error: 'down' }, full(2), full(3)] });
    await open('#/item/' + ITEM);
    await until('the opening ask failed', () => idsAsks() === 1 && confirm() !== null && confirm()!.disabled);
    expect(text(app())).toContain(W36);
    await refreshed();
    expect(idsAsks()).toBe(2);
    await advance(600);
    expect(text(app())).not.toContain(W36);
    expect(text(app())).not.toContain(W35);
    expect(confirm()!.disabled).toBe(false);
  });

  it('W15: with the ids still refused, one ask per newer state, and none for the same state drawn again', async () => {
    await plug({ prepareAnswers: [{ error: 'down' }, { error: 'down' }, { error: 'down' }, { error: 'down' }] });
    await open('#/item/' + ITEM);
    await until('the opening ask failed', () => idsAsks() === 1);
    await refreshed();
    expect(idsAsks()).toBe(2);
    await refreshed();
    expect(idsAsks()).toBe(3);
    const same = seen.last as any;
    beginDraw(same);
    openView(same, ITEM, { key: 'item:' + ITEM, from: '#/item/' + ITEM });
    await advance(0);
    expect(idsAsks()).toBe(3);
  });

  it('W16: a 422 refusal of his own send still draws W35', async () => {
    await plug();
    await open('#/item/' + ITEM);
    net.answers[0] = { status: 422, body: { error: 'answer-signature' } };
    await advance(600);
    press(confirm());
    await advance(0);
    await advance(60_000);
    expect(entries()).toEqual([[ID(1), 'refused']]);
    expect(lineFor(ITEM)?.line.textContent).toBe("Not delivered: the site refused it (this phone's key did not check) Dismiss");
    expect(text(app())).toContain("Not delivered: the site refused it (this phone's key did not check)");
    expect(text(app())).not.toContain(W36);
  });

  it('W19: an earlier load\'s record that reads W31 and whose send then lands ends as W30: nothing sendable, not needed, answered, one Worker row', async () => {
    await record(1, ITEM, T0.getTime() - 20_000, 'held');
    await plug();
    await open('#/item/' + ITEM);
    // First ask at the first check, not named; the re-ask WRITE_TIMEOUT_MS later, not named: W31.
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(isW31(ITEM)).toBe(false);
    await advance(WRITE_TIMEOUT_MS);
    expect(askedIds()).toEqual([[ID(1)], [ID(1)]]);
    expect(isW31(ITEM)).toBe(true);
    expect(text(app())).toContain(W31_TEXT);
    // Its send lands: the drawn state lists the item live and lists that id.
    await refreshed({ liveAnswers: [{ item: ITEM, at: '2026-12-02T20:30:00Z' }], yourAnswers: [workerRow(ID(1), { text: 'No, email only.' })] });
    expect(text(app())).toContain(W30_START);
    expect(text(app())).not.toContain(W31_TEXT);
    expect(confirm()).toBeNull();
    expect(ticked()).toEqual([]);
    expect(needsYou().map((x) => x.item)).not.toContain(ITEM);
    expect(isAnswered(stateNow, ITEM)).toBe(true);
    expect(waitingOf(stateNow, runOrder(exampleDisplayV2, null)).left).toBe(runOrder(exampleDisplayV2, null).length - 1);
    // Your answers: the record is the Worker's row, drawn once, with no W31 row.
    const posts: unknown[] = [];
    answersDeps.ownList = async () => [{ id: ID(1), item: ITEM, choice: 'proposed', text: 'No, email only.', at: T0.getTime() - 20_000, state: 'held' }];
    answersDeps.post = async (_p: string, body: unknown) => {
      posts.push(body);
      return { status: 200, body: { held: [] } };
    };
    openYourAnswers();
    const node = renderYourAnswers(stateNow) as Element;
    app().replaceChildren(node);
    await advance(0);
    expect(node.querySelectorAll('section.card')).toHaveLength(1);
    expect(node.textContent).not.toContain(W31_TEXT);
    expect(posts).toEqual([]);
    await advance(120_000);
    expect(sends()).toEqual([]);
    expect(entries()).toEqual([]);
  });
});

// ---- the held check, the hold alone ----

describe.each(MODES)('walk fixes in the held check, $mode', (m: Mode) => {
  let vk: ReturnType<typeof fakeVisitKey>;
  const hold = (n: number, item = ITEM) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));
  const settle = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    vk = fakeVisitKey(m);
    useHold({ fetcher: net.fetcher, visitKey: vk, answeringChanged: vi.fn() });
    setCoordinatorForTests(COORD);
  });

  it('W6: this load\'s send with no known outcome, whose next try is told live: it is refused, and the line stays', async () => {
    // A young record of the item another page is sending would keep the item busy, so none is made here.
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    net.answers[4] = { status: 409, body: { error: 'live' } };
    await hold(1);
    await advance(60_000);
    await advance(3_000);
    await advance(10_000);
    await advance(30_000);
    // The try at 163 s is told the Worker holds a later answer to the item; nothing is asked.
    await advance(120_000);
    expect(askedIds()).toEqual([]);
    const got = lineFor(ITEM);
    expect(got?.line.textContent).toBe(LIVE_LINE);
    expect((got!.line as HTMLElement).classList.contains('tone-trouble')).toBe(true);
    expect(got!.confirm).toBe(false);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['refused']);
  });

  it('W7: an earlier load\'s record 30 s old, not named at the first check, named at the re-ask: no W31 at any time', async () => {
    await record(1, ITEM, T0.getTime() - 30_000);
    net.held[1] = { status: 200, body: { held: [ID(1)] } };
    await checkHeld();
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(isW31(ITEM)).toBe(false);
    expect(lineFor(ITEM)).toBeNull();
    await advance(WRITE_TIMEOUT_MS - 1);
    expect(asks()).toHaveLength(1);
    expect(isW31(ITEM)).toBe(false);
    await advance(1);
    expect(askedIds()).toEqual([[ID(1)], [ID(1)]]);
    expect(isW31(ITEM)).toBe(false);
    expect(lineFor(ITEM)).toBeNull();
    await advance(120_000);
    expect(asks()).toHaveLength(2);
    expect(lineFor(ITEM)).toBeNull();
  });

  it('W8: the same record not named at either ask: no W31 before 15 000 ms, W31 right after, Confirm kept, one re-ask only', async () => {
    await record(1, ITEM, T0.getTime() - 30_000);
    await checkHeld();
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(lineFor(ITEM)).toBeNull();
    await advance(WRITE_TIMEOUT_MS - 1);
    expect(isW31(ITEM)).toBe(false);
    expect(asks()).toHaveLength(1);
    await advance(1);
    expect(askedIds()).toEqual([[ID(1)], [ID(1)]]);
    expect(isW31(ITEM)).toBe(true);
    expect(lineFor(ITEM)?.confirm).toBe(true);
    await advance(120_000);
    await checkHeld();
    expect(asks()).toHaveLength(2);
  });

  it('W9: an earlier load\'s record 10 minutes old, not named: W31 at the first check, with no re-ask', async () => {
    await record(1, ITEM, T0.getTime() - 600_000);
    await checkHeld();
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(isW31(ITEM)).toBe(true);
    await advance(2 * WRITE_TIMEOUT_MS);
    expect(asks()).toHaveLength(1);
    expect(isW31(ITEM)).toBe(true);
  });

  it('W10: this load\'s own record under three minutes old is not asked about', async () => {
    await hold(1, ITEM);
    await advance(60_000);
    expect(entries()).toEqual([[ID(1), 'sent']]);
    await advance(1_000);
    await checkHeld();
    expect(asks()).toHaveLength(0);
    expect(lineFor(ITEM)).toBeNull();
  });

  it('W10: this load\'s own send in flight is never asked about', async () => {
    vi.setSystemTime(T0.getTime() - 200_000);
    net.answers[0] = NET_HOLD;
    await hold(1, ITEM);
    vi.setSystemTime(T0);
    void sendHeld('switch');
    await settle();
    expect(sends()).toHaveLength(1);
    await record(2, OTHER, T0.getTime() - 180_000);
    await checkHeld();
    expect(askedIds()).toEqual([[ID(2)]]);
    expect(isW31(ITEM)).toBe(false);
  });

  it('W11: Your answers asks at once about an earlier load\'s record 30 s old and draws its W31 row; this load\'s own record under three minutes old is not asked', async () => {
    net.answers[0] = { status: 409, body: { error: 'answered' } };
    await hold(2, OTHER);
    await advance(60_000);
    expect(entries()).toEqual([[ID(2), 'refused']]);
    const recs = [
      { id: ID(1), item: ITEM, choice: 'proposed', text: 'earlier load', at: Date.now() - 30_000, state: 'sending' },
      { id: ID(2), item: OTHER, choice: 'proposed', text: 'this load', at: Date.now() - 60_000, state: 'sending' },
    ];
    const posts: { path: string; body: any }[] = [];
    answersDeps.ownList = async () => recs.map((x) => ({ ...x })) as never;
    answersDeps.post = async (path: string, body: unknown) => {
      posts.push({ path, body });
      return { status: 200, body: { held: [] } };
    };
    const display = { ...exampleDisplayV2, items: exampleDisplayV2.items.map((i) => ({ ...i, answerAt: `${i.id} desk` })) };
    openYourAnswers();
    const node = renderYourAnswers(answeringState({ display }) as never) as Element;
    app().replaceChildren(node);
    await advance(0);
    expect(posts.map((p) => p.body.ids)).toEqual([[ID(1)]]);
    const row = [...node.querySelectorAll('section.card')].find((c) => c.querySelector('p.answer-text')?.textContent === 'earlier load')!;
    expect(row.querySelector('p.answer-status')?.textContent).toContain(W31_TEXT);
  });

  /** The held ask, answered by the clock: it names `named` only from `from` ms after T0. Each ask is logged with its time. */
  const clocked = (from: number, named: string[]) => {
    const log: { at: number; ids: string[] }[] = [];
    useHold({
      fetcher: (url: string, init?: any) => {
        if (url !== ASKED) return net.fetcher(url, init);
        const ids: string[] = JSON.parse(init.body).ids;
        const at = Date.now() - T0.getTime();
        log.push({ at, ids });
        const held = at >= from ? ids.filter((i) => named.includes(i)) : [];
        return Promise.resolve({ ok: true, status: 200, type: 'basic', json: async () => ({ held }) });
      },
      visitKey: vk,
      answeringChanged: vi.fn(),
    });
    return log;
  };
  /** A hide and a show of the page: the visibility check runs. */
  const showAgain = async () => {
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await advance(0);
  };

  it('W21: a record 30 s old, not named at the first ask: a visibility check at +1 s gives no W31 and leaves it unanswered; named at the re-ask at +15 s: no W31 at any time', async () => {
    await record(1, ITEM, T0.getTime() - 30_000);
    clocked(WRITE_TIMEOUT_MS, [ID(1)]);
    await checkHeld();
    expect(isW31(ITEM)).toBe(false);
    await advance(1_000);
    await showAgain();
    expect(isW31(ITEM)).toBe(false);
    expect(lineFor(ITEM)).toBeNull();
    await advance(WRITE_TIMEOUT_MS - 1_000 - 1);
    expect(isW31(ITEM)).toBe(false);
    await advance(1);
    expect(isW31(ITEM)).toBe(false);
    expect(lineFor(ITEM)).toBeNull();
    await advance(120_000);
    expect(isW31(ITEM)).toBe(false);
  });

  it('W21: not named at the re-ask either: no W31 at +1 s, none at 14 999 ms, W31 right after 15 000 ms', async () => {
    await record(1, ITEM, T0.getTime() - 30_000);
    clocked(Infinity, []);
    await checkHeld();
    await advance(1_000);
    await showAgain();
    expect(isW31(ITEM)).toBe(false);
    await advance(WRITE_TIMEOUT_MS - 1_000 - 1);
    expect(isW31(ITEM)).toBe(false);
    await advance(1);
    expect(isW31(ITEM)).toBe(true);
    expect(lineFor(ITEM)?.confirm).toBe(true);
  });

  it('W22: a second deferral: the first\'s timer at +15 s concludes only the first; the second is concluded no earlier than +25 s', async () => {
    await record(1, ITEM, T0.getTime() - 30_000);
    clocked(Infinity, []);
    await checkHeld();
    await advance(10_000);
    await record(2, OTHER, Date.now() - 30_000);
    await checkHeld();
    expect(isW31(ITEM)).toBe(false);
    expect(isW31(OTHER)).toBe(false);
    await advance(5_000);
    expect(isW31(ITEM)).toBe(true);
    expect(isW31(OTHER)).toBe(false);
    await advance(WRITE_TIMEOUT_MS - 5_000 - 1);
    expect(isW31(OTHER)).toBe(false);
    await advance(1);
    expect(isW31(OTHER)).toBe(true);
  });

  it('W26: a young earlier-load record under a later record of the item that the reply names is concluded at the first ask: no re-ask, no W31', async () => {
    await record(1, ITEM, T0.getTime() - 30_000);
    await record(2, ITEM, T0.getTime() - 20_000);
    const log = clocked(0, [ID(2)]);
    await checkHeld();
    expect(log).toHaveLength(1);
    await advance(2 * WRITE_TIMEOUT_MS);
    expect(log).toHaveLength(1);
    expect(isW31(ITEM)).toBe(false);
  });

  it('W27: the re-ask timer is gone after the hold is reset: no timer stays armed', async () => {
    await record(1, ITEM, T0.getTime() - 30_000);
    await checkHeld();
    expect(asks()).toHaveLength(1);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    resetHoldState();
    expect(vi.getTimerCount()).toBe(0);
  });
});

// ---- the card engine, with no router ----

describe.each(MODES)('walk fixes in the card engine, $mode', (m: Mode) => {
  let f: Awaited<ReturnType<typeof fakeDeps>>;
  let drawn = 0;
  const full = (n: number, item = ITEM) => fullPreparedFor(itemById(item), m, n);
  const stateAt = () => {
    drawn++;
    return answeringState({ answering: { ...ANSWERING_ON, mode: m.mode }, receivedAt: `2026-12-02T11:${String(30 + drawn).padStart(2, '0')}:00Z` });
  };
  const prepareAsks = () => f.log.filter((x) => x === 'prepare').length;
  const idsAsks = () => f.log.filter((x) => x === 'prepareAnswer').length;
  /** Draws the first state and opens ITEM. */
  const begin = async (o: { prepareAnswers?: unknown[]; prepares?: unknown[]; starts?: unknown[]; gives?: unknown[]; session?: boolean } = {}) => {
    drawn = 0;
    f = await fakeDeps({
      current: o.session === false ? null : { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: o.prepareAnswers ?? [1, 2, 3, 4].map((n) => full(n)),
      prepares: o.prepares,
      starts: o.starts,
      gives: o.gives,
      signs: Array.from({ length: 8 }, () => SIG),
    } as never);
    useAnswering(f.deps);
    const s = stateAt();
    beginDraw(s);
    const v = openView(s, ITEM, { key: 'item:' + ITEM, from: null }) as any;
    await flush();
    showFace(confirmFace(v));
    await advance(700);
    return v;
  };
  /** Draws a newer state and opens the item again: the router's refresh. */
  const newer = async (item = ITEM) => {
    const s = stateAt();
    beginDraw(s);
    openView(s, item, { key: 'item:' + item, from: null });
    await advance(0);
  };
  const tapRefused = async (prepares: unknown[]) => {
    const v = await begin({ session: false, prepares, starts: [{ error: 'used' }] });
    await confirmTap(v, 'proposed');
    await flush();
    expect(v.line).toBe(W36);
    expect(v.lineFrom).toBe('tap');
    expect(prepareAsks()).toBe(2);
    return v;
  };

  it('W20: his tap\'s ids ask fails (W35, from his tap); a newer state\'s re-ask of ids fails again: the line is still W35', async () => {
    const v = await begin({ prepareAnswers: [full(1), { error: 'down' }, { error: 'down' }], gives: [{ error: 'refused' }] });
    expect(await confirmTap(v, 'proposed')).toBe('refused');
    await flush();
    expect(v.line).toBe(W35);
    expect(v.lineFrom).toBe('tap');
    expect(idsAsks()).toBe(2);
    await newer();
    expect(idsAsks()).toBe(3);
    expect(v.line).toBe(W35);
    expect(v.lineFrom).toBe('tap');
  });

  it('W24: his tap\'s start refused (W36 from his tap), a good prepare: the holder\'s renewal leaves W36 as it is', async () => {
    const v = await tapRefused([{ tag: 'p1' }, { tag: 'p2' }, { tag: 'p3' }, { tag: 'p4' }]);
    expect(confirmFace(v)).toBe('enabled');
    const before = prepareAsks();
    await advance(10 * 60_000);
    expect(prepareAsks()).toBeGreaterThan(before);
    expect(v.line).toBe(W36);
    expect(v.lineFrom).toBe('tap');
  });

  it('W24: his tap\'s W36 with the refusal mark set: a newer state\'s good re-ask takes it away', async () => {
    const v = await tapRefused([{ tag: 'p1' }, { error: 'down' }, { tag: 'p3' }, { tag: 'p4' }]);
    expect(confirmFace(v)).toBe('disabled');
    await newer();
    expect(prepareAsks()).toBe(3);
    expect(v.line).toBeNull();
    await advance(700);
    expect(confirmFace(v)).toBe('enabled');
  });

  it('W28: a newer state drawn while a tap of the item is in flight from another view asks nothing', async () => {
    const OTHER_ID = OTHER;
    // No session is current: the tap starts one and asks fresh ids, left pending: the tap stays in flight.
    const a = await begin({ session: false, prepareAnswers: [full(1), CARD_HOLD, full(3, OTHER_ID), { error: 'down' }, { error: 'down' }, { error: 'down' }] });
    void confirmTap(a, 'proposed');
    await until('the tap asks fresh ids', () => idsAsks() === 2);
    expect(inFlightKey(ITEM)).not.toBeNull();
    // Another card replaces the view, and the item's card opens again as a new view whose ids ask is refused.
    const s = stateAt();
    beginDraw(s);
    openView(s, OTHER_ID, { key: 'item:' + OTHER_ID, from: null });
    await advance(0);
    openView(s, ITEM, { key: 'item:' + ITEM, from: null });
    await advance(0);
    const asked = idsAsks();
    await newer();
    expect(idsAsks()).toBe(asked);
  });
});

// ---- the held line and the style sheet ----

describe('walk fixes in the held line', () => {
  it('W17: the button and its stop are one span, the line\'s words are unchanged, the near and strip forms are as before', () => {
    const line = heldLine(42, () => {}, false);
    const p = line.node;
    expect(p.textContent).toBe(w12(42));
    const buttons = p.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    const button = buttons[0]!;
    expect(button.textContent).toBe('Undo');
    const join = button.parentElement!;
    expect(join.matches('span.held-join')).toBe(true);
    expect(join.parentElement).toBe(p);
    expect(join.textContent).toBe('Undo.');
    expect([...p.children].map((c) => c.className)).toEqual(['held-seconds', 'held-join']);
    // The line's own text nodes: the rest of W12 follows the span, and none starts with the stop.
    const own = [...p.childNodes].filter((c) => c.nodeType === 3);
    expect(own.length).toBeGreaterThan(0);
    for (const c of own) expect((c.textContent ?? '').startsWith('.')).toBe(false);
    expect(p.lastChild!.nodeType).toBe(3);
    expect(p.lastChild!.textContent).toBe(w12(42).slice(w12First(42).length));
    // Seconds and the near form move in place.
    line.setSeconds(41);
    expect(p.textContent).toBe(w12(41));
    line.setNear(true);
    expect(p.textContent).toBe('Sending now');
    expect(p.querySelector('button')).toBeNull();
    expect(p.querySelector('.held-join')).toBeNull();
    line.setNear(false);
    expect(p.textContent).toBe(w12(41));
    expect(p.querySelector('.held-join > button')).not.toBeNull();
    // Built near, and the strip form: no join span.
    const near = heldLine(42, () => {}, false, true);
    expect(near.node.textContent).toBe('Sending now');
    expect(near.node.querySelector('.held-join')).toBeNull();
    const strip = heldLine(42, () => {}, true);
    expect(strip.node.textContent).toBe('Sending in 42 sUndo');
    expect(strip.node.querySelector('.held-join')).toBeNull();
    expect(strip.node.querySelectorAll('button')).toHaveLength(1);
    expect(W13).toBe('Undone. Nothing was sent.');
  });

  it('W18: app.css holds the join rule on its own line, after the .held-line .held-undo rule', () => {
    const lines = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').split('\n');
    const base = lines.findIndex((l) => l.startsWith('.held-line .held-undo {'));
    const join = lines.indexOf('.held-line .held-join .held-undo { padding-inline-end: 0; }');
    expect(base).toBeGreaterThanOrEqual(0);
    expect(join).toBeGreaterThan(base);
  });
});
