import { describe, expect, it } from 'vitest';
import { postAnswer, postWithdraw } from '../src/answer-routes.ts';
import { d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { AnswerRow } from '../src/answers-store.ts';
import { schemaHolds } from '../src/schema-guard.ts';
import type { Settings } from '../src/settings.ts';
import type { SlotContext } from '../src/slots/types.ts';
import type { D1Like } from '../src/store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { BUILT, DAY, HOST, P, UNTIL, idOf, put } from './answer-chains.ts';
import { answersD1 } from './answers-d1.ts';
import { answersWorld } from './answers-world.ts';

const A = '/api/answers';
const W = '/api/answers/withdraw';
const HELD = '/api/answers/held';
const STOP = '/api/answering/stop';
const T0 = '2026-12-03T10:00:00.000Z';
const MIN = '2026-12-03T10:05:00.000Z';
const UNTIL_MS = Date.parse(UNTIL);

type World = Awaited<ReturnType<typeof answersWorld>>;

/** The time `ms` after the session's `until`, as time text. */
const afterUntil = (ms: number): string => new Date(UNTIL_MS + ms).toISOString();

async function reply(r: Response) {
  return { status: r.status, type: r.headers.get('Content-Type'), text: await r.text() };
}
const word = (status: number, error: string) => ({ status, type: 'application/json', text: JSON.stringify({ error }) });
const state = (s: string) => ({ status: 200, type: 'application/json', text: JSON.stringify({ state: s }) });

const n = (w: { raw: World['raw'] }, sql: string): number => Number((w.raw.prepare(sql).get() as { n: number }).n);
const answersCount = (w: { raw: World['raw'] }): number => n(w, 'SELECT COUNT(*) AS n FROM answers');
const issuedRow = (w: { raw: World['raw'] }, id: string) => w.raw.prepare('SELECT * FROM issued WHERE answer = ?').get(id) as Record<string, unknown>;

/** An id issued for the example display's tap item, with `issuedAt` when given. */
function issueAt(w: World, id: string, issuedAt: string): void {
  put(w.raw, 'issued', { answer: id, project: P, item: 'v2-tap', day: DAY, builtFrom: BUILT, issuedAt, usedAt: null });
}
const sendTap = async (w: World, id: string) => w.call('owner', 'POST', A, await w.signed(id, 'v2-tap', 'proposed', 'No, email only.'));
const withdraw = (w: World, id: string) => w.call('owner', 'POST', W, { id });

/** The store over a world's database, `db` standing in for it when given. */
function storeOf(w: World, db: D1Like = w.db) {
  const verify = reverifier(w.db, w.chains.trust, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw });
  return d1AnswerStore(db, verify);
}
/** A D1 that runs `before` once on the raw database just ahead of the first batch. */
function beforeFirstBatch(w: World, before: () => void): D1Like {
  let done = false;
  return {
    prepare: (sql) => w.db.prepare(sql),
    batch: async (s) => {
      if (!done) {
        done = true;
        before();
      }
      return w.db.batch(s);
    },
  };
}

/** An honest answer under the world's session, and its id issued (unused) at `T0`. */
async function issuedAnswer(w: World, id: string, post: Partial<AnswerRow> = {}): Promise<AnswerRow> {
  const a = await w.chains.answer(id, w.session, w.sessionKey, {}, post);
  put(w.raw, 'issued', { answer: a.id, project: a.project, item: a.item, day: a.day, builtFrom: a.builtFrom, issuedAt: T0, usedAt: null });
  return a;
}

/** A context whose answers store gives `result` for a withdraw. */
function ctxWithdrawing(result: string): SlotContext {
  const answers = { withdraw: async () => result };
  return { settings: { project: P } as unknown as Settings, store: {}, answers, now: () => 0, newId: () => '', keys: {} } as unknown as SlotContext;
}
const trap = new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : () => { throw new Error('the store was read'); }) });
const trappedNoProject = { settings: { project: null } as unknown as Settings, store: trap, answers: trap, now: () => 0, newId: () => '', keys: trap } as unknown as SlotContext;
const postTo = (body: string) =>
  new Request(`https://${HOST}${W}`, { method: 'POST', headers: { Origin: `https://${HOST}`, 'Content-Type': 'application/json' }, body });

describe('the grace after a session ends by time', () => {
  it('takes an id issued before until at until + 119_999 ms, at until + 120_000 ms, and refuses at until + 120_001 ms', async () => {
    for (const [ms, expected] of [[119_999, 201], [120_000, 201], [120_001, 409]] as const) {
      const w = await answersWorld('on', { now: afterUntil(ms) });
      w.issue(idOf(200), 'v2-tap');
      const r = await sendTap(w, idOf(200));
      expect(r.status, `until + ${ms} ms`).toBe(expected);
      if (expected === 409) expect(await reply(r), `until + ${ms} ms`).toEqual(word(409, 'ended'));
      expect(answersCount(w), `until + ${ms} ms`).toBe(expected === 201 ? 1 : 0);
    }
  });

  it('refuses an id issued at until, and one issued after it, even a second after until', async () => {
    for (const issuedAt of ['2026-12-03T22:00:00.000Z', '2026-12-03T22:00:00.001Z', afterUntil(500)]) {
      const w = await answersWorld('on', { now: afterUntil(1_000) });
      issueAt(w, idOf(200), issuedAt);
      expect(await reply(await sendTap(w, idOf(200))), issuedAt).toEqual(word(409, 'ended'));
      expect(answersCount(w), issuedAt).toBe(0);
      expect(issuedRow(w, idOf(200)).used_at, issuedAt).toBeNull();
    }
  });

  it('gives no grace to a session ended by a stop before until, or by a switch', async () => {
    const stopped = await answersWorld('on', { now: afterUntil(1_000) });
    stopped.issue(idOf(200), 'v2-tap');
    await storeOf(stopped).endSession(P, stopped.session.id, MIN);
    expect(await reply(await sendTap(stopped, idOf(200)))).toEqual(word(409, 'ended'));
    expect(answersCount(stopped)).toBe(0);

    const viaRoute = await answersWorld('on', { now: afterUntil(1_000) });
    viaRoute.issue(idOf(200), 'v2-tap');
    expect((await viaRoute.call('owner', 'POST', STOP, { session: viaRoute.session.id })).status).toBe(204);
    // The world's clock cannot move, so the route stamps the stop at its own time (after until); the stop before until is the store call above.
    expect(viaRoute.raw.prepare('SELECT ended_at FROM sessions WHERE id = ?').get(viaRoute.session.id)).toEqual({ ended_at: afterUntil(1_000) });
    expect(await reply(await sendTap(viaRoute, idOf(200)))).toEqual(word(409, 'ended'));

    const switched = await answersWorld('on', { now: afterUntil(1_000) });
    switched.issue(idOf(200), 'v2-tap');
    const store = storeOf(switched);
    expect(await store.beginSwitch({ id: idOf(7), project: P, to: 'on', deviceKey: null, from: '2026-12-03T10:04:30Z' })).toBe('ok');
    const assertion = { authenticatorData: 'a'.repeat(60), clientDataJSON: 'b'.repeat(20), signature: 'c'.repeat(40) };
    expect(await store.useSwitch(idOf(7), assertion, MIN)).toBe('ok');
    expect(switched.raw.prepare('SELECT ended_at FROM sessions WHERE id = ?').get(switched.session.id)).toEqual({ ended_at: MIN });
    expect(await reply(await sendTap(switched, idOf(200)))).toEqual(word(409, 'ended'));
    expect(answersCount(switched)).toBe(0);
  });

  it('leaves the behaviour before until as it was', async () => {
    const w = await answersWorld('on', { now: afterUntil(-1) });
    w.issue(idOf(200), 'v2-tap');
    expect((await sendTap(w, idOf(200))).status).toBe(201);
    expect(answersCount(w)).toBe(1);
  });

  it('takes an id issued at or after until while it is still before until: the in-time branch alone', async () => {
    for (const issuedAt of ['2026-12-03T22:00:00.000Z', '2026-12-03T22:00:00.001Z']) {
      const w = await answersWorld('on', { now: afterUntil(-1) });
      issueAt(w, idOf(200), issuedAt);
      expect((await sendTap(w, idOf(200))).status, issuedAt).toBe(201);
      expect(answersCount(w), issuedAt).toBe(1);
    }
  });
});

describe('POST /api/answers/withdraw', () => {
  it('withdraws before a keep: the id then answers 409 withdrawn, and the held ask never names it', async () => {
    const w = await answersWorld('on');
    w.issue(idOf(200), 'v2-tap');
    const body = await w.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.');
    expect(await reply(await withdraw(w, idOf(200)))).toEqual(state('withdrawn'));
    expect(await reply(await w.call('owner', 'POST', A, body))).toEqual(word(409, 'withdrawn'));
    expect(answersCount(w)).toBe(0);
    expect(await reply(await w.call('owner', 'POST', HELD, { ids: [idOf(200)] }))).toEqual({ status: 200, type: 'application/json', text: JSON.stringify({ held: [] }) });
    const row = issuedRow(w, idOf(200));
    expect(row.used_at).not.toBeNull();
    expect(row.withdrawn_at).toBe(row.used_at);
  });

  it('withdraws after a keep: held, and the answer is untouched', async () => {
    const w = await answersWorld('on');
    w.issue(idOf(200), 'v2-tap');
    expect((await sendTap(w, idOf(200))).status).toBe(201);
    const before = w.raw.prepare('SELECT * FROM answers').all();
    const issuedBefore = issuedRow(w, idOf(200));
    expect(await reply(await withdraw(w, idOf(200)))).toEqual(state('held'));
    expect(w.raw.prepare('SELECT * FROM answers').all()).toEqual(before);
    expect(issuedRow(w, idOf(200))).toEqual(issuedBefore);
  });

  it('withdraws twice with withdrawn both times, and an id never issued with withdrawn and nothing written', async () => {
    const w = await answersWorld('on');
    w.issue(idOf(200), 'v2-tap');
    expect(await reply(await withdraw(w, idOf(200)))).toEqual(state('withdrawn'));
    expect(await reply(await withdraw(w, idOf(200)))).toEqual(state('withdrawn'));

    const before = { issued: w.raw.prepare('SELECT * FROM issued ORDER BY answer').all(), answers: w.raw.prepare('SELECT * FROM answers').all() };
    expect(await reply(await withdraw(w, idOf(999)))).toEqual(state('withdrawn'));
    expect({ issued: w.raw.prepare('SELECT * FROM issued ORDER BY answer').all(), answers: w.raw.prepare('SELECT * FROM answers').all() }).toEqual(before);
    expect(w.log.filter((sql) => /^\s*(UPDATE|INSERT|DELETE)/i.test(sql))).toEqual([]);
  });

  it('answers withdrawn for an id burned before: its use stamped, nothing stored', async () => {
    const w = await answersWorld('on');
    w.issue(idOf(200), 'v2-tap');
    w.raw.prepare('UPDATE issued SET used_at = ? WHERE answer = ?').run(MIN, idOf(200));
    expect(await reply(await withdraw(w, idOf(200)))).toEqual(state('withdrawn'));
    expect(answersCount(w)).toBe(0);
    expect(await reply(await sendTap(w, idOf(200)))).toEqual(word(409, 'used'));
  });

  it('refuses a body that is not exactly one id, or has key material, with 400 and writes nothing', async () => {
    const w = await answersWorld('on');
    w.issue(idOf(200), 'v2-tap');
    const before = w.raw.prepare('SELECT * FROM issued').all();
    const bodies: [string, unknown][] = [
      ['not JSON', '{'],
      ['an array', '[]'],
      ['an empty object', {}],
      ['a second key', { id: idOf(200), other: 1 }],
      ['another key', { ids: [idOf(200)] }],
      ['a number', { id: 5 }],
      ['a null', { id: null }],
      ['an id of 25 characters', { id: idOf(200).slice(1) }],
      ['an id in lower case', { id: 'a'.repeat(26) }],
      ['key material beside it', { id: idOf(200), d: 'x' }],
      ['a jwk', { id: idOf(200), jwk: { d: 'x' } }],
    ];
    for (const [name, body] of bodies) expect((await w.call('owner', 'POST', W, body)).status, name).toBe(400);
    expect(w.raw.prepare('SELECT * FROM issued').all()).toEqual(before);
  });

  it('answers 503 busy when the store gives guard or read-back, and a failing schema gives busy too', async () => {
    const body = JSON.stringify({ id: idOf(200) });
    for (const result of ['guard', 'read-back']) {
      expect(await reply(await postWithdraw(postTo(body), ctxWithdrawing(result))), result).toEqual(word(503, 'busy'));
    }
    expect(await reply(await postWithdraw(postTo(body), ctxWithdrawing('held')))).toEqual(state('held'));
    expect(await reply(await postWithdraw(postTo(body), ctxWithdrawing('withdrawn')))).toEqual(state('withdrawn'));

    const w = await answersWorld('on');
    w.issue(idOf(200), 'v2-tap');
    w.raw.exec('ALTER TABLE issued ADD COLUMN extra TEXT');
    expect(await reply(await withdraw(w, idOf(200)))).toEqual(word(503, 'busy'));
  });

  it('a row from an older literal, with no withdrawnAt field, is never refused as withdrawn', async () => {
    const w = await answersWorld('on');
    const body = await w.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.');
    const row = { answer: idOf(200), project: P, item: 'v2-tap', day: DAY, builtFrom: BUILT, issuedAt: T0, usedAt: MIN };
    const ctx = { settings: { project: P } as unknown as Settings, store: trap, answers: { issued: async () => row }, now: () => 0, newId: () => '', keys: trap } as unknown as SlotContext;
    const req = new Request(`https://${HOST}${A}`, { method: 'POST', headers: { Origin: `https://${HOST}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(await reply(await postAnswer(req, ctx))).toEqual(word(409, 'used'));
  });

  it('with no project answers withdrawn, reading nothing', async () => {
    expect(await reply(await postWithdraw(postTo(JSON.stringify({ id: idOf(200) })), trappedNoProject))).toEqual(state('withdrawn'));
  });

  it('is 404 while ANSWERS is off, and 403 for the wrong caller', async () => {
    const w = await answersWorld('on');
    expect((await w.call('owner', 'POST', W, { id: idOf(200) }, { ANSWERS: undefined })).status).toBe(404);
    expect(w.newTables()).toEqual([]);
    expect((await w.call('sam', 'POST', W, { id: idOf(200) })).status).toBe(403);
    expect((await w.call('mac', 'POST', W, { id: idOf(200) })).status).toBe(403);
  });
});

describe('the store: withdraw and keep', () => {
  it('withdraw then keep: withdrawn wins, and nothing is stored', async () => {
    const w = await answersWorld('on');
    const a = await issuedAnswer(w, idOf(300));
    const store = storeOf(w);
    expect(await store.withdraw(P, a.id, MIN)).toBe('withdrawn');
    expect(await store.keep(a)).toBe('withdrawn');
    expect(answersCount(w)).toBe(0);
    expect(issuedRow(w, a.id)).toMatchObject({ used_at: MIN, withdrawn_at: MIN });
  });

  it('keep then withdraw: the keep wins, and the withdraw says held', async () => {
    const w = await answersWorld('on');
    const a = await issuedAnswer(w, idOf(300));
    const store = storeOf(w);
    expect(await store.keep(a)).toBe('ok');
    expect(await store.withdraw(P, a.id, MIN)).toBe('held');
    expect(answersCount(w)).toBe(1);
    expect(issuedRow(w, a.id).withdrawn_at).toBeNull();
  });

  it('a withdraw stamped in the keep answer\'s own millisecond, with the answer\'s `at`, does not let the insert through', async () => {
    const w = await answersWorld('on');
    const a = await issuedAnswer(w, idOf(300));
    const store = storeOf(w);
    expect(await store.withdraw(P, a.id, a.at)).toBe('withdrawn');
    expect(await store.keep(a)).toBe('withdrawn');
    expect(answersCount(w)).toBe(0);

    // The same, with the withdraw landing between keep's checks and its batch.
    const late = await answersWorld('on');
    const b = await issuedAnswer(late, idOf(301));
    const racing = storeOf(late, beforeFirstBatch(late, () => late.raw.prepare('UPDATE issued SET used_at = ?, withdrawn_at = ? WHERE answer = ?').run(b.at, b.at, b.id)));
    expect(await racing.keep(b)).toBe('withdrawn');
    expect(answersCount(late)).toBe(0);
  });

  it('C4: a keep lost to a withdraw says withdrawn, not live, when another answer holds the item', async () => {
    const w = await answersWorld('on');
    const a = await issuedAnswer(w, idOf(300));
    const other = await w.chains.answer(idOf(301), w.session, w.sessionKey);
    const racing = storeOf(
      w,
      beforeFirstBatch(w, () => {
        w.raw.prepare('UPDATE issued SET used_at = ?, withdrawn_at = ? WHERE answer = ?').run(MIN, MIN, a.id);
        put(w.raw, 'answers', other);
      }),
    );
    expect(await racing.keep(a)).toBe('withdrawn');
    expect(w.raw.prepare('SELECT id FROM answers').all()).toEqual([{ id: other.id }]);
  });

  it('withdraw answers read-back when its batch changed nothing it can see', async () => {
    const w = await answersWorld('on');
    const a = await issuedAnswer(w, idOf(300));
    // The batch runs every statement but the UPDATE, so the schema check passes and the write silently does not happen.
    const skipsWrite: D1Like = {
      prepare: (sql) => w.db.prepare(sql),
      batch: async (s) => {
        const all = s as { sql: string }[];
        const kept = await w.db.batch(all.filter((x) => !/^\s*UPDATE/i.test(x.sql)));
        const out: unknown[] = [];
        let k = 0;
        for (const x of all) out.push(/^\s*UPDATE/i.test(x.sql) ? { results: [], success: true, meta: { changes: 0 } } : kept[k++]);
        return out;
      },
    };
    const store = storeOf(w, skipsWrite);
    expect(await store.withdraw(P, a.id, MIN)).toBe('read-back');
    expect(issuedRow(w, a.id).used_at).toBeNull();
  });

  it('held never names a withdrawn id', async () => {
    const w = await answersWorld('on');
    const a = await issuedAnswer(w, idOf(300));
    const store = storeOf(w);
    expect(await store.withdraw(P, a.id, MIN)).toBe('withdrawn');
    expect(await store.held(P, [a.id])).toEqual([]);
  });

  it('withdraw of an id of another project, or never issued, is withdrawn with nothing written', async () => {
    const w = await answersWorld('on');
    const a = await issuedAnswer(w, idOf(300));
    const store = storeOf(w);
    const before = w.raw.prepare('SELECT * FROM issued').all();
    expect(await store.withdraw('other-project', a.id, MIN)).toBe('withdrawn');
    expect(await store.withdraw(P, idOf(998), MIN)).toBe('withdrawn');
    expect(w.raw.prepare('SELECT * FROM issued').all()).toEqual(before);
  });
});

describe('the schema', () => {
  it('has withdrawn_at as the last column of issued, and the guard holds for it', async () => {
    const t = answersD1();
    const cols = (t.raw.prepare('PRAGMA table_info(issued)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(['answer', 'project', 'item', 'day', 'built_from', 'issued_at', 'used_at', 'withdrawn_at']);
    expect(await schemaHolds(t.db)).toBe(true);
  });
});
