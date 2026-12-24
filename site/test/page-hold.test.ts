// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, REV, SIG, fakeFetch, fakeVisitKey, itemById, signedFor, type Mode } from './fake-hold.ts';
import { setVisibility } from './fake-answering.ts';
import { useIdbFactory } from '../public/app/device-key.js';
import { HELD_GRACE_MS, KEEPALIVE_MAX_BYTES, UNDO_MS, checkHeld, heldEntriesForTests, holdAnswer, lineFor, resetHoldState, sendHeld, setCoordinatorForTests, undo, useHold } from '../public/app/answer.js';
import { W13, heldLine, w12, w12First, w31 } from '../public/app/view-held.js';
import { W11, W35 } from '../public/app/view-confirm.js';
import { TAP_GUARD_MS } from '../public/app/model.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';

const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const PROPOSAL = 'No, email only.';
const W37_TEXT = 'No reply yet. Checking…';

let trace: string[];
let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let vk: ReturnType<typeof fakeVisitKey>;
let changed: ReturnType<typeof vi.fn>;
const settle = () => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function setup(m: Mode) {
  trace = [];
  idb = fakeIdb({ trace });
  net = fakeFetch({ trace });
  vk = fakeVisitKey(m);
  changed = vi.fn();
  resetHoldState();
  useIdbFactory(idb.factory);
  useHold({ fetcher: net.fetcher, visitKey: vk, answeringChanged: changed });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  resetHoldState();
  useIdbFactory(null);
  useHold(null);
  setVisibility('visible');
  vi.useRealTimers();
});

describe('the words', () => {
  it("the words are section 17's, exactly", () => {
    expect(w12(42)).toBe('Sending in 42 s · Undo. If your phone does not send it, this page says so when you come back.');
    expect(w12First(42)).toBe('Sending in 42 s · Undo.');
    expect(W13).toBe('Undone. Nothing was sent.');
    expect(w31('the coordinator')).toBe(
      'This dashboard does not hold this answer; the reason is unknown, and it may still have reached the record. Ask the coordinator before you answer again.',
    );
    const full = heldLine(42, () => {}, false);
    expect(full.node.textContent).toBe(w12(42));
    expect(full.node.querySelectorAll('button')).toHaveLength(1);
    expect(full.node.querySelector('button')!.textContent).toBe('Undo');
    const first = heldLine(42, () => {}, true);
    expect(first.node.textContent).toBe('Sending in 42 sUndo');
    expect(first.node.querySelectorAll('button')).toHaveLength(1);
    expect(UNDO_MS).toBe(60000);
    expect(HELD_GRACE_MS).toBe(120000);
    expect(KEEPALIVE_MAX_BYTES).toBe(65536);
  });
});

describe.each(MODES)('the hold, $mode', (m) => {
  beforeEach(() => setup(m));
  const hold = (n = 1, key = 'proposed') => holdAnswer(signedFor(itemById(ITEM), key, m, n));
  const dump = () => idb.dump('held') as any[];

  it('the record is written when the answer is held', async () => {
    const r = await hold();
    expect(r).toEqual({ ok: true });
    expect(trace).toContain('idb:put:complete');
    // The record carries the body to send, the tries made, the claim and its time, and the reason of a refusal.
    expect(dump()).toHaveLength(1);
    const { body, ...rest } = dump()[0];
    expect(rest).toEqual({ id: ID(1), item: ITEM, choice: 'proposed', text: PROPOSAL, at: T0.getTime(), state: 'held', tries: 0, claim: null, claimAt: null, reason: null });
    expect(JSON.parse(body)).toEqual({ answer: { id: ID(1), item: ITEM, kind: m.tap, choice: 'proposed', text: PROPOSAL, rev: REV, session: ID(900), signature: SIG } });
    expect(net.calls).toHaveLength(0);
  });

  it('the body sent is the signed answer, field for field, at Confirm, and not again after the 60 seconds', async () => {
    await hold();
    await settle();
    expect(net.calls).toHaveLength(1);
    await advance(60_000);
    expect(net.calls).toHaveLength(1);
    const call = net.calls[0]!;
    expect(call.url).toBe('/api/answers');
    expect(call.body).toEqual({ answer: { id: ID(1), item: ITEM, kind: m.tap, choice: 'proposed', text: PROPOSAL, rev: REV, session: ID(900), signature: SIG } });
    expect(Object.keys(call.body.answer)).toEqual(['id', 'item', 'kind', 'choice', 'text', 'rev', 'session', 'signature']);
    expect(call.init).toMatchObject({ keepalive: true, referrerPolicy: 'same-origin', credentials: 'same-origin', method: 'POST', mode: 'same-origin', redirect: 'manual', headers: { 'Content-Type': 'application/json' } });
  });

  it('a body over 64 KiB is sent without keepalive (a named residual)', async () => {
    const s = signedFor(itemById(ITEM), 'proposed', m, 1);
    const big = 'x'.repeat(KEEPALIVE_MAX_BYTES + 10);
    const answer = { ...s.answer, offers: { proposed: { ...s.answer.offers.proposed, text: big } } };
    await holdAnswer({ ...s, answer });
    await advance(60_000);
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]!.init.keepalive).toBe(false);
  });

  it('the record is claimed (made sending) before the fetch begins', async () => {
    net.answers[0] = HOLD;
    await hold();
    await settle();
    // The page's read of the store, the hold's own write, then the claim as one committed write, and the one fetch comes
    // after it: nothing else runs between, the store's reads included.
    expect(trace).toEqual(['idb:getAll:complete', 'idb:put:complete', 'idb:put:complete', 'fetch:/api/answers']);
    expect(dump()[0].state).toBe('sending');
    expect(typeof dump()[0].claim).toBe('string');
    expect(dump()[0].claim).not.toBe('');
  });

  it("the signature is held only until its send's outcome is known", async () => {
    // 1. In flight, held.
    net.answers[0] = HOLD;
    await hold();
    expect(JSON.stringify(heldEntriesForTests())).toContain(SIG);
    await settle();
    expect(net.calls).toHaveLength(1);
    expect(JSON.stringify(heldEntriesForTests())).toContain(SIG);
    // 2. A 201 or a real refusal: null in the same tick as the outcome is settled, seen from the change call made after it.
    const atOutcome = async (reply: any, outcome: 'atSite' | 'refused') => {
      setup(m);
      net.answers[0] = reply;
      const seen: { state: string; body: unknown; json: string }[] = [];
      changed.mockImplementation(() => {
        const e = heldEntriesForTests().find((x) => x.id === ID(1));
        if (e !== undefined) seen.push({ state: e.state, body: e.body, json: JSON.stringify(heldEntriesForTests()) });
      });
      await hold();
      await settle();
      if (reply === HOLD) net.release(0);
      await settle();
      const call = seen.find((s) => s.state === outcome);
      expect(call).toBeDefined();
      expect(call!.body).toBeNull();
      expect(call!.json).not.toContain(SIG);
    };
    // A 201 inside the minute is held at the site: its body goes with it.
    await atOutcome(HOLD, 'atSite');
    await atOutcome({ status: 422, body: { error: 'answer-signature' } }, 'refused');
    // 3. An unknown outcome: the answer waits, and its body is kept until a try is taken.
    setup(m);
    for (let i = 0; i < 4; i++) net.answers[i] = { status: 500, body: {} };
    const sends = () => net.calls.filter((c) => c.url === '/api/answers').length;
    await hold();
    await settle();
    expect(sends()).toBe(1);
    expect(JSON.stringify(heldEntriesForTests())).toContain(SIG);
    await advance(3_000);
    expect(sends()).toBe(2);
    expect(JSON.stringify(heldEntriesForTests())).toContain(SIG);
    await advance(10_000);
    expect(sends()).toBe(3);
    expect(JSON.stringify(heldEntriesForTests())).toContain(SIG);
    await advance(30_000);
    await settle();
    expect(sends()).toBe(4);
    expect(heldEntriesForTests().find((x) => x.id === ID(1))!.body).not.toBeNull();
    expect(JSON.stringify(heldEntriesForTests())).toContain(SIG);
    // The next try is taken by the site: the body goes.
    await advance(60_000);
    await settle();
    expect(sends()).toBe(5);
    expect(heldEntriesForTests().find((x) => x.id === ID(1))!.body).toBeNull();
    expect(JSON.stringify(heldEntriesForTests())).not.toContain(SIG);
  });

  describe('a misshapen hand-off is refused, nothing held or written', () => {
    const base = () => signedFor(itemById(ITEM), 'proposed', m, 1);
    const withAnswer = (over: Record<string, unknown>) => {
      const s = base();
      return { ...s, answer: { ...s.answer, ...over } };
    };
    const withOffer = (over: Record<string, unknown>) => {
      const s = base();
      return { ...s, answer: { ...s.answer, offers: { proposed: { ...s.answer.offers.proposed, ...over } } } };
    };
    const cases: [string, () => unknown, string][] = [
      ['no deps', base, 'unavailable'],
      ['session not an id', () => ({ ...base(), session: 's-p1' }), 'shape'],
      ['signature of 85 characters', () => ({ ...base(), signature: 'A'.repeat(85) }), 'shape'],
      ['answer id missing', () => withAnswer({ id: undefined }), 'shape'],
      ['rev not hex', () => withAnswer({ rev: 'x' }), 'shape'],
      ['kind not a kind', () => withAnswer({ kind: 'tapped' }), 'shape'],
      ['choice not a choice', () => withOffer({ choice: 'Proposed' }), 'shape'],
      ['text not a string', () => withOffer({ text: 5 }), 'shape'],
      ['key not an own key', () => ({ ...base(), key: '__proto__' }), 'shape'],
      ['item empty', () => ({ ...base(), item: '' }), 'shape'],
      ['not an object', () => null, 'shape'],
    ];
    it.each(cases)('%s', async (name, make, error) => {
      if (name === 'no deps') useHold(null);
      const r = await holdAnswer(make() as any);
      expect(r).toEqual({ error });
      expect(dump()).toEqual([]);
      expect(trace).toEqual([]);
      await advance(120_000);
      expect(net.calls).toHaveLength(0);
      expect(lineFor(ITEM)).toBeNull();
    });
  });

  it('Undo before the send discards it: the record deleted, nothing sent', async () => {
    // Nothing has been sent when the page was hidden at Confirm: the record waits, with no try.
    setVisibility('hidden');
    await hold();
    await advance(10_000);
    expect(await undo(ID(1))).toBe(true);
    expect(dump()).toEqual([]);
    await advance(120_000);
    expect(net.calls).toHaveLength(0);
    const line = lineFor(ITEM)!;
    expect(line.confirm).toBe(true);
    expect(line.line.textContent).toBe(W13);
    expect(lineFor(ITEM)!.line).toBe(line.line);
  });

  it('Undo after the site has the answer goes to cancelling: Undoing…, then a withdraw, then W13', async () => {
    await hold();
    await settle();
    expect(net.calls).toHaveLength(1);
    expect(heldEntriesForTests()[0]!.state).toBe('atSite');
    expect(lineFor(ITEM)!.line.textContent).toBe(w12(60));
    const withdraw = net.withdraw;
    withdraw[0] = HOLD;
    expect(await undo(ID(1))).toBe(true);
    await settle();
    const mid = lineFor(ITEM)!;
    expect(mid.confirm).toBe(false);
    expect(mid.line.textContent).toBe('Undoing…');
    expect(net.calls.filter((c) => c.url === '/api/answers/withdraw').map((c) => c.body)).toEqual([{ id: ID(1) }]);
    expect(dump()[0].state).toBe('cancelling');
    net.release(net.calls.length - 1);
    await settle();
    const line = lineFor(ITEM)!;
    expect(line.confirm).toBe(true);
    expect(line.line.textContent).toBe(W13);
    // Withdrawn: the record's place is taken by the withdrawn marker, at the verdict's time.
    expect(dump()).toEqual([{ id: ID(1), state: 'withdrawn', at: T0.getTime() }]);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(1);
  });

  it('Undo of a send in flight past the minute asks the site at once; nothing draws an Undo then, and that send changes nothing', async () => {
    net.answers[0] = HOLD;
    net.withdraw[0] = HOLD;
    await hold();
    await settle();
    // The send is in flight, and the clock reaches the minute's end before it settles.
    vi.setSystemTime(new Date(T0.getTime() + 60_000));
    expect(await undo(ID(1))).toBe(true);
    await settle();
    expect(net.calls.map((c) => c.url)).toEqual(['/api/answers', '/api/answers/withdraw']);
    expect(dump()[0].state).toBe('cancelling');
    const mid = lineFor(ITEM)!;
    expect(mid.confirm).toBe(false);
    expect((mid.line as HTMLElement).querySelector('button')).toBeNull();
    expect(mid.line.textContent).toBe('Undoing…');
    net.release(0);
    await settle();
    expect(lineFor(ITEM)!.line.textContent).toBe('Undoing…');
    net.release(1);
    await settle();
    expect(net.calls.map((c) => c.url)).toEqual(['/api/answers', '/api/answers/withdraw']);
    const line = lineFor(ITEM)!;
    expect(line.confirm).toBe(true);
    expect(line.line.textContent).toBe(W13);
  });

  it('a send never follows an Undo', async () => {
    // Held on a hidden page, so nothing has been sent when the Undo comes.
    setVisibility('hidden');
    await hold();
    await advance(59_999);
    expect(await undo(ID(1))).toBe(true);
    await advance(1);
    const a = await sendHeld('hidden');
    const b = await sendHeld('switch');
    expect(a).toEqual([]);
    expect(b).toEqual([]);
    expect(net.calls).toHaveLength(0);
  });

  it('Undo is guarded for 600 ms after the hold begins', async () => {
    await hold();
    await advance(TAP_GUARD_MS - 1);
    (lineFor(ITEM)!.line as HTMLElement).querySelector('button')!.click();
    await settle();
    expect(dump()).toHaveLength(1);
    expect(lineFor(ITEM)!.confirm).toBe(false);
    await advance(1);
    (lineFor(ITEM)!.line as HTMLElement).querySelector('button')!.click();
    await settle();
    expect(dump()).toEqual([{ id: ID(1), state: 'withdrawn', at: T0.getTime() + TAP_GUARD_MS }]);
    expect(lineFor(ITEM)!.line.textContent).toBe(W13);
  });

  it('while held at the site, Confirm is withheld, and the pill counts down on the same line node', async () => {
    await hold();
    await settle();
    const first = lineFor(ITEM)!;
    const second = lineFor(ITEM)!;
    expect(heldEntriesForTests()[0]!.state).toBe('atSite');
    expect(first.confirm).toBe(false);
    expect(first.line).toBe(second.line);
    expect(first.line.textContent).toBe(w12(60));
    await advance(1_500);
    expect(lineFor(ITEM)!.line).toBe(first.line);
    expect(first.line.textContent).toBe(w12(59));
    // The hold, the claim and the hold at the site each draw once.
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('while held, Confirm is withheld, with the same line node each call', async () => {
    // Held on a hidden page: nothing is sent, and the answer is only held.
    setVisibility('hidden');
    await hold();
    const first = lineFor(ITEM)!;
    const second = lineFor(ITEM)!;
    expect(first.confirm).toBe(false);
    expect(first.line).toBe(second.line);
    expect(first.line.textContent).toBe(w12(60));
    await advance(1_500);
    expect(lineFor(ITEM)!.line).toBe(first.line);
    expect(first.line.textContent).toBe(w12(59));
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('lineFor is a pure read: no call, no write, no change call', async () => {
    expect(lineFor(ITEM)).toBeNull();
    await hold();
    const calls = changed.mock.calls.length;
    const traced = trace.length;
    lineFor(ITEM);
    lineFor(ITEM);
    expect(changed.mock.calls.length).toBe(calls);
    expect(trace.length).toBe(traced);
    expect(net.calls).toHaveLength(0);
  });

  it('the line is withheld while the record is still being written', async () => {
    const release = idb.stallNext();
    const p = hold();
    await settle();
    expect(lineFor(ITEM)).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    release();
    await p;
    expect(lineFor(ITEM)!.confirm).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('an answer whose record is still being written is sent when the write commits, held at the site, and Undo withdraws it from there', async () => {
    const release = idb.stallNext();
    const p = hold();
    await settle();
    // Leaving sends nothing: only the switch does.
    expect(await sendHeld('hidden')).toEqual([]);
    const outcomes = sendHeld('switch');
    await settle();
    expect(net.calls).toHaveLength(0);
    release();
    expect(await p).toEqual({ ok: true });
    expect(await outcomes).toEqual([{ id: ID(1), item: ITEM, outcome: 'sent', error: null }]);
    expect(net.calls).toHaveLength(1);
    // Held at the site inside the minute: Undo is offered, and withdraws it from there.
    expect(heldEntriesForTests()[0]!.state).toBe('atSite');
    expect(await undo(ID(1))).toBe(true);
    await settle();
    expect(net.calls.filter((c) => c.url === '/api/answers/withdraw').map((c) => c.body)).toEqual([{ id: ID(1) }]);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(1);
    expect(lineFor(ITEM)!.line.textContent).toBe(W13);
    expect(lineFor(ITEM)!.confirm).toBe(true);
  });

  it('sendHeld sends every held answer at once and gives each outcome', async () => {
    // The send at Confirm gets no reply, so the answer waits: the switch sends it again at once, whatever its gap.
    net.answers[0] = 'reject';
    await hold();
    await advance(1_000);
    expect(net.calls).toHaveLength(1);
    const out = await sendHeld('switch');
    expect(net.calls).toHaveLength(2);
    expect(out).toEqual([{ id: ID(1), item: ITEM, outcome: 'sent', error: null }]);
    // Nothing is sent twice by the timer.
    await advance(120_000);
    expect(net.calls).toHaveLength(2);
  });

  it('sendHeld also waits for a send already under way', async () => {
    net.answers[0] = HOLD;
    await hold();
    await settle();
    let done = false;
    const p = sendHeld('switch').then((o) => {
      done = true;
      return o;
    });
    await settle();
    expect(done).toBe(false);
    net.release(0);
    expect(await p).toEqual([{ id: ID(1), item: ITEM, outcome: 'sent', error: null }]);
    expect(net.calls).toHaveLength(1);
  });

  type Row = [string, any, { outcome: string; error: string | null }, 'refused' | 'waits' | 'deleted', 'none' | 'W11' | 'W14' | 'SIGNATURE' | 'OFF' | 'UNSTORED' | 'WAITING'];
  const ROW8 = { SIGNATURE: "Not delivered: the site refused it (this phone's key did not check)", OFF: 'Not delivered: the site refused it (answering is switched off)' };
  const rows: Row[] = [
    ['201', { status: 201, body: { id: ID(1) } }, { outcome: 'sent', error: null }, 'deleted', 'none'],
    ['409 ended', { status: 409, body: { error: 'ended' } }, { outcome: 'refused', error: 'ended' }, 'refused', 'W11'],
    ['409 live', { status: 409, body: { error: 'live' } }, { outcome: 'refused', error: 'live' }, 'refused', 'W14'],
    ['422 answer-signature', { status: 422, body: { error: 'answer-signature' } }, { outcome: 'refused', error: 'answer-signature' }, 'refused', 'SIGNATURE'],
    // A 409 used is asked about the held list, which here names nothing: the site could not store it.
    ['409 used', { status: 409, body: { error: 'used' } }, { outcome: 'refused', error: 'unstored' }, 'refused', 'UNSTORED'],
    ['404 other word', { status: 404, body: { error: 'Not found' } }, { outcome: 'refused', error: 'refused' }, 'refused', 'OFF'],
    // A sign-in lapse leaves the answer waiting to send.
    ['403 origin', { status: 403, body: { refused: 'origin' } }, { outcome: 'failed', error: null }, 'waits', 'WAITING'],
    ['401', { status: 401, body: {} }, { outcome: 'failed', error: null }, 'waits', 'WAITING'],
    ['opaque redirect', { status: 0, type: 'opaqueredirect' }, { outcome: 'failed', error: null }, 'waits', 'WAITING'],
    ['500', { status: 500, body: {} }, { outcome: 'failed', error: null }, 'waits', 'WAITING'],
    ['a rejection', 'reject', { outcome: 'failed', error: null }, 'waits', 'WAITING'],
    ['no reply in time', HOLD, { outcome: 'failed', error: null }, 'waits', 'WAITING'],
  ];
  it.each(rows)('each outcome, its record and its line: %s', async (_name, reply, want, record, line) => {
    // The send goes at Confirm. Its reply is held back until the switch is waiting for it, so the outcome the switch
    // gives for it is read here too; a waiting answer is tried again with the same reply once, past the minute.
    net.answers[0] = reply;
    net.answers[1] = reply;
    let open: () => void = () => {};
    const gate = new Promise<void>((r) => {
      open = r;
    });
    let held = false;
    const fetcher = (url: string, init?: any) => {
      if (url === '/api/answers' && !held) {
        held = true;
        return gate.then(() => net.fetcher(url, init));
      }
      return net.fetcher(url, init);
    };
    useHold({ fetcher, visitKey: vk, answeringChanged: changed });
    const seen: number[] = [];
    changed.mockImplementation(() => seen.push(vk.drops.length));
    await hold();
    await settle();
    const p = sendHeld('switch');
    await settle();
    open();
    if (reply === HOLD) await advance(WRITE_TIMEOUT_MS);
    const out = await p;
    expect(out).toEqual([{ id: ID(1), item: ITEM, ...want }]);
    // A refusal keeps its record with its reason and no body; a waiting answer keeps its own; a delivered answer is held
    // at the site for its minute, with no body, and its record is deleted when the minute ends.
    expect(dump()).toEqual(
      record === 'refused'
        ? [expect.objectContaining({ id: ID(1), state: 'refused', body: null, reason: want.error })]
        : record === 'waits'
          ? [expect.objectContaining({ id: ID(1), state: 'waiting' })]
          : [expect.objectContaining({ id: ID(1), state: 'atSite', body: null })],
    );
    if (record === 'deleted') {
      expect(lineFor(ITEM)!.confirm).toBe(false);
      expect(lineFor(ITEM)!.line.textContent).toBe(w12(60));
      await advance(UNDO_MS);
      expect(dump()).toEqual([]);
    }
    if (record === 'waits') {
      // Inside the minute a waiting answer draws the pill; past it, the waiting line.
      expect(lineFor(ITEM)!.confirm).toBe(false);
      expect(lineFor(ITEM)!.line.textContent).toBe(w12(reply === HOLD ? 45 : 60));
      vi.setSystemTime(new Date(T0.getTime() + 61_000));
      await advance(3_000);
      if (reply === HOLD) await advance(WRITE_TIMEOUT_MS);
      expect(dump()).toEqual([expect.objectContaining({ id: ID(1), state: 'waiting' })]);
    }
    const got = lineFor(ITEM);
    if (line === 'none') expect(got).toBeNull();
    else if (line === 'W14') {
      // A live refusal of this load's own answer is shown where it was made, with no Confirm.
      expect(got!.confirm).toBe(false);
      expect(got!.line.textContent).toBe('Not delivered: this was already answered on another device Dismiss');
    } else if (line === 'WAITING') {
      // A send with no known outcome waits to send: his choice, Cancel, and no Confirm.
      expect(got!.confirm).toBe(false);
      expect(got!.line.textContent).toBe('Waiting to send No, email only. Cancel');
    } else {
      expect(got!.confirm).toBe(true);
      expect(got!.line.textContent).toBe((line === 'W11' ? W11 : line === 'UNSTORED' ? 'Not delivered: the site could not store it. Answer again.' : ROW8[line as 'SIGNATURE' | 'OFF']) + ' Dismiss');
    }
    expect(vk.drops).toEqual(want.error === 'ended' ? ['ended'] : []);
    // The drop of an ended visit is made before the last change call.
    if (want.error === 'ended') expect(seen[seen.length - 1]).toBe(1);
    // The in-flight set is empty again; a waiting answer is sent once more by the next switch, and is delivered.
    if (record === 'waits') expect(await sendHeld('switch')).toEqual([{ id: ID(1), item: ITEM, outcome: 'sent', error: null }]);
    expect(await sendHeld('switch')).toEqual([]);
  });

  it('with the record refused, the answer is held in memory for the full minute: sent at Confirm, held at the site, Sent at the minute end', async () => {
    idb.failNext('commit');
    expect(await hold()).toEqual({ ok: true });
    await settle();
    // Sent at Confirm, held at the site with its Undo for the whole minute.
    expect(net.calls).toHaveLength(1);
    expect((lineFor(ITEM)!.line as HTMLElement).querySelector('button')).not.toBeNull();
    await advance(59_999);
    expect(net.calls).toHaveLength(1);
    expect((lineFor(ITEM)!.line as HTMLElement).querySelector('button')).not.toBeNull();
    await advance(1);
    expect(net.calls).toHaveLength(1);
    expect(await undo(ID(1))).toBe(false);
    const line = lineFor(ITEM);
    expect(line === null || (line.confirm === false && (line.line as HTMLElement).querySelector('button') === null && !(line.line.textContent ?? '').includes('Sending in'))).toBe(true);
    expect(JSON.stringify(heldEntriesForTests())).not.toContain(SIG);
    await advance(120_000);
    expect(net.calls).toHaveLength(1);
  });

  it('a new answer to an item replaces the line of the earlier one', async () => {
    await hold(1);
    await advance(1_000);
    // Held at the site by now: Undo withdraws it from there, and W13 shows when the site says withdrawn.
    expect(await undo(ID(1))).toBe(true);
    await settle();
    expect(lineFor(ITEM)!.line.textContent).toBe(W13);
    await hold(2);
    const line = lineFor(ITEM)!;
    expect(line.confirm).toBe(false);
    expect(line.line.textContent).toBe(w12(60));
    expect(dump().map((r) => r.id)).toEqual([ID(1), ID(2)]);
    expect(dump()[0]).toEqual({ id: ID(1), state: 'withdrawn', at: T0.getTime() + 1_000 });
  });

  it('a second Confirm while the first is held at the site is told busy; after Undo the second is held', async () => {
    await hold(1);
    await settle();
    expect(heldEntriesForTests()[0]!.state).toBe('atSite');
    await advance(700);
    expect(await hold(2)).toEqual({ busy: true });
    expect(dump().map((r) => [r.id, r.state])).toEqual([[ID(1), 'atSite']]);
    expect(net.calls).toHaveLength(1);
    expect(await undo(ID(1))).toBe(true);
    await settle();
    expect(lineFor(ITEM)!.line.textContent).toBe(W13);
    expect(await hold(2)).toEqual({ ok: true });
    await settle();
    expect(net.calls.filter((c) => c.url === '/api/answers').map((c) => c.body.answer.id)).toEqual([ID(1), ID(2)]);
  });

  it('a new hold for an item supersedes the earlier one: only the second is ever sent', async () => {
    // Held on a hidden page: the first has no try, so the second takes its place.
    setVisibility('hidden');
    await hold(1);
    await advance(700);
    expect(await hold(2)).toEqual({ ok: true });
    await advance(59_300);
    expect(net.calls).toHaveLength(0);
    setVisibility('visible');
    await settle();
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]!.body.answer.id).toBe(ID(2));
    await advance(180_000);
    expect(net.calls).toHaveLength(1);
    expect(await undo(ID(1))).toBe(false);
    // The second was delivered, so its record is deleted; the first's went with the replace.
    expect(dump()).toEqual([]);
  });

  it('a superseded hold is not sent by sendHeld either, and its waiter is released', async () => {
    setVisibility('hidden');
    await hold(1);
    await hold(2);
    // A hidden page sends nothing, the switch included, and its waiter is released.
    expect(await sendHeld('switch')).toEqual([]);
    expect(net.calls).toHaveLength(0);
    // Shown, the one send goes at once, and it is the second's.
    setVisibility('visible');
    await settle();
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]!.body.answer.id).toBe(ID(2));
    expect(await sendHeld('switch')).toEqual([]);
    expect(net.calls).toHaveLength(1);
  });

  it('an Undo of the second hold sends nothing', async () => {
    setVisibility('hidden');
    await hold(1);
    await advance(700);
    await hold(2);
    await advance(700);
    expect(await undo(ID(2))).toBe(true);
    await advance(180_000);
    expect(net.calls).toHaveLength(0);
    expect(dump()).toEqual([]);
  });

  it('a repeated answer id is refused, and the first entry still sends once', async () => {
    await hold(1);
    await advance(700);
    expect(await hold(1)).toEqual({ error: 'shape' });
    expect(lineFor(ITEM)!.confirm).toBe(false);
    await advance(59_300);
    expect(net.calls).toHaveLength(1);
    await advance(180_000);
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]!.body.answer.id).toBe(ID(1));
  });

  it('a second hold while the first is still being written: only the second is ever sent, and nothing waits forever', async () => {
    const release = idb.stallNext();
    const first = hold(1);
    await settle();
    const waiting = sendHeld('switch');
    const second = hold(2);
    await settle();
    release();
    // The second is written and sent at Confirm while the first is still stalled; the first then finds the item busy
    // with a send, and holds nothing.
    expect(await first).toEqual({ busy: true });
    expect(await second).toEqual({ ok: true });
    const out = await waiting;
    // The switch reads the store first, so the hold made during its wait is collected and sent.
    expect(out.filter((o) => o.outcome === 'sent')).toEqual([{ id: ID(2), item: ITEM, outcome: 'sent', error: null }]);
    await advance(180_000);
    expect(net.calls.map((c) => c.body.answer.id)).toEqual([ID(2)]);
    // Delivered, its record is deleted.
    expect(dump()).toEqual([]);
    expect(await sendHeld('switch')).toEqual([]);
  });

  it('a superseded hold takes its record with it, even when the new record is refused', async () => {
    setVisibility('hidden');
    await hold(1);
    await advance(700);
    idb.failNext('put');
    expect(await hold(2)).toEqual({ ok: true });
    await settle();
    expect(dump()).toEqual([]);
    // The new answer is held in memory only; the first is never sent. A hidden page sends nothing at all.
    await advance(1);
    expect(net.calls).toHaveLength(0);
    await advance(59_998);
    expect(net.calls).toHaveLength(0);
    // Shown, the one send goes at once.
    setVisibility('visible');
    await settle();
    expect(net.calls.map((c) => c.body.answer.id)).toEqual([ID(2)]);
    await advance(180_000);
    expect(net.calls).toHaveLength(1);
  });

  it('a superseded write that lands late leaves no record when the new record is refused (mutation: remove the delete after a superseded write)', async () => {
    setVisibility('hidden');
    const release = idb.stallNext();
    const first = hold(1);
    await settle();
    idb.failNext('put');
    const second = hold(2);
    await settle();
    release();
    await first;
    await second;
    await settle();
    expect(dump()).toEqual([]);
    // The second, whose record was refused, is held in memory only, and a hidden page sends nothing.
    expect(net.calls).toHaveLength(0);
    await advance(59_999);
    expect(net.calls).toHaveLength(0);
    // Shown, the one send goes at once.
    setVisibility('visible');
    await settle();
    expect(net.calls.map((c) => c.body.answer.id)).toEqual([ID(2)]);
  });

  it('a throw while the send line is built still settles the send', async () => {
    await hold();
    const make = vi.spyOn(document, 'createElement').mockImplementation(() => {
      throw new Error('no node');
    });
    await advance(60_000);
    make.mockRestore();
    expect(net.calls).toHaveLength(1);
    let settled = false;
    void sendHeld('switch').then(() => {
      settled = true;
    });
    await advance(WRITE_TIMEOUT_MS + 1);
    expect(settled).toBe(true);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['sent']);
  });

  it('the own-key check: an inherited, well-formed offer is refused (mutation: remove the hasOwn line)', async () => {
    const s = signedFor(itemById(ITEM), 'proposed', m, 1);
    const offers = Object.create({ proposed: s.answer.offers.proposed });
    expect(await holdAnswer({ ...s, answer: { ...s.answer, offers } })).toEqual({ error: 'shape' });
    expect(dump()).toEqual([]);
    expect(trace).toEqual([]);
  });

  it.each(['id', 'kind', 'rev'])('an inherited answer %s is refused', async (name) => {
    const s = signedFor(itemById(ITEM), 'proposed', m, 1);
    const { [name]: value, ...rest } = s.answer as any;
    const answer = Object.assign(Object.create({ [name]: value }), rest);
    expect(await holdAnswer({ ...s, answer })).toEqual({ error: 'shape' });
    expect(dump()).toEqual([]);
  });

  it.each(['choice', 'text'])('an inherited offer %s is refused', async (name) => {
    const s = signedFor(itemById(ITEM), 'proposed', m, 1);
    const { [name]: value, ...rest } = s.answer.offers.proposed as any;
    const offer = Object.assign(Object.create({ [name]: value }), rest);
    expect(await holdAnswer({ ...s, answer: { ...s.answer, offers: { proposed: offer } } })).toEqual({ error: 'shape' });
    expect(dump()).toEqual([]);
  });

  it('a throw after the entry is registered removes it and releases its waiters', async () => {
    const real = Date.now.bind(Date);
    let n = 0;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => {
      n += 1;
      if (n === 2) throw new Error('clock');
      return real();
    });
    const r = await hold();
    spy.mockRestore();
    expect(r).toEqual({ error: 'shape' });
    expect(heldEntriesForTests()).toEqual([]);
    expect(lineFor(ITEM)).toBeNull();
    expect(await sendHeld('switch')).toEqual([]);
    await advance(120_000);
    expect(net.calls).toHaveLength(0);
  });

  it('lineFor builds nothing: no node is made when it is read, in any state', async () => {
    const make = vi.spyOn(document, 'createElement');
    const reads = () => {
      make.mockClear();
      lineFor(ITEM);
      lineFor(ITEM);
      expect(make).not.toHaveBeenCalled();
    };
    net.answers[0] = HOLD;
    await hold();
    reads();
    // Sending: the send is in flight.
    await settle();
    expect(heldEntriesForTests()[0]!.state).toBe('sending');
    reads();
    // Held at the site, in its minute.
    net.release(0);
    await settle();
    expect(heldEntriesForTests()[0]!.state).toBe('atSite');
    reads();
    // Sent, at the minute's end.
    await advance(60_000);
    expect(heldEntriesForTests()[0]!.state).toBe('sent');
    reads();
    make.mockRestore();
    // A failed send, and a refused one, read the same way.
    for (const reply of [{ status: 500, body: {} }, { status: 409, body: { error: 'used' } }, { status: 409, body: { error: 'ended' } }] as const) {
      setup(m);
      net.answers[0] = reply;
      const spy = vi.spyOn(document, 'createElement');
      await hold();
      await sendHeld('switch');
      spy.mockClear();
      lineFor(ITEM);
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it('with the record refused, the answer is held in memory, so its held line is made, with its Undo', async () => {
    // The first commit to fail is the old-shape read that comes before the write (its failure is passed over); the
    // second is the write's own.
    idb.failNext('commit');
    idb.failNext('commit');
    await hold();
    await settle();
    const got = lineFor(ITEM)!;
    expect(got.confirm).toBe(false);
    // What he sees: the held line, its Undo button, and the warning that closing the page loses the answer.
    expect(got.line.textContent).toBe(`${w12First(60)} Closing this page will lose this answer.`);
    const buttons = (got.line as HTMLElement).querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.textContent).toBe('Undo');
    expect((got.line as HTMLElement).querySelector('.held-lose')!.textContent).toBe(' Closing this page will lose this answer.');
    await advance(1_000);
    expect(lineFor(ITEM)!.line.textContent).toBe(`${w12First(59)} Closing this page will lose this answer.`);
  });

  it('the ticker stops once nothing is held (mutation: always reschedule in tick)', async () => {
    await hold();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await advance(62_000);
    expect(net.calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the timer sends it with the reason timer, once', async () => {
    await hold();
    await advance(60_000);
    expect(net.calls).toHaveLength(1);
    await advance(180_000);
    expect(net.calls).toHaveLength(1);
    expect(lineFor(ITEM)).toBeNull();
  });

  /** A second window on the same database (or the next load): a page load of its own, with memory of its own. */
  const secondWindow = () => {
    resetHoldState();
    useIdbFactory(idb.factory);
    useHold({ fetcher: net.fetcher, visitKey: vk, answeringChanged: changed });
  };

  it("another window's hold for the item takes this window's untried record with it, and its Undo then leaves the store empty", async () => {
    // Held on a hidden page, so the first record has no try.
    setVisibility('hidden');
    await hold(1);
    await advance(1_000);
    expect(dump().map((r) => r.id)).toEqual([ID(1)]);
    secondWindow();
    expect(await hold(2)).toEqual({ ok: true });
    // One answer to an item: the new hold replaces the earlier held record, in its own transaction.
    expect(dump().map((r) => r.id)).toEqual([ID(2)]);
    await advance(TAP_GUARD_MS);
    expect(await undo(ID(2))).toBe(true);
    expect(dump()).toEqual([]);
  });

  it("A's send lost, then B's answer to the item: B is told busy while A's answer waits; B's page sends A's answer, and the next load gives no W31 and holds no record", async () => {
    // Window A holds the item; its send is lost, and the answer waits.
    net.answers[0] = 'reject';
    await hold(1);
    await settle();
    expect(net.calls).toHaveLength(1);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['waiting']);
    // Window B answers the item: A's waiting answer has had a try, so nothing is held.
    secondWindow();
    expect(await hold(2)).toEqual({ busy: true });
    expect(dump().map((r) => [r.id, r.state])).toEqual([[ID(1), 'waiting']]);
    // B's page reads A's waiting answer, and sends it on its own gaps: the Worker takes it, and its record goes.
    await advance(60_000);
    expect(net.calls.filter((c) => c.url === '/api/answers').map((c) => c.body.answer.id)).toEqual([ID(1), ID(1)]);
    expect(dump()).toEqual([]);
    expect(heldEntriesForTests().map((e) => [e.id, e.state])).toEqual([[ID(1), 'sent']]);
    // The next load: nothing to ask about, and no W31.
    secondWindow();
    setCoordinatorForTests('the coordinator');
    await advance(120_000);
    await checkHeld();
    expect(net.calls.filter((c) => c.url === '/api/answers/held')).toEqual([]);
    expect(lineFor(ITEM)).toBeNull();
  });
});
