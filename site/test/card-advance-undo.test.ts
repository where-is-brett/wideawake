// @vitest-environment happy-dom
// Card advance: Undo on the strip from a run card or the run's end brings the card back; elsewhere it undoes in place.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { STRIP_UNDONE_MS, heldEntriesForTests, holdAnswer, lineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { runItemHash } from '../public/app/model.js';
import { W13 } from '../public/app/view-held.js';
import { CONFIRM_MORE, answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';


const T0 = new Date('2026-12-02T22:00:00Z');
// alpha's order is v2-confirm, v2-tap; beta's v2-session, v2-check.
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const SESSION = 'v2-session';

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
/** Listeners added to window and document, to take off again. */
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
const withHold = () => [{}, cardSlot, {}, holdSlot, {}, {}];
const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
const texts = () => strips().map((s) => s.textContent);
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  b!.dispatchEvent(new Event('click', { bubbles: true }));
};
const buttonIn = (root: Element, label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label);
const stripUndo = () => buttonIn(strips()[0]!, 'Undo');
const states = () => heldEntriesForTests().map((e) => [e.item, e.state]);
/** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
/** Goes to the hash, and waits for its hashchange and the draw it makes. */
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};
/** Presses the strip's Undo, and waits for the hashchange and the draw it makes. */
const pressMoving = async () => {
  const changed = hashChanged();
  press(stripUndo());
  await changed;
  await advance(0);
};
/** Takes the router's listeners of the loads so far off the page. */
const unload = () => {
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
};
const onState = (m: Mode) => answeringState({ answering: { ...ANSWERING_ON, mode: m.mode } });
/** The item of the card or sheet drawn, from the page itself. */
const drawnItem = () => app().querySelector('[data-item]')?.getAttribute('data-item') ?? null;
const runCount = () => app().querySelector('.run-count')?.textContent ?? null;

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
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  unload();
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(MODES)('Undo on the strip, $mode', (m) => {
  /** The hold with the test's fakes. */
  const holdFakes = () => {
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
  };
  /** Piece 7's card plugged with its fakes, giving through holdAnswer and drawing lineFor. */
  const plugCard = async (items: string[]) => {
    const f = await fakeDeps({
      current: { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: items.map((id, i) => fullPreparedFor(itemById(id), m, i + 1)),
      signs: items.map(() => SIG),
    });
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
    useAnswering(f.deps);
  };
  const holdApi = (n: number, item = ITEM) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));
  /** The page on `#/`, the hold on and the card plugged. */
  const start = async () => {
    holdFakes();
    await plugCard([ITEM, OTHER]);
    const r = await load(loader, () => {}, withHold());
    await advance(0);
    return r;
  };

  beforeEach(() => {
    stateNow = onState(m);
  });

  /** OTHER answered and held, then he is on ITEM's run card, as after a tap answer: the strip is OTHER's, guard passed. */
  const onNextCard = async (hash = '#/run/v2-tap', hidden = false) => {
    await start();
    // The run drawn once, as he reaches it; then the answer, then the next card.
    await go(hash.replace(/v2-tap$/, 'v2-confirm'));
    // A Confirm on a hidden page claims nothing (a shown page sends at once): the answer stays held on the phone.
    if (hidden) setVisibility('hidden');
    expect(await holdApi(1, OTHER)).toEqual({ ok: true });
    await advance(0);
    await go(hash);
    expect(drawnItem()).toBe(ITEM);
    expect(texts()).toHaveLength(1);
    await advance(600);
  };

  it("strip Undo on a run card moves him to that card's run hash, which shows W13 with Confirm, and the strip is empty", async () => {
    await onNextCard();
    await pressMoving();
    expect(states()).toEqual([[OTHER, 'undone']]);
    expect(location.hash).toBe('#/run/v2-confirm');
    expect(drawnItem()).toBe(OTHER);
    expect(strips()).toEqual([]);
    const line = app().querySelector('.answer-rows .held-line, .held-line');
    expect(line?.textContent).toContain(W13);
    const confirm = app().querySelector('.answer-bar button.confirm') as HTMLButtonElement | null;
    expect(confirm?.textContent).toBe('Confirm “Green”…');
    expect(confirm?.disabled).toBe(false);
    // The card speaks, so the strip stays empty past W13's time too.
    await advance(STRIP_UNDONE_MS);
    expect(strips()).toEqual([]);
  });

  it("the group's prefix is kept, as href builds it", async () => {
    await onNextCard('#/run/alpha/v2-tap');
    await pressMoving();
    expect(states()).toEqual([[OTHER, 'undone']]);
    expect(location.hash).toBe('#/run/alpha/v2-confirm');
    expect(drawnItem()).toBe(OTHER);
    expect(strips()).toEqual([]);
  });

  it('the counter rises at once', async () => {
    await onNextCard();
    const before = runCount();
    expect(before).toMatch(/^4 left/);
    await pressMoving();
    expect(drawnItem()).toBe(OTHER);
    expect(runCount()).toMatch(/^5 left/);
  });

  it('from the end screen it moves to the last card', async () => {
    await start();
    await go('#/run/alpha/v2-tap');
    expect(await holdApi(1, ITEM)).toEqual({ ok: true });
    await advance(0);
    await go('#/run/alpha/%23end');
    expect(app().querySelector('.run-end')).not.toBeNull();
    expect(texts()).toHaveLength(1);
    await advance(600);
    await pressMoving();
    expect(states()).toEqual([[ITEM, 'undone']]);
    expect(location.hash).toBe('#/run/alpha/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    expect(strips()).toEqual([]);
  });

  describe.each([
    ['the confirm screen', '#/confirm/v2-confirm/proposed'],
    ['the list', '#/list'],
    ['a sheet', '#/item/v2-session'],
    ['Your answers', '#/answers'],
    ['Home', '#/'],
  ])('on %s', (_name, screen) => {
    it('it undoes in place and the strip reads W13 for 3 s', async () => {
      await start();
      // A run was drawn before: leaving it must not make the Undo move.
      await go('#/run/v2-tap');
      expect(await holdApi(1, ITEM)).toEqual({ ok: true });
      await advance(0);
      await go(screen);
      expect(texts()).toHaveLength(1);
      await advance(600);
      press(stripUndo());
      await advance(0);
      expect(states()).toEqual([[ITEM, 'undone']]);
      expect(location.hash).toBe(screen);
      expect(texts()).toEqual([W13]);
      await advance(STRIP_UNDONE_MS - 1);
      expect(texts()).toEqual([W13]);
      await advance(1);
      expect(strips()).toEqual([]);
      expect(location.hash).toBe(screen);
    });
  });

  it("strip Undo for an item outside this run's order undoes in place", async () => {
    await start();
    await go('#/run/v2-tap');
    expect(await holdApi(1, ITEM)).toEqual({ ok: true });
    await advance(0);
    // Another group's run: ITEM is alpha's, this run is beta's.
    await go('#/run/beta/v2-session');
    expect(drawnItem()).toBe('v2-session');
    expect(texts()).toHaveLength(1);
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone']]);
    expect(location.hash).toBe('#/run/beta/v2-session');
    expect(drawnItem()).toBe('v2-session');
    expect(texts()).toEqual([W13]);
    await advance(STRIP_UNDONE_MS);
    expect(strips()).toEqual([]);
  });

  it('a refused undo (already sending) moves nothing', async () => {
    // Confirm sends at once and the first four tries fail (at +0, +3, +13 and +43 s): the fifth, at +103 s, is the first
    // after the minute, and it is left unanswered, so the answer is sending when he presses the strip's old Undo.
    net.answers.push('reject', 'reject', 'reject', 'reject', HOLD);
    await onNextCard();
    const undoButton = stripUndo()!;
    await advance(103_000);
    expect(states()).toEqual([[OTHER, 'sending']]);
    press(undoButton);
    await advance(0);
    expect(states()).toEqual([[OTHER, 'sending']]);
    expect(location.hash).toBe('#/run/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    expect(texts()).not.toContain(W13);
  });

  it('a strip Undo on an entry already undone moves nothing', async () => {
    await onNextCard();
    const stale = stripUndo()!;
    // The earlier answer is undone from its own sheet's line, so the strip it was on is gone.
    await go('#/item/v2-confirm');
    press(buttonIn(app().querySelector('.held-line')!, 'Undo'));
    await advance(0);
    expect(states()).toEqual([[OTHER, 'undone']]);
    await go('#/run/v2-tap');
    expect(strips()).toEqual([]);
    await advance(600);
    press(stale);
    await advance(0);
    expect(states()).toEqual([[OTHER, 'undone']]);
    expect(location.hash).toBe('#/run/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    expect(strips()).toEqual([]);
  });

  it("after the moving strip Undo the card speaks: going Home within 3 s shows no strip", async () => {
    await onNextCard();
    await pressMoving();
    expect(location.hash).toBe('#/run/v2-confirm');
    await go('#/');
    expect(strips()).toEqual([]);
    await advance(STRIP_UNDONE_MS);
    expect(strips()).toEqual([]);
  });

  it('a hung record delete: W13 comes only after the commit, so none is shown, and nothing is told as taken back', async () => {
    await onNextCard('#/run/v2-tap', true);
    idb.stallNext();
    press(stripUndo());
    await advance(0);
    // Undo waits for the store: nothing is taken back, and he is not moved.
    expect(states()).toEqual([[OTHER, 'held']]);
    expect(location.hash).toBe('#/run/v2-tap');
    expect(texts()).not.toContain(W13);
    // The wait is bounded; when it ends the answer is still held, and W13 was never shown.
    await advance(WRITE_TIMEOUT_MS);
    expect(states()).toEqual([[OTHER, 'held']]);
    expect(location.hash).toBe('#/run/v2-tap');
    expect(texts()).not.toContain(W13);
    // The record is still held, so the line says only that Undo did not work, and nothing was sent.
    expect(app().textContent).toContain('Undo did not work. Try again.');
    expect(app().textContent).not.toContain('already being sent');
    expect(net.calls.filter((c) => c.url === '/api/answers')).toEqual([]);
  });

  it.each([
    ['failed', () => idb.failNext('delete')],
  ])('a failed record delete (%s): the card he was moved to shows W13 with Confirm, and nothing is sent', async (_how, spoil) => {
    // Held on the phone (a hidden Confirm claims nothing), so its Undo is the record's delete, as this case pins.
    await onNextCard('#/run/v2-tap', true);
    spoil();
    await pressMoving();
    expect(states()).toEqual([[OTHER, 'undone']]);
    expect(location.hash).toBe('#/run/v2-confirm');
    expect(drawnItem()).toBe(OTHER);
    expect(app().querySelector('.held-line')?.textContent).toContain(W13);
    const confirm = app().querySelector('.answer-bar button.confirm') as HTMLButtonElement | null;
    expect(confirm?.textContent).toBe('Confirm “Green”…');
    expect(confirm?.disabled).toBe(false);
    expect(strips()).toEqual([]);
    // Shown again, so a send would go: still none.
    setVisibility('visible');
    await advance(120_000);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toEqual([]);
    expect(strips()).toEqual([]);
  });

  /** ITEM's Confirm in flight on a stalled write; OTHER and SESSION are held (SESSION the later, so the strip is its). Gives the write's release. */
  const confirmInFlight = async () => {
    await start();
    await go('#/run/v2-confirm');
    expect(await holdApi(1, OTHER)).toEqual({ ok: true });
    // SESSION is held on the strip (ids that collide with no prepared answer).
    expect(await holdApi(11, SESSION)).toEqual({ ok: true });
    await advance(0);
    await go('#/run/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    await advance(600);
    const release = idb.stallNext();
    press(app().querySelector('.answer-bar button.confirm'));
    await advance(0);
    expect((app().querySelector('.answer-bar button.confirm') as HTMLButtonElement | null)?.disabled).toBe(true);
    return release;
  };

  it('while a Confirm is pending on the card, a strip Undo is in place', async () => {
    await start();
    await go('#/run/v2-confirm');
    expect(await holdApi(1, OTHER)).toEqual({ ok: true });
    await advance(0);
    await go('#/run/v2-tap');
    await advance(600);
    const release = idb.stallNext();
    press(app().querySelector('.answer-bar button.confirm'));
    await advance(0);
    // OTHER was sent at its Confirm, so the site holds it: held at the site, drawn as held.
    expect(states()).toEqual([[OTHER, 'atSite'], [ITEM, 'writing']]);
    // A write counts as answered, so the count reads one lower.
    expect(runCount()).toMatch(/^3 left/);
    press(stripUndo());
    await advance(0);
    expect(location.hash).toBe('#/run/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    expect(states()).toEqual([[OTHER, 'undone'], [ITEM, 'writing']]);
    expect(texts()).toEqual([W13]);
    expect(runCount()).toMatch(/^4 left/);
    const moved = hashChanged();
    release();
    await moved;
    await advance(0);
    expect(location.hash).not.toBe('#/run/v2-tap');
    // W13 goes, and ITEM's hold, now the latest, shows its Undo, guarded 600 ms from then.
    await advance(STRIP_UNDONE_MS + 600);
    expect(texts()[0]).toContain('Sending "Green" for "Should the form ask for a phone number?" in');
    // Confirm no longer in flight: this strip Undo moves him.
    const changed = hashChanged();
    press(stripUndo());
    await changed;
    await advance(0);
    expect(location.hash).toBe('#/run/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    expect(states()).toEqual([[OTHER, 'undone'], [ITEM, 'undone']]);
  });

  it('Confirm in flight on the last card, then Next to the end screen: a strip Undo moves him back', async () => {
    await start();
    await go('#/run/alpha/v2-confirm');
    expect(await holdApi(1, OTHER)).toEqual({ ok: true });
    await advance(0);
    await go('#/run/alpha/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    await advance(600);
    const release = idb.stallNext();
    press(app().querySelector('.answer-bar button.confirm'));
    await advance(0);
    expect((app().querySelector('.answer-bar button.confirm') as HTMLButtonElement | null)?.disabled).toBe(true);
    // Next, with Confirm still in flight, goes to alpha's end screen, which draws no card.
    expect(app().querySelector('a.run-next')?.getAttribute('href')).toBe('#/run/alpha/%23end');
    await go('#/run/alpha/%23end');
    expect(app().querySelector('.run-end')).not.toBeNull();
    expect(texts()).toHaveLength(1);
    await advance(600);
    const changed = hashChanged();
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[OTHER, 'undone'], [ITEM, 'writing']]);
    expect(location.hash).toBe('#/run/alpha/v2-confirm');
    await changed;
    await advance(0);
    expect(drawnItem()).toBe(OTHER);
    expect(strips()).toEqual([]);
    release();
    await advance(0);
  });

  it('the count refresh equals a router draw', async () => {
    const release = await confirmInFlight();
    press(stripUndo());
    await advance(0);
    const inPlace = runCount();
    expect(inPlace).toMatch(/^3 left/);
    // A router draw from the same state and hash, which builds the head afresh.
    const before = app().querySelector('.run-count');
    window.dispatchEvent(new Event('hashchange'));
    await advance(0);
    expect(app().querySelector('.run-count')).not.toBe(before);
    expect(runCount()).toBe(inPlace);
    release();
    await advance(0);
  });

  it('Confirm still records after a strip Undo in place', async () => {
    // The fake's ids ask is answered in the order the cards open: OTHER's card first, then ITEM's.
    holdFakes();
    const f = await fakeDeps({
      current: { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: [fullPreparedFor(itemById(OTHER), m, 1), fullPreparedFor(itemById(ITEM), m, 2)],
      signs: [SIG, SIG],
    });
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
    useAnswering(f.deps);
    await load(loader, () => {}, withHold());
    await advance(0);
    await go('#/run/v2-confirm');
    // SESSION is held on the strip (ids that collide with no prepared answer).
    expect(await holdApi(11, SESSION)).toEqual({ ok: true });
    await advance(0);
    await go('#/run/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    await advance(600);
    const release = idb.stallNext();
    press(app().querySelector('.answer-bar button.confirm'));
    await advance(0);
    expect(texts()).toHaveLength(1);
    press(stripUndo());
    await advance(700);
    expect(states()).toEqual([[SESSION, 'undone'], [ITEM, 'writing']]);
    expect(location.hash).toBe('#/run/v2-tap');
    release();
    await advance(1_000);
    // Each Confirm sends at once: ITEM's is held at the site for its minute, then Sent.
    expect(states()).toEqual([[SESSION, 'undone'], [ITEM, 'atSite']]);
    await advance(60_000);
    expect(states()).toEqual([[SESSION, 'undone'], [ITEM, 'sent']]);
    // SESSION's answer was sent at its Confirm and withdrawn by the Undo; ITEM's is the one sent after it.
    const sent = net.calls.filter((c) => c.url === '/api/answers');
    expect(sent).toHaveLength(2);
    expect(sent[0]!.body.answer.id).toBe(ID(11));
    expect(net.calls.filter((c) => c.url === '/api/answers/withdraw')).toHaveLength(1);
    const offer = fullPreparedFor(itemById(ITEM), m, 2).offers.proposed!;
    expect(sent[1]!.body.answer.id).toBe(ID(2));
    expect(sent[1]!.body.answer.item).toBe(ITEM);
    expect(sent[1]!.body.answer.choice).toBe(offer.choice);
    // One ids ask per card opened, no session prepared again, one signature (of ITEM's own hash), one answer sent.
    expect(f.log.filter((l) => l === 'prepareAnswer')).toHaveLength(2);
    expect(f.log.filter((l) => l === 'prepare')).toHaveLength(0);
    expect(f.log.filter((l) => l.startsWith('sign:'))).toEqual(['sign:' + offer.hash]);
  });

  it('no run drawn yet: strip Undo on Home or the list undoes in place', async () => {
    // A fresh copy of the run view, which has drawn nothing: it does not even read the hash.
    vi.resetModules();
    const readHash = vi.fn();
    vi.doMock('../public/app/model.js', async (orig) => ({ ...(await orig<any>()), runItemHash: readHash }));
    const fresh = await import('../public/app/view-run.js');
    const confirm = await import('../public/app/view-confirm.js');
    vi.doUnmock('../public/app/model.js');
    const moved = vi.fn();
    confirm.useAdvanced(moved);
    location.hash = '#/run/v2-tap';
    expect(fresh.stripUndoMove(OTHER)).toBe(false);
    expect(readHash).not.toHaveBeenCalled();
    expect(moved).not.toHaveBeenCalled();
    expect(location.hash).toBe('#/run/v2-tap');
    // On the page itself, from Home and from the list: neither is a run hash, so the Undo is in place (the check
    // in the hold; the run view's own answer is the unit half above).
    for (const screen of ['#/', '#/list']) {
      resetHoldState();
      resetCardState();
      resetCardLines();
      idb = fakeIdb();
      useIdbFactory(idb.factory);
      net = fakeFetch();
      vi.stubGlobal('fetch', net.fetcher);
      document.body.replaceChildren(h('main', null));
      document.body.firstElementChild!.id = 'app';
      await go('#/');
      await start();
      await go(screen);
      expect(await holdApi(1, ITEM)).toEqual({ ok: true });
      await advance(600);
      expect(texts()).toHaveLength(1);
      press(stripUndo());
      await advance(0);
      expect(states()).toEqual([[ITEM, 'undone']]);
      expect(location.hash).toBe(screen);
      expect(texts()).toEqual([W13]);
      await advance(STRIP_UNDONE_MS);
      expect(strips()).toEqual([]);
    }
  });
});

describe('runItemHash reads a hand-typed hash safely', () => {
  const state = answeringState();
  it('gives null for a bad escape, in the group or the item part, and never throws', () => {
    expect(runItemHash(state, '#/run/%E0%A4%A', ITEM)).toBeNull();
    expect(runItemHash(state, '#/run/%E0%A4%A/v2-tap', ITEM)).toBeNull();
    expect(runItemHash(state, '#/run/alpha/%E0%A4%A', ITEM)).toBeNull();
    expect(runItemHash(state, '#/run/alpha/%E0%A4%A', 'v2-confirm')).toBeNull();
  });
  it('never gives a card that is not in the run the hash names', () => {
    expect(runItemHash(state, '#/run/beta/v2-session', ITEM)).toBeNull();
    expect(runItemHash(state, '#/run/nogroup/v2-tap', ITEM)).toBeNull();
    expect(runItemHash(state, '#/run/alpha/v2-session', 'v2-session')).toBeNull();
    expect(runItemHash(state, '#/run/alpha/v2-session', ITEM)).toBe('#/run/alpha/v2-tap');
  });
});
