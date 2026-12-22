import { describe, expect, it } from 'vitest';
import { idOf } from './answer-chains.ts';
import { MODES, answersWorld } from './answers-world.ts';

type World = Awaited<ReturnType<typeof answersWorld>>;

const A = '/api/answers';
/** T: the time the answer is kept, on the route clock. */
const T = Date.parse('2026-12-03T10:05:00.000Z');

/** A world whose route clock is `clock.at`, which the test moves. */
async function world(mode: (typeof MODES)[number]): Promise<{ w: World; clock: { at: number } }> {
  const clock = { at: T };
  const w = await answersWorld(mode, { clock: () => clock.at });
  return { w, clock };
}

const tap = (w: World, id: string) => w.signed(id, 'v2-tap', 'proposed', 'No, email only.');

/** Keeps one answer to `v2-tap` through the route at the clock's time, and proves the row's `at` is T. */
async function keep(w: World, id: string): Promise<void> {
  w.issue(id, 'v2-tap');
  const r = await w.call('owner', 'POST', A, await tap(w, id));
  expect(r.status).toBe(201);
  const rows = w.raw.prepare('SELECT at FROM answers WHERE id = ?').all(id) as { at: string }[];
  expect(rows.map((x) => x.at)).toEqual([new Date(T).toISOString()]);
}

async function state(w: World): Promise<{ yourAnswers: { id: string; item: string }[]; liveAnswers: { item: string }[] }> {
  const r = await w.call('owner', 'GET', '/api/state');
  expect(r.status).toBe(200);
  return (await r.json()) as { yourAnswers: { id: string; item: string }[]; liveAnswers: { item: string }[] };
}

describe.each(MODES)('the state around the hold, %s', { timeout: 120_000 }, (mode) => {
  it('a held answer is not listed as delivered for its minute', async () => {
    const { w, clock } = await world(mode);
    await keep(w, idOf(200));
    clock.at = T + 30_000;
    expect((await state(w)).yourAnswers.map((y) => y.id)).toEqual([]);
    clock.at = T + 60_000;
    expect((await state(w)).yourAnswers.map((y) => y.id)).toEqual([idOf(200)]);
  });

  it('the live mark shows during the hold', async () => {
    const { w, clock } = await world(mode);
    await keep(w, idOf(200));
    clock.at = T + 30_000;
    expect((await state(w)).liveAnswers.map((l) => l.item)).toEqual(['v2-tap']);
  });

  it("another device's Confirm meets live", async () => {
    const { w, clock } = await world(mode);
    await keep(w, idOf(200));
    clock.at = T + 30_000;
    w.issue(idOf(201), 'v2-tap');
    const r = await w.call('owner', 'POST', A, await tap(w, idOf(201)));
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'live' });
  });
});
