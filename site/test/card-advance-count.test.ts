// @vitest-environment happy-dom
// Card advance: answers that need him again show as "n not recorded", a control to the oldest, a row tag on the list.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { heldPut, useIdbFactory } from '../public/app/device-key.js';
import {
  answeredNow,
  checkHeld,
  checking,
  undo,
  heldEntriesForTests,
  holdAnswer,
  keepState,
  lineFor,
  needsYou,
  resetCardLines,
  resetHoldState,
  setCoordinatorForTests,
  useHold,
} from '../public/app/answer.js';
import { runOrder } from '../public/app/model.js';
import { W37 } from '../public/app/view-held.js';
import { answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { needsYouOf, renderRun, useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';
import { renderHome } from '../public/app/view-home.js';
import { renderList } from '../public/app/view-list.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const END = '#end';
// alpha's order is v2-confirm, v2-tap; beta's v2-session, v2-check; v2-bare is in no group.
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const THIRD = 'v2-session';
const GONE = 'v2-gone';
const ORDER = runOrder(exampleDisplayV2, null);
const N = ORDER.length;
const NOT_RECORDED = '2026-12-02T21:00:00.000Z';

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
const slots = () => [{}, cardSlot, {}, holdSlot, answersSlot, {}];
/** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};
const unload = () => {
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
};
const hrefOf = (id: string, group: string | null = null) => '#/run/' + (group === null ? '' : encodeURIComponent(group) + '/') + encodeURIComponent(id);
const control = (root: ParentNode) => root.querySelector('a.run-attention') as HTMLAnchorElement | null;
const action = (end: ParentNode) => end.querySelector('.role-primary') as HTMLAnchorElement | null;
const ids = () => needsYou().map((x) => x.item);

beforeEach(() => {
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
  resetHoldState();
  resetCardState();
  resetCardLines();
  useMotion(null);
  resetPageMemory();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
  useNeedsYou(needsYou);
  useAnsweredNow(answeredNow);
});
afterEach(() => {
  useNeedsYou(needsYou);
  useAnsweredNow(answeredNow);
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

describe.each(MODES)('answers that need him again, $mode', (m: Mode) => {
  const onState = (over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode: m.mode }, ...over });
  const holdFakes = () => {
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
    setCoordinatorForTests('the coordinator');
  };
  const hold = (n: number, item: string) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));
  /** The answer's reply is a refusal with this word (the reply for the nth send), then its send at 60 s. */
  const refuse = async (n: number, item: string, word: string, send = n - 1) => {
    net.answers[send] = { status: word === 'ended' ? 409 : 422, body: { error: word } };
    expect(await hold(n, item)).toEqual({ ok: true });
    await advance(60_000);
  };
  /** The first send at 60 s and its three resends all reject; the rounds end at 103 s. */
  const roundsEnd = async () => {
    await advance(60_000);
    await advance(3_000);
    await advance(10_000);
    await advance(30_000);
  };
  /** A record written straight into the store, as an earlier load leaves it. */
  const record = (n: number, item: string, at: number) => heldPut({ id: ID(n), item, choice: 'proposed', text: 'No, email only.', at, state: 'held' });
  const row = (id: string, item: string, receiptState: string, at = NOT_RECORDED) => ({
    id,
    item,
    kind: m.tap,
    choice: 'proposed',
    text: 't',
    day: '2026-12-03',
    at,
    sessionFrom: null,
    receipt: { state: receiptState, commit: receiptState === 'landed' ? 'c'.repeat(40) : null, reason: null, at },
  });
  /** The state kept for the card's lines, as the answers slot keeps it. */
  const kept = (over: Record<string, unknown> = {}) => {
    const st = onState(over);
    keepState(st);
    return st;
  };
  /** An answer whose send was never tried: its record write is refused and the calls are gone when it would be sent. */
  const neverTried = async (n: number, item: string) => {
    idb.failNext('put');
    const p = hold(n, item);
    useHold(null);
    await p;
  };
  const head = (root: ParentNode) => root.querySelector('.run-head') as HTMLElement;
  const countOf = (root: ParentNode) => root.querySelector('.run-count')!.textContent!;
  /** The ids of each held ask the page has made, in order. */
  const askedHeld = () => net.calls.filter((c) => c.url === '/api/answers/held').map((c) => c.body.ids);

  describe('each kind, in and out', () => {
    beforeEach(() => holdFakes());

    it('a refused answer (W35) is in, at its heldAt', async () => {
      await refuse(1, ITEM, 'rev');
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['refused']);
      expect(needsYou()).toEqual([{ item: ITEM, at: T0.getTime() }]);
    });

    it("a refused answer W11 'ended' is in", async () => {
      await refuse(1, ITEM, 'ended');
      expect(lineFor(ITEM)?.confirm).toBe(true);
      expect(ids()).toEqual([ITEM]);
    });

    it('a refusal that says live is out', async () => {
      await refuse(1, ITEM, 'live');
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['refused']);
      expect(lineFor(ITEM)?.confirm).toBe(false);
      expect(lineFor(ITEM)?.line.textContent).toBe('Not delivered: this was already answered on another device Dismiss');
      expect(ids()).toEqual([]);
    });

    it('a read-back refusal is asked held: not held, it is refused as not stored, with Confirm, and counted, whether or not the blocked line could be drawn', async () => {
      kept();
      await refuse(1, ITEM, 'read-back');
      expect(askedHeld()).toEqual([[ID(1)]]);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['refused']);
      expect(lineFor(ITEM)?.line.textContent).toBe('Not delivered: the site could not store it. Confirm again. Dismiss');
      expect(lineFor(ITEM)?.confirm).toBe(true);
      expect(ids()).toEqual([ITEM]);
      // With no vocabulary to name the place, nothing differs: the same line, with Confirm, counted.
      resetHoldState();
      holdFakes();
      keepState(onState({ display: { ...exampleDisplayV2, vocab: { coordinator: 'the coordinator' } } }));
      await refuse(2, OTHER, 'read-back', 1);
      expect(lineFor(OTHER)?.line.textContent).toBe('Not delivered: the site could not store it. Confirm again. Dismiss');
      expect(ids()).toEqual([OTHER]);
    });

    it('a send never tried is held in memory for its full minute, and is out of the count', async () => {
      await neverTried(1, ITEM);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['held']);
      expect(checking(ID(1))).toBe(false);
      expect(lineFor(ITEM)?.confirm).toBe(false);
      expect(ids()).toEqual([]);
      // Its minute is whole: at 59 999 ms it is still held, with nothing sent.
      await advance(59_999);
      expect(net.calls).toHaveLength(0);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['held']);
      expect(ids()).toEqual([]);
      // At its due time, with the calls still gone, it waits to send: still out of the count, never W35.
      await advance(1);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['waiting']);
      expect(lineFor(ITEM)?.confirm).toBe(false);
      expect(ids()).toEqual([]);
    });

    it('a send whose outcome is unknown waits to send, and is out of the count through the tries', async () => {
      for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
      // Hidden at Confirm: the first send comes when the page shows again, after the minute.
      setVisibility('hidden');
      await hold(1, ITEM);
      await advance(60_000);
      setVisibility('visible');
      await advance(0);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['waiting']);
      expect(lineFor(ITEM)?.line.textContent).toBe('Waiting to send No, email only. Cancel');
      expect(checking(ID(1))).toBe(false);
      expect(ids()).toEqual([]);
      await advance(3_000);
      await advance(10_000);
      await advance(30_000);
      expect(lineFor(ITEM)?.line.textContent).toBe('Waiting to send No, email only. Cancel');
      expect(checking(ID(1))).toBe(false);
      expect(ids()).toEqual([]);
    });

    it("W31 is never made from this load's own send: it waits to send, with no Confirm, and is not counted", async () => {
      for (let i = 0; i < 8; i++) net.answers[i] = 'reject';
      await hold(1, OTHER);
      await roundsEnd();
      await advance(120_000);
      expect(lineFor(OTHER)?.line.textContent).toBe('Waiting to send Green Cancel');
      expect(lineFor(OTHER)?.confirm).toBe(false);
      expect(ids()).toEqual([]);
    });

    it("W31 with no entry (an earlier visit's record) is in, at the record's time", async () => {
      const at = T0.getTime() - 180_000;
      await record(1, ITEM, at);
      await checkHeld();
      expect(heldEntriesForTests()).toEqual([]);
      expect(lineFor(ITEM)?.confirm).toBe(true);
      expect(needsYou()).toEqual([{ item: ITEM, at }]);
    });

    it('a not-recorded receipt is in, at the answer time; picked up and done are out', async () => {
      keepState(onState({ yourAnswers: [row('r-1', ITEM, 'not-recorded')] }));
      expect(needsYou()).toEqual([{ item: ITEM, at: Date.parse(NOT_RECORDED) }]);
      keepState(onState({ yourAnswers: [row('r-1', ITEM, 'picked-up'), row('r-2', OTHER, 'landed')] }));
      expect(ids()).toEqual([]);
    });

    it("a receipt is the newest answer's: an older not-recorded one under a newer landed one is out", async () => {
      keepState(onState({ yourAnswers: [row('r-1', ITEM, 'not-recorded', '2026-12-02T20:00:00.000Z'), row('r-2', ITEM, 'landed', NOT_RECORDED)] }));
      expect(ids()).toEqual([]);
    });

    it('a not-recorded receipt under this load\'s own sent answer that the state does not yet list is out (Sent, no Confirm)', async () => {
      await hold(1, ITEM);
      await advance(60_000);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['sent']);
      keepState(onState({ yourAnswers: [row('r-old', ITEM, 'not-recorded', '2026-12-02T20:00:00.000Z')] }));
      expect(ids()).toEqual([]);
    });

    it("an item the kept state's liveAnswers holds is out, whatever else says it is in", async () => {
      await refuse(1, ITEM, 'rev');
      await record(2, OTHER, T0.getTime() - 180_000);
      await checkHeld();
      expect(ids().sort()).toEqual([ITEM, OTHER].sort());
      keepState(onState({ liveAnswers: [{ item: ITEM, at: '2026-12-02T22:01:00Z' }, { item: OTHER, at: '2026-12-02T22:01:00Z' }] }));
      expect(ids()).toEqual([]);
      keepState(onState({ liveAnswers: [{ item: THIRD, at: '2026-12-02T22:01:00Z' }], yourAnswers: [row('r-3', THIRD, 'not-recorded')] }));
      expect(ids().sort()).toEqual([ITEM, OTHER].sort());
      expect(ids()).not.toContain(THIRD);
    });

    it('a live refusal over an older not-recorded receipt is not counted', async () => {
      await refuse(1, ITEM, 'live');
      const st = kept({ yourAnswers: [row('r-old', ITEM, 'not-recorded', '2026-12-02T20:00:00.000Z')] });
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['refused']);
      expect(lineFor(ITEM)?.confirm).toBe(false);
      expect(lineFor(ITEM)?.line.textContent).toBe('Not delivered: this was already answered on another device Dismiss');
      expect(ids()).toEqual([]);
      expect(control(renderHome(st, T0))).toBeNull();
      expect(renderList(st).querySelector('.attention-tag')).toBeNull();
    });

    it('a waiting send that resolves to refused enters the count', async () => {
      net.answers[0] = 'reject';
      net.answers[1] = { status: 422, body: { error: 'rev' } };
      // Hidden at Confirm: the first send comes when the page shows again, after the minute.
      setVisibility('hidden');
      await hold(1, ITEM);
      await advance(60_000);
      setVisibility('visible');
      await advance(0);
      expect(lineFor(ITEM)?.line.textContent).toBe('Waiting to send No, email only. Cancel');
      expect(ids()).toEqual([]);
      await advance(3_000);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['refused']);
      expect(needsYou()).toEqual([{ item: ITEM, at: T0.getTime() }]);
    });

    it('a waiting send that has had a try is out of the count, and a new hold on its item is refused busy until it settles', async () => {
      for (let i = 0; i < 8; i++) net.answers[i] = 'reject';
      await hold(1, OTHER);
      await roundsEnd();
      await advance(120_000);
      expect(ids()).toEqual([]);
      expect(await hold(2, OTHER)).toEqual({ busy: true });
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['waiting']);
      expect(ids()).toEqual([]);
    });

    it('an undone latest entry over an older W31 is not counted', async () => {
      await record(1, ITEM, T0.getTime() - 180_000);
      await checkHeld();
      expect(ids()).toEqual([ITEM]);
      expect(await hold(2, ITEM)).toEqual({ ok: true });
      // The send made at Confirm settles (held at the site) before he can press Undo.
      await advance(0);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['atSite']);
      await undo(ID(2));
      await advance(0);
      expect(net.calls.filter((c) => c.url === '/api/answers/withdraw')).toHaveLength(1);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['undone']);
      expect(ids()).toEqual([]);
    });

    it('an undone latest entry over an older refused entry is not counted', async () => {
      await refuse(1, ITEM, 'rev');
      expect(ids()).toEqual([ITEM]);
      expect(await hold(2, ITEM)).toEqual({ ok: true });
      // The send made at Confirm settles (held at the site) before he can press Undo.
      await advance(0);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['refused', 'atSite']);
      await undo(ID(2));
      await advance(0);
      expect(net.calls.filter((c) => c.url === '/api/answers/withdraw')).toHaveLength(1);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['refused', 'undone']);
      expect(ids()).toEqual([]);
    });

    it('an older not-recorded receipt under a newer held entry is not counted', async () => {
      expect(await hold(1, ITEM)).toEqual({ ok: true });
      keepState(onState({ yourAnswers: [row('r-old', ITEM, 'not-recorded', '2026-12-02T20:00:00.000Z')] }));
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['held']);
      expect(ids()).toEqual([]);
    });

    it('it is oldest first, never throws and gives a fresh array each call', async () => {
      await refuse(1, OTHER, 'rev');
      await advance(1_000);
      await refuse(2, ITEM, 'rev');
      const a = needsYou();
      expect(a.map((x) => x.item)).toEqual([OTHER, ITEM]);
      expect(a[0]!.at).toBeLessThan(a[1]!.at);
      a.pop();
      expect(needsYou()).toHaveLength(2);
    });
  });

  describe('the control on a run card', () => {
    beforeEach(() => holdFakes());

    it('left + held + answered stays the total with a not-recorded card', async () => {
      await refuse(1, ITEM, 'rev');
      const st = kept({ chat: true, holds: [OTHER], liveAnswers: [{ item: THIRD, at: '2026-12-02T22:01:00Z' }] });
      const root = renderRun(st, null, ORDER[0]!, T0);
      const [left, held] = countOf(root).match(/\d+/g)!.map(Number) as [number, number];
      expect(countOf(root)).toBe(`${N - 2} left · 1 not now`);
      // The one live answer is the answered; the refused card is among the left.
      expect(left! + held! + 1).toBe(N);
      expect(control(root)?.textContent).toBe('1 not delivered');
    });

    it('it is not joined by "·" and leads to the oldest', async () => {
      await refuse(1, OTHER, 'rev');
      await advance(1_000);
      await refuse(2, ITEM, 'ended');
      const st = kept();
      const root = renderRun(st, null, THIRD, T0);
      const a = control(root)!;
      expect(a.textContent).toBe('2 not delivered');
      expect(a.getAttribute('href')).toBe(hrefOf(OTHER));
      expect(a.closest('.run-count')).toBeNull();
      expect(countOf(root)).not.toContain('not delivered');
      expect(head(root).textContent).not.toContain('· 2');
      // At the end of the head, after the progress bar.
      expect(head(root).lastElementChild).toBe(a);
      expect(head(root).querySelector('.run-bar')!.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('with one, it reads "1 not recorded"; with none, there is no control', async () => {
      await refuse(1, ITEM, 'rev');
      expect(control(renderRun(kept(), null, THIRD, T0))?.textContent).toBe('1 not delivered');
      resetHoldState();
      expect(control(renderRun(kept(), null, THIRD, T0))).toBeNull();
    });

    it('a refused answer on a held card counts', async () => {
      await refuse(1, ITEM, 'rev');
      const st = kept({ chat: true, holds: [ITEM] });
      const root = renderRun(st, null, OTHER, T0);
      expect(countOf(root)).toBe(`${N - 1} left · 1 not now`);
      expect(control(root)?.textContent).toBe('1 not delivered');
    });

    it('leaves the count when he answers it again; not when its card is drawn', async () => {
      await refuse(1, ITEM, 'rev');
      const st = kept();
      // Its card drawn: still counted.
      renderRun(st, null, ITEM, T0);
      expect(control(renderRun(st, null, THIRD, T0))?.textContent).toBe('1 not delivered');
      // He answers it again: a newer entry is the latest.
      expect(await hold(2, ITEM)).toEqual({ ok: true });
      expect(control(renderRun(st, null, THIRD, T0))).toBeNull();
      expect(ids()).toEqual([]);
    });

    it('a send whose first four tries failed is never counted: waiting, and then sent; one that keeps failing is never counted either', async () => {
      for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
      await hold(1, ITEM);
      await roundsEnd();
      // Waiting: not counted. After the next try, taken by the site: sent, not counted. It is never counted at any point.
      expect(ids()).toEqual([]);
      await advance(120_000);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['sent']);
      expect(ids()).toEqual([]);
      // The same tries with no end in sight keep waiting: never counted.
      resetHoldState();
      net = fakeFetch();
      holdFakes();
      for (let i = 0; i < 8; i++) net.answers[i] = 'reject';
      await hold(2, ITEM);
      await roundsEnd();
      await advance(120_000);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['waiting']);
      expect(ids()).toEqual([]);
    });

    it('only cards not answered count: one the drawn state lists live, or this page answered at once, is left out', async () => {
      await refuse(1, ITEM, 'rev');
      kept();
      const live = onState({ liveAnswers: [{ item: ITEM, at: '2026-12-02T22:01:00Z' }] });
      expect(ids()).toEqual([ITEM]);
      expect(control(renderRun(live, null, OTHER, T0))).toBeNull();
      // Sent by this page, not yet listed live, with a not-recorded receipt already in the state: in needsYou (its card has
      // Confirm), yet answeredNow, so the run leaves it out as it leaves out every answered card.
      resetHoldState();
      holdFakes();
      expect(await hold(2, OTHER)).toEqual({ ok: true });
      await advance(60_000);
      const st = kept({ yourAnswers: [row(ID(2), OTHER, 'not-recorded')] });
      expect(ids()).toEqual([OTHER]);
      expect(answeredNow(OTHER)).toBe(true);
      expect(control(renderRun(st, null, ITEM, T0))).toBeNull();
    });

    it('group run counts its group only, and its href keeps the group', async () => {
      await refuse(1, ITEM, 'rev');
      await advance(1_000);
      await refuse(2, THIRD, 'rev');
      // A kept display where THIRD carries ITEM's fields, so it is an answerable tap card.
      const twin = structuredClone(exampleDisplayV2);
      twin.items.find((i) => i.id === THIRD)!.fields = structuredClone(twin.items.find((i) => i.id === ITEM)!.fields);
      const st = kept({ display: twin });
      const all = renderRun(st, null, OTHER, T0);
      expect(control(all)?.textContent).toBe('2 not delivered');
      const alpha = renderRun(st, 'alpha', OTHER, T0);
      expect(control(alpha)?.textContent).toBe('1 not delivered');
      expect(control(alpha)?.getAttribute('href')).toBe(hrefOf(ITEM, 'alpha'));
      const beta = renderRun(st, 'beta', 'v2-check', T0);
      expect(control(beta)?.textContent).toBe('1 not delivered');
      expect(control(beta)?.getAttribute('href')).toBe(hrefOf(THIRD, 'beta'));
    });

    it('an item gone from the display is in none of them', async () => {
      await record(1, GONE, T0.getTime() - 180_000);
      await checkHeld();
      expect(ids()).toEqual([GONE]);
      const st = kept();
      expect(control(renderRun(st, null, OTHER, T0))).toBeNull();
      expect(renderRun(st, null, END, T0).querySelector('.run-end-title.tone-trouble')).toBeNull();
      expect(control(renderHome(st, T0))).toBeNull();
      expect(renderList(st).querySelector('.attention-tag')).toBeNull();
    });

    it('with answering off the run draws no control', async () => {
      await refuse(1, ITEM, 'rev');
      const off = { ...onState(), answering: null };
      expect(control(renderRun(off, null, OTHER, T0))).toBeNull();
    });
  });

  describe('the end screen', () => {
    beforeEach(() => holdFakes());

    it('with k > 0 shows the trouble title and Open it, and no Home', async () => {
      await refuse(1, ITEM, 'rev');
      const st = kept();
      const root = renderRun(st, null, END, T0);
      const end = root.querySelector('.run-end')!;
      expect(action(end)?.textContent).toBe('Open it');
      expect(action(end)?.getAttribute('href')).toBe(hrefOf(ITEM));
      expect(end.querySelector('a[href="#/"]')).toBeNull();
      expect(root.textContent).not.toContain('All done');
      expect(end.querySelector('.run-end-title.tone-trouble')?.textContent).toBe('1 answer needs you');
      // The face's action leads there; the head carries no control on the end screen.
      expect(root.querySelectorAll('a.run-attention')).toHaveLength(0);
      expect(control(head(root))).toBeNull();
    });

    it('with k = 0 and nothing answered it shows what is left', async () => {
      const root = renderRun(kept(), null, END, T0);
      expect(root.querySelector('.run-end-title')?.textContent).toBe(`${N} left`);
      expect(root.querySelector('a.run-attention')).toBeNull();
    });

    /** The page on the end screen, answering on, the hold plugged. */
    const onEnd = async () => {
      stateNow = onState();
      const f = await fakeDeps({ current: { session: ID(900), mode: m.mode, until: m.until }, prepareAnswers: [], signs: [] });
      f.deps.give = holdAnswer;
      f.deps.lineFor = lineFor;
      useAnswering(f.deps);
      await load(loader, () => {}, slots());
      await advance(0);
      await go(hrefOf(END));
      return app().querySelector('.run-end') as HTMLElement;
    };
    /** What the face shows: each child's tag and text, and the action's href. */
    const faceOf = (root: ParentNode) => {
      const end = root.querySelector('.run-end')!;
      return { kids: [...end.children].map((c) => c.tagName + ':' + c.textContent), href: action(end)?.getAttribute('href') ?? null };
    };

    it('end screen: a refusal while he is on it shows the trouble title and its action in place, as a router draw does', async () => {
      const face = await onEnd();
      expect(face.querySelector('.run-end-title')?.textContent).toBe(`${N} left`);
      await refuse(1, ITEM, 'rev');
      expect(app().querySelector('.run-end')).toBe(face);
      expect(action(face)?.textContent).toBe('Open it');
      expect(action(face)?.getAttribute('href')).toBe(hrefOf(ITEM));
      expect(face.querySelector('.run-end-title.tone-trouble')?.textContent).toBe('1 answer needs you');
      expect(face.querySelectorAll('a[href="#/"]')).toHaveLength(0);
      expect(app().querySelectorAll('a.run-attention')).toHaveLength(0);
      // A second, newer refusal rewrites it in place.
      await advance(1_000);
      await refuse(2, OTHER, 'ended');
      expect(face.querySelector('.run-end-title')?.textContent).toBe('2 answers need you');
      expect(action(face)?.textContent).toBe('Open the first');
      const inPlace = faceOf(app());
      expect(inPlace).toEqual(faceOf(renderRun(stateNow, null, END, T0)));
    });

    it('end screen: when the count falls to zero in place the left title takes its place', async () => {
      const face = await onEnd();
      await refuse(1, ITEM, 'rev');
      expect(action(face)?.textContent).toBe('Open it');
      await advance(1_000);
      expect(await hold(2, ITEM)).toEqual({ ok: true });
      expect(app().querySelector('.run-end')).toBe(face);
      expect(face.querySelector('.run-end-title')?.textContent).toBe(`${N - 1} left`);
      expect(action(face)?.textContent).toBe('Go to the first');
      expect(app().querySelectorAll('a.run-attention')).toHaveLength(0);
      expect(face.querySelectorAll('a[href="#/"]')).toHaveLength(0);
      expect(faceOf(app())).toEqual(faceOf(renderRun(stateNow, null, END, T0)));
    });

    it('end screen, answering off: the face is left as drawn', async () => {
      stateNow = { ...onState(), answering: null };
      await load(loader, () => {}, slots());
      await advance(0);
      await go(hrefOf(END));
      const before = faceOf(app());
      expect(before.kids.join(' ')).toContain('end of the run');
      expect(() => needsYouOf()).not.toThrow();
      expect(faceOf(app())).toEqual(before);
    });
  });

  describe('Home and the list', () => {
    beforeEach(() => holdFakes());

    it('Home hero carries it, set apart, leading to the oldest in the full run', async () => {
      await refuse(1, ITEM, 'rev');
      await advance(1_000);
      await refuse(2, OTHER, 'rev');
      const st = kept();
      const root = renderHome(st, T0);
      const a = control(root.querySelector('.hero')!)!;
      expect(a.textContent).toBe('2 not delivered');
      expect(a.getAttribute('href')).toBe(hrefOf(ITEM));
      expect(a.closest('.hero-count')).toBeNull();
      expect(root.querySelector('.hero-count')!.textContent).toBe(`${N} decisions`);
      expect(root.querySelector('.hero-count')!.textContent).not.toContain('not delivered');
    });

    it("Home's group cards carry nothing", async () => {
      await refuse(1, ITEM, 'rev');
      const root = renderHome(kept(), T0);
      expect(root.querySelectorAll('a.run-attention')).toHaveLength(1);
      expect(root.querySelector('.needs')!.querySelector('.run-attention, .attention-tag')).toBeNull();
      expect(root.querySelector('.needs')!.textContent).not.toContain('not delivered');
    });

    it("Home does not count what the state lists live, and a quiet hero carries nothing", async () => {
      await refuse(1, ITEM, 'rev');
      kept();
      const live = onState({ liveAnswers: [{ item: ITEM, at: '2026-12-02T22:01:00Z' }] });
      expect(control(renderHome(live, T0))).toBeNull();
      const quiet = onState({ display: { ...exampleDisplayV2, items: [] } });
      const root = renderHome(quiet, T0);
      expect(root.querySelector('.hero.quiet')).not.toBeNull();
      expect(control(root)).toBeNull();
    });

    it('list row tag', async () => {
      await refuse(1, ITEM, 'rev');
      const st = kept({ chat: true, holds: [ITEM] });
      const list = renderList(st);
      const tagged = [...list.querySelectorAll('.list-row')].filter((r) => r.querySelector('.attention-tag'));
      expect(tagged.map((r) => r.getAttribute('data-item'))).toEqual([ITEM]);
      const tag = tagged[0]!.querySelector('.attention-tag')!;
      expect(tag.textContent).toBe('Not delivered');
      // Beside "Not now", not in place of it.
      expect(tagged[0]!.querySelector('.held-tag')?.textContent).toBe('Not now');
    });
  });

  describe('every counted item has Confirm on its card', () => {
    /** The page on `#/` with the hold on and the card plugged. */
    const start = async (over: Record<string, unknown> = {}) => {
      stateNow = onState(over);
      const f = await fakeDeps({
        current: { session: ID(900), mode: m.mode, until: m.until },
        prepareAnswers: [ITEM, OTHER].map((id, i) => fullPreparedFor(itemById(id), m, i + 1)),
        signs: [ITEM, OTHER].map(() => 'sig'),
      });
      f.deps.give = holdAnswer;
      f.deps.lineFor = lineFor;
      useAnswering(f.deps);
      const r = await load(loader, () => {}, slots());
      await advance(0);
      return r;
    };
    /** Each counted item's run card, with Confirm on it. */
    const cardsHaveConfirm = async (expected: string[]) => {
      expect(ids().sort()).toEqual([...expected].sort());
      for (const item of ids()) {
        await go('#/');
        await go(hrefOf(item));
        expect(app().querySelector('article.run-card')?.getAttribute('data-item')).toBe(item);
        expect(app().querySelector('.answer-bar button.confirm'), 'Confirm on ' + item).not.toBeNull();
      }
    };

    it.each([
      ['a refused answer (W35)', async () => refuse2(ITEM, 'rev'), [ITEM]],
      ['a refused answer (W11)', async () => refuse2(OTHER, 'ended'), [OTHER]],
      ['W31, with no entry', async () => {
        await record2(ITEM);
      }, [ITEM]],
    ] as [string, () => Promise<void>, string[]][])('%s', async (_name, setup, expected) => {
      holdFakes();
      await start();
      await setup();
      await cardsHaveConfirm(expected);
    });

    it('a send never tried is held, so it is not counted and its card has no Confirm', async () => {
      holdFakes();
      await start();
      await neverTried(1, ITEM);
      await cardsHaveConfirm([]);
      await go('#/');
      await go(hrefOf(ITEM));
      expect(app().querySelector('.answer-bar button.confirm')).toBeNull();
    });

    it('a not-recorded receipt', async () => {
      holdFakes();
      await start({ yourAnswers: [row('r-1', ITEM, 'not-recorded')] });
      await cardsHaveConfirm([ITEM]);
    });

    it('a refused answer on a held card', async () => {
      holdFakes();
      await start({ chat: true, holds: [ITEM] });
      await refuse(1, ITEM, 'rev');
      await cardsHaveConfirm([ITEM]);
    });

    it('control leads to a held card when it is the oldest, and that card has Confirm', async () => {
      holdFakes();
      await start({ chat: true, holds: [ITEM] });
      // The held card's answer is refused first, then another card's.
      await refuse(1, ITEM, 'rev');
      await advance(1_000);
      await refuse(2, OTHER, 'rev');
      await go(hrefOf(THIRD));
      const a = control(app())!;
      expect(a.textContent).toBe('2 not delivered');
      expect(a.getAttribute('href')).toBe(hrefOf(ITEM));
      await go(a.getAttribute('href')!);
      expect(app().querySelector('article.run-card')?.getAttribute('data-item')).toBe(ITEM);
      expect(app().querySelector('.sheet-head .held-tag')).not.toBeNull();
      expect(app().querySelector('.answer-bar button.confirm')).not.toBeNull();
    });

    // Stand-ins that use this block's own helpers, defined here so the table above reads plainly.
    const refuse2 = (item: string, word: string) => refuse(1, item, word);
    const record2 = async (item: string) => {
      await record(1, item, T0.getTime() - 180_000);
      await checkHeld();
    };
  });

  describe('a draw and an in-place refresh side by side', () => {
    it('the refresh adds, rewrites and removes the head control as a router draw gives it', async () => {
      holdFakes();
      stateNow = onState();
      const f = await fakeDeps({ current: { session: ID(900), mode: m.mode, until: m.until }, prepareAnswers: [], signs: [] });
      f.deps.give = holdAnswer;
      f.deps.lineFor = lineFor;
      useAnswering(f.deps);
      await load(loader, () => {}, slots());
      await advance(0);
      await go(hrefOf(THIRD));
      const before = head(app());
      expect(control(before)).toBeNull();
      // Added in place: his answer to ITEM is refused while he is on another card.
      await refuse(1, ITEM, 'rev');
      expect(head(app())).toBe(before);
      const added1 = control(before)!;
      expect([added1.textContent, added1.getAttribute('href')]).toEqual(['1 not delivered', hrefOf(ITEM)]);
      // Rewritten in place: a second, newer refusal.
      await advance(1_000);
      await refuse(2, OTHER, 'ended');
      expect(head(app())).toBe(before);
      const rewritten = control(before)!;
      expect([rewritten.textContent, rewritten.getAttribute('href')]).toEqual(['2 not delivered', hrefOf(ITEM)]);
      expect(before.querySelectorAll('a.run-attention')).toHaveLength(1);
      // A router draw of the same card gives the same text and href.
      const live = [rewritten.textContent, rewritten.getAttribute('href')];
      await go('#/list');
      await go(hrefOf(THIRD));
      const drawn = control(head(app()))!;
      expect([drawn.textContent, drawn.getAttribute('href')]).toEqual(live);
      // Removed in place: he answers both again.
      const second = head(app());
      await advance(1_000);
      expect(await hold(3, ITEM)).toEqual({ ok: true });
      expect(head(app())).toBe(second);
      expect(control(second)?.textContent).toBe('1 not delivered');
      expect(control(second)?.getAttribute('href')).toBe(hrefOf(OTHER));
      expect(await hold(4, OTHER)).toEqual({ ok: true });
      expect(control(second)).toBeNull();
      await go('#/list');
      await go(hrefOf(THIRD));
      expect(control(head(app()))).toBeNull();
    });
  });

  describe('with no source registered', () => {
    it('no control, no hero count and no tag', async () => {
      holdFakes();
      await refuse(1, ITEM, 'rev');
      expect(ids()).toEqual([ITEM]);
      useNeedsYou(null);
      expect(needsYouOf()).toEqual([]);
      const st = kept();
      expect(control(renderRun(st, null, OTHER, T0))).toBeNull();
      expect(renderRun(st, null, END, T0).querySelector('.run-end-title.tone-trouble')).toBeNull();
      expect(renderRun(st, null, END, T0).querySelector('.run-end-title')?.textContent).toBe(`${N} left`);
      expect(control(renderHome(st, T0))).toBeNull();
      expect(renderList(st).querySelector('.attention-tag')).toBeNull();
    });

    it('a source that throws, or gives a malformed list, is no source', async () => {
      useNeedsYou(() => {
        throw new Error('broke');
      });
      expect(needsYouOf()).toEqual([]);
      useNeedsYou((() => [{ item: 5 }, null, { item: ITEM, at: 1 }]) as never);
      expect(needsYouOf()).toEqual([{ item: ITEM, at: 1 }]);
      useNeedsYou('x' as never);
      expect(needsYouOf()).toEqual([]);
    });
  });
});
