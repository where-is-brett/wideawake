import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_ID_RE } from '../../format/contract.js';
import { madeUpKey } from '../../format/test-p256.ts';
import { slot } from '../src/slots/session.ts';
import { HOST, P, idOf, put } from './answer-chains.ts';
import { WHO, sessionWorld } from './session-world.ts';
import type { SessionWorld, Who } from './session-world.ts';

const BEGIN = '/api/answering/begin';
const begin = (w: SessionWorld, body: unknown = {}, who: Who = 'owner') => w.call(who, 'POST', BEGIN, body);
interface Row {
  id: string; project: string; mode: string; from_at: string; until_at: string; begun_at: string;
  key: string | null; public_key: string | null; authenticator_data: string | null; client_data_json: string | null;
  signature: string | null; device_key: string | null; device_signature: string | null; switch: string | null;
  started_at: string | null; ended_at: string | null;
}
const rows = (w: SessionWorld): Row[] => w.raw.prepare('SELECT * FROM sessions ORDER BY id').all() as unknown as Row[];

afterEach(() => {
  vi.useRealTimers();
});

/** A genuine used off switch in the store, so the current mode is off. */
async function putOff(w: SessionWorld) {
  const sw = await w.chains.offSwitch(idOf(900), await madeUpKey());
  put(w.raw, 'switches', sw);
  return sw;
}

describe('the slot', () => {
  it('registers the begin route second, gated by ANSWERS, frozen', () => {
    expect(slot.reader[1]).toMatchObject({ method: 'POST', setting: 'ANSWERS' });
    expect(slot.reader[1]!.path.source).toBe('^\\/api\\/answering\\/begin$');
    expect(slot.reader[1]!.path.flags).toBe('');
    expect(Object.isFrozen(slot.reader[1])).toBe(true);
  });
});

describe('the gates, end to end', () => {
  const OFF_STATES: { name: string; env: (w: SessionWorld) => Record<string, unknown> }[] = [
    { name: 'ANSWERS missing', env: (w) => { const { ANSWERS: _x, ...e } = w.env; return e; } },
    { name: 'ANSWERS missing with REGISTRATION on beside it', env: (w) => { const { ANSWERS: _x, ...e } = w.env; return { ...e, REGISTRATION: 'on' }; } },
    { name: 'ANSWERS off', env: (w) => ({ ...w.env, ANSWERS: 'off' }) },
    { name: 'ANSWER_KEY misshapen', env: (w) => ({ ...w.env, ANSWER_KEY: '[{"fingerprint":"x"}]' }) },
  ];

  it('the owner is served', async () => {
    const w = await sessionWorld();
    const res = await begin(w);
    expect(res.status).toBe(201);
    expect(w.newTables().length).toBeGreaterThan(0);
  });

  it('another reader, the Mac and no token get Part A answers, and nothing is read', async () => {
    const w = await sessionWorld();
    for (const who of WHO.filter((x) => x !== 'owner')) {
      const res = await begin(w, {}, who);
      expect(res.status, who).toBe(403);
      expect(w.newTables(), who).toEqual([]);
    }
    expect(rows(w)).toEqual([]);
  });

  it('the Mac route list does not carry it', async () => {
    const w = await sessionWorld();
    expect((await w.call('mac', 'POST', '/mac' + BEGIN, {})).status).toBe(404);
  });

  for (const state of OFF_STATES) {
    it(`${state.name}: 404, and no new table is read`, async () => {
      const w = await sessionWorld();
      const res = await w.call('owner', 'POST', BEGIN, {}, state.env(w));
      expect(res.status).toBe(404);
      expect(w.newTables()).toEqual([]);
      expect(rows(w)).toEqual([]);
    });
  }

  it('only POST on the exact path is the route', async () => {
    const w = await sessionWorld();
    expect((await w.call('owner', 'GET', BEGIN)).status).toBe(404);
    expect((await w.call('owner', 'POST', BEGIN + '/x', {})).status).toBe(404);
    expect(rows(w)).toEqual([]);
  });
});

describe('a begin', () => {
  it('begins an on session twelve hours long', async () => {
    const w = await sessionWorld();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-03T10:00:00.250Z'));
    const res = await begin(w);
    vi.useRealTimers();
    expect(res.status).toBe(201);
    const j = (await res.json()) as Record<string, string>;
    expect(Object.keys(j).sort()).toEqual(['from', 'mode', 'rpId', 'session', 'until']);
    expect(j).toMatchObject({ from: '2026-12-03T10:00:00Z', until: '2026-12-03T22:00:00Z', mode: 'on', rpId: HOST });
    expect(j.session).toMatch(ANSWER_ID_RE);
    const kept = rows(w);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toEqual({
      id: j.session, project: P, mode: 'on', from_at: '2026-12-03T10:00:00Z', until_at: '2026-12-03T22:00:00Z', begun_at: '2026-12-03T10:00:00.250Z',
      key: null, public_key: null, authenticator_data: null, client_data_json: null, signature: null,
      device_key: null, device_signature: null, switch: null, started_at: null, ended_at: null,
    });
  });

  it('each begin is a new id', async () => {
    const w = await sessionWorld();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await begin(w);
      expect(res.status).toBe(201);
      ids.push(((await res.json()) as { session: string }).session);
    }
    expect(new Set(ids).size).toBe(3);
    expect(rows(w).map((r) => r.id).sort()).toEqual([...ids].sort());
  });

  it('the page fetcher reaches it with the Origin a browser sets', async () => {
    const w = await sessionWorld();
    const res = await w.fetcherFor('owner')(BEGIN, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(201);
  });
});

describe('a body that is not exactly {}', () => {
  it('refuses key material, an extra key, an array, null and text', async () => {
    const w = await sessionWorld();
    const bodies: unknown[] = [{ jwk: { kty: 'EC', d: 'x' } }, { d: 'x' }, { publicKey: 'x' }, { x: 1 }, [], 'null', '"x"', '{nope', '5'];
    for (const body of bodies) {
      const res = await begin(w, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(rows(w)).toEqual([]);
  });
});

describe('the schema guard', () => {
  it('422 guard while the schema guard fails, and no row', async () => {
    const w = await sessionWorld();
    w.raw.exec("CREATE TRIGGER change_session AFTER INSERT ON sessions BEGIN UPDATE sessions SET key = 'x' WHERE id = NEW.id; END");
    const res = await begin(w);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'guard' });
    expect(rows(w)).toEqual([]);
  });
});

describe('Off: the mode', () => {
  it('CHECK_OFF missing means on', async () => {
    const w = await sessionWorld();
    await putOff(w);
    const res = await begin(w);
    expect(res.status).toBe(201);
    expect(((await res.json()) as { mode: string }).mode).toBe('on');
    expect(rows(w)).toHaveLength(1);
  });

  it('the mode off begins an off session', async () => {
    const w = await sessionWorld({ env: { CHECK_OFF: 'on' } });
    await putOff(w);
    const res = await begin(w);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ mode: 'off', until: '-' });
    put(w.raw, 'switches', await w.chains.onSwitch(idOf(901), { from: '2026-12-03T10:05:00Z' }));
    const on = await begin(w);
    expect(on.status).toBe(201);
    expect(await on.json()).toMatchObject({ mode: 'on' });
  });

  it('CHECK_OFF on with no switch at all is on', async () => {
    const w = await sessionWorld({ env: { CHECK_OFF: 'on' } });
    expect((await begin(w)).status).toBe(201);
  });
});
