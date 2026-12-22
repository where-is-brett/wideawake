import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import type { Display } from '../../format/display.ts';
import { d1Store } from '../src/store.ts';
import { memoryD1 } from './sqlite-d1.ts';

const P = 'example-project';
const T1 = '2026-12-15T10:00:00Z';
const T2 = '2026-12-15T11:00:00Z';
const T3 = '2026-12-15T12:00:00Z';

const headDisplay: Display = {
  ...exampleDisplayV2,
  reworked: [{ id: 'head#t2', group: null, text: 'Q?', day: '2026-12-15', replaces: null, replacedBy: null }],
};

const replacedDisplay: Display = {
  ...exampleDisplayV2,
  items: exampleDisplayV2.items.map((i) => (i.id === 'v2-bare' ? { ...i, replaces: 'old#t1' } : i)),
  reworked: [{ id: 'old#t1', group: null, text: 'Q?', day: '2026-12-15', replaces: null, replacedBy: 'v2-bare' }],
};

async function push(store: ReturnType<typeof d1Store>, display: Display, at: string) {
  const prepared = await prepareDisplayWrite(JSON.stringify(display), at);
  if (!prepared.ok) throw new Error(prepared.error);
  await store.replaceDisplay(prepared, at);
}

describe('replaceDisplay with being-reworked heads', () => {
  it('a message to a being-reworked head stays waiting after a display push', async () => {
    const store = d1Store(memoryD1());
    await push(store, headDisplay, T1);
    await store.addMessage({ project: P, item: 'head#t2', from: 'owner', text: 'steer' }, 'm-head', T2);
    await push(store, headDisplay, T3);
    const waiting = await store.waitingMessages(P);
    expect(waiting.map((m) => m.id)).toEqual(['m-head']);
    expect((await store.chats(P))['head#t2']?.settledAt).toBeNull();
  });

  it('a hold on a being-reworked head is removed by a display push', async () => {
    const store = d1Store(memoryD1());
    await push(store, headDisplay, T1);
    await store.setHold(P, 'head#t2', T2);
    expect(await store.holds(P)).toContain('head#t2');
    await push(store, headDisplay, T3);
    expect(await store.holds(P)).not.toContain('head#t2');
  });

  it("a replaced entry's thread is still settled by a display push", async () => {
    const store = d1Store(memoryD1());
    await push(store, replacedDisplay, T1);
    await store.addMessage({ project: P, item: 'old#t1', from: 'owner', text: 'late' }, 'm-old', T2);
    await push(store, replacedDisplay, T3);
    expect((await store.chats(P))['old#t1']?.settledAt).not.toBeNull();
    expect(await store.waitingMessages(P)).toEqual([]);
  });
});
