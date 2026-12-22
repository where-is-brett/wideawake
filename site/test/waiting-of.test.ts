// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, MODES, fakeFetch, fakeVisitKey, itemById, signedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, setVisibility } from './fake-answering.ts';
import { useIdbFactory } from '../public/app/device-key.js';
import {
  answerPhase,
  answeredNow,
  heldEntriesForTests,
  holdAnswer,
  resetHoldState,
  setCoordinatorForTests,
  unsettledAway,
  useHold,
} from '../public/app/answer.js';
import { runOrder } from '../public/app/model.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { heldWords, isAnswered, renderRun, useAnswerPhase, useAnsweredNow, waitingOf } from '../public/app/view-run.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const m = MODES[0]!;
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const THIRD = 'v2-check';

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const ids = (k: number) => Array.from({ length: k }, (_, i) => 'i' + (i + 1));
const stateOf = (over: Record<string, unknown> = {}) => answeringState({ answering: ANSWERING_ON, ...over });
const live = (items: string[]) => items.map((item) => ({ item, at: '2026-12-02T10:00:00Z' }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetPageMemory();
  resetHoldState();
  useIdbFactory(fakeIdb().factory as never);
});
afterEach(() => {
  useAnsweredNow(null);
  useAnswerPhase(null);
  resetHoldState();
  useHold(null);
  useIdbFactory(null);
  resetPageMemory();
  setVisibility('visible');
  vi.useRealTimers();
});

describe('waitingOf: the run\'s one count', () => {
  it('17 items, 2 live, 6 held: left 9, held 6, pending 0', () => {
    const order = ids(17);
    const st = stateOf({ chat: true, holds: order.slice(2, 8), liveAnswers: live(order.slice(0, 2)) });
    expect(waitingOf(st, order)).toEqual({ left: 9, held: 6, pending: 0, sending: 0, checking: 0, away: 0 });
  });

  it('an answered-now item the state does not list: out of left, in pending', () => {
    const order = ids(17);
    useAnsweredNow((x) => x === 'i3');
    const w = waitingOf(stateOf(), order);
    expect(w.left).toBe(16);
    expect(w.pending).toBe(1);
    expect(w.held).toBe(0);
    expect(isAnswered(stateOf(), 'i3')).toBe(true);
    expect(isAnswered(stateOf(), 'i4')).toBe(false);
  });

  it('a held and answered-now card counts once, in pending', () => {
    const order = ids(17);
    useAnsweredNow((x) => x === 'i1');
    const w = waitingOf(stateOf({ chat: true, holds: ['i1', 'i2'] }), order);
    expect(w).toEqual({ left: 15, held: 1, pending: 1, sending: 1, checking: 0, away: 0 });
  });

  it('the phase splits pending: a waiting, held or sending answer is sending, and none is checking', async () => {
    const net = fakeFetch();
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
    setCoordinatorForTests('the coordinator');
    useAnsweredNow(answeredNow, unsettledAway);
    useAnswerPhase(answerPhase);
    // The first send (at the Confirm) and its three resends fail; the second answer's send is left in flight; the third is
    // given on a hidden page, which sends nothing, so it stays held.
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    net.answers[4] = HOLD;
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    await advance(60_000);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['waiting']);
    expect(await holdAnswer(signedFor(itemById(OTHER), 'proposed', m, 2))).toEqual({ ok: true });
    await advance(0);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['waiting', 'sending']);
    setVisibility('hidden');
    expect(await holdAnswer(signedFor(itemById(THIRD), 'proposed', m, 3))).toEqual({ ok: true });
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['waiting', 'sending', 'held']);
    // No answer is ever "checking" now: a send that is waiting to be sent counts as sending.
    expect(answerPhase(ITEM)).toBe('sending');
    expect(answerPhase(OTHER)).toBe('sending');
    expect(answerPhase(THIRD)).toBe('sending');
    expect(answerPhase('v2-bare')).toBeNull();
    const w = waitingOf(stateOf(), [ITEM, OTHER, THIRD, 'v2-bare']);
    expect(w).toMatchObject({ left: 1, pending: 3, sending: 3, checking: 0 });
  });

  it('away counts a held answer whose item is not in the order, and is 0 with no plug and when the source throws', async () => {
    const net = fakeFetch();
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
    setCoordinatorForTests('the coordinator');
    net.answers[0] = HOLD;
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    const st = stateOf();
    useAnsweredNow(answeredNow, unsettledAway);
    expect(waitingOf(st, [OTHER]).away).toBe(1);
    expect(waitingOf(st, [ITEM, OTHER]).away).toBe(0);
    // No plug: the default is none, whether the second argument is absent or not a function.
    useAnsweredNow(answeredNow);
    expect(waitingOf(st, [OTHER]).away).toBe(0);
    useAnsweredNow(answeredNow, 5 as never);
    expect(waitingOf(st, [OTHER]).away).toBe(0);
    // A throw, and a figure that is not a non-negative integer.
    useAnsweredNow(answeredNow, () => {
      throw new Error('away');
    });
    expect(waitingOf(st, [OTHER]).away).toBe(0);
    useAnsweredNow(answeredNow, () => -1);
    expect(waitingOf(st, [OTHER]).away).toBe(0);
    useAnsweredNow(answeredNow, () => 1.5);
    expect(waitingOf(st, [OTHER]).away).toBe(0);
    // One call sets both, and the first argument null puts both defaults back.
    useAnsweredNow(null, () => 4);
    expect(waitingOf(st, [OTHER]).away).toBe(4);
    useAnsweredNow(null);
    expect(waitingOf(st, [OTHER]).away).toBe(0);
  });

  it('the run\'s figures are unchanged by the helper', () => {
    const base = runOrder(exampleDisplayV2, null);
    const n = base.length;
    const [a, b, c, d] = [base[0]!, base[1]!, base[2]!, base[3]!];
    useAnsweredNow((x) => x === c);
    // Two held, one listed live, one answered now: n - 2 held - 2 answered left.
    const st = stateOf({ chat: true, holds: [a, b], liveAnswers: live([d]) });
    const order = runOrder(exampleDisplayV2, null, new Set([a, b]));
    const w = waitingOf(st, order);
    expect(w).toMatchObject({ left: n - 4, held: 2, pending: 1 });
    for (const id of [...order, '#end']) {
      const root = renderRun(st, null, id, T0);
      expect(root.querySelector('.run-count')!.textContent).toBe(`${n - 4} left · ${heldWords(2)}`);
    }
    expect(heldWords(2)).toBe('2 not now');
    // Nothing held: no held part.
    expect(renderRun(stateOf(), null, base[0]!, T0).querySelector('.run-count')!.textContent).toBe(`${n - 1} left`);
  });

  it('answerPhase and unsettledAway never throw and change nothing in the hold', async () => {
    const net = fakeFetch();
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
    setCoordinatorForTests('the coordinator');
    // The send is at the Confirm; its resends at 3, 13 and 43 s fail too, so the first answer is still waiting at the minute's end.
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1));
    await advance(60_000);
    await holdAnswer(signedFor(itemById(OTHER), 'proposed', m, 2));
    const before = JSON.stringify(heldEntriesForTests());
    for (const bad of [undefined, null, 5, {}, '', 'nope', ITEM]) {
      expect(() => answerPhase(bad as never)).not.toThrow();
    }
    for (const bad of [undefined, null, 5, {}, [], [ITEM], new Set([OTHER]), 'abc']) {
      expect(() => unsettledAway(bad as never)).not.toThrow();
    }
    expect(unsettledAway(new Set())).toBe(2);
    expect(unsettledAway([ITEM])).toBe(1);
    expect(JSON.stringify(heldEntriesForTests())).toBe(before);
  });
});
