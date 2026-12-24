// The phone's record for the second tap: the `now` mark, the `released` marker and "not stored after all".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import {
  HELD_STORE, OWN_LIST_MAX, outboxAll, outboxAtSite, outboxAtSiteDone, outboxCancel, outboxClaim, outboxDismiss, outboxHold,
  outboxNow, outboxRead, outboxReleased, outboxSettle, outboxTakeBack, outboxUndo, outboxUnstored, useIdbFactory,
} from '../public/app/device-key.js';

const ID = (n: number) => 'A'.repeat(20) + String(n).padStart(6, '0');
const BODY = '{"id":"signed-body"}';
/** The reason of a refusal by a site that had said it held the answer. */
const ONCE_HELD = 'unstored, once held';
const WAITS = [0, 10_000, 30_000, undefined] as const;

type Rec = {
  id: string;
  item: string;
  choice: 'proposed' | 'option';
  text: string;
  at: number;
  state: 'held' | 'waiting' | 'sending' | 'atSite' | 'cancelling' | 'refused';
  body: string | null;
  tries: number;
  claim: string | null;
  claimAt: number | null;
  reason: string | null;
  wait?: 0 | 10000 | 30000;
  now?: true;
};
const rec = (n: number, over: Partial<Rec> = {}): Rec => ({
  id: ID(n), item: 'item-a', choice: 'proposed', text: 'Yes', at: 1000 + n, state: 'held', body: BODY, tries: 0, claim: null, claimAt: null, reason: null, ...over,
});
const waiting = (n: number, over: Partial<Rec> = {}): Rec => rec(n, { state: 'waiting', tries: 1, ...over });
const sending = (n: number, over: Partial<Rec> = {}): Rec => rec(n, { state: 'sending', claim: 'tok-a', claimAt: 5000, ...over });
const atSite = (n: number, over: Partial<Rec> = {}): Rec => rec(n, { state: 'atSite', body: null, ...over });
const cancelling = (n: number, over: Partial<Rec> = {}): Rec => rec(n, { state: 'cancelling', body: null, tries: 1, ...over });
const refused = (n: number, over: Partial<Rec> = {}): Rec => rec(n, { state: 'refused', body: null, reason: 'no', ...over });
const dismissed = (n: number, at: number) => ({ id: ID(n), state: 'dismissed', at });
const withdrawn = (n: number, at: number) => ({ id: ID(n), state: 'withdrawn', at });
const released = (n: number, at: number) => ({ id: ID(n), state: 'released', at });
const waitOf = (wait: (typeof WAITS)[number]): Partial<Rec> => (wait === undefined ? {} : { wait });

/** Every state the three writes leave alone, a foreign or unnamed send among them. */
const others = (): Rec[] => [rec(1), waiting(2), cancelling(3), refused(4), sending(5, { claim: 'tok-b' })];

type Fake = ReturnType<typeof fakeIdb>;
let fake: Fake;
beforeEach(() => {
  fake = fakeIdb();
  useIdbFactory(fake.factory);
});
afterEach(() => useIdbFactory(null));

async function seed(...records: unknown[]): Promise<void> {
  const db: any = await new Promise((resolve, reject) => {
    const req = fake.factory.open('answering', 1);
    req.addEventListener('upgradeneeded', () => {
      if (!req.result.objectStoreNames.contains(HELD_STORE)) req.result.createObjectStore(HELD_STORE, { keyPath: 'id' });
    });
    req.addEventListener('success', () => resolve(req.result));
    req.addEventListener('error', () => reject(req.error));
  });
  await new Promise<void>((resolve) => {
    const tx = db.transaction(HELD_STORE, 'readwrite');
    tx.addEventListener('complete', () => resolve());
    const s = tx.objectStore(HELD_STORE);
    for (const r of records) s.put(r);
  });
  db.close();
}
const stored = () => fake.dump(HELD_STORE) as any[];
const one = (id: string) => stored().find((r) => r.id === id);

describe('where the mark may stand', () => {
  it('is read on an atSite, a sending and a waiting record, on every wait', async () => {
    for (const [i, wait] of WAITS.entries()) {
      const over = { now: true, ...waitOf(wait) } as const;
      await seed(atSite(3 * i, over), sending(3 * i + 1, over), waiting(3 * i + 2, over));
    }
    const all = stored();
    expect(all.length).toBe(12);
    expect(await outboxAll()).toEqual(all);
    expect(await outboxRead()).toEqual(all);
  });

  it('a record with it in any other state is skipped', async () => {
    await seed(rec(1, { now: true }), cancelling(3, { now: true }), refused(4, { now: true, wait: 10_000 }));
    expect(await outboxAll()).toEqual([]);
    expect(await outboxRead()).toEqual([]);
  });

  it('a record with now: false, now: undefined or any other new key is skipped', async () => {
    await seed(
      { ...atSite(1), now: false }, { ...atSite(2), now: undefined }, { ...sending(3), now: 1 },
      { ...atSite(4), soon: true }, { ...atSite(5, { now: true }), soon: true }, { ...atSite(6, { wait: 0 }), soon: true },
    );
    expect(await outboxRead()).toEqual([]);
  });

  it('a new hold never carries it', async () => {
    expect(await outboxHold(rec(1, { now: true }) as never)).toBe('failed');
    expect(stored()).toEqual([]);
  });
});

describe('outboxNow', () => {
  it('puts the mark on an atSite record, on every wait, and takes it off again', async () => {
    for (const [i, wait] of WAITS.entries()) {
      const before = atSite(i, waitOf(wait));
      await seed(before);
      expect(await outboxNow(ID(i), true), String(wait)).toBe(true);
      expect(one(ID(i))).toStrictEqual({ ...before, now: true });
      expect(await outboxNow(ID(i), false), String(wait)).toBe(true);
      expect(one(ID(i))).toStrictEqual(before);
    }
  });

  it("turning on what is on is 'already', off what is off is true, and both leave the record equal", async () => {
    await seed(atSite(1, { now: true }), atSite(2), sending(3, { now: true }));
    expect(await outboxNow(ID(1), true)).toBe('already');
    expect(await outboxNow(ID(2), false)).toBe(true);
    expect(await outboxNow(ID(3), true, 'tok-a')).toBe('already');
    expect(stored()).toStrictEqual([atSite(1, { now: true }), atSite(2), sending(3, { now: true })]);
  });

  it("a failed first try does not make its own mark 'already'", async () => {
    await seed(atSite(1), atSite(2, { now: true }));
    fake.failNext('commit');
    expect(await outboxNow(ID(1), true)).toBe(true);
    fake.failNext('get');
    expect(await outboxNow(ID(2), true)).toBe('already');
  });

  it('acts on a record still sending under the claim given', async () => {
    await seed(sending(1, { wait: 10_000 }));
    expect(await outboxNow(ID(1), true, 'tok-a')).toBe(true);
    expect(one(ID(1))).toStrictEqual(sending(1, { wait: 10_000, now: true }));
    expect(await outboxNow(ID(1), false, 'tok-a')).toBe(true);
    expect(one(ID(1))).toStrictEqual(sending(1, { wait: 10_000 }));
  });

  it('is false, and changes nothing, in any other state, with a send of another claim or none named, or no record', async () => {
    await seed(...others(), released(6, 7), withdrawn(7, 7), dismissed(8, 7));
    const before = stored();
    for (let n = 1; n <= 9; n++) {
      expect(await outboxNow(ID(n), true, 'tok-a'), String(n)).toBe(false);
      expect(await outboxNow(ID(n), false, 'tok-a'), String(n)).toBe(false);
    }
    expect(await outboxNow(ID(5), true)).toBe(false);
    expect(stored()).toStrictEqual(before);
  });

  it('refuses a bad id, claim, or an `on` that is neither true nor false, and writes nothing', async () => {
    await seed(atSite(1, { now: true }));
    const before = fake.transactions.length;
    expect(await outboxNow('short', true)).toBe(false);
    expect(await outboxNow(ID(1), true, '')).toBe(false);
    for (const on of [1, 0, 'yes', null, undefined]) expect(await outboxNow(ID(1), on as never), String(on)).toBe(false);
    expect(fake.transactions.length).toBe(before);
  });

  it("after another tab's Undo it is false and changes nothing", async () => {
    await seed(atSite(1));
    expect(await outboxCancel(ID(1))).toBe('cancelling');
    const before = stored();
    expect(await outboxNow(ID(1), true)).toBe(false);
    expect(stored()).toStrictEqual(before);
  });

  it('a failed transaction is tried once more, and only once', async () => {
    await seed(atSite(1));
    fake.failNext('put');
    expect(await outboxNow(ID(1), true)).toBe(true);
    expect(one(ID(1))).toStrictEqual(atSite(1, { now: true }));
    fake.failNext('put');
    fake.failNext('put');
    expect(await outboxNow(ID(1), false)).toBe(false);
    expect(one(ID(1))).toStrictEqual(atSite(1, { now: true }));
  });
});

describe('the other writes over a marked record', () => {
  it('outboxAtSite carries the mark, whatever wait the 201 settled', async () => {
    const settled = [0, 10_000, 30_000, 60_000, undefined];
    for (const [i, wait] of settled.entries()) {
      await seed(sending(i, { now: true }));
      expect(await outboxAtSite(ID(i), 'tok-a', wait), String(wait)).toBe(true);
      expect(one(ID(i))).toStrictEqual(atSite(i, { now: true, ...(wait === 60_000 ? {} : waitOf(wait as 0 | undefined)) }));
    }
  });

  it('outboxClaim of a stale send carries the mark', async () => {
    await seed(sending(1, { now: true }));
    const next = sending(1, { now: true, claim: 'tok-b', claimAt: 1_000_000 });
    expect(await outboxClaim(ID(1), 'tok-b', 1_000_000, () => false)).toStrictEqual(next);
    expect(one(ID(1))).toStrictEqual(next);
  });

  it('outboxSettle to waiting carries it, with and without a try counted', async () => {
    await seed(sending(1, { now: true, wait: 10_000 }), sending(2, { now: true }));
    expect(await outboxSettle(ID(1), 'tok-a', 'waiting')).toBe(true);
    expect(await outboxSettle(ID(2), 'tok-a', 'waiting', undefined, true)).toBe(true);
    expect(one(ID(1))).toStrictEqual(waiting(1, { now: true, wait: 10_000 }));
    expect(one(ID(2))).toStrictEqual(waiting(2, { now: true, tries: 0 }));
  });

  it('from waiting it goes on through the next claim, a stale one and the site', async () => {
    await seed(waiting(1, { now: true }));
    expect(await outboxClaim(ID(1), 'tok-b', 1000, () => false)).toStrictEqual(sending(1, { now: true, tries: 1, claim: 'tok-b', claimAt: 1000 }));
    expect(await outboxClaim(ID(1), 'tok-c', 1_000_000, () => false)).toStrictEqual(sending(1, { now: true, tries: 1, claim: 'tok-c', claimAt: 1_000_000 }));
    expect(await outboxAtSite(ID(1), 'tok-c')).toBe(true);
    expect(one(ID(1))).toStrictEqual(atSite(1, { now: true, tries: 1 }));
  });

  it('outboxCancel of a waiting record with it is never a delete, tried or not: the site is asked', async () => {
    await seed(waiting(1, { now: true }), waiting(2, { now: true, tries: 0 }), waiting(3, { tries: 0 }));
    expect(await outboxCancel(ID(1))).toBe('cancelling');
    expect(await outboxCancel(ID(2))).toBe('cancelling');
    expect(await outboxCancel(ID(3))).toBe('deleted');
    expect(stored()).toStrictEqual([cancelling(1), cancelling(2, { tries: 0 })]);
  });

  it('a new hold for the item is busy over a waiting record with it, tried or not', async () => {
    for (const tries of [0, 1]) {
      await seed(waiting(1, { now: true, tries }));
      expect(await outboxHold(rec(2)), String(tries)).toBe('busy');
      expect(stored(), String(tries)).toStrictEqual([waiting(1, { now: true, tries })]);
    }
  });

  it('a waiting record with it is never pruned', async () => {
    const markers = Array.from({ length: OWN_LIST_MAX }, (_, i) => dismissed(100 + i, 10 + i));
    await seed(...markers, waiting(1, { now: true }));
    expect(await outboxHold(rec(2, { item: 'x2' }))).toBe('ok');
    expect(one(ID(1))).toStrictEqual(waiting(1, { now: true }));
    expect(stored().length).toBe(OWN_LIST_MAX);
  });

  it('outboxSettle to refused drops it', async () => {
    await seed(sending(1, { now: true }));
    expect(await outboxSettle(ID(1), 'tok-a', 'refused', 'no')).toBe(true);
    expect(one(ID(1))).toStrictEqual(refused(1));
  });

  it('outboxCancel gives cancelling and drops it, at the site and under the claim', async () => {
    await seed(atSite(1, { now: true, wait: 30_000 }), sending(2, { now: true }));
    expect(await outboxCancel(ID(1))).toBe('cancelling');
    expect(await outboxCancel(ID(2), 'tok-a')).toBe('cancelling');
    expect(one(ID(1))).toStrictEqual(cancelling(1, { tries: 0, wait: 30_000 }));
    expect(one(ID(2))).toStrictEqual(cancelling(2, { tries: 0 }));
  });

  it('outboxAtSiteDone deletes it, and outboxUndo leaves it', async () => {
    await seed(atSite(1, { now: true }));
    expect(await outboxUndo(ID(1))).toBe(false);
    expect(await outboxAtSiteDone(ID(1))).toBe(true);
    expect(stored()).toEqual([]);
  });
});

describe('outboxReleased', () => {
  it("puts a marker of exactly id, state and at in the record's place, in one transaction", async () => {
    await seed(atSite(1, { now: true, wait: 10_000 }), atSite(2));
    for (const n of [1, 2]) {
      const before = fake.transactions.length;
      expect(await outboxReleased(ID(n), 7000)).toBe(true);
      expect(fake.transactions.slice(before).map((t) => t.mode)).toEqual(['readwrite']);
    }
    expect(stored()).toStrictEqual([released(1, 7000), released(2, 7000)]);
  });

  it('acts on a record still sending under the claim given', async () => {
    await seed(sending(1, { now: true }));
    expect(await outboxReleased(ID(1), 7000, 'tok-a')).toBe(true);
    expect(stored()).toStrictEqual([released(1, 7000)]);
  });

  it('is false, and changes nothing, in any other state', async () => {
    await seed(...others(), released(6, 7), withdrawn(7, 7), dismissed(8, 7));
    const before = stored();
    for (let n = 1; n <= 9; n++) expect(await outboxReleased(ID(n), 7000, 'tok-a'), String(n)).toBe(false);
    expect(await outboxReleased(ID(5), 7000)).toBe(false);
    expect(stored()).toStrictEqual(before);
  });

  it('refuses a bad id, time or claim', async () => {
    await seed(atSite(1));
    expect(await outboxReleased('short', 7000)).toBe(false);
    expect(await outboxReleased(ID(1), 7000, '')).toBe(false);
    for (const t of [1.5, Number.NaN, '7000', null, undefined]) expect(await outboxReleased(ID(1), t as never), String(t)).toBe(false);
    expect(stored()).toStrictEqual([atSite(1)]);
  });

  it('a failed transaction is tried once more, and only once', async () => {
    await seed(atSite(1), atSite(2));
    fake.failNext('put');
    expect(await outboxReleased(ID(1), 7000)).toBe(true);
    fake.failNext('put');
    fake.failNext('put');
    expect(await outboxReleased(ID(2), 7000)).toBe(false);
    expect(stored()).toStrictEqual([released(1, 7000), atSite(2)]);
  });

  it('the marker is read as it is, and one with anything more is skipped', async () => {
    await seed(released(1, 7000), { ...released(2, 7000), item: 'item-a' }, { ...released(3, 7000), at: 1.5 });
    expect(await outboxAll()).toEqual([released(1, 7000)]);
    expect(await outboxRead()).toEqual([released(1, 7000)]);
  });

  it('the marker keeps its id from a new hold', async () => {
    await seed(released(1, 7000));
    expect(await outboxHold(rec(1))).toBe('busy');
    expect(stored()).toEqual([released(1, 7000)]);
  });
});

describe('the released marker and the cap', () => {
  it('is pruned with the other two kinds, oldest first, on a hold', async () => {
    const kinds = [released, withdrawn, dismissed];
    const markers = Array.from({ length: 48 }, (_, i) => kinds[i % 3]!(100 + i, 10 + i));
    await seed(...markers, atSite(9, { item: 'i9' }));
    for (let n = 1; n <= 4; n++) expect(await outboxHold(rec(n, { item: 'x' + n }))).toBe('ok');
    // 53 stored but for the cap: the three oldest, one of each kind, went.
    for (const n of [100, 101, 102]) expect(one(ID(n)), String(n)).toBeUndefined();
    expect(one(ID(103))).toEqual(released(103, 13));
    expect(stored().length).toBe(OWN_LIST_MAX);
  });

  it('is kept two minutes: a fresh one is never pruned, an older one goes', async () => {
    const now = Date.now();
    const fresh = Array.from({ length: 49 }, (_, i) => released(100 + i, now - 100_000 - i));
    await seed(released(99, now - 130_000), ...fresh);
    expect(await outboxHold(rec(1, { item: 'x1' }))).toBe('ok');
    expect(one(ID(99))).toBeUndefined();
    expect(await outboxHold(rec(2, { item: 'x2' }))).toBe('ok');
    for (const m of fresh) expect(one(m.id), m.id).toEqual(m);
    expect(stored().length).toBe(OWN_LIST_MAX + 1);
  });

  it('putting one caps the store: only other markers go, oldest first, never itself or a live record', async () => {
    const markers = Array.from({ length: 50 }, (_, i) => (i % 2 === 0 ? dismissed(100 + i, 10 + i) : released(100 + i, 10 + i)));
    await seed(...markers, atSite(1), atSite(9, { item: 'i9' }));
    // Its own time is the oldest of all.
    expect(await outboxReleased(ID(1), 1)).toBe(true);
    expect(one(ID(1))).toEqual(released(1, 1));
    expect(one(ID(9))).toEqual(atSite(9, { item: 'i9' }));
    expect(one(ID(100))).toBeUndefined();
    expect(one(ID(101))).toBeUndefined();
    expect(one(ID(102))).toEqual(dismissed(102, 12));
    expect(stored().length).toBe(OWN_LIST_MAX);
  });
});

describe('outboxDismiss over a released marker', () => {
  it('takes its place and gives true', async () => {
    await seed(released(1, 7000));
    expect(await outboxDismiss(ID(1), 9000)).toBe(true);
    expect(stored()).toStrictEqual([dismissed(1, 9000)]);
  });

  it('a failed write leaves the marker', async () => {
    await seed(released(1, 7000));
    fake.failNext('put');
    expect(await outboxDismiss(ID(1), 9000)).toBe(false);
    expect(stored()).toStrictEqual([released(1, 7000)]);
  });
});

describe('outboxUnstored', () => {
  it('an atSite record becomes refused with a reason of its own, the mark gone and the wait kept', async () => {
    await seed(atSite(1, { now: true, wait: 10_000 }), atSite(2));
    expect(await outboxUnstored(ID(1))).toBe(true);
    expect(await outboxUnstored(ID(2))).toBe(true);
    expect(stored()).toStrictEqual([refused(1, { reason: ONCE_HELD, wait: 10_000 }), refused(2, { reason: ONCE_HELD })]);
    expect(await outboxRead()).toStrictEqual(stored());
  });

  it('its reason is none the site can send, and stands on a refused record only', async () => {
    await seed(atSite(1));
    await outboxUnstored(ID(1));
    expect(one(ID(1)).reason).not.toMatch(/^[a-z-]{1,32}$/);
    const { reason } = one(ID(1));
    await seed(rec(2, { reason }), waiting(3, { reason }), sending(4, { reason }), atSite(5, { reason }), cancelling(6, { reason }));
    expect((await outboxRead())!.map((r) => r.id)).toEqual([ID(1)]);
  });

  it('acts on a record still sending under the claim given: claim gone with the body', async () => {
    await seed(sending(1, { now: true }));
    expect(await outboxUnstored(ID(1), 'tok-a')).toBe(true);
    expect(stored()).toStrictEqual([refused(1, { reason: ONCE_HELD })]);
  });

  it('is false, and changes nothing, in any other state', async () => {
    await seed(...others(), released(6, 7), withdrawn(7, 7), dismissed(8, 7));
    const before = stored();
    for (let n = 1; n <= 9; n++) expect(await outboxUnstored(ID(n), 'tok-a'), String(n)).toBe(false);
    expect(await outboxUnstored(ID(5))).toBe(false);
    expect(stored()).toStrictEqual(before);
  });

  it('refuses a bad id or claim', async () => {
    await seed(atSite(1));
    expect(await outboxUnstored('short')).toBe(false);
    expect(await outboxUnstored(ID(1), '')).toBe(false);
    expect(stored()).toStrictEqual([atSite(1)]);
  });

  it('a failed transaction is tried once more, and only once', async () => {
    await seed(atSite(1), atSite(2));
    fake.failNext('put');
    expect(await outboxUnstored(ID(1))).toBe(true);
    fake.failNext('put');
    fake.failNext('put');
    expect(await outboxUnstored(ID(2))).toBe(false);
    expect(stored()).toStrictEqual([refused(1, { reason: ONCE_HELD }), atSite(2)]);
  });
});

describe('outboxDismiss over a refusal', () => {
  it('one that the site had held leaves a dismissed marker', async () => {
    await seed(atSite(1, { now: true, wait: 10_000 }));
    await outboxUnstored(ID(1));
    expect(await outboxDismiss(ID(1), 9000)).toBe(true);
    expect(stored()).toStrictEqual([dismissed(1, 9000)]);
  });

  it('a send refused leaves nothing, whatever its reason', async () => {
    for (const [i, reason] of ['unstored', 'no', 'rev', 'live'].entries()) {
      await seed(sending(i));
      expect(await outboxSettle(ID(i), 'tok-a', 'refused', reason)).toBe(true);
      expect(one(ID(i))).toStrictEqual(refused(i, { reason }));
      expect(await outboxDismiss(ID(i), 9000), reason).toBe(true);
      expect(stored(), reason).toEqual([]);
    }
  });

  it('that marker caps the store: the oldest other marker goes, never itself', async () => {
    const markers = Array.from({ length: OWN_LIST_MAX }, (_, i) => dismissed(100 + i, 10 + i));
    await seed(...markers, atSite(1));
    await outboxUnstored(ID(1));
    expect(await outboxDismiss(ID(1), 1)).toBe(true);
    expect(one(ID(1))).toEqual(dismissed(1, 1));
    expect(one(ID(100))).toBeUndefined();
    expect(one(ID(101))).toEqual(dismissed(101, 11));
    expect(stored().length).toBe(OWN_LIST_MAX);
  });

  it('a failed write leaves the refusal', async () => {
    await seed(atSite(1));
    await outboxUnstored(ID(1));
    const before = stored();
    fake.failNext('put');
    expect(await outboxDismiss(ID(1), 9000)).toBe(false);
    expect(stored()).toStrictEqual(before);
  });
});

describe('outboxTakeBack over what a second tap leaves', () => {
  /** The answer as this tab has it, which knows nothing of the mark. */
  const whole = (n: number) => cancelling(n, { tries: 0 });

  it('a marked record becomes cancelling without the mark, and is read again, in each state and on every wait', async () => {
    for (const [i, wait] of WAITS.entries()) {
      const over = { now: true, ...waitOf(wait) } as const;
      await seed(atSite(3 * i, over), sending(3 * i + 1, over), waiting(3 * i + 2, over));
      for (let n = 3 * i; n < 3 * i + 3; n++) {
        expect(await outboxTakeBack(whole(n) as never), String(n)).toBe('cancelling');
        expect(one(ID(n))).toStrictEqual(cancelling(n, { tries: n === 3 * i + 2 ? 1 : 0, ...waitOf(wait) }));
      }
    }
    expect(await outboxRead()).toEqual(stored());
  });

  it('a marked waiting record with no try counted is never a delete: the site may have it', async () => {
    await seed(waiting(1, { now: true, tries: 0 }), waiting(2, { tries: 0 }));
    expect(await outboxTakeBack(whole(1) as never)).toBe('cancelling');
    expect(await outboxTakeBack(whole(2) as never)).toBe('deleted');
    expect(stored()).toStrictEqual([cancelling(1, { tries: 0 })]);
  });

  it('a released marker stays, and is told', async () => {
    await seed(released(1, 7000));
    expect(await outboxTakeBack(whole(1) as never)).toBe('released');
    expect(stored()).toStrictEqual([released(1, 7000)]);
  });

  it('what the site did not hold after all stays, and so does its dismissed marker; any other refusal is taken back', async () => {
    const before = [refused(1, { reason: ONCE_HELD }), dismissed(2, 7000)];
    await seed(...before, refused(3));
    expect(await outboxTakeBack(whole(1) as never)).toBe(false);
    expect(await outboxTakeBack(whole(2) as never)).toBe(false);
    expect(await outboxTakeBack(whole(3) as never)).toBe('cancelling');
    expect(stored()).toStrictEqual([...before, cancelling(3, { tries: 0 })]);
  });
});

describe('two tabs at once', () => {
  beforeEach(() => {
    fake = fakeIdb({ ordered: true });
    useIdbFactory(fake.factory);
  });

  it('Undo asked first: the mark is not put', async () => {
    await seed(atSite(1));
    expect(await Promise.all([outboxCancel(ID(1)), outboxNow(ID(1), true)])).toEqual(['cancelling', false]);
    expect(stored()).toStrictEqual([cancelling(1, { tries: 0 })]);
  });

  it('both mark it: the first wrote it, the second is told that it stood there', async () => {
    await seed(atSite(1));
    expect(await Promise.all([outboxNow(ID(1), true), outboxNow(ID(1), true)])).toEqual([true, 'already']);
    expect(stored()).toStrictEqual([atSite(1, { now: true })]);
  });

  it('the mark asked first: both take, and Undo drops it', async () => {
    await seed(atSite(1));
    expect(await Promise.all([outboxNow(ID(1), true), outboxCancel(ID(1))])).toEqual([true, 'cancelling']);
    expect(stored()).toStrictEqual([cancelling(1, { tries: 0 })]);
  });

  it('Undo and released: exactly one wins', async () => {
    await seed(atSite(1), atSite(2));
    expect(await Promise.all([outboxCancel(ID(1)), outboxReleased(ID(1), 7000)])).toEqual(['cancelling', false]);
    expect(await Promise.all([outboxReleased(ID(2), 7000), outboxCancel(ID(2))])).toEqual([true, false]);
    expect(stored()).toStrictEqual([cancelling(1, { tries: 0 }), released(2, 7000)]);
  });
});

describe('the two minutes a marker is kept, on a fixed clock', () => {
  const NOW_MS = 1_800_000_000_000;
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS);
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([['released', released], ['withdrawn', withdrawn]])('a %s marker just under stays, one just over goes', async (_kind, marker) => {
    const under = Array.from({ length: OWN_LIST_MAX - 1 }, (_, i) => marker(100 + i, NOW_MS - 119_999));
    await seed(marker(99, NOW_MS - 120_001), ...under);
    expect(await outboxHold(rec(1, { item: 'x1' }))).toBe('ok');
    expect(one(ID(99))).toBeUndefined();
    expect(await outboxHold(rec(2, { item: 'x2' }))).toBe('ok');
    for (const m of under) expect(one(m.id), m.id).toEqual(m);
  });
});

describe('a dismiss and a withdrawn marker', () => {
  it('leaves the marker alone and is false', async () => {
    await seed(withdrawn(1, 7000));
    expect(await outboxDismiss(ID(1), 9000)).toBe(false);
    expect(stored()).toStrictEqual([withdrawn(1, 7000)]);
  });
});

describe('a try that fails at its commit', () => {
  it('outboxNow is tried once more', async () => {
    await seed(atSite(1));
    fake.failNext('commit');
    expect(await outboxNow(ID(1), true)).toBe(true);
    expect(stored()).toStrictEqual([atSite(1, { now: true })]);
  });

  it('outboxReleased is tried once more', async () => {
    await seed(atSite(1));
    fake.failNext('commit');
    expect(await outboxReleased(ID(1), 7000)).toBe(true);
    expect(stored()).toStrictEqual([released(1, 7000)]);
  });

  it('outboxUnstored is tried once more', async () => {
    await seed(atSite(1));
    fake.failNext('commit');
    expect(await outboxUnstored(ID(1))).toBe(true);
    expect(stored()).toStrictEqual([refused(1, { reason: ONCE_HELD })]);
  });
});
