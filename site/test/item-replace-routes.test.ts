import { describe, expect, it } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { d1Store } from '../src/store.ts';
import { P, idOf } from './answer-chains.ts';
import { answersWorld } from './answers-world.ts';

const A = '/api/answers';
const enc = encodeURIComponent;

const entry = (over: Record<string, unknown>) => ({ group: null, text: 'Q?', day: '2026-12-15', replaces: null, replacedBy: null, ...over });

// Two chains. b#t1 (replaced) -> b#t2 (being reworked, no item). c#t1 (replaced) -> c#t2 (a live item holding replaces).
function chains(): any {
  const d: any = structuredClone(exampleDisplayV2);
  d.items[0].id = 'c#t2';
  d.items[0].replaces = 'c#t1';
  d.reworked = [
    entry({ id: 'b#t1', replacedBy: 'b#t2' }),
    entry({ id: 'b#t2', replaces: 'b#t1' }),
    entry({ id: 'c#t1', replacedBy: 'c#t2' }),
  ];
  return d;
}

describe('chat and replies for replaced items', () => {
  it('chat to a Being-reworked id is accepted', async () => {
    const w = await answersWorld('on', { display: chains() });
    expect((await w.call('owner', 'POST', `/api/chat/${enc('b#t2')}`, { text: 'steer' })).status).toBe(201);
  });

  it('chat to a Replaced id is 404', async () => {
    const w = await answersWorld('on', { display: chains() });
    expect((await w.call('owner', 'POST', `/api/chat/${enc('b#t1')}`, { text: 'steer' })).status).toBe(404);
    expect((await w.call('owner', 'POST', `/api/chat/${enc('c#t1')}`, { text: 'steer' })).status).toBe(404);
  });

  it('lead reply to a Being-reworked id is accepted, to a Replaced id 404', async () => {
    const w = await answersWorld('on', { display: chains() });
    expect((await w.call('mac', 'POST', '/mac/replies', { item: 'b#t2', text: 'noted' })).status).toBe(201);
    expect((await w.call('mac', 'POST', '/mac/replies', { item: 'b#t1', text: 'noted' })).status).toBe(404);
  });

  const refusedKept = async (item: string) => {
    const w = await answersWorld('on', { display: chains() });
    const store = d1Store(w.db);
    await store.addMessage({ project: P, item, from: 'owner', text: 'steer' }, `m-${item}`, '2026-12-03T10:00:00Z');
    const before = await store.chats(P);
    const r = await w.call('mac', 'POST', '/mac/settle', { item });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'kept' });
    expect(await store.chats(P)).toEqual(before);
  };
  it('settle refused for a Being-reworked id', () => refusedKept('b#t2'));
  it('settle refused for a Replaced reworked id', () => refusedKept('b#t1'));
  it('settle refused for an item with replaces', () => refusedKept('c#t2'));
  it('a plain live item still settles', async () => {
    const w = await answersWorld('on', { display: chains() });
    expect((await w.call('mac', 'POST', '/mac/settle', { item: 'v2-tap' })).status).toBe(204);
  });
});

describe('taps on replaced items', () => {
  it('a tap on a reworked id is refused rev', async () => {
    const d: any = structuredClone(exampleDisplayV2);
    d.items = d.items.filter((i: { id: string }) => i.id !== 'v2-tap');
    d.reworked = [entry({ id: 'v2-tap' })];
    const w = await answersWorld('on', { display: d });
    w.issue(idOf(200), 'v2-tap');
    const r = await w.call('owner', 'POST', A, await w.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.'));
    expect(r.status).toBe(422);
    expect(await r.json()).toEqual({ error: 'rev' });
  });

  it('a tap with a stale rev on a live item is refused rev', async () => {
    const w = await answersWorld('on');
    w.issue(idOf(201), 'v2-tap');
    const r = await w.call('owner', 'POST', A, await w.signed(idOf(201), 'v2-tap', 'proposed', 'No, email only.', { rev: 'ab'.repeat(32) }));
    expect(r.status).toBe(422);
    expect(await r.json()).toEqual({ error: 'rev' });
  });
});
