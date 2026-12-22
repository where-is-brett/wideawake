import { exampleDisplay } from '../../format/example-display.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import type { Display } from '../../format/display.ts';
import { d1Store } from '../src/store.ts';
import { memoryD1 } from './sqlite-d1.ts';

const P = 'example-project';
const T1 = '2026-12-02T10:00:00Z';
const T2 = '2026-12-02T11:00:00Z';
const T3 = '2026-12-03T10:00:00Z';

async function prep(d: Display, at: string) {
  const r = await prepareDisplayWrite(JSON.stringify(d), at);
  if (!r.ok) throw new Error(r.error);
  return r;
}

async function setup() {
  const db = memoryD1();
  const store = d1Store(db);
  await store.replaceDisplay(await prep(exampleDisplay, T1), T1);
  return { db, store };
}

const count = async (db: ReturnType<typeof memoryD1>, sql: string) =>
  (await db.prepare(sql).bind().first<{ n: number }>())!.n;

describe('display', () => {
  it('reads back what was replaced, for the one project or by name', async () => {
    const { store } = await setup();
    const a = await store.display(P);
    expect(a?.display).toEqual(exampleDisplay);
    expect(a?.receivedAt).toBe(T1);
    expect((await store.display(P))?.display).toEqual(exampleDisplay);
    expect(await store.display('other')).toBeNull();
  });

  it('is empty before the first write', async () => {
    expect(await d1Store(memoryD1()).display(P)).toBeNull();
  });

  it('keeps one version after a second replace', async () => {
    const { db, store } = await setup();
    const next: Display = { ...exampleDisplay, built: { commit: 'def5678', at: '2026-12-02T10:30:00Z' } };
    await store.replaceDisplay(await prep(next, T2), T2);
    expect(await count(db, 'SELECT COUNT(DISTINCT version) AS n FROM display_chunk')).toBe(1);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM display_current')).toBe(1);
    const got = await store.display(P);
    expect(got?.display.built.commit).toBe('def5678');
    expect(got?.receivedAt).toBe(T2);
  });
});

describe('settling on replace', () => {
  it('settles a chat on an item that left the display', async () => {
    const { store } = await setup();
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'hello' }, 'm1', T1);
    const next: Display = { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.id !== 'q-1') };
    await store.replaceDisplay(await prep(next, T2), T2);
    expect((await store.chats(P))['q-1'].settledAt).toBe(T2);
  });

  it('does not settle a chat on a decided item', async () => {
    const { store } = await setup();
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'hello' }, 'm1', T1);
    const next: Display = {
      ...exampleDisplay,
      items: exampleDisplay.items.filter((i) => i.id !== 'q-1'),
      decided: [...exampleDisplay.decided, { id: 'q-1', group: 'alpha', text: 'Done.', day: '2026-12-02' }],
    };
    await store.replaceDisplay(await prep(next, T2), T2);
    expect((await store.chats(P))['q-1'].settledAt).toBeNull();
  });

  it('leaves a chat on an item still waiting alone', async () => {
    const { store } = await setup();
    await store.addMessage({ project: P, item: 'q-2', from: 'owner', text: 'hi' }, 'm1', T1);
    await store.replaceDisplay(await prep(exampleDisplay, T2), T2);
    expect((await store.chats(P))['q-2'].settledAt).toBeNull();
  });

  it('keeps the first settled time', async () => {
    const { store } = await setup();
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'hello' }, 'm1', T1);
    const next: Display = { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.id !== 'q-1') };
    await store.replaceDisplay(await prep(next, T2), T2);
    await store.replaceDisplay(await prep({ ...next, built: { commit: 'def5678', at: T2 } }, T3), T3);
    expect((await store.chats(P))['q-1'].settledAt).toBe(T2);
  });

  it('drops a hold whose item is gone, keeps the others', async () => {
    const { store } = await setup();
    await store.setHold(P, 'q-1', T1);
    await store.setHold(P, 'q-2', T1);
    const next: Display = { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.id !== 'q-1') };
    await store.replaceDisplay(await prep(next, T2), T2);
    expect(await store.holds(P)).toEqual(['q-2']);
  });
});

describe('holds', () => {
  it('sets once and lifts', async () => {
    const { store } = await setup();
    await store.setHold(P, 'q-1', T1);
    await store.setHold(P, 'q-1', T2);
    expect(await store.holds(P)).toEqual(['q-1']);
    await store.liftHold(P, 'q-1');
    expect(await store.holds(P)).toEqual([]);
  });
});

describe('chats', () => {
  it('lists messages in order under their item', async () => {
    const { store } = await setup();
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'one' }, 'm1', T1);
    await store.addMessage({ project: P, item: 'q-1', from: 'lead', text: 'two' }, 'm2', T2);
    const c = await store.chats(P);
    expect(c['q-1'].messages.map((m) => [m.id, m.from, m.text, m.pickedUpAt])).toEqual([
      ['m1', 'owner', 'one', null],
      ['m2', 'lead', 'two', null],
    ]);
    expect(c['q-1'].settledAt).toBeNull();
  });

  it('a reader message reopens a settled chat; a lead reply does not', async () => {
    const { store } = await setup();
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'one' }, 'm1', T1);
    await store.settle(P, 'q-1', T2);
    expect((await store.chats(P))['q-1'].settledAt).toBe(T2);
    await store.addMessage({ project: P, item: 'q-1', from: 'lead', text: 'reply' }, 'm2', T2);
    expect((await store.chats(P))['q-1'].settledAt).toBe(T2);
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'again' }, 'm3', T3);
    expect((await store.chats(P))['q-1'].settledAt).toBeNull();
  });

  it('an owner message reopens a settled chat, and a message from sam or lead does not', async () => {
    const { store } = await setup();
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'one' }, 'm1', T1);
    await store.settle(P, 'q-1', T2);
    await store.addMessage({ project: P, item: 'q-1', from: 'sam', text: 'two' }, 'm2', T3);
    expect((await store.chats(P))['q-1'].settledAt).toBe(T2);
    await store.addMessage({ project: P, item: 'q-1', from: 'lead', text: 'three' }, 'm3', T3);
    expect((await store.chats(P))['q-1'].settledAt).toBe(T2);
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'four' }, 'm4', T3);
    expect((await store.chats(P))['q-1'].settledAt).toBeNull();
  });

  it('settle keeps the first time and creates a chat if needed', async () => {
    const { store } = await setup();
    await store.settle(P, 'q-9', T1);
    await store.settle(P, 'q-9', T2);
    expect((await store.chats(P))['q-9'].settledAt).toBe(T1);
  });

  it('stores text as given, never as SQL', async () => {
    const { store } = await setup();
    const text = "x'); DROP TABLE message; --";
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text }, 'm1', T1);
    expect((await store.chats(P))['q-1'].messages[0].text).toBe(text);
  });
});

describe('waiting messages', () => {
  it('returns only the owner unread messages of unsettled chats', async () => {
    const { store } = await setup();
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'a' }, 'm1', T1);
    await store.addMessage({ project: P, item: 'q-1', from: 'lead', text: 'b' }, 'm2', T1);
    await store.addMessage({ project: P, item: 'q-2', from: 'sam', text: 'c' }, 'm3', T1);
    await store.addMessage({ project: P, item: 'q-3', from: 'owner', text: 'd' }, 'm4', T2);
    expect((await store.waitingMessages(P)).map((m) => m.id)).toEqual(['m1', 'm4']);
    await store.settle(P, 'q-3', T3);
    expect((await store.waitingMessages(P)).map((m) => m.id)).toEqual(['m1']);
  });

  it('markPickedUp sets the time once and counts what it changed', async () => {
    const { store } = await setup();
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'a' }, 'm1', T1);
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'b' }, 'm2', T1);
    expect(await store.markPickedUp(P, ['m1', 'nope'], T2)).toBe(1);
    expect(await store.markPickedUp(P, ['m1', 'm2'], T3)).toBe(1);
    const m = (await store.chats(P))['q-1'].messages;
    expect(m.map((x) => x.pickedUpAt)).toEqual([T2, T3]);
    expect(await store.waitingMessages(P)).toEqual([]);
    expect(await store.markPickedUp(P, [], T3)).toBe(0);
  });

  it('does not pick up a message of a settled chat', async () => {
    const { store } = await setup();
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'a' }, 'm1', T1);
    await store.settle(P, 'q-1', T2);
    expect(await store.markPickedUp(P, ['m1'], T3)).toBe(0);
  });
});

describe('visits', () => {
  it('returns the previous visit', async () => {
    const { store } = await setup();
    expect(await store.previousVisit('owner', P)).toBeNull();
    expect(await store.visit('owner', P, T1)).toBeNull();
    expect(await store.visit('owner', P, T2)).toBe(T1);
    expect(await store.previousVisit('owner', P)).toBe(T1);
    expect(await store.visit('owner', P, T3)).toBe(T2);
    expect(await store.previousVisit('owner', P)).toBe(T2);
    expect(await store.previousVisit('sam', P)).toBeNull();
  });

  it('returns the last recorded visit time', async () => {
    const { store } = await setup();
    expect(await store.lastVisit('owner', P)).toBeNull();
    await store.visit('owner', P, T1);
    expect(await store.lastVisit('owner', P)).toBe(T1);
    await store.visit('owner', P, T2);
    expect(await store.lastVisit('owner', P)).toBe(T2);
    expect(await store.lastVisit('sam', P)).toBeNull();
  });
});

describe('forgetSettled', () => {
  it('removes chats settled before the cut and keeps the rest', async () => {
    const { db, store } = await setup();
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'old' }, 'm1', T1);
    await store.addMessage({ project: P, item: 'q-2', from: 'owner', text: 'new' }, 'm2', T1);
    await store.addMessage({ project: P, item: 'q-3', from: 'owner', text: 'open' }, 'm3', T1);
    await store.settle(P, 'q-1', T1);
    await store.settle(P, 'q-2', T3);
    expect(await store.forgetSettled(T2)).toBe(1);
    const c = await store.chats(P);
    expect(Object.keys(c).sort()).toEqual(['q-2', 'q-3']);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM message')).toBe(2);
  });
});

describe('replaceDisplay as one batch', () => {
  function counted() {
    const inner = memoryD1();
    let batches = 0;
    const db: ReturnType<typeof memoryD1> = {
      prepare: (sql) => inner.prepare(sql),
      batch: async (s) => {
        batches += 1;
        return inner.batch(s);
      },
    };
    return { inner, db, batches: () => batches, reset: () => { batches = 0; } };
  }

  it('makes one batch call, settling chats and dropping holds as before', async () => {
    const c = counted();
    const store = d1Store(c.db);
    await store.replaceDisplay(await prep(exampleDisplay, T1), T1);
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'hello' }, 'm1', T1);
    await store.addMessage({ project: P, item: 'q-2', from: 'owner', text: 'hi' }, 'm2', T1);
    await store.setHold(P, 'q-1', T1);
    await store.setHold(P, 'q-2', T1);
    const next: Display = { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.id !== 'q-1') };
    c.reset();
    await store.replaceDisplay(await prep(next, T2), T2);
    expect(c.batches()).toBe(1);
    expect((await store.chats(P))['q-1'].settledAt).toBe(T2);
    expect((await store.chats(P))['q-2'].settledAt).toBeNull();
    expect(await store.holds(P)).toEqual(['q-2']);
  });

  it('is all or nothing', async () => {
    const inner = memoryD1();
    const good = d1Store(inner);
    await good.replaceDisplay(await prep(exampleDisplay, T1), T1);
    await good.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'hello' }, 'm1', T1);
    await good.setHold(P, 'q-1', T1);
    const failing: ReturnType<typeof memoryD1> = {
      prepare: (sql) => inner.prepare(sql),
      batch: (s) => inner.batch([...s.slice(0, -1), inner.prepare('SELECT * FROM no_such_table').bind()]),
    };
    const next: Display = { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.id !== 'q-1'), built: { commit: 'def5678', at: T2 } };
    await expect(d1Store(failing).replaceDisplay(await prep(next, T2), T2)).rejects.toThrow();
    const got = await good.display(P);
    expect(got?.display).toEqual(exampleDisplay);
    expect(got?.receivedAt).toBe(T1);
    expect((await good.chats(P))['q-1'].settledAt).toBeNull();
    expect(await good.holds(P)).toEqual(['q-1']);
  });
});
