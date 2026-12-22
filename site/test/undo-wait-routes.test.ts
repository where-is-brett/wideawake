import { describe, expect, it } from 'vitest';
import { ANSWER_ID_RE, WAIT_SECONDS, switchJson, waitJson } from '../../format/contract.js';
import { madeUpKey } from '../../format/test-p256.ts';
import { HOST, P, idOf, put } from './answer-chains.ts';
import { answersWorld } from './answers-world.ts';
import { assertionOver } from './fake-switch.ts';

type World = Awaited<ReturnType<typeof answersWorld>>;
type Secs = 0 | 10 | 30 | 60;

const BEGIN = '/api/answering/wait/begin';
const USE = '/api/answering/wait';
const A = '/api/answers';

/** The most queries any one request may make here; D1 allows 50 on the Free plan, and the rest is left for later routes. */
const ROUTE_MAX = 40;
const D1_FREE_MAX = 50;

interface Begun { wait: string; from: string; rpId: string }

/** `from` is the wait the page shows; every world starts at 60. */
async function begin(w: World, seconds: unknown, from: unknown = 60) {
  const r = await w.call('owner', 'POST', BEGIN, { seconds, from });
  const text = await r.text();
  return { status: r.status, text, body: text === '' ? null : JSON.parse(text) };
}

/** Shortens (or sets) the wait through both routes, as the page does. */
async function setWait(w: World, seconds: Secs): Promise<void> {
  const b = await begin(w, seconds);
  if (b.status === 204) return;
  expect(b.status).toBe(200);
  const got = b.body as Begun;
  const a = await assertionOver(w.chains, waitJson({ wait: got.wait, project: P, seconds, from: got.from }));
  const u = await w.call('owner', 'POST', USE, { wait: got.wait, ...a });
  expect(u.status).toBe(204);
}

const stateOf = async (w: World) => {
  const r = await w.call('owner', 'GET', '/api/state');
  expect(r.status).toBe(200);
  return (await r.json()) as { answering: { undoWait?: number } | null; yourAnswers: { id: string }[] };
};

/** Puts one kept answer, in a session of its own, at the time given. */
async function keptAt(w: World, n: number, at: string): Promise<string> {
  const made = await w.chains.onSession(idOf(100 + n));
  put(w.raw, 'sessions', made.row);
  const a = await w.chains.answer(idOf(300 + n), made.row, made.sessionKey, {}, { at });
  put(w.raw, 'answers', a);
  return a.id;
}

/** Makes the wait read fail, as a D1 outage on that one read would. */
function failWaitRead(w: World): void {
  const db = w.db as { prepare: World['db']['prepare'] };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    if (sql.startsWith('SELECT CAST(substr(to_mode, 6)')) throw new Error('down');
    return prepare(sql);
  };
}

describe('the Undo wait routes and the state', () => {
  it('wait routes are 404 without ANSWERS and served without CHECK_OFF', async () => {
    const w = await answersWorld('on');
    const off = { ANSWERS: undefined };
    expect((await w.call('owner', 'POST', BEGIN, { seconds: 10 }, off)).status).toBe(404);
    expect((await w.call('owner', 'POST', USE, { wait: idOf(1) }, off)).status).toBe(404);
    // The world in mode 'on' has no CHECK_OFF: the routes are still served.
    const r = await begin(w, 60);
    expect(r.status).toBe(204);
    const b = await begin(w, 10);
    expect(b.status).toBe(200);
  });

  it("a non-owner gets the routes' usual refusal", async () => {
    const w = await answersWorld('on');
    const pairs: [string, string][] = [[BEGIN, '/api/answering/switch/begin'], [USE, '/api/answering/switch']];
    for (const who of ['sam', 'mac'] as const) {
      for (const [path, switchPath] of pairs) {
        const sw = await w.call(who, 'POST', switchPath, { to: 'on' }, { CHECK_OFF: 'on' });
        const r = await w.call(who, 'POST', path, { seconds: 10 });
        const want = { status: sw.status, text: await sw.text() };
        expect({ status: r.status, text: await r.text() }, `${who} ${path}`).toEqual(want);
        expect(want.status, `${who} ${path}`).toBe(403);
      }
    }
  });

  it('a bad body or a seconds outside the four is 422 guard', async () => {
    const w = await answersWorld('on');
    for (const seconds of [5, 61, -1, '10', null, undefined, 10.5]) {
      const r = await begin(w, seconds);
      expect(r.status, JSON.stringify(seconds)).toBe(422);
      expect(r.body).toEqual({ error: 'guard' });
    }
    const raw = await w.call('owner', 'POST', BEGIN, '[1]');
    expect(raw.status).toBe(422);
    expect(await raw.json()).toEqual({ error: 'guard' });
  });

  it('lengthening is one call and answers 204; the state then reads it (absent at 60)', async () => {
    const w = await answersWorld('on');
    expect((await stateOf(w)).answering).not.toBeNull();
    expect('undoWait' in (await stateOf(w)).answering!).toBe(false);
    await setWait(w, 10);
    expect((await stateOf(w)).answering!.undoWait).toBe(10);
    const rowsBefore = w.raw.prepare('SELECT COUNT(*) AS n FROM switches').get() as { n: number };
    const r = await begin(w, 30, 10);
    expect(r.status).toBe(204);
    expect(r.text).toBe('');
    expect(r.body).toBeNull();
    expect((await stateOf(w)).answering!.undoWait).toBe(30);
    // An equal value writes nothing.
    const same = await begin(w, 30, 30);
    expect(same.status).toBe(204);
    expect((w.raw.prepare('SELECT COUNT(*) AS n FROM switches').get() as { n: number }).n).toBe(rowsBefore.n + 1);
    expect((await begin(w, 60, 30)).status).toBe(204);
    expect('undoWait' in (await stateOf(w)).answering!).toBe(false);
  });

  it('shortening: begin gives wait, from and rpId; use with a good assertion answers 204, and the state reads undoWait: 10', async () => {
    const w = await answersWorld('on');
    const b = await begin(w, 10);
    expect(b.status).toBe(200);
    const got = b.body as Begun;
    expect(Object.keys(got).sort()).toEqual(['from', 'rpId', 'wait']);
    expect(got.wait).toMatch(ANSWER_ID_RE);
    expect(got.from).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(got.rpId).toBe(HOST);
    // Begun, not yet used: the state still reads the default.
    expect('undoWait' in (await stateOf(w)).answering!).toBe(false);
    const a = await assertionOver(w.chains, waitJson({ wait: got.wait, project: P, seconds: 10, from: got.from }));
    const u = await w.call('owner', 'POST', USE, { wait: got.wait, ...a });
    expect(u.status).toBe(204);
    expect((await stateOf(w)).answering!.undoWait).toBe(10);
  });

  it('use refuses an assertion over switchJson for the same id', async () => {
    const w = await answersWorld('on');
    const got = (await begin(w, 10)).body as Begun;
    const a = await assertionOver(w.chains, switchJson({ switch: got.wait, project: P, to: 'on', from: got.from }));
    const u = await w.call('owner', 'POST', USE, { wait: got.wait, ...a });
    expect(u.status).toBe(422);
    expect(await u.json()).toEqual({ error: 'challenge' });
    expect('undoWait' in (await stateOf(w)).answering!).toBe(false);
  });

  it('use refuses an assertion made under another key', async () => {
    const w = await answersWorld('on');
    const got = (await begin(w, 10)).body as Begun;
    const a = await assertionOver(w.chains, waitJson({ wait: got.wait, project: P, seconds: 10, from: got.from }), { key: await madeUpKey() });
    const u = await w.call('owner', 'POST', USE, { wait: got.wait, ...a });
    expect(u.status).toBe(422);
    expect(await u.json()).toEqual({ error: 'signature' });
    expect('undoWait' in (await stateOf(w)).answering!).toBe(false);
  });

  it('use refuses a switch row\'s id: 409 stale, and no session is ended', async () => {
    const w = await answersWorld('on');
    const open = (): number => (w.raw.prepare('SELECT COUNT(*) AS n FROM sessions WHERE ended_at IS NULL').get() as { n: number }).n;
    const sb = await w.call('owner', 'POST', '/api/answering/switch/begin', { to: 'on' }, { CHECK_OFF: 'on' });
    expect(sb.status).toBe(201);
    const sw = (await sb.json()) as { switch: string; from: string };
    const a = await assertionOver(w.chains, switchJson({ switch: sw.switch, project: P, to: 'on', from: sw.from }));
    const before = open();
    const u = await w.call('owner', 'POST', USE, { wait: sw.switch, ...a });
    expect(u.status).toBe(409);
    expect(await u.json()).toEqual({ error: 'stale' });
    expect(open()).toBe(before);
    expect((w.raw.prepare('SELECT used_at FROM switches WHERE id = ?').get(sw.switch) as { used_at: string | null }).used_at).toBeNull();
  });

  it('use refuses a replay, and an id never begun', async () => {
    const w = await answersWorld('on');
    const got = (await begin(w, 10)).body as Begun;
    const a = await assertionOver(w.chains, waitJson({ wait: got.wait, project: P, seconds: 10, from: got.from }));
    expect((await w.call('owner', 'POST', USE, { wait: got.wait, ...a })).status).toBe(204);
    const again = await w.call('owner', 'POST', USE, { wait: got.wait, ...a });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'used' });
    const unknown = await w.call('owner', 'POST', USE, { wait: idOf(77), ...a });
    expect(unknown.status).toBe(409);
    expect(await unknown.json()).toEqual({ error: 'stale' });
  });

  it('busy: with an answer kept 5 s ago and no receipt, lengthening and the use both answer 409 busy', async () => {
    const w = await answersWorld('on');
    await setWait(w, 10);
    // Begun while quiet; the answer comes after.
    const got = (await begin(w, 0, 10)).body as Begun;
    const a = await assertionOver(w.chains, waitJson({ wait: got.wait, project: P, seconds: 0, from: got.from }));
    await keptAt(w, 1, new Date(Date.now() - 5000).toISOString());
    const longer = await begin(w, 30, 10);
    expect(longer.status).toBe(409);
    expect(longer.body).toEqual({ error: 'busy' });
    const u = await w.call('owner', 'POST', USE, { wait: got.wait, ...a });
    expect(u.status).toBe(409);
    expect(await u.json()).toEqual({ error: 'busy' });
    expect((await stateOf(w)).answering!.undoWait).toBe(10);
  });

  it('the 201 carries wait only when not 60', async () => {
    const w = await answersWorld('on');
    await setWait(w, 10);
    w.issue(idOf(200), 'v2-tap');
    const r = await w.call('owner', 'POST', A, await w.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.'));
    expect(r.status).toBe(201);
    expect(await r.text()).toBe(JSON.stringify({ id: idOf(200), wait: 10 }));

    const v = await answersWorld('on');
    v.issue(idOf(200), 'v2-tap');
    const s = await v.call('owner', 'POST', A, await v.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.'));
    expect(s.status).toBe(201);
    expect(await s.text()).toBe(JSON.stringify({ id: idOf(200) }));
  });

  it('yourAnswers lists an answer after the wait in force', async () => {
    const w = await answersWorld('on');
    // The Worker's clock stands at 10:05:00.
    const old = await keptAt(w, 1, '2026-12-03T10:04:49.000Z');
    const fresh = await keptAt(w, 2, '2026-12-03T10:04:51.000Z');
    // At 60 neither has passed its minute.
    expect((await stateOf(w)).yourAnswers.map((y) => y.id)).toEqual([]);
    await setWait(w, 10);
    const ids = (await stateOf(w)).yourAnswers.map((y) => y.id);
    expect(ids).toContain(old);
    expect(ids).not.toContain(fresh);
  });

  it("the state's route stays within its query budget, the wait read being one query of it", async () => {
    const w = await answersWorld('on');
    await setWait(w, 10);
    let queries = 0;
    const db = w.db as { prepare: World['db']['prepare']; batch: World['db']['batch'] };
    const prepare = db.prepare.bind(db);
    const batch = db.batch.bind(db);
    const tick = (): void => {
      queries++;
      if (queries > D1_FREE_MAX) throw new Error('Too many API requests by single Worker invocation');
    };
    db.prepare = (sql: string) => {
      const p = prepare(sql);
      return {
        bind(...v: unknown[]) {
          const b = p.bind(...v) as ReturnType<ReturnType<World['db']['prepare']>['bind']> & Record<string, unknown>;
          return {
            ...b,
            run: () => (tick(), b.run()),
            all: <T>() => (tick(), b.all<T>()),
            first: <T>() => (tick(), b.first<T>()),
          };
        },
      };
    };
    db.batch = (s: unknown[]) => (tick(), batch(s));
    const reads = (): number => w.log.filter((sql) => sql.includes("'wait-0'") && sql.startsWith('SELECT CAST(substr(to_mode, 6)')).length;
    queries = 0;
    const r = await w.call('owner', 'GET', '/api/state');
    expect(r.status).toBe(200);
    expect(queries).toBeLessThanOrEqual(ROUTE_MAX);
    expect(reads()).toBe(1);
    expect(((await r.json()) as { answering: { undoWait: number } }).answering.undoWait).toBe(10);
    // A non-owner's state reads no wait.
    const sam = await w.call('sam', 'GET', '/api/state');
    expect(sam.status).toBe(200);
    expect(reads()).toBe(0);
  });

  it('an unreadable wait promises no Undo: the 201 says wait 0, a begin is refused, the state shows no undoWait', async () => {
    const w = await answersWorld('on');
    await setWait(w, 10);
    failWaitRead(w);
    w.issue(idOf(200), 'v2-tap');
    const r = await w.call('owner', 'POST', A, await w.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.'));
    expect(r.status).toBe(201);
    expect(await r.text()).toBe(JSON.stringify({ id: idOf(200), wait: 0 }));
    const rows = (w.raw.prepare('SELECT COUNT(*) AS n FROM switches').get() as { n: number }).n;
    for (const seconds of [60, 30, 10]) {
      const b = await begin(w, seconds, 10);
      expect(b.status, String(seconds)).toBe(422);
      expect(b.body).toEqual({ error: 'guard' });
    }
    expect((w.raw.prepare('SELECT COUNT(*) AS n FROM switches').get() as { n: number }).n).toBe(rows);
    expect('undoWait' in (await stateOf(w)).answering!).toBe(false);
  });
});

describe('the use route: rows it must not use', () => {
  const usedAt = (w: World, id: string) => (w.raw.prepare('SELECT used_at FROM switches WHERE id = ?').get(id) as { used_at: string | null }).used_at;

  it("refuses a wait row that belongs to another project: 409 stale, and the row is not used", async () => {
    const w = await answersWorld('on');
    const got = (await begin(w, 10)).body as Begun;
    w.raw.prepare('UPDATE switches SET project = ? WHERE id = ?').run('another-project', got.wait);
    // Signed over each project's text, one after the other: neither uses the row.
    for (const project of [P, 'another-project']) {
      const a = await assertionOver(w.chains, waitJson({ wait: got.wait, project, seconds: 10, from: got.from }));
      const u = await w.call('owner', 'POST', USE, { wait: got.wait, ...a });
      expect(u.status, project).toBe(409);
      expect(await u.json()).toEqual({ error: 'stale' });
    }
    expect(usedAt(w, got.wait)).toBeNull();
    expect('undoWait' in (await stateOf(w)).answering!).toBe(false);
  });

  it('refuses an expired pending row: 409 stale, and the row is not used', async () => {
    const w = await answersWorld('on');
    const got = (await begin(w, 10)).body as Begun;
    const old = new Date(Date.now() - 11 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    w.raw.prepare('UPDATE switches SET from_at = ? WHERE id = ?').run(old, got.wait);
    const a = await assertionOver(w.chains, waitJson({ wait: got.wait, project: P, seconds: 10, from: old }));
    const u = await w.call('owner', 'POST', USE, { wait: got.wait, ...a });
    expect(u.status).toBe(409);
    expect(await u.json()).toEqual({ error: 'stale' });
    expect(usedAt(w, got.wait)).toBeNull();
    expect('undoWait' in (await stateOf(w)).answering!).toBe(false);
  });

  it("the switch route refuses a wait row's id, and ends no session", async () => {
    const w = await answersWorld('on');
    const open = (): number => (w.raw.prepare('SELECT COUNT(*) AS n FROM sessions WHERE ended_at IS NULL').get() as { n: number }).n;
    const got = (await begin(w, 10)).body as Begun;
    const a = await assertionOver(w.chains, waitJson({ wait: got.wait, project: P, seconds: 10, from: got.from }));
    const before = open();
    const r = await w.call('owner', 'POST', '/api/answering/switch', { switch: got.wait, ...a }, { CHECK_OFF: 'on' });
    expect([409, 422]).toContain(r.status);
    expect(open()).toBe(before);
    expect(usedAt(w, got.wait)).toBeNull();
    expect('undoWait' in (await stateOf(w)).answering!).toBe(false);
  });

  it('a use body with a fifth key (from) is 422 guard and uses nothing', async () => {
    const w = await answersWorld('on');
    const got = (await begin(w, 10)).body as Begun;
    const a = await assertionOver(w.chains, waitJson({ wait: got.wait, project: P, seconds: 10, from: got.from }));
    const u = await w.call('owner', 'POST', USE, { wait: got.wait, ...a, from: got.from });
    expect(u.status).toBe(422);
    expect(await u.json()).toEqual({ error: 'guard' });
    expect(usedAt(w, got.wait)).toBeNull();
    expect('undoWait' in (await stateOf(w)).answering!).toBe(false);
  });
});

/*
 * The rule: opening the screen never changes the wait. Only a tap on a choice can write, and a shorter choice only after
 * Face ID. A begin whose choice is shorter than its `from` never writes the wait, whatever the current wait is.
 */
describe('begin carries the wait the page shows', () => {
  let seeded = 0;
  /** Puts the site's wait at `secs` by a used row written by hand (no route), long before now. */
  function seedWait(w: World, secs: Secs): void {
    seeded++;
    w.raw
      .prepare('INSERT INTO switches (id, project, to_mode, device_key, from_at, used_at) VALUES (?, ?, ?, NULL, ?, ?)')
      .run(idOf(500 + seeded), P, `wait-${secs}`, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  }
  async function beginRaw(b: Record<string, unknown>, w: World) {
    const r = await w.call('owner', 'POST', BEGIN, b);
    const text = await r.text();
    return { status: r.status, text, body: text === '' ? null : JSON.parse(text) };
  }
  const withFrom = (w: World, seconds: unknown, from: unknown) => beginRaw({ seconds, from }, w);
  const currentOf = async (w: World): Promise<number | undefined> => (await stateOf(w)).answering!.undoWait ?? 60;
  const usedCount = (w: World): number => (w.raw.prepare('SELECT COUNT(*) AS n FROM switches WHERE used_at IS NOT NULL').get() as { n: number }).n;
  const rowCount = (w: World): number => (w.raw.prepare('SELECT COUNT(*) AS n FROM switches').get() as { n: number }).n;

  it('every shown and site pair: the begins a page sends on opening never change the wait', async () => {
    for (const shown of WAIT_SECONDS) {
      for (const site of WAIT_SECONDS) {
        const w = await answersWorld('on');
        seedWait(w, site);
        const used = usedCount(w);
        for (const seconds of WAIT_SECONDS.filter((s) => s < shown)) {
          const label = `shown ${shown}, site ${site}, seconds ${seconds}`;
          const r = await withFrom(w, seconds, shown);
          expect(r.status, label).toBe(shown === site ? 200 : 409);
          if (shown !== site) expect(r.body, label).toEqual({ error: 'stale' });
          expect(await currentOf(w), label).toBe(site);
          expect(usedCount(w), label).toBe(used);
        }
      }
    }
  });

  it('a stale longer tap: site 10, {30, from 60} is 409 stale and the wait stays 10; {30, from 10} is 204 and the wait becomes 30', async () => {
    const w = await answersWorld('on');
    seedWait(w, 10);
    const used = usedCount(w);
    const stale = await withFrom(w, 30, 60);
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ error: 'stale' });
    expect(await currentOf(w)).toBe(10);
    expect(usedCount(w)).toBe(used);
    const ok = await withFrom(w, 30, 10);
    expect(ok.status).toBe(204);
    expect(ok.text).toBe('');
    expect(await currentOf(w)).toBe(30);
    expect(usedCount(w)).toBe(used + 1);
  });

  it('the race: site 10, {30, from 10} and {60, from 10} together: exactly one writes, the other is 409 stale, in both orders', async () => {
    for (const order of ['30 first', '60 first'] as const) {
      const w = await answersWorld('on');
      seedWait(w, 10);
      const used = usedCount(w);
      const sends = order === '30 first' ? [30, 60] : [60, 30];
      const done = await Promise.all(sends.map((s) => withFrom(w, s, 10)));
      expect(done.filter((r) => r.status === 204), order).toHaveLength(1);
      const lost = done.filter((r) => r.status !== 204);
      expect(lost, order).toHaveLength(1);
      expect(lost[0]!.status, order).toBe(409);
      expect(lost[0]!.body, order).toEqual({ error: 'stale' });
      expect(usedCount(w), order).toBe(used + 1);
      expect(await currentOf(w), order).toBe(sends[done.findIndex((r) => r.status === 204)]);
    }
    // One after the other, in each order: the second still has the old `from`.
    for (const sends of [[30, 60], [60, 30]]) {
      const w = await answersWorld('on');
      seedWait(w, 10);
      const first = await withFrom(w, sends[0]!, 10);
      expect(first.status).toBe(204);
      const second = await withFrom(w, sends[1]!, 10);
      expect(second.status, sends.join()).toBe(409);
      expect(second.body).toEqual({ error: 'stale' });
      expect(await currentOf(w)).toBe(sends[0]);
    }
  });

  it('a from that is missing, null, a string, off the four, negative or fractional is 422 guard, and writes nothing', async () => {
    const w = await answersWorld('on');
    seedWait(w, 10);
    const rows = rowCount(w);
    const cases: [string, Record<string, unknown>][] = [
      ['missing', { seconds: 30 }],
      ['null', { seconds: 30, from: null }],
      ["'60'", { seconds: 30, from: '60' }],
      ['15', { seconds: 30, from: 15 }],
      ['-1', { seconds: 30, from: -1 }],
      ['60.5', { seconds: 30, from: 60.5 }],
      ['NaN', { seconds: 30, from: Number.NaN }],
      ['missing, shorter choice', { seconds: 0 }],
    ];
    for (const [label, b] of cases) {
      const r = await beginRaw(b, w);
      expect(r.status, label).toBe(422);
      expect(r.body, label).toEqual({ error: 'guard' });
      expect(rowCount(w), label).toBe(rows);
    }
    expect(await currentOf(w)).toBe(10);
    // A third key.
    for (const b of [{ seconds: 30, from: 10, extra: 1 }, { seconds: 30, from: 10, wait: idOf(1) }]) {
      const r = await beginRaw(b, w);
      expect(r.status, JSON.stringify(b)).toBe(422);
      expect(r.body).toEqual({ error: 'guard' });
      expect(rowCount(w)).toBe(rows);
    }
    expect(await currentOf(w)).toBe(10);
  });

  it('equal: {30, from 30} with the site at 30 is 204 and writes nothing; with the site at 60 it is 409 stale and writes nothing', async () => {
    const at30 = await answersWorld('on');
    seedWait(at30, 30);
    const rows30 = rowCount(at30);
    const same = await withFrom(at30, 30, 30);
    expect(same.status).toBe(204);
    expect(same.text).toBe('');
    expect(rowCount(at30)).toBe(rows30);
    expect(await currentOf(at30)).toBe(30);

    const at60 = await answersWorld('on');
    const rows60 = rowCount(at60);
    const stale = await withFrom(at60, 30, 30);
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ error: 'stale' });
    expect(rowCount(at60)).toBe(rows60);
    expect(await currentOf(at60)).toBe(60);
  });

  it('a shorter choice whose from matches the site is 200 with wait, from and rpId; the wait changes only at the use', async () => {
    const w = await answersWorld('on');
    seedWait(w, 30);
    const r = await withFrom(w, 10, 30);
    expect(r.status).toBe(200);
    const got = r.body as Begun;
    expect(Object.keys(got).sort()).toEqual(['from', 'rpId', 'wait']);
    expect(got.rpId).toBe(HOST);
    expect(await currentOf(w)).toBe(30);
    const a = await assertionOver(w.chains, waitJson({ wait: got.wait, project: P, seconds: 10, from: got.from }));
    expect((await w.call('owner', 'POST', USE, { wait: got.wait, ...a })).status).toBe(204);
    expect(await currentOf(w)).toBe(10);
  });
});
