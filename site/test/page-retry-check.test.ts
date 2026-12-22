// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, itemById, signedFor, type FetchEntry, type Mode } from './fake-hold.ts';
import { setVisibility } from './fake-answering.ts';
import { heldPut, useIdbFactory } from '../public/app/device-key.js';
import { HELD_ASK_MAX, checkHeld, checking, heldEntriesForTests, holdAnswer, lineFor, resetHoldState, sendHeld, setCoordinatorForTests, useHold } from '../public/app/answer.js';
import { W35 } from '../public/app/view-confirm.js';
import { w31 } from '../public/app/view-held.js';

const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const ASKED = '/api/answers/held';
const FAIL: FetchEntry = { status: 500, body: {} };
const TEN_MIN = 600_000;

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let changed: ReturnType<typeof vi.fn>;
let vk: ReturnType<typeof fakeVisitKey>;
const settle = () => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

const asks = () => net.calls.filter((c) => c.url === ASKED);
const askedIds = () => asks().map((c) => c.body.ids);
const states = () => heldEntriesForTests().map((e) => e.state);
const stored = () => (idb.dump('held') as { id: string; state: string }[]).map((r) => [r.id, r.state]);

function setup(m: Mode) {
  idb = fakeIdb();
  net = fakeFetch();
  changed = vi.fn();
  vk = fakeVisitKey(m);
  resetHoldState();
  useIdbFactory(idb.factory);
  useHold({ fetcher: net.fetcher, visitKey: vk, answeringChanged: changed });
  setCoordinatorForTests('the coordinator');
}

/** A record written straight into the store, as an earlier load or another window leaves it. */
function record(n: number, item: string, at: number, state: 'held' | 'sending' = 'sending') {
  return heldPut({ id: ID(n), item, choice: 'proposed', text: 'No, email only.', at, state });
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

describe.each(MODES)('the check after the rounds, $mode', (m) => {
  beforeEach(() => setup(m));
  const hold = (n = 1, item = ITEM) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));
  /**
   * Holds, and sends at once (Confirm sends), then moves the clock to the minute's end: the pending retry timers keep
   * their relative delays, so the tries run on the same clock times as when the first send was made at the minute's end.
   */
  const holdLate = async (n = 1, item = ITEM) => {
    const r = await hold(n, item);
    vi.setSystemTime(new Date(T0.getTime() + 60_000));
    await settle();
    return r;
  };
  /** The first send (made at Confirm, the clock then at T0 + 60 s) and its three resends all reject: the last try begins at T0 + 103_000. */
  const roundsEnd = async () => {
    await advance(3_000);
    await advance(10_000);
    await advance(30_000);
  };

  it('checkHeld never asks about an own waiting entry', async () => {
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    await holdLate(1, ITEM);
    // 1. The tries end with the fourth at T0 + 103_000; the answer waits.
    await roundsEnd();
    // 2. A record from another load, old enough, is asked at T0 + 200_000; ID(1) is not asked.
    await record(2, OTHER, T0.getTime() + 10_000);
    await advance(97_000);
    await checkHeld();
    expect(askedIds()).toEqual([[ID(2)]]);
    // 3. At T0 + 223_000, ID(1) is still not asked.
    await advance(23_000);
    expect(askedIds()).toEqual([[ID(2)]]);
  });

  it('a waiting answer is retried every 60 s while visible, with no ask, and at once when shown again', async () => {
    for (let i = 0; i < 12; i++) net.answers[i] = 'reject';
    await holdLate(1, ITEM);
    await roundsEnd();
    // 1. Tries at T0 + 60, 63, 73 and 103 s; then every 60 s: T0 + 163, 223 and 283 s.
    await advance(180_000);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(7);
    // 2. Hidden at T0 + 300_000: no try at T0 + 343_000.
    await advance(17_000);
    setVisibility('hidden');
    await advance(43_000);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(7);
    // 3. Visible: the answer is tried at once.
    setVisibility('visible');
    await advance(1);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(8);
    expect(askedIds()).toEqual([]);
  });

  it('Fix B after the rounds: named by the scheduled check → sent, W37 goes', async () => {
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    net.held[3] = { status: 200, body: { held: [ID(1)] } };
    await holdLate(1, ITEM);
    await roundsEnd();
    await advance(120_000);
    expect(states()).toEqual(['sent']);
    expect(lineFor(ITEM)).toBeNull();
  });

  it('Fix B drops the body: it goes with the sent outcome, and not before', async () => {
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    await holdLate(1, ITEM);
    await roundsEnd();
    // Read in the same tick as each change call.
    const seen: { body: string | null; state: string; json: string }[] = [];
    changed.mockImplementation(() => {
      const e = heldEntriesForTests().find((e) => e.id === ID(1))!;
      seen.push({ body: e.body, state: e.state, json: JSON.stringify(heldEntriesForTests()) });
    });
    await advance(120_000);
    // The minute's end (T0 + 120 s on the clock) redraws the waiting line, the body kept. Then the try at T0 + 163 s:
    // the claim draws the sending line with the body kept, then the 201 draws sent with none.
    expect(seen.map((s) => s.state)).toEqual(['waiting', 'sending', 'sent']);
    expect(seen[0]!.body).not.toBeNull();
    expect(seen[1]!.body).not.toBeNull();
    expect(seen[2]!.body).toBeNull();
    expect(seen[2]!.json).not.toContain(SIG);
  });

  it("Fix C's own-page case: a later answer to the item recorded → this page's own waiting entry, tried again, is told 409 live: the Not delivered line and no Confirm, its record kept", async () => {
    // 1. Window A's send fails and it waits; its tries run out the first four answers.
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    // 2. B answered the item and the Worker holds it, so A's next try is told live.
    net.answers[4] = { status: 409, body: { error: 'live' } };
    await holdLate(1, ITEM);
    // These two calls make B's write a second window's, so it cannot delete A's own record.
    useIdbFactory(idb.factory);
    await record(2, ITEM, Date.now());
    useIdbFactory(idb.factory);
    await advance(3_000);
    await advance(10_000);
    await advance(30_000);
    changed.mockClear();
    // 3. The next try, at T0 + 163 s, is refused live.
    await advance(120_000);
    // 4. A's line is "Not delivered" with no Confirm: not the waiting line and not W35.
    expect(lineFor(ITEM)?.confirm).toBe(false);
    expect(lineFor(ITEM)?.line.textContent).toBe('Not delivered: this was already answered on another device Dismiss');
    // 5. A's record is kept, refused, with B's; the change was told.
    await settle();
    expect(stored().sort()).toEqual([[ID(1), 'refused'], [ID(2), 'sending']]);
    // The minute's end redraws the waiting line, the try's claim draws the sending line, and the refusal draws its own: three.
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('checking() is never true: an answer with no known outcome waits to send', async () => {
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    await hold(1, ITEM);
    await advance(60_000);
    expect(checking(ID(1))).toBe(false);
    await advance(3_000);
    expect(checking(ID(1))).toBe(false);
    await advance(10_000);
    await advance(30_000);
    expect(checking(ID(1))).toBe(false);
    await advance(119_999);
    expect(checking(ID(1))).toBe(false);
    await advance(1);
    expect(checking(ID(1))).toBe(false);
  });

  it('a reset during the tries leaves no timer, and nothing more is sent', async () => {
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    await holdLate(1, ITEM);
    await roundsEnd();
    const made = net.calls.length;
    resetHoldState();
    expect(vi.getTimerCount()).toBe(0);
    await advance(TEN_MIN);
    expect(net.calls).toHaveLength(made);
  });

  it('sendHeld sends a waiting answer once more, with no ask', async () => {
    for (let i = 0; i < 3; i++) net.answers[i] = FAIL;
    await holdLate(1, ITEM);
    // The retry at T0 + 63_000: no ask, a resend that fails.
    await advance(3_000);
    // sendHeld at T0 + 64_000: its resend fails too.
    await advance(1_000);
    expect(await sendHeld('switch')).toEqual([{ id: ID(1), item: ITEM, outcome: 'failed', error: null }]);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(3);
    // The answer still waits and goes again on its own gaps; nothing is ever asked.
    await advance(TEN_MIN);
    expect(askedIds()).toEqual([]);
    expect(states()).toEqual(['sent']);
  });

  it('the visit key gone does not stop the tries: the stored answer is sent, with no ask', async () => {
    net.answers[0] = FAIL;
    await hold(1, ITEM);
    await advance(61_000);
    vk.drop('switch');
    // The retry at T0 + 63_000 sends the stored body; the site says whether the session ended.
    await advance(2_000);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(2);
    expect(states()).toEqual(['sent']);
    await advance(TEN_MIN);
    expect(askedIds()).toEqual([]);
  });

  it('a hold on an item whose answer is being sent is refused busy: nothing supersedes it, nothing is asked', async () => {
    for (let i = 0; i < 3; i++) net.answers[i] = FAIL;
    // The fourth try is still out when a new answer to the item is held.
    net.answers[3] = HOLD;
    await hold(1, ITEM);
    await roundsEnd();
    await advance(1_000);
    expect(await hold(2, ITEM)).toEqual({ busy: true });
    await advance(TEN_MIN);
    expect(askedIds()).toEqual([]);
    // Only ID(1) is ever sent: its four tries, the fourth hung until T0 + 118 s, then the fifth a minute on, which is delivered.
    expect(net.calls.filter((c) => c.url === '/api/answers').map((c) => c.body.answer.id)).toEqual(Array(5).fill(ID(1)));
    expect(states()).toEqual(['sent']);
  });

  it('two waiting answers are tried on their own gaps, and nothing is asked', async () => {
    for (let i = 0; i < 8; i++) net.answers[i] = 'reject';
    // Each is sent at its Confirm. ID(1)'s tries: T0, 3, 13, 43 s, then every 60 s. ID(2)'s: T0 + 30, 33, 43, 73 s, then every 60 s.
    const times: [number, string][] = [];
    useHold({
      fetcher: (url: string, init?: any) => {
        if (url === '/api/answers') times.push([Date.now() - T0.getTime(), JSON.parse(init.body).answer.id]);
        return net.fetcher(url, init);
      },
      visitKey: vk,
      answeringChanged: changed,
    });
    await hold(1, ITEM);
    await advance(30_000);
    await hold(2, OTHER);
    await advance(192_999);
    expect(askedIds()).toEqual([]);
    expect(times.length).toBe(10);
    await advance(1);
    expect(askedIds()).toEqual([]);
    // Each answer is tried on its own gaps, and the later one pushes the earlier one back by nothing.
    expect(times.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1))).toEqual([
      [0, ID(1)], [3_000, ID(1)], [13_000, ID(1)], [30_000, ID(2)], [33_000, ID(2)], [43_000, ID(1)], [43_000, ID(2)],
      [73_000, ID(2)], [103_000, ID(1)], [133_000, ID(2)],
    ]);
    // (The eight answers that fail are used up by the fourth try of each; the fifth, at T0 + 103 and 133 s, are delivered.)
    expect(states()).toEqual(['sent', 'sent']);
  });

  it("an answer held during the switch's wait, whose put fails, is held in memory and sent when due, with no ask", async () => {
    // sendHeld's wait is stalled on the first answer's send.
    net.answers[0] = HOLD;
    net.answers[1] = FAIL;
    await hold(1, ITEM);
    const p = sendHeld('switch');
    await settle();
    // A second answer, to another item, held during the wait: its put fails, so it is held in memory for its minute.
    idb.failNext('put');
    await hold(2, OTHER);
    await settle();
    net.release(0);
    await p;
    // The second was sent at its Confirm, from memory, and failed (the answers queue); its retry is due 3 s on.
    expect(net.calls.filter((c) => c.url === '/api/answers').map((c) => c.body.answer.id)).toEqual([ID(1), ID(2)]);
    await advance(2_999);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(2);
    await advance(1);
    expect(net.calls.filter((c) => c.url === '/api/answers').map((c) => c.body.answer.id)).toEqual([ID(1), ID(2), ID(2)]);
    await advance(TEN_MIN);
    expect(askedIds()).toEqual([]);
  });

  /** An answer whose record write is refused: held in memory; its send at Confirm (the clock then moved to T0 + 60 s) and its three retries reject, the last try at T0 + 103_000. */
  const noRecordRoundsEnd = async () => {
    for (let i = 0; i < 8; i++) net.answers[i] = 'reject';
    idb.failNext('put');
    await holdLate(1, ITEM);
    await advance(3_000);
    await advance(10_000);
    await advance(30_000);
  };

  it('a no-record own entry is sent at Confirm from memory, then waits to send, and is never asked about', async () => {
    for (let i = 0; i < 8; i++) net.answers[i] = 'reject';
    idb.failNext('put');
    await hold(1, ITEM);
    await settle();
    expect(net.calls).toHaveLength(1);
    expect(states()).toEqual(['waiting']);
    // Its first retry is 3 s after the send.
    await advance(2_999);
    expect(net.calls).toHaveLength(1);
    await advance(1);
    expect(net.calls).toHaveLength(2);
    expect(states()).toEqual(['waiting']);
    await advance(TEN_MIN);
    await checkHeld();
    expect(askedIds()).toEqual([]);
  });

  it('a no-record own entry that fails its tries draws the waiting line, with no Confirm and no W31', async () => {
    await noRecordRoundsEnd();
    await advance(137_000);
    const line = lineFor(ITEM);
    expect(line?.line.textContent).toBe('Waiting to send No, email only. Cancel Closing this page will lose this answer.');
    expect(line?.confirm).toBe(false);
    expect(line?.line.textContent).not.toBe(w31('the coordinator'));
    expect(askedIds()).toEqual([]);
  });

  it('a never-sent entry is not in the ask, and is sent at once when shown, once the calls are back', async () => {
    // Held on a hidden page, which sends nothing at Confirm. Its record write is refused and the calls are gone: held in memory, never sent yet.
    setVisibility('hidden');
    idb.failNext('put');
    const p = hold(1, ITEM);
    useHold(null);
    await p;
    useHold({ fetcher: net.fetcher, visitKey: vk, answeringChanged: changed });
    // Hidden, nothing is sent however long it waits: not at 59 999 ms, nor at its minute's end.
    await advance(59_999);
    expect(net.calls).toHaveLength(0);
    expect(states()).toEqual(['held']);
    await advance(1);
    expect(net.calls).toHaveLength(0);
    // Shown, it is sent at once.
    setVisibility('visible');
    await settle();
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(1);
    await advance(TEN_MIN);
    await checkHeld();
    expect(askedIds()).toEqual([]);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(1);
    expect(states()).toEqual(['sent']);
    expect(lineFor(ITEM)).toBeNull();
  });

  it('the cut over HELD_ASK_MAX takes the store newest first; the own waiting entry is never in it', async () => {
    await noRecordRoundsEnd();
    // Twenty-one records from another load, more than one ask's cap: ten newer than ID(1)'s hold, eleven older.
    for (let n = 2; n <= 11; n++) await record(n, 'item-' + n, T0.getTime() + (12 - n));
    for (let n = 12; n <= 22; n++) await record(n, 'item-' + n, T0.getTime() - (n - 11));
    // Hidden, so the scheduled check does not run; one check once every record is eligible.
    setVisibility('hidden');
    await advance(137_010);
    await checkHeld();
    const newer = Array.from({ length: 10 }, (_, i) => ID(i + 2));
    const older = Array.from({ length: 10 }, (_, i) => ID(i + 12));
    // The asks take HELD_ASK_MAX each, the newest first, the oldest last; the own waiting entry is in none.
    const all = [...newer, ...older, ID(22)];
    expect(askedIds()).toEqual(Array.from({ length: Math.ceil(all.length / HELD_ASK_MAX) }, (_, i) => all.slice(i * HELD_ASK_MAX, (i + 1) * HELD_ASK_MAX)));
  });
});
