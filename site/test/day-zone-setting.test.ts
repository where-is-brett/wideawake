import { describe, expect, it } from 'vitest';
import { answersWorld } from './answers-world.ts';

// The site's day is the day in the zone the DAY_TIME_ZONE variable names. Without the variable it is UTC. A variable that is not a zone
// makes every route that needs a day answer 500.

const IDS = '/api/answers/ids';
const ITEM = { item: 'v2-confirm' };
// 20:30 UTC on the 3rd is already the 4th in Auckland.
const LATE = '2026-12-03T20:30:00Z';

// 11:30 UTC on the 3rd is the 4th in Auckland, and still the 3rd in a zone two hours behind it.
const MIDDAY = '2026-12-03T11:30:00Z';

async function day(env: Record<string, unknown>, now: string = LATE): Promise<{ status: number; body: string }> {
  const w = await answersWorld('on', { now, env });
  const r = await w.call('owner', 'POST', IDS, ITEM);
  return { status: r.status, body: await r.text() };
}

describe('the day an answer id is issued on', () => {
  it('with no variable is the UTC day', async () => {
    const r = await day({});
    expect(r.status).toBe(201);
    expect(JSON.parse(r.body).day).toBe('2026-12-03');
  });

  it('with the variable set to UTC is the UTC day', async () => {
    const r = await day({ DAY_TIME_ZONE: 'UTC' });
    expect(r.status).toBe(201);
    expect(JSON.parse(r.body).day).toBe('2026-12-03');
  });

  it('with the variable set to Pacific/Auckland is the Auckland day', async () => {
    const r = await day({ DAY_TIME_ZONE: 'Pacific/Auckland' }, MIDDAY);
    expect(r.status).toBe(201);
    expect(JSON.parse(r.body).day).toBe('2026-12-04');
  });

  it('the variable, given as undefined, counts as missing', async () => {
    const r = await day({ DAY_TIME_ZONE: undefined });
    expect(r.status).toBe(201);
    expect(JSON.parse(r.body).day).toBe('2026-12-03');
  });
});

describe('a variable that is not a time zone', () => {
  it.each(['Mars/Base', 'UTC; rm', '', ' UTC'])('%j makes the route answer 500, with the one line', async (zone) => {
    const r = await day({ DAY_TIME_ZONE: zone });
    expect(r.status).toBe(500);
    expect(r.body).toContain("the site's DAY_TIME_ZONE is not a time zone");
  });

  it('does not touch a route that needs no day', async () => {
    const w = await answersWorld('on', { now: LATE, env: { DAY_TIME_ZONE: 'Mars/Base' } });
    const r = await w.call('owner', 'GET', '/api/state');
    expect(r.status).toBe(200);
  });
});
