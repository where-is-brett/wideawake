import { vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import type { Display } from '../../format/display.ts';
import scheduledWorker from '../src/index.ts';
import { d1Store } from '../src/store.ts';
import { memoryD1 } from './sqlite-d1.ts';
import { AUD_SITE, TEAM } from './tokens.ts';

const P = 'example-project';
const Q = 'other-project';
const T1 = '2026-12-02T10:00:00Z';
const T2 = '2026-12-02T11:00:00Z';

const count = async (db: ReturnType<typeof memoryD1>, sql: string) =>
  (await db.prepare(sql).bind().first<{ n: number }>())!.n;

async function seeded(project: string, item: string) {
  const db = memoryD1();
  const store = d1Store(db);
  await store.addMessage({ project, item, from: 'owner', text: 'hello' }, `m-${project}-${item}`, T1);
  await store.settle(project, item, T1);
  return { db, store };
}

describe('forgetSettled with keep', () => {
  it('a kept thread settled long ago survives', async () => {
    const { db, store } = await seeded(P, 'c#t2');
    expect(await store.forgetSettled(T2, [{ project: P, item: 'c#t2' }])).toBe(0);
    expect(Object.keys(await store.chats(P))).toEqual(['c#t2']);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM message')).toBe(1);
  });

  it('an unkept one is deleted', async () => {
    const { db, store } = await seeded(P, 'c#t2');
    await store.addMessage({ project: P, item: 'x#t1', from: 'owner', text: 'bye' }, 'm-x', T1);
    await store.settle(P, 'x#t1', T1);
    expect(await store.forgetSettled(T2, [{ project: P, item: 'c#t2' }])).toBe(1);
    expect(Object.keys(await store.chats(P))).toEqual(['c#t2']);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM message')).toBe(1);
  });

  it('a kept thread is deleted on the first run after it leaves keep', async () => {
    const { db, store } = await seeded(P, 'c#t2');
    expect(await store.forgetSettled(T2, [{ project: P, item: 'c#t2' }])).toBe(0);
    expect(await store.forgetSettled(T2, [])).toBe(1);
    expect(await store.chats(P)).toEqual({});
    expect(await count(db, 'SELECT COUNT(*) AS n FROM message')).toBe(0);
  });

  it('keep for one project does not keep the same item id in another', async () => {
    const { db, store } = await seeded(P, 'c#t2');
    await store.addMessage({ project: Q, item: 'c#t2', from: 'owner', text: 'other' }, 'm-q', T1);
    await store.settle(Q, 'c#t2', T1);
    expect(await store.forgetSettled(T2, [{ project: P, item: 'c#t2' }])).toBe(1);
    expect(Object.keys(await store.chats(P))).toEqual(['c#t2']);
    expect(await store.chats(Q)).toEqual({});
    expect(await count(db, 'SELECT COUNT(*) AS n FROM message')).toBe(1);
  });

  it('an empty keep behaves as before', async () => {
    const db = memoryD1();
    const store = d1Store(db);
    await store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'old' }, 'm1', T1);
    await store.addMessage({ project: P, item: 'q-2', from: 'owner', text: 'new' }, 'm2', T1);
    await store.addMessage({ project: P, item: 'q-3', from: 'owner', text: 'open' }, 'm3', T1);
    await store.settle(P, 'q-1', T1);
    await store.settle(P, 'q-2', '2026-12-03T10:00:00Z');
    expect(await store.forgetSettled(T2, [])).toBe(1);
    expect(Object.keys(await store.chats(P)).sort()).toEqual(['q-2', 'q-3']);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM message')).toBe(2);
  });
});

describe('forgetSettled with skip', () => {
  it('a skipped project keeps its old settled threads', async () => {
    const { db, store } = await seeded(P, 'c#t2');
    await store.addMessage({ project: Q, item: 'c#t2', from: 'owner', text: 'other' }, 'm-q', T1);
    await store.settle(Q, 'c#t2', T1);
    expect(await store.forgetSettled(T2, [], [P])).toBe(1);
    expect(Object.keys(await store.chats(P))).toEqual(['c#t2']);
    expect(await store.chats(Q)).toEqual({});
    expect(await count(db, 'SELECT COUNT(*) AS n FROM message')).toBe(1);
  });
});

describe('forgetSettled binds', () => {
  it('keep of 60 pairs and one skipped project binds at most 3 parameters', async () => {
    const inner = memoryD1();
    let armed = false;
    const db: ReturnType<typeof memoryD1> = {
      prepare: (sql) => ({
        bind: (...args: unknown[]) => {
          if (armed && args.length > 3) throw new Error(`more than 3 bound parameters: ${args.length}`);
          return inner.prepare(sql).bind(...args);
        },
      }),
      batch: (s) => inner.batch(s),
    };
    const store = d1Store(db);
    await store.addMessage({ project: P, item: 'c#t2', from: 'owner', text: 'hello' }, 'm-real', T1);
    await store.settle(P, 'c#t2', T1);
    await store.addMessage({ project: Q, item: 'z', from: 'owner', text: 'old' }, 'm-z', T1);
    await store.settle(Q, 'z', T1);
    const keep = Array.from({ length: 60 }, (_, i) => ({ project: P, item: `n#${i}` }));
    armed = true;
    expect(await store.forgetSettled(T2, keep, [P])).toBe(1);
    expect(Object.keys(await store.chats(P))).toEqual(['c#t2']);
    expect(await store.chats(Q)).toEqual({});
  });

  it('keep of 60 pairs binds at most 2 parameters', async () => {
    const inner = memoryD1();
    let armed = false;
    const db: ReturnType<typeof memoryD1> = {
      prepare: (sql) => ({
        bind: (...args: unknown[]) => {
          if (armed && args.length > 100) throw new Error(`too many bound parameters: ${args.length}`);
          if (armed && args.length > 2) throw new Error(`more than 2 bound parameters: ${args.length}`);
          return inner.prepare(sql).bind(...args);
        },
      }),
      batch: (s) => inner.batch(s),
    };
    const store = d1Store(db);
    await store.addMessage({ project: P, item: 'c#t2', from: 'owner', text: 'hello' }, 'm-real', T1);
    await store.settle(P, 'c#t2', T1);
    const keep = Array.from({ length: 59 }, (_, i) => ({ project: P, item: `n#${i}` }));
    keep.push({ project: P, item: 'c#t2' });
    expect(keep).toHaveLength(60);
    armed = true;
    expect(await store.forgetSettled(T2, keep)).toBe(0);
    expect(Object.keys(await store.chats(P))).toEqual(['c#t2']);
  });
});

describe('scheduled with several projects', () => {
  it('a bad display in one project does not stop cleanup in another', async () => {
    const NOW = 1_800_000_000_000;
    const old = new Date(NOW - 200 * 24 * 3600 * 1000).toISOString();
    const db = memoryD1();
    const store = d1Store(db);
    // alpha-one: a stored display that is not valid.
    await db.prepare('INSERT INTO display_current (project, version, built_commit, built_at, received_at) VALUES (?, ?, ?, ?, ?)')
      .bind('alpha-one', 'v1', 'abc', old, old).run();
    await db.prepare('INSERT INTO display_chunk (project, version, seq, data) VALUES (?, ?, ?, ?)')
      .bind('alpha-one', 'v1', 0, 'not a display').run();
    // alpha-one also has an old settled thread: its display cannot be read, so nothing of it is forgotten.
    await store.addMessage({ project: 'alpha-one', item: 'drawn', from: 'owner', text: 'steer' }, 'm-drawn', old);
    await store.settle('alpha-one', 'drawn', old);
    // beta-two: an old settled thread nothing keeps.
    await store.addMessage({ project: 'beta-two', item: 'gone', from: 'owner', text: 'bye' }, 'm-gone', old);
    await store.settle('beta-two', 'gone', old);
    const env = {
      DB: db,
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD_SITE: AUD_SITE,
      READERS: 'owner=owner@example.test',
      CHAT: 'on',
      PROJECTS: JSON.stringify([
        { id: 'alpha-one', readers: ['owner'] },
        { id: 'beta-two', readers: ['owner'] },
      ]),
    };
    const done: Promise<unknown>[] = [];
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    try {
      await scheduledWorker.scheduled({}, env as never, {
        waitUntil: (p: Promise<unknown>) => { done.push(p); },
      } as never);
      await Promise.allSettled(done);
    } finally {
      vi.useRealTimers();
    }
    expect((await store.chats('beta-two'))['gone']).toBeUndefined();
    expect((await store.chats('alpha-one'))['drawn']?.messages).toHaveLength(1);
  });

  it("a read error on one project's display skips only that project", async () => {
    const NOW = 1_800_000_000_000;
    const old = new Date(NOW - 200 * 24 * 3600 * 1000).toISOString();
    const inner = memoryD1();
    const db: ReturnType<typeof memoryD1> = {
      prepare: (sql) => ({
        bind: (...args: unknown[]) => {
          if (sql.includes('display_current') && args[0] === 'alpha-one') throw new Error('transient read error');
          return inner.prepare(sql).bind(...args);
        },
      }),
      batch: (s) => inner.batch(s),
    };
    const store = d1Store(db);
    await store.addMessage({ project: 'alpha-one', item: 'drawn', from: 'owner', text: 'steer' }, 'm-drawn', old);
    await store.settle('alpha-one', 'drawn', old);
    await store.addMessage({ project: 'beta-two', item: 'gone', from: 'owner', text: 'bye' }, 'm-gone', old);
    await store.settle('beta-two', 'gone', old);
    const env = {
      DB: db,
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD_SITE: AUD_SITE,
      READERS: 'owner=owner@example.test',
      CHAT: 'on',
      PROJECTS: JSON.stringify([
        { id: 'alpha-one', readers: ['owner'] },
        { id: 'beta-two', readers: ['owner'] },
      ]),
    };
    const done: Promise<unknown>[] = [];
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    try {
      await scheduledWorker.scheduled({}, env as never, {
        waitUntil: (p: Promise<unknown>) => { done.push(p); },
      } as never);
      await Promise.allSettled(done);
    } finally {
      vi.useRealTimers();
    }
    expect((await store.chats('beta-two'))['gone']).toBeUndefined();
    expect((await store.chats('alpha-one'))['drawn']?.messages).toHaveLength(1);
  });
});

describe('scheduled', () => {
  it('scheduled keeps the chain ids of the current display', async () => {
    const NOW = 1_800_000_000_000;
    const at = new Date(NOW).toISOString();
    const old = new Date(NOW - 200 * 24 * 3600 * 1000).toISOString();
    const display: Display = {
      ...exampleDisplayV2,
      reworked: [{ id: 'b#t2', group: null, text: 'Q?', day: '2026-12-15', replaces: null, replacedBy: null }],
    };
    const db = memoryD1();
    const store = d1Store(db);
    const prepared = await prepareDisplayWrite(JSON.stringify(display), at);
    if (!prepared.ok) throw new Error(prepared.error);
    await store.replaceDisplay(prepared, at);
    await store.addMessage({ project: P, item: 'b#t2', from: 'owner', text: 'steer' }, 'm-keep', old);
    await store.addMessage({ project: P, item: 'gone', from: 'owner', text: 'bye' }, 'm-gone', old);
    await store.settle(P, 'b#t2', old);
    await store.settle(P, 'gone', old);
    expect(exampleDisplayV2.project.id).toBe(P);
    const done: Promise<unknown>[] = [];
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    try {
      await scheduledWorker.scheduled({}, { DB: db, PROJECT: P } as never, {
        waitUntil: (p: Promise<unknown>) => { done.push(p); },
      } as never);
      await Promise.all(done);
    } finally {
      vi.useRealTimers();
    }
    const chats = await store.chats(P);
    expect(chats['b#t2']?.messages).toHaveLength(1);
    expect(chats['gone']).toBeUndefined();
  });
});
