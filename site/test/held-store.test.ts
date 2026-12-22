import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { HELD_STORE, IDB_NAME, OWN_LIST_MAX, heldDelete, heldList, heldPut, heldSending, ownList, useIdbFactory } from '../public/app/device-key.js';

const ID = (n: number) => 'A'.repeat(20) + String(n).padStart(6, '0');
const SIG = 'A'.repeat(86);
const rec = { id: ID(1), item: 'v2-tap', choice: 'proposed', text: 'Yes', at: 1, state: 'held' } as const;

type Fake = ReturnType<typeof fakeIdb>;
let trace: string[];
let fake: Fake;
beforeEach(() => {
  trace = [];
  fake = fakeIdb({ trace });
  useIdbFactory(fake.factory);
});
afterEach(() => useIdbFactory(null));

/** Opens a database through the fake's own API. */
function open(f: Fake, name: string, version: number, upgrade?: (db: any) => void): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = f.factory.open(name, version);
    req.addEventListener('upgradeneeded', () => upgrade?.(req.result));
    req.addEventListener('success', () => resolve(req.result));
    req.addEventListener('error', () => reject(req.error));
  });
}
/** Runs one transaction through the fake's own API; resolves with the log of events in the order they fired. */
function run(db: any, mode: string, body: (store: any, log: string[]) => void, log: string[] = []): Promise<string[]> {
  return new Promise((resolve) => {
    const tx = db.transaction(HELD_STORE, mode);
    tx.addEventListener('complete', () => {
      log.push('complete');
      resolve(log);
    });
    tx.addEventListener('abort', () => {
      log.push('abort');
      resolve(log);
    });
    body(tx.objectStore(HELD_STORE), log);
  });
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the fake itself', () => {
  it('the fake keeps what it is given, and fires complete after the writes', async () => {
    const db = await open(fake, 'a', 1, (d) => d.createObjectStore(HELD_STORE, { keyPath: 'id' }));
    const value = { id: 'k', nested: { n: 1 } };
    await run(db, 'readwrite', (s) => s.put(value));
    let got: any;
    await run(db, 'readonly', (s) => {
      s.get('k').addEventListener('success', (e: any) => (got = e.target.result));
    });
    expect(got).toEqual(value);
    expect(got).not.toBe(value);
    expect(got.nested).not.toBe(value.nested);

    const log = await run(db, 'readwrite', (s, l) => {
      for (const id of ['x', 'y', 'z']) s.put({ id }).addEventListener('success', () => l.push('success:' + id));
    });
    expect(log).toEqual(['success:x', 'success:y', 'success:z', 'complete']);
    expect(trace).toEqual(['idb:put:complete', 'idb:get:complete', 'idb:put:complete']);

    const plain = await open(fake, 'plain', 1, (d) => d.createObjectStore('loose'));
    let loose: any;
    await new Promise<void>((resolve) => {
      const tx = plain.transaction('loose', 'readwrite');
      const s = tx.objectStore('loose');
      s.put({ v: 1 }, 'key-1');
      s.get('key-1').addEventListener('success', (e: any) => (loose = e.target.result));
      tx.addEventListener('complete', () => resolve());
    });
    expect(loose).toEqual({ v: 1 });

    const b = await open(fake, 'b', 3, (d) => d.createObjectStore(HELD_STORE, { keyPath: 'id' }));
    await run(b, 'readwrite', (s) => s.put({ id: 'only-b' }));
    expect(fake.dump(HELD_STORE)).toEqual(expect.arrayContaining([{ id: 'k', nested: { n: 1 } }]));
    const again = await open(fake, 'b', 3);
    let inB: any[] = [];
    await run(again, 'readonly', (s) => {
      s.getAll().addEventListener('success', (e: any) => (inB = e.target.result));
    });
    expect(inB).toEqual([{ id: 'only-b' }]);
    let inA: any[] = [];
    await run(db, 'readonly', (s) => {
      s.getAll().addEventListener('success', (e: any) => (inA = e.target.result));
    });
    expect(inA.map((r) => r.id)).toEqual(['k', 'x', 'y', 'z']);
    await expect(open(fake, 'b', 2)).rejects.toBeTruthy();
  });

  it('the fake holds complete while stalled, and traces one op for each transaction', async () => {
    const db = await open(fake, 'a', 1, (d) => d.createObjectStore(HELD_STORE, { keyPath: 'id' }));
    const release = fake.stallNext();
    let done = false;
    const p = run(db, 'readwrite', (s) => s.put({ id: 'a' })).then(() => (done = true));
    await settle();
    expect(done).toBe(false);
    expect(trace).toEqual([]);
    release();
    await p;
    expect(trace).toEqual(['idb:put:complete']);

    // A transaction's op is 'put' if it made any put, else 'delete' if it made any delete, else its first request's op.
    trace.length = 0;
    await run(db, 'readwrite', (s) => {
      s.get('a');
      s.put({ id: 'b' });
    });
    expect(trace).toEqual(['idb:put:complete']);
    trace.length = 0;
    await run(db, 'readwrite', (s) => {
      s.delete('a');
      s.put({ id: 'c' });
    });
    expect(trace).toEqual(['idb:put:complete']);
    trace.length = 0;
    await run(db, 'readwrite', (s) => {
      s.delete('b');
    });
    expect(trace).toEqual(['idb:delete:complete']);
  });
});

describe('the held store', () => {
  it('a held record is written whole, with strict durability, and read back', async () => {
    expect(await heldPut(rec)).toBe(true);
    expect(trace).toContain('idb:put:complete');
    expect(fake.dump('held')).toEqual([rec]);
    expect(fake.transactions.some((t) => t.mode === 'readwrite' && t.durability === 'strict')).toBe(true);
    expect(fake.transactions.filter((t) => t.mode === 'readwrite').every((t) => t.durability === 'strict')).toBe(true);
    expect(await heldList()).toEqual([rec]);
  });

  it('a write resolves only when the transaction has completed', async () => {
    const release = fake.stallNext();
    let done: boolean | null = null;
    const p = heldPut(rec).then((v) => (done = v));
    await settle();
    expect(done).toBe(null);
    release();
    await p;
    expect(done).toBe(true);
    expect(trace).toContain('idb:put:complete');
  });

  it('no signature is ever stored', async () => {
    expect(await heldPut({ ...rec, signature: SIG } as any)).toBe(false);
    expect(await heldPut({ ...rec, body: 'x' } as any)).toBe(false);
    expect(fake.dump('held')).toEqual([]);
  });

  it('a misshapen record is refused', async () => {
    const bad = [
      { id: 'x' },
      { item: '' },
      { item: 'i'.repeat(201) },
      { choice: 'Proposed' },
      { text: 5 },
      { at: 1.5 },
      { at: '1' },
      { state: 'sent' },
    ];
    for (const b of bad) expect(await heldPut({ ...rec, ...b } as any)).toBe(false);
    expect(await heldPut({ ...rec, item: 'i'.repeat(200) })).toBe(true);
    expect(fake.dump('held')).toHaveLength(1);
  });

  it('made sending, then deleted', async () => {
    await heldPut(rec);
    expect(await heldSending(ID(1))).toBe(true);
    expect(fake.dump('held')).toEqual([{ ...rec, state: 'sending' }]);
    expect(await heldSending(ID(2))).toBe(false);
    expect(await heldDelete(ID(1))).toBe(true);
    expect(fake.dump('held')).toEqual([]);
    expect(await heldDelete(ID(1))).toBe(true);
  });

  it('a new record for an item replaces the window\'s earlier ones for it', async () => {
    await heldPut({ ...rec, id: ID(1), at: 1 });
    await heldPut({ ...rec, id: ID(2), at: 2 });
    await heldPut({ ...rec, id: ID(3), item: 'v2-confirm', at: 3 });
    await heldPut({ ...rec, id: ID(4), at: 4 });
    expect(fake.dump('held')).toEqual([
      { ...rec, id: ID(3), item: 'v2-confirm', at: 3 },
      { ...rec, id: ID(4), at: 4 },
    ]);
  });

  it('the window\'s list keeps the newest fifty', async () => {
    expect(OWN_LIST_MAX).toBe(50);
    for (let n = 1; n <= 51; n++) await heldPut({ ...rec, id: ID(n), item: 'item-' + n, at: n });
    const held = fake.dump('held') as { at: number }[];
    expect(held).toHaveLength(50);
    expect(held.some((r) => r.at === 1)).toBe(false);
    expect((await ownList()).map((r) => r.at)).toEqual(Array.from({ length: 50 }, (_, i) => 51 - i));
  });

  it('the trim never deletes the record just written, even when its time is the oldest', async () => {
    for (let n = 0; n < 50; n++) expect(await heldPut({ ...rec, id: ID(100 + n), item: 'item-' + n, at: 100 + n })).toBe(true);
    const fresh = { ...rec, id: ID(1), item: 'new-item', at: 1 };
    expect(await heldPut(fresh)).toBe(true);
    const held = fake.dump('held') as { id: string; at: number }[];
    expect(held).toHaveLength(50);
    expect(held).toContainEqual(fresh);
    expect(held.some((r) => r.at === 100)).toBe(false);
    expect(held.filter((r) => r.id !== fresh.id)).toHaveLength(49);
  });

  it('a misshapen stored record is left out of both lists', async () => {
    const db = await open(fake, IDB_NAME, 1, (d) => d.createObjectStore(HELD_STORE, { keyPath: 'id' }));
    await run(db, 'readwrite', (s) => s.put({ ...rec, id: ID(2), item: 'other', choice: 'x' }));
    await heldPut(rec);
    expect(fake.dump('held')).toHaveLength(2);
    expect(await heldList()).toEqual([rec]);
    expect(await ownList()).toEqual([rec]);
  });

  it('nothing throws, and failure is false or empty', async () => {
    fake.failNext('open');
    expect(await heldPut(rec)).toBe(false);
    fake.failNext('open');
    expect(await heldList()).toEqual([]);
    fake.failNext('commit');
    expect(await heldPut(rec)).toBe(false);
    expect(fake.dump('held')).toEqual([]);
    fake.failNext('put');
    expect(await heldPut(rec)).toBe(false);
    expect(fake.dump('held')).toEqual([]);
    useIdbFactory(null);
    expect(await heldPut(rec)).toBe(false);
    expect(await heldSending(ID(1))).toBe(false);
    expect(await heldDelete(ID(1))).toBe(false);
    expect(await heldList()).toEqual([]);
    expect(await ownList()).toEqual([]);
  });

  it('a connection the browser closed is opened again on the next call', async () => {
    let opens = 0;
    useIdbFactory({
      open(name: string, version?: number) {
        opens++;
        return fake.factory.open(name, version);
      },
    });
    expect(await heldPut(rec)).toBe(true);
    expect(opens).toBe(1);
    fake.fireClose();
    await settle();
    const next = { ...rec, id: ID(2), item: 'v2-confirm', at: 2 };
    expect(await heldPut(next)).toBe(true);
    expect(opens).toBe(2);
    expect(fake.dump('held')).toContainEqual(next);
  });

  it('a transaction that throws drops the connection, and the next call opens again', async () => {
    let opens = 0;
    useIdbFactory({
      open(name: string, version?: number) {
        opens++;
        return fake.factory.open(name, version);
      },
    });
    expect(await heldPut(rec)).toBe(true);
    fake.fireClose({ event: false });
    expect(await heldPut({ ...rec, id: ID(2), item: 'v2-confirm', at: 2 })).toBe(false);
    expect(opens).toBe(1);
    expect(await heldList()).toEqual([rec]);
    expect(opens).toBe(2);
    fake.fireClose({ event: false });
    expect(await heldList()).toEqual([]);
    expect(await heldList()).toEqual([rec]);
    expect(opens).toBe(3);
  });

  it('one connection, closed on versionchange', async () => {
    let opens = 0;
    useIdbFactory({
      open(name: string, version?: number) {
        opens++;
        return fake.factory.open(name, version);
      },
    });
    await heldPut(rec);
    await heldList();
    expect(opens).toBe(1);
    // A later version opened elsewhere (piece 10's) tells this connection, which closes.
    const other = await open(fake, IDB_NAME, 2);
    other.close();
    await settle();
    expect(await heldList()).toEqual([]);
    expect(opens).toBe(2);
  });
});

describe('the held store, shared by two windows', () => {
  it("a window's new record for an item never deletes another window's record for it", async () => {
    // Window A's record: its send began and was lost.
    const a = { ...rec, id: ID(1), at: 1, state: 'sending' } as const;
    expect(await heldPut(a)).toBe(true);
    // Window B: the same database, a page load of its own.
    useIdbFactory(fake.factory);
    const b = { ...rec, id: ID(2), at: 2 };
    expect(await heldPut(b)).toBe(true);
    expect(fake.dump('held')).toEqual([a, b]);
    // Within window B, its own earlier record for the item is still replaced; A's stays.
    const b2 = { ...rec, id: ID(3), at: 3 };
    expect(await heldPut(b2)).toBe(true);
    expect(fake.dump('held')).toEqual([a, b2]);
  });
});
