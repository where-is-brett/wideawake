// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor, type FetchEntry, type Mode } from './fake-hold.ts';
import { setVisibility } from './fake-answering.ts';
import { heldPut, useIdbFactory } from '../public/app/device-key.js';
import { HELD_ASK_MAX, checkHeld, heldEntriesForTests, holdAnswer, lineFor, resetHoldState, sendHeld, setCoordinatorForTests, useHold } from '../public/app/answer.js';
import { w12, w31 } from '../public/app/view-held.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';

const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const ASKED = '/api/answers/held';
const W31_TEXT = w31('the coordinator');
const WAITING_TEXT = 'Waiting to send No, email only. Cancel';

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let vk: ReturnType<typeof fakeVisitKey>;
let changed: ReturnType<typeof vi.fn>;
const settle = () => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function deps() {
  return { fetcher: net.fetcher, visitKey: vk, answeringChanged: changed };
}

function setup(m: Mode) {
  idb = fakeIdb();
  net = fakeFetch();
  vk = fakeVisitKey(m);
  changed = vi.fn();
  resetHoldState();
  useIdbFactory(idb.factory);
  useHold(deps());
  setCoordinatorForTests('the coordinator');
}

/** A record written straight into the store, as an earlier load or another tab leaves it. */
function record(n: number, item: string, at: number, state: 'held' | 'sending' = 'held') {
  return heldPut({ id: ID(n), item, choice: 'proposed', text: 'No, email only.', at, state });
}

const asks = () => net.calls.filter((c) => c.url === ASKED);
const askedIds = () => asks().map((c) => c.body.ids);
const isW31 = (item: string) => lineFor(item)?.line.textContent === W31_TEXT;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  resetHoldState();
  useIdbFactory(null);
  useHold(null);
  setVisibility('visible');
  vi.useRealTimers();
});

describe.each(MODES)('the held check, $mode', (m) => {
  beforeEach(() => setup(m));
  const hold = (n = 1, item = ITEM) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));

  it('W31 for a held or sending record the Worker does not hold, once it is older than the hold plus two minutes', async () => {
    await record(1, ITEM, T0.getTime() - 180_000, 'held');
    await record(2, OTHER, T0.getTime() - 180_000, 'sending');
    await checkHeld();
    expect(askedIds()).toEqual([[ID(1), ID(2)]]);
    const init = asks()[0]!.init;
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'manual', referrerPolicy: 'same-origin', headers: { 'Content-Type': 'application/json' } });
    expect(init.keepalive).toBeUndefined();
    for (const item of [ITEM, OTHER]) {
      const line = lineFor(item);
      expect(line?.confirm).toBe(true);
      expect(line?.line.textContent).toBe(W31_TEXT);
    }
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('no W31 for a record the Worker holds', async () => {
    await record(1, ITEM, T0.getTime() - 180_000);
    await record(2, OTHER, T0.getTime() - 180_000);
    net.held[0] = { status: 200, body: { held: [ID(1)] } };
    await checkHeld();
    expect(lineFor(ITEM)).toBeNull();
    expect(isW31(OTHER)).toBe(true);
  });

  it('an earlier load\'s record just under three minutes old is asked at once and reads no W31 yet', async () => {
    await record(1, ITEM, T0.getTime() - 179_999);
    await checkHeld();
    // An earlier load's record is asked about at once; not named and inside its window, it reads no W31.
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(lineFor(ITEM)).toBeNull();
  });

  it("never the page's own send in flight", async () => {
    vi.setSystemTime(T0.getTime() - 200_000);
    net.answers[0] = HOLD;
    await hold(1, ITEM);
    vi.setSystemTime(T0);
    void sendHeld('switch');
    await settle();
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(1);
    await record(2, OTHER, T0.getTime() - 180_000);
    await checkHeld();
    expect(askedIds()).toEqual([[ID(2)]]);
    expect(isW31(ITEM)).toBe(false);
  });

  it("another tab's answer inside its hold is asked at once and reads no W31 at the first ask", async () => {
    await record(1, ITEM, T0.getTime() - 30_000);
    await checkHeld();
    // Asked about at once, as a record this load did not make; not named and inside its hold, it reads no W31.
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(lineFor(ITEM)).toBeNull();
  });

  const failures: [string, FetchEntry][] = [
    ['a 500', { status: 500, body: { held: [] } }],
    ["held 'x'", { status: 200, body: { held: 'x' } }],
    ['held [5]', { status: 200, body: { held: [5] } }],
    ['no held', { status: 200, body: {} }],
    ['a rejection', 'reject'],
  ];
  it.each(failures)('a failed ask shows nothing (%s), and the next check asks again', async (_name, reply) => {
    await record(1, ITEM, T0.getTime() - 180_000);
    net.held[0] = reply;
    await checkHeld();
    expect(asks()).toHaveLength(1);
    expect(lineFor(ITEM)).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    await checkHeld();
    expect(askedIds()).toEqual([[ID(1)], [ID(1)]]);
    expect(isW31(ITEM)).toBe(true);
  });

  it('an ask with no reply ends at WRITE_TIMEOUT_MS, shows nothing, and the next check asks again', async () => {
    await record(1, ITEM, T0.getTime() - 180_000);
    net.held[0] = HOLD;
    let done = false;
    void checkHeld().then(() => {
      done = true;
    });
    await advance(WRITE_TIMEOUT_MS - 1);
    expect(asks()).toHaveLength(1);
    expect(done).toBe(false);
    await checkHeld();
    expect(asks()).toHaveLength(1);
    await advance(1);
    await settle();
    expect(done).toBe(true);
    expect(lineFor(ITEM)).toBeNull();
    await checkHeld();
    expect(askedIds()).toEqual([[ID(1)], [ID(1)]]);
    expect(isW31(ITEM)).toBe(true);
  });

  it('an id the reply names but was not asked is ignored', async () => {
    await record(1, ITEM, T0.getTime() - 180_000);
    net.held[0] = { status: 200, body: { held: [ID(1), ID(7)] } };
    await checkHeld();
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(lineFor(ITEM)).toBeNull();
    expect(lineFor(OTHER)).toBeNull();
  });

  it("R4: a delivered answer's record is deleted, so no later load asks about it or gives W31", async () => {
    // An earlier load held and sent the answer, and the Worker took it; its record is deleted once delivered.
    await hold(1, ITEM);
    await advance(60_000);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(1);
    expect(idb.dump('held')).toEqual([]);
    // The next load: nothing in memory, nothing in the store; the Worker no longer holds the answer.
    resetHoldState();
    useHold(deps());
    setCoordinatorForTests('the coordinator');
    await advance(120_001);
    await checkHeld();
    expect(askedIds()).toEqual([]);
    expect(lineFor(ITEM)).toBeNull();
    expect(isW31(ITEM)).toBe(false);
  });

  it("asks in chunks of HELD_ASK_MAX, so the Worker's signature budget cannot raise W31", async () => {
    expect(HELD_ASK_MAX).toBeGreaterThan(0);
    for (let n = 1; n <= 45; n++) await record(n, 'item-' + n, T0.getTime() - 180_000 - n);
    await checkHeld();
    const ids = askedIds();
    expect(ids.map((x: string[]) => x.length)).toEqual([...Array.from({ length: Math.floor(45 / HELD_ASK_MAX) }, () => HELD_ASK_MAX), 45 % HELD_ASK_MAX]);
    // Newest first: the smallest n is the newest.
    expect(ids.flat()).toEqual(Array.from({ length: 45 }, (_, i) => ID(i + 1)));
  });

  it('each id is asked once a load', async () => {
    await record(1, ITEM, T0.getTime() - 180_000);
    await record(2, OTHER, T0.getTime() - 180_000);
    net.held[0] = { status: 200, body: { held: [ID(1)] } };
    await checkHeld();
    await checkHeld();
    expect(asks()).toHaveLength(1);
  });

  it('shown again, the page asks', async () => {
    await record(1, ITEM, T0.getTime() - 180_000);
    setVisibility('hidden');
    await settle();
    expect(asks()).toHaveLength(0);
    setVisibility('visible');
    await settle();
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(isW31(ITEM)).toBe(true);
  });

  it("a failed send of this page's own waits to send through its tries; it is never asked about, and never W31", async () => {
    for (let i = 0; i < 8; i++) net.answers[i] = 'reject';
    await hold(1, ITEM);
    // The first send is made at Confirm, and its tries follow at 3, 10 and 30 s after each settles: at 0, 3, 13 and 43 s.
    // Inside the minute the answer draws the pill; past it, the waiting line.
    await advance(60_000);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(4);
    expect(lineFor(ITEM)?.line.textContent).toBe(WAITING_TEXT);
    expect(lineFor(ITEM)?.confirm).toBe(false);
    expect(askedIds()).toEqual([]);
    expect(lineFor(ITEM)?.line.textContent).toBe(WAITING_TEXT);
    // Past its grace: the next try is at T0 + 103_000, and the clock is taken to T0 + 222_999 as before.
    await advance(162_999);
    expect(Date.now()).toBe(T0.getTime() + 222_999);
    await checkHeld();
    expect(askedIds()).toEqual([]);
    await advance(1);
    expect(askedIds()).toEqual([]);
    const line = lineFor(ITEM);
    expect(line?.line.textContent).toBe(WAITING_TEXT);
    expect(line?.confirm).toBe(false);
    expect(isW31(ITEM)).toBe(false);
  });

  it('a new answer to the item clears W31', async () => {
    await record(1, ITEM, T0.getTime() - 180_000);
    await checkHeld();
    expect(isW31(ITEM)).toBe(true);
    await hold(2, ITEM);
    const line = lineFor(ITEM);
    expect(line?.line.textContent).toBe(w12(60));
    expect(line?.confirm).toBe(false);
  });

  it('a record write that commits after its timeout is never asked about, and gives no W31', async () => {
    const release = idb.stallNext();
    const p = hold(1, ITEM);
    await advance(WRITE_TIMEOUT_MS);
    await settle();
    release();
    await settle();
    expect(await p).toEqual({ ok: true });
    expect(idb.dump('held')).toEqual([]);
    vi.setSystemTime(T0.getTime() + 180_001);
    await checkHeld();
    expect(asks()).toHaveLength(0);
    expect(isW31(ITEM)).toBe(false);
  });

  it('a store read that never finishes ends the check at WRITE_TIMEOUT_MS, resolving nothing, and the next check asks', async () => {
    await record(1, ITEM, T0.getTime() - 180_000);
    const release = idb.stallNext();
    let done = false;
    void checkHeld().then(() => {
      done = true;
    });
    await advance(WRITE_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await advance(1);
    await settle();
    expect(done).toBe(true);
    release();
    await settle();
    expect(asks()).toHaveLength(0);
    expect(lineFor(ITEM)).toBeNull();
    await checkHeld();
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(isW31(ITEM)).toBe(true);
  });

  it("the page's own answer still held is never asked about", async () => {
    vi.setSystemTime(T0.getTime() - 200_000);
    await hold(1, ITEM);
    // The clock moves on without its timer running, as in a page frozen inside its hold.
    vi.setSystemTime(T0);
    await record(2, OTHER, T0.getTime() - 180_000);
    await checkHeld();
    expect(askedIds()).toEqual([[ID(2)]]);
    // Its answer is held at the site, whose minute is over by the clock: it is Sent, and never W31.
    expect(isW31(ITEM)).toBe(false);
    expect(heldEntriesForTests().find((e) => e.id === ID(1))?.state).toBe('sent');
    expect(lineFor(ITEM)).toBeNull();
  });

  it("the page's own answer whose record is still being written is never asked about", async () => {
    await record(2, OTHER, T0.getTime() - 180_000);
    vi.setSystemTime(T0.getTime() - 200_000);
    const release = idb.stallNext();
    const p = hold(1, ITEM);
    await settle();
    vi.setSystemTime(T0);
    await checkHeld();
    expect(askedIds()).toEqual([[ID(2)]]);
    release();
    await p;
  });

  it('a failed first ask asks nothing further in that check', async () => {
    for (let n = 1; n <= 21; n++) await record(n, 'item-' + n, T0.getTime() - 180_000 - n);
    net.held[0] = { status: 500, body: {} };
    await checkHeld();
    expect(asks()).toHaveLength(1);
    expect(isW31('item-21')).toBe(false);
  });

  it("an id the reply names but was not asked is not asked later either, and this page's own waiting answer is never asked about", async () => {
    await record(1, ITEM, T0.getTime() - 180_000);
    // ID(7) is this load's own answer whose send has no known outcome: it waits to send, and is never asked about.
    for (let i = 0; i < 8; i++) net.answers[i] = 'reject';
    await hold(7, OTHER);
    await advance(60_000);
    await advance(3_000);
    await advance(10_000);
    await advance(30_000);
    // No ask was made by the tries; the reply from here on names both ids.
    expect(asks()).toHaveLength(0);
    for (let i = 0; i < 3; i++) net.held[i] = { status: 200, body: { held: [ID(1), ID(7)] } };
    await checkHeld();
    expect(askedIds()).toEqual([[ID(1)]]);
    // Once its record is old enough, still no ask about it.
    await advance(120_000);
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['waiting']);
  });

  it('a waiting send told used, whose id the Worker names as held, becomes sent: the waiting line goes as after a 201', async () => {
    // Four failed tries (at 0, 3, 13 and 43 s) take it past the minute, so the waiting line shows; the fifth, at 103 s, is told used.
    for (let i = 0; i < 4; i++) net.answers[i] = { status: 500, body: {} };
    net.answers[4] = { status: 409, body: { error: 'used' } };
    await hold(1, ITEM);
    await advance(60_000);
    expect(lineFor(ITEM)?.line.textContent).toBe(WAITING_TEXT);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['waiting']);
    changed.mockClear();
    net.held[0] = { status: 200, body: { held: [ID(1)] } };
    await advance(43_000);
    // The retry is told used, and the ask names it: it is Sent, and nothing is sent again.
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(5);
    // As a successful send leaves it: no line from this piece, the entry sent, its record deleted.
    expect(lineFor(ITEM)).toBeNull();
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['sent']);
    expect(idb.dump('held')).toEqual([]);
    // The try drew the sending line, then Sent.
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('a failed send keeps waiting through its tries, and is never asked about; no W31 comes of it, with Confirm still withheld', async () => {
    for (let i = 0; i < 8; i++) net.answers[i] = { status: 500, body: {} };
    await hold(1, ITEM);
    await advance(60_000);
    expect(lineFor(ITEM)?.line.textContent).toBe(WAITING_TEXT);
    changed.mockClear();
    await advance(3_000);
    await advance(10_000);
    await advance(30_000);
    expect(askedIds()).toEqual([]);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['waiting']);
    expect(lineFor(ITEM)?.line.textContent).toBe(WAITING_TEXT);
    // Past T0 + 223_000: still waiting, still never asked.
    await advance(120_000);
    expect(askedIds()).toEqual([]);
    const line = lineFor(ITEM);
    expect(line?.line.textContent).toBe(WAITING_TEXT);
    expect(line?.confirm).toBe(false);
    // Three tries after the clear (103, 163 and 223 s: the tries at 0, 3, 13 and 43 s are inside the first minute), each
    // drawing the sending line, then the waiting line again.
    expect(changed).toHaveBeenCalledTimes(6);
  });

  /** The next page load, or a second window, on the same database: memory of its own, no record of its own yet. */
  const nextLoad = () => {
    resetHoldState();
    useIdbFactory(idb.factory);
    useHold(deps());
    setCoordinatorForTests('the coordinator');
  };
  const stored = () => (idb.dump('held') as { id: string; state: string }[]).map((r) => [r.id, r.state]);

  it('one window over three loads: a lost send, W31, the item answered again and recorded: the third load gives no W31 and deletes the lost send', async () => {
    // Load 1: the item's send is lost: an earlier page's record, with no stored body, left as it was sending.
    await record(1, ITEM, T0.getTime() - 180_000, 'sending');
    // Load 2: the Worker does not hold it, so W31; he answers the item again, and the Worker records it.
    nextLoad();
    await checkHeld();
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(isW31(ITEM)).toBe(true);
    // His Confirm frees the item: the lost send's record goes, and the new one is held.
    expect(await hold(2, ITEM)).toEqual({ ok: true });
    // Sent at Confirm: the record is held at the site for the minute.
    await settle();
    expect(stored()).toEqual([[ID(2), 'atSite']]);
    await advance(60_000);
    expect(net.calls.filter((c) => c.url === '/api/answers').map((c) => c.body.answer.id)).toEqual([ID(2)]);
    // Delivered, its record is deleted too.
    expect(stored()).toEqual([]);
    // Load 3: nothing is left to ask about, and no W31.
    nextLoad();
    await advance(120_001);
    await checkHeld();
    expect(askedIds()).toEqual([[ID(1)]]);
    expect(isW31(ITEM)).toBe(false);
    expect(lineFor(ITEM)).toBeNull();
    await settle();
    expect(stored()).toEqual([]);
  });

  it("another window's lost send keeps the item busy: this window's answer is told busy, and the next try of the lost send delivers it", async () => {
    // Window A holds the item; its send is lost and waits to send.
    net.answers[0] = 'reject';
    await hold(1, ITEM);
    await settle();
    expect(stored()).toEqual([[ID(1), 'waiting']]);
    // Window B answers the item: the item is busy with a waiting send that has been tried.
    nextLoad();
    expect(await hold(2, ITEM)).toEqual({ busy: true });
    expect(stored()).toEqual([[ID(1), 'waiting']]);
    // Window B's load sends the waiting answer, and its record is deleted once delivered.
    await advance(60_000);
    expect(net.calls.filter((c) => c.url === '/api/answers').map((c) => c.body.answer.id)).toEqual([ID(1), ID(1)]);
    expect(stored()).toEqual([]);
    // The next load has nothing to ask about, and no W31.
    nextLoad();
    await advance(120_000);
    await checkHeld();
    expect(askedIds()).toEqual([]);
    expect(isW31(ITEM)).toBe(false);
    expect(lineFor(ITEM)).toBeNull();
    await settle();
    expect(stored()).toEqual([]);
  });

  it('a record for the item newer than the one the Worker names, and not named, is kept and gives W31', async () => {
    // Two earlier loads' records: each put as another load's, so neither put deletes the other.
    await record(1, ITEM, T0.getTime() - 200_000, 'sending');
    useIdbFactory(idb.factory);
    await record(2, ITEM, T0.getTime() - 190_000, 'sending');
    useIdbFactory(idb.factory);
    net.held[0] = { status: 200, body: { held: [ID(1)] } };
    await checkHeld();
    expect(askedIds()).toEqual([[ID(2), ID(1)]]);
    expect(isW31(ITEM)).toBe(true);
    expect(lineFor(ITEM)?.confirm).toBe(true);
    await settle();
    // The named record is delivered, so its record is deleted; the one not named is kept.
    expect(stored()).toEqual([[ID(2), 'sending']]);
  });

  it('a record for the item too young to be asked about is kept, untouched', async () => {
    await record(1, ITEM, T0.getTime() - 180_000, 'sending');
    useIdbFactory(idb.factory);
    await record(2, ITEM, T0.getTime() - 30_000, 'held');
    useIdbFactory(idb.factory);
    // The named record is delivered, so its record goes; the young one is the only record left, untouched.
    const after = (idb.dump('held') as { id: string }[]).filter((r) => r.id !== ID(1));
    net.held[0] = { status: 200, body: { held: [ID(1)] } };
    await checkHeld();
    // The 30 s record is asked about at once too; not named and inside its hold, it reads no W31 and stays in the store.
    expect(askedIds()).toEqual([[ID(2), ID(1)]]);
    expect(lineFor(ITEM)).toBeNull();
    await settle();
    expect(idb.dump('held')).toEqual(after);
    // Still kept, untouched, inside the 15 s before the re-ask.
    await advance(14_000);
    expect(askedIds()).toEqual([[ID(2), ID(1)]]);
    expect(idb.dump('held')).toEqual(after);
    // At the re-ask it is asked about alone, and the store is still untouched.
    await advance(1_000);
    expect(askedIds()).toEqual([[ID(2), ID(1)], [ID(2)]]);
    await settle();
    expect(idb.dump('held')).toEqual(after);
  });

  it('a record for another item, not named, is untouched and gives W31 for its own item', async () => {
    await record(1, ITEM, T0.getTime() - 180_000, 'sending');
    useIdbFactory(idb.factory);
    await record(2, OTHER, T0.getTime() - 190_000, 'sending');
    useIdbFactory(idb.factory);
    // The named record is delivered, so its record goes; the other item's record is untouched.
    const after = (idb.dump('held') as { id: string }[]).filter((r) => r.id !== ID(1));
    net.held[0] = { status: 200, body: { held: [ID(1)] } };
    await checkHeld();
    expect(askedIds()).toEqual([[ID(1), ID(2)]]);
    expect(lineFor(ITEM)).toBeNull();
    expect(isW31(OTHER)).toBe(true);
    await settle();
    expect(idb.dump('held')).toEqual(after);
  });
});
