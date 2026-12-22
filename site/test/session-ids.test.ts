import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_ID_RE } from '../../format/contract.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { slot } from '../src/slots/session.ts';
import { HOST, P, idOf, put } from './answer-chains.ts';
import { WHO, sessionWorld } from './session-world.ts';
import type { SessionWorld, Who } from './session-world.ts';

const IDS = '/api/answers/ids';
const ask = (w: SessionWorld, item: unknown = 'v2-tap', who: Who = 'owner') => w.call(who, 'POST', IDS, { item });
interface Issued { answer: string; project: string; item: string; day: string; built_from: string; issued_at: string; used_at: string | null }
const rows = (w: SessionWorld): Issued[] => w.raw.prepare('SELECT * FROM issued ORDER BY answer').all() as unknown as Issued[];

afterEach(() => {
  vi.useRealTimers();
});

/** The display with `text` added to the first option of the item `v2-confirm`. */
const withOption = (text: string) => ({
  ...exampleDisplayV2,
  items: exampleDisplayV2.items.map((i) =>
    i.id === 'v2-confirm' ? { ...i, fields: i.fields.map((f) => (f.name === 'option' && f.text === 'Blue' ? { ...f, text: f.text + text } : f)) } : i,
  ),
});

/** One genuine answer to `item`, under a genuine session of the given mode, kept in the store. */
async function liveAnswer(w: SessionWorld, mode: Mode | null, item = 'v2-tap') {
  if (mode === null) {
    const { row, sessionKey } = await w.chains.onSession(idOf(801));
    put(w.raw, 'sessions', row);
    put(w.raw, 'answers', await w.chains.answer(idOf(802), row, sessionKey, { item }));
    return idOf(802);
  }
  const { row, sessionKey } = await w.chains.offSession(idOf(803), mode.sw, mode.device);
  put(w.raw, 'sessions', row);
  put(w.raw, 'answers', await w.chains.answer(idOf(804), row, sessionKey, { item }));
  return idOf(804);
}

/** A genuine used off switch, so the current mode is off. */
type Mode = Awaited<ReturnType<typeof offMode>>;
async function offMode(w: SessionWorld) {
  const device = await madeUpKey();
  const sw = await w.chains.offSwitch(idOf(900), device);
  put(w.raw, 'switches', sw);
  return { sw, device };
}

describe('the slot', () => {
  it('registers exactly the ids, begin and start routes in reader, frozen', () => {
    const view = (l: readonly { method: string; path: RegExp; setting: string }[]) => l.map((r) => [r.method, r.path.source, r.path.flags, r.setting]);
    expect(view(slot.reader)).toEqual([
      ['POST', '^\\/api\\/answers\\/ids$', '', 'ANSWERS'],
      ['POST', '^\\/api\\/answering\\/begin$', '', 'ANSWERS'],
      ['POST', '^\\/api\\/answering\\/start$', '', 'ANSWERS'],
    ]);
    expect(view(slot.mac)).toEqual([]);
    expect(Object.keys(slot)).toEqual(['reader', 'mac']);
    expect(Object.isFrozen(slot)).toBe(true);
    expect(Object.isFrozen(slot.reader)).toBe(true);
    expect(Object.isFrozen(slot.mac)).toBe(true);
    for (const r of slot.reader) expect(Object.isFrozen(r)).toBe(true);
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
    const res = await ask(w);
    expect(res.status).toBe(201);
    expect(w.newTables().length).toBeGreaterThan(0);
  });

  it('another reader, the Mac and no token get Part A answers, and nothing is read', async () => {
    const w = await sessionWorld();
    for (const who of WHO.filter((x) => x !== 'owner')) {
      const res = await w.call(who, 'POST', IDS, { item: 'v2-tap' });
      expect(res.status, who).toBe(403);
      expect(w.newTables(), who).toEqual([]);
    }
    expect(rows(w)).toEqual([]);
  });

  it('the Mac route list does not carry it', async () => {
    const w = await sessionWorld();
    expect((await w.call('mac', 'POST', '/mac' + IDS, { item: 'v2-tap' })).status).toBe(404);
  });

  for (const state of OFF_STATES) {
    it(`${state.name}: 404, and no new table is read`, async () => {
      const w = await sessionWorld();
      const e = state.env(w);
      const res = await w.call('owner', 'POST', IDS, { item: 'v2-tap' }, e);
      expect(res.status).toBe(404);
      expect(w.newTables()).toEqual([]);
      expect(rows(w)).toEqual([]);
    });
  }

  it('only POST on the exact path is the route', async () => {
    const w = await sessionWorld();
    expect((await w.call('owner', 'GET', IDS)).status).toBe(404);
    expect((await w.call('owner', 'POST', IDS + '/x', { item: 'v2-tap' })).status).toBe(404);
    expect(rows(w)).toEqual([]);
  });
});

describe('an answerable item', () => {
  it('issues an id for an answerable item, and keeps it', async () => {
    const w = await sessionWorld();
    const res = await ask(w);
    expect(res.status).toBe(201);
    const j = (await res.json()) as Record<string, string>;
    expect(Object.keys(j).sort()).toEqual(['answer', 'builtFrom', 'day', 'rpId']);
    expect(j.answer).toMatch(ANSWER_ID_RE);
    expect(j.builtFrom).toBe(exampleDisplayV2.built.commit);
    expect(j.rpId).toBe(HOST);
    const kept = rows(w);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ answer: j.answer, project: P, item: 'v2-tap', day: j.day, built_from: exampleDisplayV2.built.commit, used_at: null });
    expect(kept[0]!.issued_at).toBe(new Date(Date.parse(kept[0]!.issued_at)).toISOString());
  });

  it('issues for a confirm item too', async () => {
    const w = await sessionWorld();
    expect((await ask(w, 'v2-confirm')).status).toBe(201);
    expect(rows(w)[0]?.item).toBe('v2-confirm');
  });

  it('fresh ids each time', async () => {
    const w = await sessionWorld();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await ask(w);
      expect(res.status).toBe(201);
      ids.push(((await res.json()) as { answer: string }).answer);
    }
    expect(new Set(ids).size).toBe(3);
    expect(rows(w).map((r) => r.answer).sort()).toEqual([...ids].sort());
  });
});

describe('the refusals', () => {
  const cases: { name: string; body: unknown; status: number; error?: string; display?: object | null }[] = [
    { name: 'a session item', body: { item: 'v2-session' }, status: 422, error: 'session' },
    { name: 'a check item', body: { item: 'v2-check' }, status: 422, error: 'session' },
    { name: 'a barred character in an option', body: { item: 'v2-confirm' }, status: 422, error: 'barred', display: withOption('\u{202E}') },
    { name: 'an unknown item', body: { item: 'nope' }, status: 404 },
    { name: 'an item that is not an id', body: { item: 'a b' }, status: 400 },
    { name: 'an item that is not a string', body: { item: 5 }, status: 400 },
    { name: 'a missing item', body: {}, status: 400 },
    { name: 'a version-1 display', body: { item: 'v2-tap' }, status: 404, display: exampleDisplay },
    { name: 'a version-1 display holding the item', body: { item: exampleDisplay.items[0]!.id }, status: 404, display: exampleDisplay },
    { name: 'no display', body: { item: 'v2-tap' }, status: 404, display: null },
    { name: 'an extra key', body: { item: 'v2-tap', x: 1 }, status: 400 },
    { name: 'an array', body: [], status: 400 },
    { name: 'a string', body: '"v2-tap"', status: 400 },
    { name: 'not JSON', body: '{nope', status: 400 },
    { name: 'null', body: 'null', status: 400 },
  ];
  for (const c of cases) {
    it(`R7: refusals write nothing: ${c.name}`, async () => {
      const w = await sessionWorld(c.display === undefined ? {} : { display: c.display });
      const res = await w.call('owner', 'POST', IDS, c.body);
      expect(res.status).toBe(c.status);
      if (c.error !== undefined) expect(await res.json()).toEqual({ error: c.error });
      expect(rows(w)).toEqual([]);
    });
  }

  it('refuses a body with key material', async () => {
    const w = await sessionWorld();
    for (const body of [{ item: 'v2-tap', jwk: { kty: 'EC', d: 'x' } }, { item: 'v2-tap', d: 'x' }, { item: { jwk: 1 } }]) {
      const res = await w.call('owner', 'POST', IDS, body);
      expect(res.status).toBe(400);
    }
    expect(rows(w)).toEqual([]);
  });
});

/** The five cases that hold the same whether the check is on or off. */
function same(off: boolean) {
  const make = async (skewMs = 0) => {
    const w = await sessionWorld({ env: { DAY_TIME_ZONE: 'Pacific/Auckland', ...(off ? { CHECK_OFF: 'on' } : {}) }, skewMs });
    let mode: Mode | null = null;
    if (off) {
      mode = await offMode(w);
      const state = (await (await w.call('owner', 'GET', '/api/state')).json()) as { answering: { mode: string } };
      expect(state.answering.mode, 'the mode is off').toBe('off');
    }
    return { w, mode };
  };

  it('issues for an answerable item', async () => {
    const { w } = await make();
    const res = await ask(w);
    expect(res.status).toBe(201);
    expect(rows(w)).toHaveLength(1);
  });

  it('fresh ids each time', async () => {
    const { w } = await make();
    const a = ((await (await ask(w)).json()) as { answer: string }).answer;
    const b = ((await (await ask(w)).json()) as { answer: string }).answer;
    expect(a).not.toBe(b);
    expect(rows(w)).toHaveLength(2);
  });

  it('422 session for a session item', async () => {
    const { w } = await make();
    const res = await ask(w, 'v2-session');
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'session' });
    expect(rows(w)).toEqual([]);
  });

  it('409 live for an item that holds a live answer, and not after a "not-recorded" receipt', async () => {
    const { w, mode } = await make();
    const answer = await liveAnswer(w, mode);
    const res = await ask(w);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'live' });
    expect(rows(w)).toEqual([]);
    put(w.raw, 'answer_receipts', { answer, project: P, state: 'not-recorded', commit: null, reason: 'made up', at: '2026-12-03T10:02:00.000Z' });
    expect((await ask(w)).status).toBe(201);
    expect(rows(w)).toHaveLength(1);
  });

  it('the day is the site\'s, either side of the site\'s midnight', async () => {
    const cases: [string, string][] = [
      ['2026-12-03T10:59:59Z', '2026-12-03'],
      ['2026-12-03T11:00:00Z', '2026-12-04'],
      ['2027-04-03T10:59:59Z', '2027-04-03'],
      ['2027-04-03T11:00:00Z', '2027-04-04'],
    ];
    for (const [at, day] of cases) {
      const { w } = await make();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(at));
      const res = await ask(w);
      vi.useRealTimers();
      expect(res.status, at).toBe(201);
      const j = (await res.json()) as { day: string };
      expect(j.day, at).toBe(day);
      expect(rows(w)[0]?.day, at).toBe(day);
      expect(rows(w)[0]?.issued_at, at).toBe(new Date(at).toISOString());
    }
  });
}

describe('with the check on', () => same(false));
describe('the same with the check off', () => same(true));

describe('the day', () => {
  it('is moved by the Worker\'s clock alone', async () => {
    const w = await sessionWorld({ env: { DAY_TIME_ZONE: 'Pacific/Auckland' }, skewMs: Date.parse('2026-12-03T11:00:00Z') - Date.now() });
    const res = await ask(w);
    expect(((await res.json()) as { day: string }).day).toBe('2026-12-04');
  });

  it('500 when the day is not one this era takes', async () => {
    const w = await sessionWorld({ skewMs: Date.parse('3000-01-01T00:00:00Z') - Date.now() });
    const res = await ask(w);
    expect(res.status).toBe(500);
    expect(rows(w)).toEqual([]);
  });
});

describe('the read-back', () => {
  it('422 guard when the issued row does not read back', async () => {
    const w = await sessionWorld();
    w.raw.exec('CREATE TRIGGER lose_issued AFTER INSERT ON issued BEGIN DELETE FROM issued WHERE answer = NEW.answer; END');
    const res = await ask(w);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'guard' });
    expect(rows(w)).toEqual([]);
  });

  it('422 guard when the row reads back changed or already used', async () => {
    for (const set of ["used_at = '2026-12-03T10:00:00.000Z'", "day = '2000-01-01'", "item = 'other'", "built_from = 'x'"]) {
      const w = await sessionWorld();
      w.raw.exec(`CREATE TRIGGER change_issued AFTER INSERT ON issued BEGIN UPDATE issued SET ${set} WHERE answer = NEW.answer; END`);
      const res = await ask(w);
      expect(res.status, set).toBe(422);
      expect(await res.json(), set).toEqual({ error: 'guard' });
      expect(rows(w), set).toEqual([]);
    }
  });
});

describe('the page fetcher', () => {
  it('makes the same request from a path and init, with the Origin a browser sets', async () => {
    const w = await sessionWorld();
    const res = await w.fetcherFor('owner')(IDS, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"item":"v2-tap"}' });
    expect(res.status).toBe(201);
    const none = await w.fetcherFor('nobody')(IDS, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"item":"v2-tap"}' });
    expect(none.status).toBe(403);
  });
});
