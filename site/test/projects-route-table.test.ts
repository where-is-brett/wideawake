import { describe, expect, it } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { INLINE_ROUTES, slotRoutes } from '../src/routes.ts';
import { answersWorld } from './answers-world.ts';

const ITEM = exampleDisplayV2.items[0]!.id;

// One concrete path, and a body where the route reads one, for each row of the table.
const SAMPLE: Record<string, { path: string; body?: unknown }> = {
  robots: { path: '/robots.txt' },
  pulse: { path: '/api/pulse?hold=1' },
  lock: { path: '/api/lock' },
  state: { path: '/api/state' },
  visit: { path: '/api/visit' },
  holdPut: { path: `/api/holds/${ITEM}` },
  holdDelete: { path: `/api/holds/${ITEM}` },
  chat: { path: `/api/chat/${ITEM}`, body: { text: 'A question.' } },
  macWaiting: { path: '/mac/waiting' },
  macMessages: { path: '/mac/messages' },
  macReceipts: { path: '/mac/receipts', body: { ids: [] } },
  macDisplay: { path: '/mac/display', body: exampleDisplayV2 },
  macReplies: { path: '/mac/replies', body: { item: ITEM, text: 'A reply.' } },
  macSettle: { path: '/mac/settle', body: { item: ITEM } },
};

const NOT_FOUND = JSON.stringify({ error: 'Not found' });

async function isNotFound(r: Response): Promise<boolean> {
  return r.status === 404 && r.headers.get('Content-Type') === 'application/json' && (await r.text()) === NOT_FOUND;
}

describe('every inline route is in the table', () => {
  it('the samples and the rows are the same set', () => {
    expect(INLINE_ROUTES.map((r) => r.name).sort()).toEqual(Object.keys(SAMPLE).sort());
  });

  it('no row carries a global or sticky pattern', () => {
    for (const r of INLINE_ROUTES) expect(r.path.flags).not.toMatch(/[gy]/);
  });

  it.each(INLINE_ROUTES.map((r) => [r.name, r] as const))('%s is answered, not refused as unknown', async (name, row) => {
    const sample = SAMPLE[name]!;
    expect(row.path.test(sample.path.split('?')[0]!)).toBe(true);
    const w = await answersWorld('on');
    const res = await w.call(row.list === 'mac' ? 'mac' : 'owner', row.method, sample.path, sample.body);
    expect(await isNotFound(res)).toBe(false);
  });

  it('a path under /api/ that no row or slot matches gets the unknown-route answer', async () => {
    const path = '/api/no-such-route';
    for (const r of INLINE_ROUTES) expect(r.path.test(path)).toBe(false);
    for (const slot of slotRoutes()) for (const r of slot.reader) expect(r.path.test(path)).toBe(false);
    const w = await answersWorld('on');
    expect(await isNotFound(await w.call('owner', 'GET', path))).toBe(true);
  });
});
