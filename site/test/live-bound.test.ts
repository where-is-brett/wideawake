import { describe, expect, it } from 'vitest';
import { storeFor, unboundStores } from '../src/bound.ts';
import { liveStore } from '../src/live-store.ts';
import type { LiveStore } from '../src/live-store.ts';
import type { Deps } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import { d1Calls } from './answers-d1.ts';
import { idOf } from './answer-chains.ts';
import { liveD1 } from './live-d1.ts';

const A = 'alpha';
const B = 'beta';
const NOW = '2026-12-23T10:00:00.000Z';
const SIGNED = { session: idOf(900), signature: 'sig' };

function world() {
  const t = liveD1();
  const deps: Deps = {
    store: d1Store(t.db),
    keys: { async current() { return []; } } as unknown as Deps['keys'],
    now: () => Date.parse(NOW),
    newId: () => idOf(99),
    assets: { fetch: async () => new Response('') },
    live: liveStore(t.db),
    db: t.db,
  };
  return { ...t, deps };
}
type World = ReturnType<typeof world>;

// The same rows for both projects: a waiting message (1), a stopped one (2), and a sent card (20) of an answered one.
async function fill(w: World): Promise<void> {
  const u = liveStore(w.db);
  for (const project of [A, B]) {
    for (const n of [1, 2, 3]) await u.say({ id: idOf(n), project, chat: 'q-1', text: 'hello', model: null, effort: null, at: NOW, author: 'owner', ...SIGNED }, NOW);
    await u.stop(project, [{ id: idOf(2), again: null }], 'stop', NOW);
    await u.reply(project, { id: idOf(10), chat: 'q-1', text: 'an answer', answers: [idOf(3)], card: { id: idOf(20), words: 'w', settles: [], reason: 'r', replaces: null } }, NOW);
    await u.sendCard(project, idOf(20), { ...SIGNED, at: NOW }, NOW);
  }
}

const snapshot = (w: World): unknown[] => ['live_message', 'live_card'].map((t) => w.raw.prepare(`SELECT * FROM ${t} ORDER BY project, seq`).all());

/** `p` is every project argument, and the project inside every object. */
const CASES: Record<Exclude<keyof LiveStore, 'holds'>, (s: LiveStore, p: string) => Promise<unknown>> = {
  message: (s, p) => s.message(p, idOf(1)),
  chatsOf: (s, p) => s.chatsOf(p, [idOf(1)]),
  sessions: (s, p) => s.sessions(p, [idOf(900)]),
  say: (s, p) => s.say({ id: idOf(30), project: p, chat: 'q-1', text: 'more', model: null, effort: null, at: NOW, author: 'owner', ...SIGNED }, NOW),
  again: (s, p) => s.again({ id: idOf(31), project: p, chat: 'q-1', messages: [idOf(2)], at: NOW, author: 'owner', ...SIGNED }, NOW),
  chat: (s, p) => s.chat(p, 'q-1', null),
  card: (s, p) => s.card(p, idOf(20)),
  sendCard: (s, p) => s.sendCard(p, idOf(20), { ...SIGNED, at: NOW }, NOW),
  waiting: (s, p) => s.waiting(p, NOW),
  read: (s, p) => s.read(p, [idOf(1)], NOW),
  reply: (s, p) => s.reply(p, { id: idOf(32), chat: 'q-1', text: 'yes', answers: [idOf(1)], card: null }, NOW),
  stop: (s, p) => s.stop(p, [{ id: idOf(1), again: null }], 'stop', NOW),
  setCard: (s, p) => s.setCard(p, idOf(20), { state: 'had' }, NOW),
};
// `holds` takes no project: it reads the schema and no row.
const NO_PROJECT = ['holds'];

const bound = (w: World, project: string): LiveStore => {
  const s = storeFor(project, w.deps).live;
  if (s === null) throw new Error('no live store');
  return s;
};

describe('the live store bound to one project', () => {
  it('every method of liveStore is on the bound store and has a case', () => {
    const w = world();
    const all = Object.keys(liveStore(w.db)).sort();
    expect(Object.keys(bound(w, A)).sort()).toEqual(all);
    expect([...Object.keys(CASES), ...NO_PROJECT].sort()).toEqual(all);
  });

  it('is null when there is no live store', () => {
    const w = world();
    const { live: _live, ...deps } = w.deps;
    expect(unboundStores(deps).live).toBeNull();
    expect(storeFor(A, deps).live).toBeNull();
  });

  it('refuses another project before any statement; holds, which takes none, is the exception', async () => {
    const w = world();
    await fill(w);
    const s = bound(w, A);
    const rows = snapshot(w);
    for (const [name, call] of Object.entries(CASES)) {
      const calls = d1Calls(w.db);
      const prepared = w.log.length;
      await expect(call(s, B), name).rejects.toThrow('project');
      expect(d1Calls(w.db), name).toBe(calls);
      expect(w.log.length, name).toBe(prepared);
    }
    expect(snapshot(w)).toEqual(rows);
    expect(await s.holds()).toBe(true);
  });

  it('with its own project each gives what the unbound store gives', async () => {
    for (const [name, call] of [...Object.entries(CASES), ['holds', (s: LiveStore) => s.holds()] as const]) {
      const one = world();
      const two = world();
      await fill(one);
      await fill(two);
      const got = await call(bound(one, A), A);
      expect(got, name).toEqual(await call(unboundStores(two.deps).live!, A));
      expect(snapshot(one), name).toEqual(snapshot(two));
    }
  });
});
