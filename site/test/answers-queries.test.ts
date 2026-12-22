import { describe, expect, it } from 'vitest';
import { P, idOf, put } from './answer-chains.ts';
import { MODES, answersWorld } from './answers-world.ts';

type World = Awaited<ReturnType<typeof answersWorld>>;

/** The most queries any one request may make here; D1 allows 50 on the Free plan, and the rest is left for later routes. */
const ROUTE_MAX = 40;
/** The stand-in for D1's own limit on the Free plan: the 51st query of one request throws. */
const D1_FREE_MAX = 50;
const KEPT = 50;

/**
 * Counts queries the way D1 counts them: each statement run on its own is one, and one db.batch() is one query,
 * whatever it holds (Cloudflare's D1 limits page, https://developers.cloudflare.com/d1/platform/limits/, read 2026-12-05).
 * Past `D1_FREE_MAX` in one request, a query throws, as D1 does.
 */
function counted(w: World) {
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
  /** One request, with its count of queries and of prepared statements. */
  return async (who: 'owner' | 'mac', method: string, path: string, body?: unknown) => {
    queries = 0;
    const r = await w.call(who, method, path, body);
    const seen = queries;
    const statements = w.log.length;    return { status: r.status, text: await r.text(), queries: seen, statements };
  };
}

/** KEPT honest answers, each in a session of its own (off, all under the world's switch), newest last. */
async function keptInOwnSessions(w: World): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < KEPT; i++) {
    const made = w.session.mode === 'on' ? await w.chains.onSession(idOf(100 + i)) : await w.chains.offSession(idOf(100 + i), w.sw!, w.device!);
    put(w.raw, 'sessions', made.row);
    const at = new Date(Date.parse('2026-12-03T10:00:00.000Z') + (i + 1) * 1000).toISOString();
    const a = await w.chains.answer(idOf(300 + i), made.row, made.sessionKey, {}, { at });
    put(w.raw, 'answers', a);
    ids.push(a.id);
  }
  return ids;
}

describe.each(MODES)('queries per request, %s, 50 kept answers each in its own session', { timeout: 300_000 }, (mode) => {
  it('GET /api/state, owner, through the real routes, cold and then warm', async () => {
    const w = await answersWorld(mode);
    const ids = await keptInOwnSessions(w);
    const req = counted(w);
    // Each call verifies as many more rows as the request's signature budget buys (8 on; 7 off, the first row paying the switch).
    const shown: Record<string, number> = mode === 'on' ? { cold: 8, second: 16, third: 24 } : { cold: 7, second: 15, third: 23 };
    for (const round of ['cold', 'second', 'third']) {
      const r = await req('owner', 'GET', '/api/state');
      expect(r.status, round).toBe(200);
      expect(r.queries, round).toBeLessThanOrEqual(ROUTE_MAX);
      // The owner's answers are read once a request, for the live list and for yourAnswers both.
      expect(w.log.filter((sql) => sql.startsWith('SELECT a.* FROM answers a JOIN sessions s')), round).toHaveLength(1);
      const body = JSON.parse(r.text) as { yourAnswers: { id: string; sessionFrom: string | null }[]; yourAnswersCut: unknown };
      const yours = body.yourAnswers;
      // The budget reaches the newest rows first, and the list says it is cut until it holds them all.
      expect(yours.map((y) => y.id), round).toEqual(ids.slice().reverse().slice(0, shown[round]));
      expect(body.yourAnswersCut, round).toBe(shown[round] < KEPT);
      for (const y of yours) {
        expect(ids, round).toContain(y.id);
        expect(y.sessionFrom, round).not.toBeNull();
      }
    }
  });

  it('POST /api/answers/held with 50 ids', async () => {
    const w = await answersWorld(mode);
    const ids = await keptInOwnSessions(w);
    const req = counted(w);
    // Cold, the ask of 50 is cut by the signature budget: busy, never a partial list. The checks done are kept,
    // so repeated asks reach the whole answer (8 rows a call, 7 off the first call: 7 asks in all); then it is warm.
    const cold = await req('owner', 'POST', '/api/answers/held', { ids });
    expect(cold.status, 'cold').toBe(503);
    expect(cold.text, 'cold').toBe('{"error":"busy"}');
    expect(cold.queries, 'cold').toBeLessThanOrEqual(ROUTE_MAX);
    let r = cold;
    for (let ask = 1; ask < 7 && r.status !== 200; ask++) {
      r = await req('owner', 'POST', '/api/answers/held', { ids });
      expect(r.queries, 'ask ' + (ask + 1)).toBeLessThanOrEqual(ROUTE_MAX);
    }
    expect(r.status, 'converged').toBe(200);
    const warm = await req('owner', 'POST', '/api/answers/held', { ids });
    for (const round of [r, warm]) {
      expect(round.status).toBe(200);
      expect(round.queries).toBeLessThanOrEqual(ROUTE_MAX);
      expect((JSON.parse(round.text) as { held: string[] }).held).toEqual(ids);
    }
  });

  it('GET /mac/answers', async () => {
    const w = await answersWorld(mode);
    const ids = await keptInOwnSessions(w);
    const req = counted(w);
    for (const round of ['cold', 'warm']) {
      const r = await req('mac', 'GET', '/mac/answers');
      expect(r.status, round).toBe(200);
      expect(r.queries, round).toBeLessThanOrEqual(ROUTE_MAX);
      const b = JSON.parse(r.text) as { answers: { id: string; session: string }[]; sessions: { id: string }[] };
      expect(b.answers.length, round).toBeGreaterThan(0);
      for (const a of b.answers) {
        expect(ids, round).toContain(a.id);
        expect(b.sessions.map((s) => s.id), round).toContain(a.session);
      }
    }
  });

  it("GET /mac/answers: an answer past the budget comes on a later call, so the Mac's reads get through all 50", async () => {
    const w = await answersWorld(mode);
    const ids = await keptInOwnSessions(w);
    const req = counted(w);
    const got: string[] = [];
    const perCall: number[] = [];
    for (let call = 0; call < 7 && got.length < KEPT; call++) {
      const r = await req('mac', 'GET', '/mac/answers');
      expect(r.status).toBe(200);
      expect(r.queries).toBeLessThanOrEqual(ROUTE_MAX);
      const served = (JSON.parse(r.text) as { answers: { id: string }[] }).answers.map((a) => a.id);
      perCall.push(served.length);
      got.push(...served);
      // The Mac posts its receipts between calls.
      const receipts = served.map((id) => ({ id, state: 'picked-up', commit: null, reason: null }));
      if (receipts.length > 0) expect((await req('mac', 'POST', '/mac/answer-receipts', { receipts })).status).toBe(200);
    }
    // Oldest first, each once; every call's rows are new to the cache (cold), so each call is held to the signature budget of 16 (2 a row; off, the first row also pays the switch).
    expect(perCall).toEqual(mode === 'on' ? [8, 8, 8, 8, 8, 8, 2] : [7, 8, 8, 8, 8, 8, 3]);
    expect(got).toEqual(ids);
  });

  it("cold, the page's held ask of its 20 newest ids is answered for every id: none is left unverified", async () => {
    const w = await answersWorld(mode);
    const ids = await keptInOwnSessions(w);
    const req = counted(w);
    const asked = ids.slice().reverse().slice(0, 20);
    // The first cold ask is cut by the signature budget: busy, never a partial list; the work done is kept, so a later ask gives all 20.
    const first = await req('owner', 'POST', '/api/answers/held', { ids: asked });
    expect(first.status).toBe(503);
    expect(first.text).toBe('{"error":"busy"}');
    expect(first.queries).toBeLessThanOrEqual(ROUTE_MAX);
    let r = first;
    for (let ask = 1; ask < 4 && r.status !== 200; ask++) {
      r = await req('owner', 'POST', '/api/answers/held', { ids: asked });
      expect(r.queries).toBeLessThanOrEqual(ROUTE_MAX);
    }
    expect(r.status).toBe(200);
    expect((JSON.parse(r.text) as { held: string[] }).held).toEqual(asked);
  });

  it('cold, a list within the budget with one false row is not cut: the false row is left out, never counted as past the budget', async () => {
    const w = await answersWorld(mode);
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const made = mode === 'on' ? await w.chains.onSession(idOf(100 + i)) : await w.chains.offSession(idOf(100 + i), w.sw!, w.device!);
      put(w.raw, 'sessions', made.row);
      const at = new Date(Date.parse('2026-12-03T10:00:00.000Z') + (i + 1) * 1000).toISOString();
      const a = await w.chains.answer(idOf(300 + i), made.row, made.sessionKey, {}, { at });
      // The third answer's text is changed after signing, so its chain is false.
      put(w.raw, 'answers', i === 2 ? { ...a, text: 'changed' } : a);
      if (i !== 2) ids.push(a.id);
    }
    const r = await counted(w)('owner', 'GET', '/api/state');
    expect(r.status).toBe(200);
    const body = JSON.parse(r.text) as { yourAnswers: { id: string }[]; yourAnswersCut: unknown };
    expect(body.yourAnswers.map((y) => y.id)).toEqual(ids.slice().reverse());
    expect(body.yourAnswersCut).toBe(false);
  });

  it('cold, liveAnswers keeps every answered item: 50 live answers to 50 items in 50 sessions, on the first call', async () => {
    const w = await answersWorld(mode);
    for (let i = 0; i < KEPT; i++) {
      const made = mode === 'on' ? await w.chains.onSession(idOf(100 + i)) : await w.chains.offSession(idOf(100 + i), w.sw!, w.device!);
      put(w.raw, 'sessions', made.row);
      const at = new Date(Date.parse('2026-12-03T10:00:00.000Z') + (i + 1) * 1000).toISOString();
      put(w.raw, 'answers', await w.chains.answer(idOf(300 + i), made.row, made.sessionKey, { item: `q-${i + 1}` }, { at }));
    }
    const req = counted(w);
    const r = await req('owner', 'GET', '/api/state');    expect(r.status).toBe(200);
    expect(r.queries).toBeLessThanOrEqual(ROUTE_MAX);
    const live =(JSON.parse(r.text) as { liveAnswers: { item: string }[] }).liveAnswers.map((l) => l.item);
    expect(live.slice().sort()).toEqual(Array.from({ length: KEPT }, (_, i) => `q-${i + 1}`).sort());
  });

  /** 20 honest answers to q-1 to q-20, each in its own session, and one older false row (its text changed after signing) to q-false. */
  async function pastFalse(w: World): Promise<{ honest: string[]; falseId: string }> {
    const honest: string[] = [];
    let falseId = '';
    for (let i = 0; i <= 20; i++) {
      const made = mode === 'on' ? await w.chains.onSession(idOf(100 + i)) : await w.chains.offSession(idOf(100 + i), w.sw!, w.device!);
      put(w.raw, 'sessions', made.row);
      const at = new Date(Date.parse('2026-12-03T10:00:00.000Z') + (i + 1) * 1000).toISOString();
      const a = await w.chains.answer(idOf(300 + i), made.row, made.sessionKey, { item: i === 0 ? 'q-false' : `q-${i}` }, { at });
      if (i === 0) {
        put(w.raw, 'answers', { ...a, text: 'changed' });
        falseId = a.id;
      } else {
        put(w.raw, 'answers', a);
        honest.push(a.id);
      }
    }
    return { honest, falseId };
  }
  type StateBody = { liveAnswers: { item: string }[]; yourAnswers: { id: string; item: string }[]; yourAnswersCut: unknown };

  it('cold, a false row past the budget keeps its item answered and nothing else: not in yourAnswers, not served to the Mac', async () => {
    const w = await answersWorld(mode);
    const { honest, falseId } = await pastFalse(w);
    const r = await counted(w)('owner', 'GET', '/api/state');
    expect(r.status).toBe(200);
    const body = JSON.parse(r.text) as StateBody;
    expect(body.liveAnswers.map((l) => l.item)).toContain('q-false');
    expect(body.liveAnswers).toHaveLength(21);
    // The signature budget reaches the newest 8 rows (7 off, the first paying the switch); the rest come on later calls.
    expect(body.yourAnswers.map((y) => y.id)).toEqual(honest.slice().reverse().slice(0, mode === 'on' ? 8 : 7));
    expect(body.yourAnswers.map((y) => y.item)).not.toContain('q-false');
    expect(body.yourAnswersCut).toBe(true);
    const mac = JSON.parse(await (await w.call('mac', 'GET', '/mac/answers')).text()) as { answers: { id: string }[] };
    expect(mac.answers.map((a) => a.id)).not.toContain(falseId);
  });

  it('the false live mark heals: once the cache is warm, liveAnswers holds only verified rows', async () => {
    const w = await answersWorld(mode);
    await pastFalse(w);
    const req = counted(w);
    let body = JSON.parse((await req('owner', 'GET', '/api/state')).text) as StateBody;
    expect(body.liveAnswers.map((l) => l.item)).toContain('q-false');
    for (let call = 0; call < 3 && body.yourAnswersCut !== false; call++) body = JSON.parse((await req('owner', 'GET', '/api/state')).text) as StateBody;
    expect(body.yourAnswersCut).toBe(false);
    expect(body.liveAnswers.map((l) => l.item).sort()).toEqual(Array.from({ length: 20 }, (_, i) => `q-${i + 1}`).sort());
  });

  /** `n` honest answers to q-(first+1) onwards, each in a session of its own, the newest last; their ids. */
  async function itemsInOwnSessions(w: World, n: number, first = 0): Promise<string[]> {
    const ids: string[] = [];
    for (let i = first; i < first + n; i++) {
      const made = mode === 'on' ? await w.chains.onSession(idOf(100 + i)) : await w.chains.offSession(idOf(100 + i), w.sw!, w.device!);
      put(w.raw, 'sessions', made.row);
      const at = new Date(Date.parse('2026-12-03T10:00:00.000Z') + (i + 1) * 1000).toISOString();
      const a = await w.chains.answer(idOf(300 + i), made.row, made.sessionKey, { item: `q-${i + 1}` }, { at });
      put(w.raw, 'answers', a);
      ids.push(a.id);
    }
    return ids;
  }
  /**
   * Makes every db.batch() of the world fail after it runs (D1 counts it) while `on.fail` is set: 'throw' throws, and
   * 'short' gives one result fewer than the statements sent.
   */
  function failingBatch(w: World): { fail: false | 'throw' | 'short' } {
    const on: { fail: false | 'throw' | 'short' } = { fail: false };
    const db = w.db as { batch: World['db']['batch'] };
    const counting = db.batch.bind(db);
    db.batch = ((s: never) =>
      on.fail === false
        ? counting(s)
        : Promise.resolve(counting(s)).then((out) => {
            if (on.fail === 'short') return (out as unknown[]).slice(1);
            throw new Error('D1_ERROR: batch failed');
          })) as World['db']['batch'];
    return on;
  }
  const allItems = (n: number) => Array.from({ length: n }, (_, i) => `q-${i + 1}`).sort();

  for (const [when, kind] of [['cold', 'throw'], ['warm', 'throw'], ['cold', 'short'], ['warm', 'short']] as const) {
    it(`a failed batch (${kind}) fails closed, ${when}: nothing read on its own, marks kept, the list cut, nothing served to the Mac`, async () => {
      const w = await answersWorld(mode);
      await itemsInOwnSessions(w, KEPT);
      const req = counted(w);
      const batch = failingBatch(w);
      if (when === 'warm') for (let call = 0; call < 3; call++) expect((await req('owner', 'GET', '/api/state')).status).toBe(200);
      batch.fail = kind;
      const r = await req('owner', 'GET', '/api/state');
      expect(r.status).toBe(200);
      expect(r.queries).toBeLessThanOrEqual(ROUTE_MAX);
      const body = JSON.parse(r.text) as StateBody;
      expect(body.liveAnswers.map((l) => l.item).sort()).toEqual(allItems(KEPT));
      expect(body.yourAnswers).toEqual([]);
      expect(body.yourAnswersCut).toBe(true);
      const mac = await req('mac', 'GET', '/mac/answers');
      expect(mac.status).toBe(200);
      expect(mac.queries).toBeLessThanOrEqual(ROUTE_MAX);
      expect((JSON.parse(mac.text) as { answers: unknown[] }).answers).toEqual([]);
    });
  }

  for (const [when, kind] of [['cold', 'throw'], ['warm', 'throw'], ['cold', 'short'], ['warm', 'short']] as const) {
    it(`held answers 503 busy when the batch fails (${kind}), ${when}, never "not held"; the next ask answers`, async () => {
      const w = await answersWorld(mode);
      const ids = (await itemsInOwnSessions(w, 20)).reverse();
      const req = counted(w);
      const batch = failingBatch(w);
      // Warm: asked until the whole answer comes (a cold ask of 20 is cut by the signature budget, and busy).
      if (when === 'warm') {
        let warmed = 0;
        for (let call = 0; call < 4 && warmed !== 200; call++) warmed = (await req('owner', 'POST', '/api/answers/held', { ids })).status;
        expect(warmed, 'warmed').toBe(200);
      }
      batch.fail = kind;
      const r = await req('owner', 'POST', '/api/answers/held', { ids });
      expect(r.status).toBe(503);
      expect(r.text).toBe('{"error":"busy"}');
      expect(r.queries).toBeLessThanOrEqual(ROUTE_MAX);
      batch.fail = false;
      let again = await req('owner', 'POST', '/api/answers/held', { ids });
      for (let ask = 1; ask < 4 && again.status !== 200; ask++) again = await req('owner', 'POST', '/api/answers/held', { ids });
      expect(again.status).toBe(200);
      expect((JSON.parse(again.text) as { held: string[] }).held).toEqual(ids);
    });
  }

  it('held answers 503 busy when its answers read throws, never "not held"', async () => {
    const w = await answersWorld(mode);
    const ids = await itemsInOwnSessions(w, 3);
    const req = counted(w);
    const db = w.db as { prepare: World['db']['prepare'] };
    const prepare = db.prepare.bind(db);
    db.prepare = ((sql: string) =>
      sql.startsWith('SELECT * FROM answers WHERE project = ? AND id IN')
        ? {
            bind: () => ({
              all: async () => {
                throw new Error('D1_ERROR: read failed');
              },
            }),
          }
        : prepare(sql)) as World['db']['prepare'];
    const r = await req('owner', 'POST', '/api/answers/held', { ids });
    expect(r.status).toBe(503);
    expect(r.text).toBe('{"error":"busy"}');
  });

  it('the cut is contiguous: with the older 25 cached and 25 newer not, only the newest 20 are listed, and the list is cut', async () => {
    const w = await answersWorld(mode);
    const older = await itemsInOwnSessions(w, 25);
    const req = counted(w);
    // Four calls cache the older 25 (the signature budget buys 8 rows a call; 7 on the first call off).
    for (let call = 0; call < 4; call++) expect((await req('owner', 'GET', '/api/state')).status).toBe(200);
    const newer = await itemsInOwnSessions(w, 25, 25);
    let body = JSON.parse((await req('owner', 'GET', '/api/state')).text) as StateBody;
    expect(body.yourAnswers.map((y) => y.id)).toEqual(newer.slice().reverse().slice(0, 8));
    expect(body.yourAnswersCut).toBe(true);
    expect(body.liveAnswers.map((l) => l.item).sort()).toEqual(allItems(KEPT));
    // The rest of the newer 25 come on later calls, 8 a call: 3 more.
    for (let call = 0; call < 3 && body.yourAnswersCut !== false; call++) body = JSON.parse((await req('owner', 'GET', '/api/state')).text) as StateBody;
    expect(body.yourAnswers.map((y) => y.id)).toEqual([...older, ...newer].reverse());
    expect(body.yourAnswersCut).toBe(false);
  });

  it('a failed read of yours says the list is cut, never complete', async () => {
    const w = await answersWorld(mode);
    await itemsInOwnSessions(w, 3);
    const req = counted(w);
    const db = w.db as { prepare: World['db']['prepare'] };
    const prepare = db.prepare.bind(db);
    db.prepare = ((sql: string) =>
      sql.startsWith('SELECT a.* FROM answers a JOIN sessions s')
        ? {
            bind: () => ({
              all: async () => {
                throw new Error('D1_ERROR: read failed');
              },
            }),
          }
        : prepare(sql)) as World['db']['prepare'];
    const r = await req('owner', 'GET', '/api/state');
    expect(r.status).toBe(200);
    const body = JSON.parse(r.text) as StateBody;
    expect(body.yourAnswers).toEqual([]);
    expect(body.yourAnswersCut).toBe(true);
  });

  it('cold, a row past the budget whose receipt says not recorded gets no live mark', async () => {
    const w = await answersWorld(mode);
    const made = mode === 'on' ? await w.chains.onSession(idOf(99)) : await w.chains.offSession(idOf(99), w.sw!, w.device!);
    put(w.raw, 'sessions', made.row);
    const nr = await w.chains.answer(idOf(299), made.row, made.sessionKey, { item: 'q-nr' }, { at: '2026-12-03T09:59:00.000Z' });
    put(w.raw, 'answers', nr);
    put(w.raw, 'answer_receipts', { answer: nr.id, project: P, state: 'not-recorded', commit: null, reason: 'answered', at: '2026-12-03T10:30:00.000Z' });
    await itemsInOwnSessions(w, 20);
    const body = JSON.parse((await counted(w)('owner', 'GET', '/api/state')).text) as StateBody;
    expect(body.yourAnswersCut).toBe(true);
    expect(body.liveAnswers.map((l) => l.item).sort()).toEqual(allItems(20));
  });

  it('POST /mac/answer-receipts with 200 receipts', async () => {
    const w = await answersWorld(mode);
    const ids = await keptInOwnSessions(w);
    const req = counted(w);
    const receipts = Array.from({ length: 200 }, (_, i) => ({ id: i < KEPT ? ids[i] : idOf(900 + i), state: 'picked-up', commit: null, reason: null }));
    const r = await req('mac', 'POST', '/mac/answer-receipts', { receipts });
    expect(r.status).toBe(200);
    expect(r.queries).toBeLessThanOrEqual(ROUTE_MAX);
    expect(JSON.parse(r.text)).toEqual({ marked: KEPT });
  });

  it('POST /api/answers', async () => {
    const w = await answersWorld(mode);
    await keptInOwnSessions(w);
    const req = counted(w);
    const id = idOf(800);
    w.issue(id, 'v2-tap');
    const r = await req('owner', 'POST', '/api/answers', await w.signed(id, 'v2-tap', 'proposed', 'No, email only.'));
    expect(r.status).toBe(201);
    expect(r.queries).toBeLessThanOrEqual(ROUTE_MAX);
    expect(w.raw.prepare('SELECT COUNT(*) AS n FROM answers WHERE project = ? AND id = ?').get(P, id)).toEqual({ n: 1 });
  });

  it('POST /api/answering/stop', async () => {
    const w = await answersWorld(mode);
    await keptInOwnSessions(w);
    const req = counted(w);
    const r = await req('owner', 'POST', '/api/answering/stop', { session: w.session.id });
    expect(r.status).toBe(204);
    expect(r.queries).toBeLessThanOrEqual(ROUTE_MAX);
    expect(w.raw.prepare('SELECT ended_at IS NOT NULL AS ended FROM sessions WHERE id = ?').get(w.session.id)).toEqual({ ended: 1 });
  });
});

describe('the mode read outside the budget, live marks past it', () => {
  it('off, 25 live answers in one session, cold: the mode is off, 25 live marks, Your answers 14 and cut', async () => {
    const w = await answersWorld('off');
    const made = await w.chains.onSession(idOf(100));
    put(w.raw, 'sessions', made.row);
    for (let i = 1; i <= 25; i++) {
      const at = new Date(Date.parse('2026-12-03T10:00:00.000Z') + i * 1000).toISOString();
      put(w.raw, 'answers', await w.chains.answer(idOf(300 + i), made.row, made.sessionKey, { item: `q-${i}` }, { at }));
    }
    const r = await counted(w)('owner', 'GET', '/api/state');
    expect(r.status).toBe(200);
    expect(r.queries).toBeLessThanOrEqual(ROUTE_MAX);
    const s = JSON.parse(r.text) as { answering: { mode: string } | null; liveAnswers: unknown[]; yourAnswers: unknown[]; yourAnswersCut: unknown };
    expect(s.answering?.mode).toBe('off');
    expect(s.liveAnswers).toHaveLength(25);
    // The signature budget of 16: the switch 1, the session 1, then 14 answers at 1 each.
    expect(s.yourAnswers).toHaveLength(14);
    expect(s.yourAnswersCut).toBe(true);
  });
});
