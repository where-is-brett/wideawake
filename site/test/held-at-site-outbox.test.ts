import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { HELD_STORE, OWN_LIST_MAX, outboxAll, outboxAtSite, outboxAtSiteDone, outboxCancel, outboxCancelDone, outboxDismiss, outboxHold, outboxRead, useIdbFactory } from '../public/app/device-key.js';

const ID = (n: number) => 'A'.repeat(20) + String(n).padStart(6, '0');
const BODY = '{"id":"signed-body"}';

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
};
const rec = (n: number, over: Partial<Rec> = {}): Rec => ({
  id: ID(n), item: 'item-a', choice: 'proposed', text: 'Yes', at: 1000 + n, state: 'held', body: BODY, tries: 0, claim: null, claimAt: null, reason: null, ...over,
});
const sending = (n: number, over: Partial<Rec> = {}): Rec => rec(n, { state: 'sending', claim: 'tok-a', claimAt: 5000, ...over });
const atSite = (n: number, over: Partial<Rec> = {}): Rec => rec(n, { state: 'atSite', body: null, ...over });
const marker = (n: number, at: number) => ({ id: ID(n), state: 'dismissed', at });
const withdrawn = (n: number, at: number) => ({ id: ID(n), state: 'withdrawn', at });
const cancelling = (n: number, over: Partial<Rec> = {}): Rec => rec(n, { state: 'cancelling', body: null, tries: 1, ...over });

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

describe('outboxAtSite', () => {
  it('moves sending under the right token to atSite, with body, claim and claimAt nulled', async () => {
    await seed(sending(1));
    expect(await outboxAtSite(ID(1), 'tok-a')).toBe(true);
    expect(one(ID(1))).toEqual(atSite(1));
  });

  it('does nothing under another token', async () => {
    await seed(sending(1));
    expect(await outboxAtSite(ID(1), 'tok-b')).toBe(false);
    expect(one(ID(1))).toEqual(sending(1));
  });

  it('does nothing to a record that is not sending, or is missing', async () => {
    await seed(rec(1), rec(2, { state: 'waiting' }), atSite(3), rec(4, { state: 'cancelling', body: null }));
    for (const n of [1, 2, 3, 4]) expect(await outboxAtSite(ID(n), 'tok-a'), String(n)).toBe(false);
    expect(await outboxAtSite(ID(9), 'tok-a')).toBe(false);
    expect(one(ID(1))).toEqual(rec(1));
    expect(one(ID(3))).toEqual(atSite(3));
  });

  it('refuses a bad id or token', async () => {
    await seed(sending(1));
    expect(await outboxAtSite('short', 'tok-a')).toBe(false);
    expect(await outboxAtSite(ID(1), '')).toBe(false);
    expect(one(ID(1))).toEqual(sending(1));
  });
});

describe('outboxAtSiteDone', () => {
  it('deletes an atSite record', async () => {
    await seed(atSite(1));
    expect(await outboxAtSiteDone(ID(1))).toBe(true);
    expect(stored()).toEqual([]);
  });

  it('is false, and changes nothing, in any other state', async () => {
    const others = [rec(1), rec(2, { state: 'waiting' }), sending(3), rec(4, { state: 'cancelling', body: null }), rec(5, { state: 'refused', body: null, reason: 'no' })];
    await seed(...others);
    for (let n = 1; n <= 5; n++) expect(await outboxAtSiteDone(ID(n)), String(n)).toBe(false);
    expect(await outboxAtSiteDone(ID(9))).toBe(false);
    expect(stored().length).toBe(5);
  });
});

describe('outboxCancel of atSite', () => {
  it('moves atSite to cancelling, body gone, and returns cancelling', async () => {
    await seed(atSite(1, { tries: 0 }));
    expect(await outboxCancel(ID(1))).toBe('cancelling');
    expect(one(ID(1))).toEqual(rec(1, { state: 'cancelling', body: null }));
  });

  it('still leaves a record in another state as it was', async () => {
    await seed(rec(1), sending(2));
    expect(await outboxCancel(ID(1))).toBe(false);
    expect(await outboxCancel(ID(2))).toBe(false);
  });
});

describe('two tabs', () => {
  // The store orders overlapping read-write transactions as a real database does.
  beforeEach(() => {
    fake = fakeIdb({ ordered: true });
    useIdbFactory(fake.factory);
  });

  it('done first: done wins, and the cancel then finds nothing', async () => {
    await seed(atSite(1));
    expect(await outboxAtSiteDone(ID(1))).toBe(true);
    expect(await outboxCancel(ID(1))).toBe(false);
    expect(one(ID(1))).toBeUndefined();
  });

  it('the other order: cancel first, then done finds nothing to delete', async () => {
    await seed(atSite(1));
    expect(await outboxCancel(ID(1))).toBe('cancelling');
    expect(await outboxAtSiteDone(ID(1))).toBe(false);
    expect(one(ID(1))?.state).toBe('cancelling');
  });

  it('both at once, done asked first: exactly one wins, done, and the record is gone', async () => {
    await seed(atSite(1));
    expect(await Promise.all([outboxAtSiteDone(ID(1)), outboxCancel(ID(1))])).toEqual([true, false]);
    expect(stored()).toEqual([]);
  });

  it('both at once, cancel asked first: exactly one wins, cancel, and the record is cancelling', async () => {
    await seed(atSite(1));
    expect(await Promise.all([outboxCancel(ID(1)), outboxAtSiteDone(ID(1))])).toEqual(['cancelling', false]);
    expect(stored()).toEqual([rec(1, { state: 'cancelling', body: null })]);
  });
});

describe('hold over atSite', () => {
  it('an atSite record of the same item blocks a new hold: busy, nothing put', async () => {
    await seed(atSite(1));
    expect(await outboxHold(rec(2))).toBe('busy');
    expect(stored()).toEqual([atSite(1)]);
  });

  it('an atSite record of another item does not block', async () => {
    await seed(atSite(1, { item: 'item-b' }));
    expect(await outboxHold(rec(2))).toBe('ok');
  });
});

describe('the normaliser and the cap', () => {
  it('keeps an atSite record, body null, as an outbox record', async () => {
    await seed(atSite(1));
    expect(await outboxAll()).toEqual([atSite(1)]);
    expect(await outboxRead()).toEqual([atSite(1)]);
  });

  it('refuses an atSite record that still has a body, a claim or a reason', async () => {
    await seed(atSite(1, { body: BODY }), atSite(2, { claim: 'x', claimAt: 1 }), atSite(3, { reason: 'no' }));
    expect(await outboxAll()).toEqual([]);
  });

  it('the cap never drops atSite, on a hold or a dismiss', async () => {
    const markers = Array.from({ length: 40 }, (_, i) => marker(100 + i, 10 + i));
    const sites = Array.from({ length: 9 }, (_, i) => atSite(10 + i, { item: 'i' + i }));
    await seed(...markers, ...sites);
    expect(stored().length).toBe(49);
    expect(await outboxHold(rec(1, { item: 'x1' }))).toBe('ok');
    expect(stored().length).toBe(OWN_LIST_MAX);
    expect(await outboxHold(rec(2, { item: 'x2' }))).toBe('ok');
    expect(await outboxDismiss(ID(3), 9000)).toBe(true);
    for (let i = 0; i < 9; i++) expect(one(ID(10 + i)), String(i)).toEqual(atSite(10 + i, { item: 'i' + i }));
  });
});

describe('the withdrawn marker', () => {
  it('a withdrawn verdict deletes the cancelling record and puts the marker in one read-write transaction', async () => {
    await seed(cancelling(1));
    const before = fake.transactions.length;
    expect(await outboxCancelDone(ID(1), 7000)).toBe(true);
    expect(stored()).toEqual([withdrawn(1, 7000)]);
    expect(fake.transactions.slice(before).map((t) => t.mode)).toEqual(['readwrite']);
  });

  it('with no withdrawn time (the held verdict) the record is deleted and no marker is put', async () => {
    await seed(cancelling(1));
    expect(await outboxCancelDone(ID(1))).toBe(true);
    expect(stored()).toEqual([]);
  });

  it("the marker's put fails: the delete fails with it, no marker, and the record stays cancelling", async () => {
    await seed(cancelling(1));
    fake.failNext('put');
    expect(await outboxCancelDone(ID(1), 7000)).toBe(false);
    expect(stored()).toEqual([cancelling(1)]);
  });

  it('the delete fails: no marker, and the record stays cancelling', async () => {
    await seed(cancelling(1));
    fake.failNext('delete');
    expect(await outboxCancelDone(ID(1), 7000)).toBe(false);
    expect(stored()).toEqual([cancelling(1)]);
  });

  it('no cancelling record: false, and no marker is put', async () => {
    await seed(atSite(1), rec(2));
    expect(await outboxCancelDone(ID(1), 7000)).toBe(false);
    expect(await outboxCancelDone(ID(2), 7000)).toBe(false);
    expect(await outboxCancelDone(ID(3), 7000)).toBe(false);
    expect(stored()).toEqual([atSite(1), rec(2)]);
  });

  it('a withdrawn time that is not a whole number puts nothing and deletes nothing', async () => {
    await seed(cancelling(1));
    for (const t of [1.5, Number.NaN, '7000', null]) expect(await outboxCancelDone(ID(1), t as never), String(t)).toBe(false);
    expect(stored()).toEqual([cancelling(1)]);
  });

  it('the normaliser keeps a withdrawn marker as a marker, and refuses one with anything more', async () => {
    await seed(withdrawn(1, 7000), { ...withdrawn(2, 7000), item: 'item-a' }, { id: ID(3), state: 'withdrawn', at: 1.5 });
    expect(await outboxAll()).toEqual([withdrawn(1, 7000)]);
    expect(await outboxRead()).toEqual([withdrawn(1, 7000)]);
  });

  it('a withdrawn marker keeps its id from a new hold, as a dismissed marker does', async () => {
    await seed(withdrawn(1, 7000));
    expect(await outboxHold(rec(1))).toBe('busy');
    expect(stored()).toEqual([withdrawn(1, 7000)]);
  });

  it('the cap prunes withdrawn and dismissed markers together, oldest first, on a hold and on a dismiss, and never a live record', async () => {
    // 48 markers, the two kinds alternating by age, and one record held at the site: 49.
    const markers = Array.from({ length: 48 }, (_, i) => (i % 2 === 0 ? withdrawn(100 + i, 10 + i) : marker(100 + i, 10 + i)));
    await seed(...markers, atSite(9, { item: 'i9' }));
    expect(await outboxHold(rec(1, { item: 'x1' }))).toBe('ok');
    expect(stored().length).toBe(OWN_LIST_MAX);
    expect(await outboxHold(rec(2, { item: 'x2' }))).toBe('ok');
    // The oldest marker (withdrawn, at 10) went.
    expect(one(ID(100))).toBeUndefined();
    expect(one(ID(101))).toEqual(marker(101, 11));
    expect(await outboxDismiss(ID(3), 9000)).toBe(true);
    // Then the next oldest (dismissed, at 11).
    expect(one(ID(101))).toBeUndefined();
    expect(one(ID(102))).toEqual(withdrawn(102, 12));
    expect(stored().length).toBe(OWN_LIST_MAX);
    expect(one(ID(9))).toEqual(atSite(9, { item: 'i9' }));
    expect(one(ID(1))).toEqual(rec(1, { item: 'x1' }));
    expect(one(ID(2))).toEqual(rec(2, { item: 'x2' }));
  });

  it('the cap never prunes a withdrawn marker younger than two minutes: a full store of fresh markers keeps them all, and an older one still goes first', async () => {
    const now = Date.now();
    // One withdrawn marker past two minutes, and 49 fresh ones (all younger than the oldest dismissed marker would be).
    const fresh = Array.from({ length: 49 }, (_, i) => withdrawn(100 + i, now - 1_000 - i));
    await seed(withdrawn(99, now - 200_000), ...fresh);
    expect(stored().length).toBe(OWN_LIST_MAX);
    // A hold over the cap: only the stale marker may go.
    expect(await outboxHold(rec(1, { item: 'x1', at: now }))).toBe('ok');
    expect(one(ID(99))).toBeUndefined();
    expect(stored().length).toBe(OWN_LIST_MAX);
    // Another hold and a dismiss: no marker may go, so the store goes past the cap and every fresh marker survives.
    expect(await outboxHold(rec(2, { item: 'x2', at: now }))).toBe('ok');
    expect(await outboxDismiss(ID(3), now)).toBe(true);
    for (const m of fresh) expect(one(m.id), m.id).toEqual(m);
    expect(stored().length).toBe(OWN_LIST_MAX + 2);
    // A dismissed marker is never kept back: a later cap takes it before any fresh withdrawn one.
    expect(await outboxDismiss(ID(4), now)).toBe(true);
    expect(one(ID(3))).toBeUndefined();
    for (const m of fresh) expect(one(m.id), m.id).toEqual(m);
  });

  it("a withdraw's own cap never prunes a fresh withdrawn marker either", async () => {
    const now = Date.now();
    const fresh = Array.from({ length: 50 }, (_, i) => withdrawn(100 + i, now - 1_000 - i));
    await seed(...fresh, cancelling(1));
    expect(await outboxCancelDone(ID(1), now)).toBe(true);
    for (const m of fresh) expect(one(m.id), m.id).toEqual(m);
    expect(one(ID(1))).toEqual(withdrawn(1, now));
    expect(stored().length).toBe(51);
  });

  it('the marker put by a withdraw caps the store as a dismiss does: only other markers go, oldest first, never itself or a live record', async () => {
    // Over the cap already: 50 markers, one cancelling record and one held at the site.
    const markers = Array.from({ length: 50 }, (_, i) => (i % 2 === 0 ? marker(100 + i, 10 + i) : withdrawn(100 + i, 10 + i)));
    await seed(...markers, cancelling(1), atSite(9, { item: 'i9' }));
    // Its own time is the oldest of all: the new marker still never trims itself.
    expect(await outboxCancelDone(ID(1), 1)).toBe(true);
    expect(one(ID(1))).toEqual(withdrawn(1, 1));
    expect(one(ID(9))).toEqual(atSite(9, { item: 'i9' }));
    // 52 stored, so the two oldest other markers go (dismissed at 10, withdrawn at 11), and no more.
    expect(one(ID(100))).toBeUndefined();
    expect(one(ID(101))).toBeUndefined();
    expect(one(ID(102))).toEqual(marker(102, 12));
    expect(stored().length).toBe(OWN_LIST_MAX);
  });
});

describe('a record whose atSite write has not landed yet: still sending under the claim that got the 201', () => {
  it("outboxCancel with that claim moves it to cancelling, body and claim gone; with another claim or none it is left", async () => {
    await seed(sending(1, { tries: 0 }));
    expect(await outboxCancel(ID(1))).toBe(false);
    expect(await outboxCancel(ID(1), 'tok-b')).toBe(false);
    expect(one(ID(1))).toEqual(sending(1, { tries: 0 }));
    expect(await outboxCancel(ID(1), 'tok-a')).toBe('cancelling');
    expect(one(ID(1))).toEqual(rec(1, { state: 'cancelling', body: null, tries: 0 }));
  });

  it('outboxAtSiteDone with that claim deletes it; with another claim or none it is left', async () => {
    await seed(sending(1));
    expect(await outboxAtSiteDone(ID(1))).toBe(false);
    expect(await outboxAtSiteDone(ID(1), 'tok-b')).toBe(false);
    expect(one(ID(1))).toEqual(sending(1));
    expect(await outboxAtSiteDone(ID(1), 'tok-a')).toBe(true);
    expect(stored()).toEqual([]);
  });

  it('a claim given with an atSite record changes nothing about it: done and cancel act as without one', async () => {
    await seed(atSite(1), atSite(2));
    expect(await outboxAtSiteDone(ID(1), 'tok-a')).toBe(true);
    expect(await outboxCancel(ID(2), 'tok-a')).toBe('cancelling');
    expect(stored()).toEqual([rec(2, { state: 'cancelling', body: null })]);
  });
});
