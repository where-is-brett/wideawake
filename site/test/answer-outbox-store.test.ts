import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { HELD_STORE, OWN_LIST_MAX, heldList, heldPut, outboxAll, outboxCancel, outboxCancelDone, outboxClaim, outboxDismiss, outboxHold, outboxRead, outboxSettle, outboxUndo, useIdbFactory } from '../public/app/device-key.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';

const ID = (n: number) => 'A'.repeat(20) + String(n).padStart(6, '0');
const BODY = '{"id":"signed-body"}';
const STALE = WRITE_TIMEOUT_MS + 5000;

type Rec = {
  id: string;
  item: string;
  choice: 'proposed' | 'option';
  text: string;
  at: number;
  state: 'held' | 'waiting' | 'sending' | 'cancelling' | 'refused';
  body: string | null;
  tries: number;
  claim: string | null;
  claimAt: number | null;
  reason: string | null;
};
const held = (n: number, over: Partial<Rec> = {}): Rec => ({
  id: ID(n), item: 'item-a', choice: 'proposed', text: 'Yes', at: 1000 + n, state: 'held', body: BODY, tries: 0, claim: null, claimAt: null, reason: null, ...over,
});
const waiting = (n: number, over: Partial<Rec> = {}): Rec => held(n, { state: 'waiting', ...over });
const sending = (n: number, over: Partial<Rec> = {}): Rec => held(n, { state: 'sending', claim: 'tok-a', claimAt: 5000, ...over });
const marker = (n: number, at: number) => ({ id: ID(n), state: 'dismissed', at });
const oldShape = (n: number, state: 'held' | 'sending', item = 'item-a') => ({ id: ID(n), item, choice: 'proposed', text: 'Yes', at: 900 + n, state });

type Fake = ReturnType<typeof fakeIdb>;
let fake: Fake;
beforeEach(() => {
  fake = fakeIdb();
  useIdbFactory(fake.factory);
});
afterEach(() => useIdbFactory(null));

/** Puts records straight into the fake's store, as another tab or an earlier load would have left them. */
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

describe('hold', () => {
  it('puts a valid record', async () => {
    expect(await outboxHold(held(1))).toBe('ok');
    expect(stored()).toEqual([held(1)]);
  });

  it('refuses an invalid record and puts nothing', async () => {
    const bad: unknown[] = [
      held(1, { id: 'short' }),
      held(1, { item: '' }),
      held(1, { choice: 'other' as any }),
      held(1, { text: 5 as any }),
      held(1, { at: 1.5 }),
      held(1, { state: 'waiting' }),
      held(1, { state: 'sending' }),
      held(1, { body: null }),
      held(1, { body: '' }),
      held(1, { body: 'x'.repeat(65_537) }),
      held(1, { tries: 1 }),
      held(1, { tries: -1 }),
      held(1, { claim: 'tok' }),
      held(1, { claimAt: 5 }),
      held(1, { reason: 'why' }),
      { ...held(1), extra: 1 },
      (() => {
        const r: any = held(1);
        delete r.reason;
        return r;
      })(),
      null,
      'text',
    ];
    for (const b of bad) {
      expect(await outboxHold(b as any), JSON.stringify(b)).toBe('failed');
    }
    expect(stored()).toEqual([]);
    expect(await outboxHold(held(2, { body: 'x'.repeat(65_536) }))).toBe('ok');
  });

  it('supersedes the item\'s held and never-tried waiting records, from any tab, old shape too, and leaves other items alone', async () => {
    await seed(
      held(1),
      waiting(2),
      oldShape(3, 'held'),
      held(4, { item: 'item-b' }),
      waiting(5, { item: 'item-b' }),
      { id: ID(6), state: 'dismissed', at: 3 },
    );
    useIdbFactory(fake.factory); // a second tab
    expect(await outboxHold(held(9))).toBe('ok');
    const ids = stored().map((r) => r.id).sort();
    expect(ids).toEqual([ID(4), ID(5), ID(6), ID(9)]);
  });

  it('C2: a record sending or cancelling for the item, from another tab, gives busy and puts nothing', async () => {
    for (const other of [sending(1, { claim: 'tab-a' }), held(1, { state: 'cancelling', body: null }), oldShape(1, 'sending')]) {
      useIdbFactory(null);
      fake = fakeIdb();
      useIdbFactory(fake.factory);
      await seed(other, held(2));
      useIdbFactory(fake.factory); // tab B
      const before = stored();
      expect(await outboxHold(held(9)), JSON.stringify(other)).toBe('busy');
      expect(stored()).toEqual(before);
    }
  });

  it('C3: a waiting record that has had a try gives busy and is untouched', async () => {
    await seed(waiting(1, { tries: 1 }));
    expect(await outboxHold(held(9))).toBe('busy');
    expect(stored()).toEqual([waiting(1, { tries: 1 })]);
  });

  it('a record already stored under the same id that is not a held record of the item gives busy and is untouched', async () => {
    const others: unknown[] = [
      sending(1),
      held(1, { state: 'cancelling', body: null }),
      held(1, { state: 'refused', body: null, reason: 'no' }),
      waiting(1),
      held(1, { item: 'item-b' }),
      marker(1, 77),
      oldShape(1, 'sending'),
      oldShape(1, 'held', 'item-b'),
    ];
    for (const other of others) {
      useIdbFactory(null);
      fake = fakeIdb();
      useIdbFactory(fake.factory);
      await seed(other);
      expect(await outboxHold(held(1)), JSON.stringify(other)).toBe('busy');
      expect(stored(), JSON.stringify(other)).toEqual([other]);
    }
  });

  it('a held record of the same item under the same id is replaced', async () => {
    await seed(held(1, { text: 'Old' }));
    expect(await outboxHold(held(1, { text: 'New' }))).toBe('ok');
    expect(stored()).toEqual([held(1, { text: 'New' })]);
  });

  it('another item\'s sending record does not block the hold', async () => {
    await seed(sending(1, { item: 'item-b' }));
    expect(await outboxHold(held(9))).toBe('ok');
    expect(stored().map((r) => r.id).sort()).toEqual([ID(1), ID(9)]);
  });
});

describe('claim', () => {
  it('a held record is claimed only when it is due', async () => {
    await seed(held(1));
    expect(await outboxClaim(ID(1), 'tok', 7000, () => false)).toBeNull();
    expect(one(ID(1)).state).toBe('held');
    const got = await outboxClaim(ID(1), 'tok', 7000, (r: any) => r.id === ID(1));
    expect(got).toEqual({ ...held(1), state: 'sending', claim: 'tok', claimAt: 7000 });
    expect(one(ID(1))).toEqual(got);
  });

  it('calls isDue inside the transaction with the stored record', async () => {
    await seed(held(1));
    const seen: unknown[] = [];
    await outboxClaim(ID(1), 'tok', 7000, (r: any) => (seen.push(r), false));
    expect(seen).toEqual([held(1)]);
  });

  it('an isDue that throws gives null, settles, and leaves the record', async () => {
    await seed(held(1));
    const got = await outboxClaim(ID(1), 'tok', 7000, () => {
      throw new Error('boom');
    });
    expect(got).toBeNull();
    expect(one(ID(1))).toEqual(held(1));
    expect(await outboxClaim(ID(1), 'tok', 7000, () => true)).not.toBeNull();
  });

  it('an isDue that gives a truthy non-boolean counts as not due', async () => {
    await seed(held(1));
    for (const v of [1, 'yes', {}, [true]]) {
      expect(await outboxClaim(ID(1), 'tok', 7000, (() => v) as any), String(v)).toBeNull();
    }
    expect(one(ID(1))).toEqual(held(1));
  });

  it('a waiting record is claimed, whatever isDue says', async () => {
    await seed(waiting(1, { tries: 2 }));
    const got = await outboxClaim(ID(1), 'tok', 7000, () => false);
    expect(got).toEqual({ ...waiting(1, { tries: 2 }), state: 'sending', claim: 'tok', claimAt: 7000 });
  });

  it('a sending record is claimed only when its claim is stale', async () => {
    await seed(sending(1, { claim: 'a', claimAt: 10_000 }));
    expect(await outboxClaim(ID(1), 'b', 10_000 + STALE, () => true)).toBeNull();
    expect(one(ID(1)).claim).toBe('a');
    const got = await outboxClaim(ID(1), 'b', 10_000 + STALE + 1, () => true);
    expect(got).toEqual({ ...sending(1), claim: 'b', claimAt: 10_000 + STALE + 1 });
    expect(one(ID(1)).claim).toBe('b');
  });

  it('a cancelling record is never claimed', async () => {
    await seed(held(1, { state: 'cancelling', body: null }));
    expect(await outboxClaim(ID(1), 'tok', 1_000_000, () => true)).toBeNull();
    expect(one(ID(1)).state).toBe('cancelling');
  });

  it('a record without a body, a refused one and a missing one give null', async () => {
    await seed(held(1, { body: null }), held(2, { state: 'refused', body: null, reason: 'no' }));
    expect(await outboxClaim(ID(1), 'tok', 7000, () => true)).toBeNull();
    expect(await outboxClaim(ID(2), 'tok', 7000, () => true)).toBeNull();
    expect(await outboxClaim(ID(3), 'tok', 7000, () => true)).toBeNull();
    expect(one(ID(1)).state).toBe('held');
  });

  it('gives null when the transaction fails', async () => {
    await seed(waiting(1));
    fake.failNext('commit');
    expect(await outboxClaim(ID(1), 'tok', 7000, () => true)).toBeNull();
    expect(one(ID(1)).state).toBe('waiting');
  });
});

describe('settle', () => {
  const targets: ('waiting' | 'sent' | 'refused' | 'gone')[] = ['waiting', 'sent', 'refused', 'gone'];

  it('with the wrong token, every outcome does nothing and gives false', async () => {
    for (const to of targets) {
      await seed(sending(1, { claim: 'mine' }));
      expect(await outboxSettle(ID(1), 'other', to, 'why'), to).toBe(false);
      expect(one(ID(1)), to).toEqual(sending(1, { claim: 'mine' }));
    }
  });

  it('does nothing unless the record is sending', async () => {
    await seed(held(1), waiting(2), held(3, { state: 'cancelling', body: null }));
    for (const n of [1, 2, 3, 4]) expect(await outboxSettle(ID(n), 'tok-a', 'gone')).toBe(false);
    expect(stored().length).toBe(3);
  });

  it('waiting adds a try and frees the claim', async () => {
    await seed(sending(1, { tries: 2 }));
    expect(await outboxSettle(ID(1), 'tok-a', 'waiting')).toBe(true);
    expect(one(ID(1))).toEqual({ ...held(1), state: 'waiting', tries: 3, claim: null, claimAt: null });
  });

  it('waiting with noTry frees the claim without counting a try; without it, or with anything but true, the try is counted', async () => {
    await seed(sending(1, { tries: 2 }), sending(2, { tries: 2 }), sending(3, { tries: 2 }));
    expect(await outboxSettle(ID(1), 'tok-a', 'waiting', undefined, true)).toBe(true);
    expect(one(ID(1))).toEqual({ ...held(1), state: 'waiting', tries: 2, claim: null, claimAt: null });
    expect(await outboxSettle(ID(2), 'tok-a', 'waiting', undefined, false)).toBe(true);
    expect(one(ID(2))!.tries).toBe(3);
    expect(await outboxSettle(ID(3), 'tok-a', 'waiting', undefined, 'yes' as never)).toBe(true);
    expect(one(ID(3))!.tries).toBe(3);
  });

  it('noTry with the wrong token still does nothing', async () => {
    await seed(sending(1, { tries: 2 }));
    expect(await outboxSettle(ID(1), 'tok-b', 'waiting', undefined, true)).toBe(false);
    expect(one(ID(1))).toEqual(sending(1, { tries: 2 }));
  });

  it('sent and gone delete the record', async () => {
    await seed(sending(1), sending(2));
    expect(await outboxSettle(ID(1), 'tok-a', 'sent')).toBe(true);
    expect(await outboxSettle(ID(2), 'tok-a', 'gone')).toBe(true);
    expect(stored()).toEqual([]);
  });

  it('refused drops the body, keeps the reason, and needs a valid reason', async () => {
    await seed(sending(1));
    expect(await outboxSettle(ID(1), 'tok-a', 'refused')).toBe(false);
    expect(await outboxSettle(ID(1), 'tok-a', 'refused', '')).toBe(false);
    expect(await outboxSettle(ID(1), 'tok-a', 'refused', 'x'.repeat(501))).toBe(false);
    expect(one(ID(1))).toEqual(sending(1));
    expect(await outboxSettle(ID(1), 'tok-a', 'refused', 'The reason.')).toBe(true);
    expect(one(ID(1))).toEqual({ ...held(1), state: 'refused', body: null, claim: null, claimAt: null, reason: 'The reason.' });
  });

  it('an unknown outcome does nothing', async () => {
    await seed(sending(1));
    expect(await outboxSettle(ID(1), 'tok-a', 'later' as any)).toBe(false);
    expect(one(ID(1))).toEqual(sending(1));
  });

  it('gives false when the transaction fails, leaving the record as it was', async () => {
    await seed(sending(1));
    fake.failNext('commit');
    expect(await outboxSettle(ID(1), 'tok-a', 'sent')).toBe(false);
    expect(one(ID(1))).toEqual(sending(1));
  });
});

describe('C1: the frozen page, step by step', () => {
  it('a late settle from the first claimant does nothing to a cancelling record', async () => {
    await seed(waiting(1, { tries: 1 }));
    const a = await outboxClaim(ID(1), 'a', 1000, () => true);
    expect(a?.claim).toBe('a');
    const b = await outboxClaim(ID(1), 'b', 1000 + STALE + 1, () => true);
    expect(b?.claim).toBe('b');
    expect(await outboxSettle(ID(1), 'b', 'waiting')).toBe(true);
    expect(one(ID(1)).state).toBe('waiting');
    expect(await outboxCancel(ID(1))).toBe('cancelling');
    expect(one(ID(1)).body).toBeNull();
    expect(await outboxSettle(ID(1), 'a', 'waiting')).toBe(false);
    expect(one(ID(1)).state).toBe('cancelling');
    expect(await outboxClaim(ID(1), 'a', 9_000_000, () => true)).toBeNull();
    expect(await outboxClaim(ID(1), 'b', 9_000_000, () => true)).toBeNull();
    expect(one(ID(1)).state).toBe('cancelling');
    expect(await outboxCancelDone(ID(1))).toBe(true);
    expect(stored()).toEqual([]);
  });
});

describe('undo', () => {
  it('deletes a held record, old shape too', async () => {
    await seed(held(1), oldShape(2, 'held'));
    expect(await outboxUndo(ID(1))).toBe(true);
    expect(await outboxUndo(ID(2))).toBe(true);
    expect(stored()).toEqual([]);
  });

  it('gives false for waiting, sending, cancelling, refused and a missing record, and changes nothing', async () => {
    await seed(waiting(1), sending(2), held(3, { state: 'cancelling', body: null }), held(4, { state: 'refused', body: null, reason: 'no' }), oldShape(5, 'sending'));
    const before = stored();
    for (const n of [1, 2, 3, 4, 5, 6]) expect(await outboxUndo(ID(n)), String(n)).toBe(false);
    expect(stored()).toEqual(before);
  });

  it('tries once more after a failed transaction, and gives true', async () => {
    await seed(held(1));
    fake.failNext('commit');
    expect(await outboxUndo(ID(1))).toBe(true);
    expect(stored()).toEqual([]);
  });

  it('gives false after two failed transactions, and does not try a third time', async () => {
    await seed(held(1));
    fake.failNext('commit');
    fake.failNext('commit');
    expect(await outboxUndo(ID(1))).toBe(false);
    expect(one(ID(1)).state).toBe('held');
  });

  it('does not retry when the transaction completed and found the wrong state', async () => {
    await seed(waiting(1));
    const count = () => fake.transactions.length;
    const before = count();
    expect(await outboxUndo(ID(1))).toBe(false);
    expect(count() - before).toBe(1);
  });
});

describe('cancel', () => {
  it('deletes a waiting record that never had a try', async () => {
    await seed(waiting(1));
    expect(await outboxCancel(ID(1))).toBe('deleted');
    expect(stored()).toEqual([]);
  });

  it('makes a waiting record with tries into cancelling and drops the body', async () => {
    await seed(waiting(1, { tries: 2 }));
    expect(await outboxCancel(ID(1))).toBe('cancelling');
    expect(one(ID(1))).toEqual({ ...held(1), state: 'cancelling', tries: 2, body: null, claim: null, claimAt: null });
  });

  it('gives false for sending, held, cancelling, refused and missing', async () => {
    await seed(sending(1), held(2), held(3, { state: 'cancelling', body: null }), held(4, { state: 'refused', body: null, reason: 'no' }));
    const before = stored();
    for (const n of [1, 2, 3, 4, 5]) expect(await outboxCancel(ID(n)), String(n)).toBe(false);
    expect(stored()).toEqual(before);
  });

  it('tries once more after a failed transaction', async () => {
    await seed(waiting(1, { tries: 1 }));
    fake.failNext('commit');
    expect(await outboxCancel(ID(1))).toBe('cancelling');
  });

  it('does not retry when the transaction completed and found the wrong state', async () => {
    await seed(sending(1));
    const before = fake.transactions.length;
    expect(await outboxCancel(ID(1))).toBe(false);
    expect(fake.transactions.length - before).toBe(1);
  });
});

describe('cancel done', () => {
  it('deletes a cancelling record only', async () => {
    await seed(held(1, { state: 'cancelling', body: null }), waiting(2), held(3));
    expect(await outboxCancelDone(ID(1))).toBe(true);
    expect(await outboxCancelDone(ID(2))).toBe(false);
    expect(await outboxCancelDone(ID(3))).toBe(false);
    expect(await outboxCancelDone(ID(4))).toBe(false);
    expect(stored().map((r) => r.id)).toEqual([ID(2), ID(3)]);
  });
});

describe('dismiss', () => {
  it('deletes a refused record', async () => {
    await seed(held(1, { state: 'refused', body: null, reason: 'no' }));
    expect(await outboxDismiss(ID(1), 5000)).toBe(true);
    expect(stored()).toEqual([]);
  });

  it('puts a marker for an unknown id', async () => {
    expect(await outboxDismiss(ID(1), 5000)).toBe(true);
    expect(stored()).toEqual([{ id: ID(1), state: 'dismissed', at: 5000 }]);
  });

  it('leaves a record in any other state as it is, and gives false', async () => {
    await seed(waiting(1), held(2), sending(3), held(4, { state: 'cancelling', body: null }), marker(5, 77));
    const before = stored();
    for (const n of [1, 2, 3, 4, 5]) expect(await outboxDismiss(ID(n), 5000), String(n)).toBe(false);
    expect(stored()).toEqual(before);
  });

  it('a bad id gives false and puts nothing', async () => {
    for (const bad of ['', 'short', 'A'.repeat(20) + '12345', 'A'.repeat(20) + '1234567', 5 as any, null as any]) {
      expect(await outboxDismiss(bad, 5000), String(bad)).toBe(false);
    }
    expect(stored()).toEqual([]);
  });

  it('the cap holds after a dismiss: only the oldest markers are trimmed', async () => {
    const markers = Array.from({ length: 45 }, (_, i) => marker(100 + i, 10 + i));
    const live = [held(1, { item: 'i1' }), waiting(2, { item: 'i2' }), sending(3, { item: 'i3' }), held(4, { item: 'i4', state: 'cancelling', body: null }), held(5, { item: 'i5', state: 'refused', body: null, reason: 'no' })];
    await seed(...markers, ...live);
    expect(await outboxDismiss(ID(9), 9000)).toBe(true);
    const all = stored();
    expect(all.length).toBe(OWN_LIST_MAX);
    expect(one(ID(9))).toEqual(marker(9, 9000));
    const left = all.filter((r) => r.state === 'dismissed').map((r) => r.at).sort((a, b) => a - b);
    expect(left.length).toBe(45);
    expect(left[0]).toBe(11);
    for (const n of [1, 2, 3, 4, 5]) expect(one(ID(n)), String(n)).toBeTruthy();
  });

  it('a dismiss never trims its own marker, even when every other marker is newer', async () => {
    const markers = Array.from({ length: 45 }, (_, i) => marker(100 + i, 1000 + i));
    const live = [held(1, { item: 'i1' }), waiting(2, { item: 'i2' }), sending(3, { item: 'i3' }), held(4, { item: 'i4', state: 'cancelling', body: null }), held(5, { item: 'i5', state: 'refused', body: null, reason: 'no' })];
    await seed(...markers, ...live);
    expect(await outboxDismiss(ID(9), 5)).toBe(true);
    expect(stored().length).toBe(OWN_LIST_MAX);
    expect(one(ID(9))).toEqual(marker(9, 5));
    expect(one(ID(100)), 'the oldest other marker goes').toBeUndefined();
    expect(one(ID(101))).toBeTruthy();
  });

  it('the dismiss cap counts only records with a string id, as hold does', async () => {
    const markers = Array.from({ length: 45 }, (_, i) => marker(100 + i, 10 + i));
    const live = [held(1, { item: 'i1' }), waiting(2, { item: 'i2' }), sending(3, { item: 'i3' }), held(4, { item: 'i4', state: 'cancelling', body: null })];
    await seed(...markers, ...live, { id: 7 });
    expect(await outboxDismiss(ID(9), 9000)).toBe(true);
    expect(stored().filter((r) => r.state === 'dismissed').length).toBe(46);
    expect(one(ID(100))).toBeTruthy();
  });

  it('refuses a clock that is not a safe integer', async () => {
    expect(await outboxDismiss(ID(1), 1.5)).toBe(false);
    expect(stored()).toEqual([]);
  });
});

describe('the cap', () => {
  it('trims the oldest dismissed markers only', async () => {
    const markers = Array.from({ length: 45 }, (_, i) => marker(100 + i, 10 + i));
    const live = [held(1, { item: 'i1' }), waiting(2, { item: 'i2' }), sending(3, { item: 'i3' }), held(4, { item: 'i4', state: 'cancelling', body: null }), held(5, { item: 'i5', state: 'refused', body: null, reason: 'no' })];
    await seed(...markers, ...live);
    expect(stored().length).toBe(OWN_LIST_MAX);
    expect(await outboxHold(held(9, { item: 'i9' }))).toBe('ok');
    const all = stored();
    expect(all.length).toBe(OWN_LIST_MAX);
    const left = all.filter((r) => r.state === 'dismissed').map((r) => r.at).sort((a, b) => a - b);
    expect(left[0]).toBe(11);
    expect(left.length).toBe(44);
    for (const n of [1, 2, 3, 4, 5, 9]) expect(one(ID(n)), String(n)).toBeTruthy();
  });

  it('the records a hold supersedes make room, so no marker is trimmed', async () => {
    const markers = Array.from({ length: 40 }, (_, i) => marker(100 + i, 10 + i));
    const others = Array.from({ length: 8 }, (_, i) => held(10 + i, { item: 'o' + i }));
    await seed(...markers, ...others, held(1, { item: 'x' }), waiting(2, { item: 'x' }));
    expect(stored().length).toBe(50);
    expect(await outboxHold(held(9, { item: 'x' }))).toBe('ok');
    const all = stored();
    expect(all.length).toBe(49);
    expect(all.filter((r) => r.state === 'dismissed').length).toBe(40);
  });

  it('never trims a live or refused record, even with more than 50 of them', async () => {
    const live = Array.from({ length: 52 }, (_, i) => held(200 + i, { item: 'it' + i, at: 1 + i, state: i % 2 ? 'refused' : 'waiting', body: i % 2 ? null : BODY, reason: i % 2 ? 'no' : null }));
    await seed(...live, marker(1, 1), marker(2, 2));
    expect(await outboxHold(held(9, { item: 'new' }))).toBe('ok');
    const all = stored();
    expect(all.filter((r) => r.state === 'dismissed')).toEqual([]);
    expect(all.length).toBe(53);
  });
});

describe('outboxAll', () => {
  it('returns valid records and markers, and an old-shape record normalised', async () => {
    await seed(
      held(1),
      marker(2, 50),
      oldShape(3, 'held'),
      oldShape(4, 'sending'),
      held(5, { state: 'refused', body: null, reason: 'no' }),
    );
    const all = await outboxAll();
    expect(all.length).toBe(5);
    const by = (n: number) => all.find((r: any) => r.id === ID(n));
    expect(by(1)).toEqual(held(1));
    expect(by(2)).toEqual(marker(2, 50));
    expect(by(3)).toEqual({ ...oldShape(3, 'held'), body: null, tries: 0, claim: null, claimAt: null, reason: null });
    expect(by(4)).toEqual({ ...oldShape(4, 'sending'), body: null, tries: 0, claim: null, claimAt: null, reason: null });
    expect(by(5)).toEqual(held(5, { state: 'refused', body: null, reason: 'no' }));
  });

  it('skips garbage', async () => {
    await seed(
      held(1),
      { ...held(2), extra: 1 },
      { ...held(3), state: 'refused' },
      held(4, { state: 'sending' }),
      held(5, { state: 'cancelling' }),
      { id: ID(6), state: 'dismissed' },
      { id: ID(7), state: 'dismissed', at: 1.5 },
      { id: 'bad', item: 'x' },
    );
    const all = await outboxAll();
    expect(all.map((r: any) => r.id)).toEqual([ID(1)]);
  });

  it('gives an empty list when the read fails', async () => {
    await seed(held(1));
    fake.failNext('getAll');
    expect(await outboxAll()).toEqual([]);
  });
});

describe('outboxRead', () => {
  it('returns what outboxAll returns when the read works', async () => {
    await seed(held(1), marker(2, 50), oldShape(3, 'held'), { ...held(4), extra: 1 });
    const read = await outboxRead();
    expect(read).toEqual(await outboxAll());
    expect(read!.map((r: any) => r.id).sort()).toEqual([ID(1), ID(2), ID(3)]);
  });

  it('gives an empty list, not null, for a store with nothing in it', async () => {
    expect(await outboxRead()).toEqual([]);
  });

  it('tries once more after one failed read', async () => {
    await seed(held(1));
    fake.failNext('getAll');
    const read = await outboxRead();
    expect(read!.map((r: any) => r.id)).toEqual([ID(1)]);
  });

  it('gives null after two failed reads, and does not try a third time', async () => {
    await seed(held(1));
    fake.failNext('getAll');
    fake.failNext('getAll');
    fake.failNext('getAll');
    expect(await outboxRead()).toBeNull();
    expect((await outboxRead())!.map((r: any) => r.id), 'the third failure was left for the next read').toEqual([ID(1)]);
  });

  it('outboxAll still gives an empty list on a failed read', async () => {
    await seed(held(1));
    fake.failNext('getAll');
    expect(await outboxAll()).toEqual([]);
  });
});

describe('the old held-store API is unchanged', () => {
  it('heldPut and heldList still work on old-shape records beside outbox records', async () => {
    await seed(held(1, { item: 'other' }));
    expect(await heldPut({ id: ID(2), item: 'item-a', choice: 'proposed', text: 'Yes', at: 5, state: 'held' })).toBe(true);
    expect((await heldList()).map((r) => r.id)).toEqual([ID(2)]);
  });
});
