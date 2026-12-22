import { base64urlEncode } from '../../format/contract.js';
import { madeUpKey } from '../../format/test-p256.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { REVERIFY_PER_CALL, YOURS_MAX, d1AnswerStore, newReverifyCache, reverifier, waitFresh } from '../src/answers-store.ts';
import type { AnswerRow, ChainCrypto, Reverify, SessionRow, SwitchRow } from '../src/answers-store.ts';
import type { D1Like } from '../src/store.ts';
import { answersD1 } from './answers-d1.ts';
import { AT, BUILT, DAY, FROM, P, UNTIL, flipByte, idOf, makeChains, put } from './answer-chains.ts';

const TRIGGER = 'CREATE TRIGGER t AFTER INSERT ON answers BEGIN DELETE FROM answers WHERE id = NEW.id; END';
const T0 = '2026-12-03T10:00:00.000Z';
const T10 = '2026-12-03T10:10:00.000Z';
const T10_1 = '2026-12-03T10:10:00.001Z';
const rawKeyText = (k: { raw65: Uint8Array }) => base64urlEncode(k.raw65);

async function world(opts: { answers?: boolean; wrap?: (v: Reverify) => Reverify } = {}) {
  const ch = await makeChains();
  const t = answersD1({ answers: opts.answers });
  const spy = { raw: 0 };
  const crypto: ChainCrypto = {
    sha256: webcryptoSha256,
    verifyDer: webcryptoVerifyDer,
    verifyRaw: async (k, s, m) => {
      spy.raw++;
      return webcryptoVerifyRaw(k, s, m);
    },
  };
  const real = reverifier(t.db, ch.trust, newReverifyCache(), crypto);
  const verify = opts.wrap ? opts.wrap(real) : real;
  const store = d1AnswerStore(t.db, verify);
  return { ch, ...t, spy, real, verify, store };
}
type World = Awaited<ReturnType<typeof world>>;

/** A genuine on session in the store, and a genuine answer under it. */
async function onAnswer(w: World, sid: string, aid: string, post: Partial<AnswerRow> = {}, pre: Partial<AnswerRow> = {}) {
  const { row: s, sessionKey } = await w.ch.onSession(sid);
  put(w.raw, 'sessions', s);
  const a = await w.ch.answer(aid, s, sessionKey, pre, post);
  return { s, sessionKey, a };
}
const putAnswer = (w: World, a: AnswerRow) => put(w.raw, 'answers', a);
const issueOf = (a: AnswerRow) => ({ answer: a.id, project: a.project, item: a.item, day: a.day, builtFrom: a.builtFrom, issuedAt: T0 });
const count = (w: World, table: string): number => Number((w.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
/** One stored row, which must exist: a missing row fails here on its own assertion. */
function one(w: World, sql: string, ...p: (string | number)[]): Record<string, unknown> {
  const r = w.raw.prepare(sql).get(...p);
  expect(r, sql).toBeDefined();
  return r as Record<string, unknown>;
}
/** A D1 that runs `before` on the raw database just ahead of every batch. */
const beforeBatch = (w: World, before: () => void): D1Like => ({
  prepare: (sql) => w.db.prepare(sql),
  batch: async (s) => {
    before();
    return w.db.batch(s);
  },
});
/** A D1 whose batch gives what `change` makes of the real results. */
const afterBatch = (w: World, change: (out: unknown[]) => unknown): D1Like => ({
  prepare: (sql) => w.db.prepare(sql),
  batch: async (s) => change(await w.db.batch(s)) as unknown[],
});
const LATE = 'CREATE TEMP TRIGGER late AFTER INSERT ON main.pending_key BEGIN SELECT 1; END';
const dump = (w: World, table: string) => JSON.stringify(w.raw.prepare(`SELECT * FROM ${table} ORDER BY 1`).all());

/** A D1 that records every bound statement. */
function spyDb(db: D1Like) {
  const seen: { sql: string; params: unknown[] }[] = [];
  const wrapped: D1Like = {
    prepare(sql) {
      const inner = db.prepare(sql);
      return {
        bind(...v: unknown[]) {
          seen.push({ sql, params: v });
          return inner.bind(...v);
        },
      };
    },
    batch: (s) => db.batch(s),
  };
  return { wrapped, seen };
}

/** A D1 whose rows are handed through a change, by statement text. */
function tampered(db: D1Like, change: (sql: string, row: Record<string, unknown>) => Record<string, unknown>): D1Like {
  return {
    prepare(sql) {
      const inner = db.prepare(sql);
      return {
        bind(...v: unknown[]) {
          const b = inner.bind(...v);
          return {
            run: () => b.run(),
            async all<T>() {
              const out = await b.all<Record<string, unknown>>();
              return { results: out.results.map((r) => change(sql, { ...r })) as T[] };
            },
            async first<T>() {
              const r = await b.first<Record<string, unknown>>();
              return (r === null ? null : change(sql, { ...r })) as T | null;
            },
          };
        },
      };
    },
    batch: (s) => db.batch(s),
  };
}

const onFields = (s: SessionRow) => ({ key: s.key, publicKey: s.publicKey, authenticatorData: s.authenticatorData, clientDataJSON: s.clientDataJSON, signature: s.signature });

describe('writes and their guards', () => {
  it('an answer is kept once, and its id is used', async () => {
    const w = await world();
    const { s, sessionKey, a } = await onAnswer(w, idOf(1), idOf(2));
    await w.store.issue(issueOf(a));
    expect(await w.store.keep(a)).toBe('ok');
    expect((await w.store.issued(P, a.id))?.usedAt).toBe(a.at);
    expect(count(w, 'answers')).toBe(1);
    expect(await w.store.keep(a)).toBe('used');
    const a2 = await w.ch.answer(idOf(9), s, sessionKey, {}, { at: '2026-12-03T10:02:00.000Z' });
    await w.store.issue(issueOf(a2));
    expect(await w.store.keep(a2)).toBe('live');
    expect(count(w, 'answers')).toBe(1);
  });

  it('keep says used for an id that has an answer even with no issued row', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    putAnswer(w, a);
    expect(await w.store.keep(a)).toBe('used');
  });

  it('a misshapen answer is refused before any write', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    await w.store.issue(issueOf(a));
    const before = [dump(w, 'issued'), dump(w, 'answers')];
    expect(await w.store.keep({ ...a, day: '2026-02-30' })).toBe('guard');
    expect([dump(w, 'issued'), dump(w, 'answers')]).toEqual(before);
  });

  it('the guard refuses a write while a trigger stands', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    await w.store.issue(issueOf(a));
    w.raw.exec(TRIGGER);
    expect(await w.store.keep(a)).toBe('guard');
    expect((await w.store.issued(P, a.id))).toBeNull();
    expect(count(w, 'answers')).toBe(0);
  });

  it('a session begins once, starts once, and goes stale', async () => {
    const w = await world();
    const { row } = await w.ch.onSession(idOf(21));
    expect(await w.store.beginSession({ id: idOf(21), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 })).toBe('ok');
    expect(await w.store.startSession(idOf(21), onFields(row), T10)).toBe('ok');
    const stored = one(w, 'SELECT * FROM sessions WHERE id = ?', idOf(21));
    expect(stored.started_at).toBe(T10);
    expect(stored.key).toBe(row.key);
    expect(stored.signature).toBe(row.signature);
    expect(await w.store.startSession(idOf(21), onFields(row), T10)).toBe('used');
    expect(await w.store.beginSession({ id: idOf(22), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 })).toBe('ok');
    expect(await w.store.startSession(idOf(22), onFields(row), T10_1)).toBe('stale');
    expect(one(w, 'SELECT started_at FROM sessions WHERE id = ?', idOf(22)).started_at).toBeNull();
  });

  it('a session that was ended before it started is used', async () => {
    const w = await world();
    const { row } = await w.ch.onSession(idOf(21));
    await w.store.beginSession({ id: idOf(21), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 });
    await w.store.endSession(P, idOf(21), T10);
    expect(await w.store.startSession(idOf(21), onFields(row), T10)).toBe('used');
  });

  it('an off session starts with its device fields', async () => {
    const w = await world();
    const device = await madeUpKey();
    const sw = await w.ch.offSwitch(idOf(3), device);
    const { row } = await w.ch.offSession(idOf(4), sw, device);
    expect(await w.store.beginSession({ id: idOf(4), project: P, mode: 'off', from: FROM, until: '-', begunAt: T0 })).toBe('ok');
    const fields = { key: row.key, publicKey: row.publicKey, deviceKey: row.deviceKey, deviceSignature: row.deviceSignature, switch: row.switch };
    expect(await w.store.startSession(idOf(4), fields, T10)).toBe('ok');
    const stored = one(w, 'SELECT * FROM sessions WHERE id = ?', idOf(4));
    expect([stored.device_key, stored.device_signature, stored.switch]).toEqual([row.deviceKey, row.deviceSignature, row.switch]);
    expect(stored.authenticator_data).toBeNull();
  });

  it('a stale check fails closed', async () => {
    const w = await world();
    const { row } = await w.ch.onSession(idOf(21));
    for (const [n, begun] of [[21, '2026-12-03T10:20:00.000Z'], [22, '2026-13-03T10:00:00.000Z']] as const) {
      expect(await w.store.beginSession({ id: idOf(n), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: begun })).toBe('ok');
      expect([n, await w.store.startSession(idOf(n), onFields(row), T10)]).toEqual([n, 'stale']);
    }
    const sw = await w.ch.onSwitch(idOf(5));
    expect(await w.store.beginSwitch({ id: idOf(5), project: P, to: 'on', deviceKey: null, from: '2026-12-03T99:00:00Z' })).toBe('ok');
    expect(await w.store.useSwitch(idOf(5), sw, T10)).toBe('stale');
  });

  it('a switch to on begins and reads back', async () => {
    const w = await world();
    expect(await w.store.beginSwitch({ id: idOf(5), project: P, to: 'on', deviceKey: null, from: FROM })).toBe('ok');
    expect(count(w, 'switches')).toBe(1);
  });

  it('a switch to off begins only with a device key, and a switch to on only without', async () => {
    const w = await world();
    const key = rawKeyText(await madeUpKey());
    expect(await w.store.beginSwitch({ id: idOf(5), project: P, to: 'off', deviceKey: null, from: FROM })).toBe('guard');
    expect(await w.store.beginSwitch({ id: idOf(6), project: P, to: 'on', deviceKey: key, from: FROM })).toBe('guard');
    expect(await w.store.beginSwitch({ id: idOf(7), project: P, to: 'off', deviceKey: key, from: FROM })).toBe('ok');
    expect(count(w, 'switches')).toBe(1);
  });

  it('no answer is stored behind a refusal', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    expect(await w.store.keep(a)).not.toBe('ok');
    expect(count(w, 'answers')).toBe(0);
    await w.store.issue({ ...issueOf(a), day: '2026-12-04' });
    expect(await w.store.keep(a)).not.toBe('ok');
    expect(count(w, 'answers')).toBe(0);
  });

  it('no answer is stored for an issued row of another item, another build, or a used one', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    await w.store.issue({ ...issueOf(a), item: 'q-2' });
    expect(await w.store.keep(a)).not.toBe('ok');
    expect(count(w, 'answers')).toBe(0);
    const w2 = await world();
    const two = await onAnswer(w2, idOf(1), idOf(2));
    await w2.store.issue({ ...issueOf(two.a), builtFrom: 'f'.repeat(40) });
    expect(await w2.store.keep(two.a)).not.toBe('ok');
    expect(count(w2, 'answers')).toBe(0);
    const w3 = await world();
    const three = await onAnswer(w3, idOf(1), idOf(2));
    put(w3.raw, 'issued', { ...issueOf(three.a), usedAt: '2026-12-03T10:00:30.000Z' });
    expect(await w3.store.keep(three.a)).toBe('used');
    expect(count(w3, 'answers')).toBe(0);
  });

  it('a start with the wrong fields writes nothing', async () => {
    const w = await world();
    const { row } = await w.ch.onSession(idOf(21));
    expect(await w.store.beginSession({ id: idOf(21), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 })).toBe('ok');
    const before = dump(w, 'sessions');
    const device = rawKeyText(await madeUpKey());
    const wrong: Record<string, unknown>[] = [
      { key: row.key, publicKey: row.publicKey, deviceKey: device, deviceSignature: row.signature, switch: idOf(3) },
      { ...onFields(row), from: FROM },
      { ...onFields(row), publicKey: 'B' + 'A'.repeat(85) },
      { ...onFields(row), signature: null },
      { ...onFields(row), key: 'x' },
    ];
    for (const f of wrong) expect(await w.store.startSession(idOf(21), f as Partial<SessionRow>, T10)).toBe('guard');
    const { key, publicKey, authenticatorData, clientDataJSON } = onFields(row);
    expect(await w.store.startSession(idOf(21), { key, publicKey, authenticatorData, clientDataJSON } as Partial<SessionRow>, T10)).toBe('guard');
    expect(dump(w, 'sessions')).toBe(before);
  });

  it('a switch is used once, ends every session, and goes stale', async () => {
    const w = await world();
    const key = rawKeyText(await madeUpKey());
    const sw = await w.ch.onSwitch(idOf(5));
    for (const n of [21, 22]) await w.store.beginSession({ id: idOf(n), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 });
    expect(await w.store.beginSwitch({ id: idOf(5), project: P, to: 'on', deviceKey: null, from: FROM })).toBe('ok');
    expect(await w.store.useSwitch(idOf(5), sw, T10)).toBe('ok');
    const ended = w.raw.prepare('SELECT ended_at FROM sessions').all() as { ended_at: unknown }[];
    expect(ended.map((r) => r.ended_at)).toEqual([T10, T10]);
    const used = one(w, 'SELECT used_at, signature FROM switches WHERE id = ?', idOf(5));
    expect([used.used_at, used.signature]).toEqual([T10, sw.signature]);
    expect(await w.store.useSwitch(idOf(5), sw, T10)).toBe('used');
    expect(await w.store.beginSwitch({ id: idOf(6), project: P, to: 'off', deviceKey: key, from: FROM })).toBe('ok');
    expect(await w.store.useSwitch(idOf(6), sw, T10_1)).toBe('stale');
    expect(one(w, 'SELECT used_at FROM switches WHERE id = ?', idOf(6)).used_at).toBeNull();
  });

  it('a switch use with a misshapen assertion writes nothing', async () => {
    const w = await world();
    const sw = await w.ch.onSwitch(idOf(5));
    await w.store.beginSwitch({ id: idOf(5), project: P, to: 'on', deviceKey: null, from: FROM });
    const before = dump(w, 'switches');
    expect(await w.store.useSwitch(idOf(5), { ...sw, signature: 'x' }, T10)).toBe('guard');
    expect(await w.store.useSwitch(idOf(5), sw, '2026-12-03')).toBe('guard');
    expect(await w.store.useSwitch(idOf(99), sw, T10)).toBe('guard');
    expect(dump(w, 'switches')).toBe(before);
  });

  it('endSession ends the session of its project only, once', async () => {
    const w = await world();
    await w.store.beginSession({ id: idOf(21), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 });
    await w.store.endSession('other-project', idOf(21), T10);
    expect(one(w, 'SELECT ended_at FROM sessions').ended_at).toBeNull();
    await w.store.endSession(P, idOf(21), '2026-12-03');
    expect(one(w, 'SELECT ended_at FROM sessions').ended_at).toBeNull();
    await w.store.endSession(P, idOf(21), T10);
    await w.store.endSession(P, idOf(21), '2026-12-03T11:00:00.000Z');
    expect(one(w, 'SELECT ended_at FROM sessions').ended_at).toBe(T10);
  });

  it('issue writes the row only when every field passes its shape', async () => {
    const w = await world();
    const ok = { answer: idOf(2), project: P, item: 'q-1', day: DAY, builtFrom: BUILT, issuedAt: T0 };
    await w.store.issue({ ...ok, day: '2026-02-30' });
    await w.store.issue({ ...ok, builtFrom: 'abc' });
    await w.store.issue({ ...ok, issuedAt: '2026-12-03' });
    expect(count(w, 'issued')).toBe(0);
    await w.store.issue(ok);
    expect(await w.store.issued(P, idOf(2))).toEqual({ ...ok, usedAt: null });
    expect(await w.store.issued('other-project', idOf(2))).toBeNull();
  });

  it('a time that is not an exact ISO time refuses the write', async () => {
    const w = await world();
    expect(await w.store.beginSession({ id: idOf(21), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: '2026-12-03T10:00:00Z' })).toBe('guard');
    expect(await w.store.beginSession({ id: idOf(22), project: P, mode: 'off', from: FROM, until: UNTIL, begunAt: T0 })).toBe('guard');
    expect(await w.store.beginSession({ id: idOf(23), project: P, mode: 'on', from: FROM, until: '-', begunAt: T0 })).toBe('guard');
    expect(count(w, 'sessions')).toBe(0);
  });
});

describe("the switch's order", () => {
  const device = madeUpKey();

  it('the latest signed from wins, never the time it was used', async () => {
    const w = await world();
    const off = await w.ch.offSwitch(idOf(5), await device, { from: '2026-12-03T10:00:00Z' }, { usedAt: '2026-12-03T10:05:00.000Z' });
    const on = await w.ch.onSwitch(idOf(6), { from: '2026-12-03T09:00:00Z' }, { usedAt: '2026-12-03T11:00:00.000Z' });
    put(w.raw, 'switches', off);
    put(w.raw, 'switches', on);
    expect(await w.store.currentMode(P)).toEqual({ mode: 'off', switch: off });
  });

  it('R5: an unverified on row counts', async () => {
    const w = await world();
    const off = await w.ch.offSwitch(idOf(5), await device, { from: '2026-12-03T10:00:00Z' });
    const on = await w.ch.onSwitch(idOf(6), { from: '2026-12-03T11:00:00Z' }, { authenticatorData: null, clientDataJSON: null, signature: null });
    put(w.raw, 'switches', off);
    put(w.raw, 'switches', on);
    expect(await w.store.currentMode(P)).toEqual({ mode: 'on', switch: on });
  });

  it('R5: a far-future on row is a denial', async () => {
    const w = await world();
    const off = await w.ch.offSwitch(idOf(5), await device, { from: '2026-12-03T10:00:00Z' });
    const on = await w.ch.onSwitch(idOf(6), { from: '2999-12-31T00:00:00Z' }, { usedAt: '2026-12-03T09:00:00.000Z' });
    put(w.raw, 'switches', off);
    put(w.raw, 'switches', on);
    const m = await w.store.currentMode(P);
    expect(m.mode).toBe('on');
    expect(m.switch).toEqual(on);
  });

  it('R1: a switch to off signed by another key counts as on', async () => {
    const w = await world();
    const other = await makeChains();
    const off = await other.offSwitch(idOf(5), await device);
    put(w.raw, 'switches', off);
    expect(await w.store.currentMode(P)).toEqual({ mode: 'on', switch: off });
  });

  it('R5: an old switch to off restored under a later on row does nothing', async () => {
    const w = await world();
    const on = await w.ch.onSwitch(idOf(6), { from: '2026-12-03T11:00:00Z' });
    const off = await w.ch.offSwitch(idOf(5), await device, { from: '2026-12-03T10:00:00Z' }, { usedAt: '2026-12-03T12:00:00.000Z' });
    put(w.raw, 'switches', on);
    put(w.raw, 'switches', off);
    expect(await w.store.currentMode(P)).toEqual({ mode: 'on', switch: on });
  });

  it('an on and an off with one from give on', async () => {
    const w = await world();
    const off = await w.ch.offSwitch(idOf(5), await device);
    const on = await w.ch.onSwitch(idOf(6));
    put(w.raw, 'switches', off);
    put(w.raw, 'switches', on);
    expect(await w.store.currentMode(P)).toEqual({ mode: 'on', switch: on });
  });

  it('a switch not used does not count', async () => {
    const w = await world();
    const early = await w.ch.offSwitch(idOf(5), await device, { from: '2026-12-03T09:00:00Z' });
    const late = await w.ch.offSwitch(idOf(6), await device, { from: '2026-12-03T11:00:00Z' }, { usedAt: null });
    put(w.raw, 'switches', early);
    put(w.raw, 'switches', late);
    expect(await w.store.currentMode(P)).toEqual({ mode: 'off', switch: early });
  });

  it('no switch gives on with no row', async () => {
    const w = await world();
    expect(await w.store.currentMode(P)).toEqual({ mode: 'on', switch: null });
    expect(await w.store.currentMode('other-project')).toEqual({ mode: 'on', switch: null });
  });
});

describe('re-verified reads', () => {
  it('R1: a session row the store writer forged with its own key is not served', async () => {
    const w = await world();
    const { row: genuine } = await w.ch.onSession(idOf(1));
    put(w.raw, 'sessions', genuine);
    expect(await w.store.liveSession(P, idOf(1))).toEqual(genuine);
    const other = await makeChains();
    const { row: forged } = await other.onSession(idOf(2));
    put(w.raw, 'sessions', forged);
    expect(await w.store.liveSession(P, idOf(2))).toBeNull();
    const { row: swapped } = await w.ch.onSession(idOf(3), {}, { publicKey: genuine.publicKey });
    put(w.raw, 'sessions', swapped);
    expect(await w.store.liveSession(P, idOf(3))).toBeNull();
  });

  it('a session is live only while started and not ended', async () => {
    const w = await world();
    const a = (await w.ch.onSession(idOf(1), {}, { startedAt: null })).row;
    const b = (await w.ch.onSession(idOf(2), {}, { endedAt: T10 })).row;
    put(w.raw, 'sessions', a);
    put(w.raw, 'sessions', b);
    expect(await w.store.liveSession(P, idOf(1))).toBeNull();
    expect(await w.store.liveSession(P, idOf(2))).toBeNull();
    expect(await w.store.liveSession('other-project', idOf(1))).toBeNull();
  });

  it('R1: an answer row the store writer forged is not served', async () => {
    const w = await world();
    const { s } = await onAnswer(w, idOf(1), idOf(2));
    const stranger = await madeUpKey();
    const forged = await w.ch.answer(idOf(4), s, stranger, {}, { at: '2026-12-03T10:05:00.000Z' });
    putAnswer(w, forged);
    expect(await w.store.liveAnswer(P, 'q-1')).toBeNull();
    expect(await w.store.held(P, [forged.id])).toEqual([]);
    expect(await w.store.ready(P, 20)).toEqual({ answers: [], sessions: [] });
    expect(await w.store.yours(P, 20)).toEqual([]);
  });

  it('keep of a genuine answer is not live behind a forged one, and is refused, not stored', async () => {
    const w = await world();
    const { s, sessionKey } = await onAnswer(w, idOf(1), idOf(2));
    const forged = await w.ch.answer(idOf(4), s, await madeUpKey());
    putAnswer(w, forged);
    const genuine = await w.ch.answer(idOf(3), s, sessionKey);
    await w.store.issue(issueOf(genuine));
    // The forged row is not live, so the answer is not 'live'; but the insert refuses behind any row of the item, so it is a denial.
    expect(await w.store.keep(genuine)).toBe('read-back');
    expect(count(w, 'answers')).toBe(1);
  });

  it('R2: a forged not-recorded receipt hides a live answer', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    putAnswer(w, a);
    expect(await w.store.liveAnswer(P, 'q-1')).toEqual(a);
    put(w.raw, 'answer_receipts', { answer: a.id, project: P, state: 'not-recorded', commit: null, reason: 'barred', at: AT });
    expect(await w.store.liveAnswer(P, 'q-1')).toBeNull();
  });

  it('R3: a genuine not-recorded receipt deleted makes the answer live again', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    putAnswer(w, a);
    put(w.raw, 'answer_receipts', { answer: a.id, project: P, state: 'not-recorded', commit: null, reason: 'barred', at: AT });
    expect(await w.store.countReady(P)).toBe(0);
    w.raw.exec('DELETE FROM answer_receipts');
    expect(await w.store.liveAnswer(P, 'q-1')).toEqual(a);
    expect(await w.store.countReady(P)).toBe(1);
  });

  it('a landed or picked-up receipt does not hide a live answer', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    putAnswer(w, a);
    put(w.raw, 'answer_receipts', { answer: a.id, project: P, state: 'landed', commit: BUILT, reason: null, at: AT });
    expect(await w.store.liveAnswer(P, 'q-1')).toEqual(a);
  });

  it('R7: issued rows a store writer changes only deny', async () => {
    const w = await world();
    const base = { answer: idOf(2), project: P, item: 'q-1', day: DAY, builtFrom: BUILT, issuedAt: T0, usedAt: null };
    put(w.raw, 'issued', base);
    expect(await w.store.issued(P, idOf(2))).toEqual(base);
    w.raw.exec("UPDATE issued SET day = '2026-02-30'");
    expect(await w.store.issued(P, idOf(2))).toBeNull();
    w.raw.exec("UPDATE issued SET day = '2026-12-04'");
    expect((await w.store.issued(P, idOf(2)))!.day).toBe('2026-12-04');
  });

  it('answers of one time are ordered by id, newest first', async () => {
    const w = await world();
    const { s, sessionKey } = await onAnswer(w, idOf(1), idOf(2));
    const lo = await w.ch.answer(idOf(6), s, sessionKey);
    const hi = await w.ch.answer(idOf(7), s, sessionKey);
    putAnswer(w, lo);
    putAnswer(w, hi);
    expect(await w.store.liveAnswer(P, 'q-1')).toEqual(hi);
    expect((await w.store.yours(P, 5)).map((x) => x.id)).toEqual([hi.id, lo.id]);
    expect((await w.store.ready(P, 5)).answers.map((x) => x.id)).toEqual([lo.id, hi.id]);
  });

  it('liveAnswer is the newest answer whose chain holds, from at most the budget of rows', async () => {
    const w = await world();
    const { s, sessionKey } = await onAnswer(w, idOf(1), idOf(2));
    const older = await w.ch.answer(idOf(3), s, sessionKey, {}, { at: '2026-12-03T10:02:00.000Z' });
    const newer = await w.ch.answer(idOf(4), s, sessionKey, {}, { at: '2026-12-03T10:03:00.000Z' });
    const bad = await w.ch.answer(idOf(5), s, await madeUpKey(), {}, { at: '2026-12-03T10:04:00.000Z' });
    for (const a of [older, newer, bad]) putAnswer(w, a);
    expect(await w.store.liveAnswer(P, 'q-1')).toEqual(newer);
    expect(await w.store.liveAnswer(P, 'q-2')).toBeNull();
    const spy = spyDb(w.db);
    const s2 = d1AnswerStore(spy.wrapped, w.verify);
    await s2.liveAnswer(P, 'q-1');
    const q = spy.seen.find((x) => /FROM answers/.test(x.sql))!;
    expect(q.params[q.params.length - 1]).toBe(REVERIFY_PER_CALL);
  });
});

describe('ready, held, yours and countReady', () => {
  it('ready gives the Mac answers with their sessions', async () => {
    const w = await world();
    const one = await onAnswer(w, idOf(1), idOf(2), {}, {});
    const a1 = one.a;
    const a2 = await w.ch.answer(idOf(3), one.s, one.sessionKey, {}, { at: '2026-12-03T10:03:00.000Z' });
    const two = await onAnswer(w, idOf(11), idOf(12), {}, {});
    const a3 = await w.ch.answer(idOf(13), two.s, two.sessionKey, {}, { at: '2026-12-03T10:02:00.000Z' });
    for (const a of [a1, a2, a3]) putAnswer(w, a);
    const r = await w.store.ready(P, 20);
    expect(r.answers.map((a) => a.id)).toEqual([a1.id, a3.id, a2.id]);
    expect(r.sessions.map((s) => s.id).sort()).toEqual([idOf(1), idOf(11)]);
    expect((await w.store.ready(P, 2)).answers.length).toBe(2);
    expect(await w.store.countReady(P)).toBe(3);
    expect(await w.store.putReceipts(P, [{ id: a3.id, state: 'picked-up', commit: null, reason: null }], '2026-12-03T10:30:00.000Z')).toBe(1);
    expect((await w.store.ready(P, 20)).answers.map((a) => a.id)).toEqual([a1.id, a2.id]);
    expect(await w.store.countReady(P)).toBe(2);
    expect((await w.store.ready(P, 20)).sessions.map((s) => s.id).sort()).toEqual([idOf(1)]);
  });

  it('ready stops at the number of answers a call may give, and at a bad limit', async () => {
    const w = await world();
    const { s, sessionKey } = await onAnswer(w, idOf(1), idOf(2));
    for (let i = 0; i < 3; i++) putAnswer(w, await w.ch.answer(idOf(30 + i), s, sessionKey, {}, { at: `2026-12-03T10:0${i}:00.000Z` }));
    for (const bad of [0, -1, 1.5, NaN, Infinity]) expect([bad, (await w.store.ready(P, bad)).answers.length]).toEqual([bad, 0]);
    expect((await w.store.ready(P, 1)).answers.length).toBe(1);
  });

  it('ready hands over only the sessions it verified', async () => {
    const seen: unknown[] = [];
    let drop = '';
    const w = await world({
      wrap: (real) => ({
        key: real.key,
        async chain(row) {
          seen.push(row);
          if ('mode' in row && row.id === drop) return false;
          return real.chain(row);
        },
      }),
    });
    const one = await onAnswer(w, idOf(1), idOf(2));
    const two = await onAnswer(w, idOf(11), idOf(12));
    putAnswer(w, one.a);
    putAnswer(w, two.a);
    drop = idOf(11);
    const r = await w.store.ready(P, 20);
    expect(r.answers.map((a) => a.id)).toEqual([one.a.id]);
    expect(r.sessions.map((s) => s.id)).toEqual([idOf(1)]);
    for (const s of r.sessions) expect(seen.some((x) => x === s)).toBe(true);
  });

  it('R7: a store packed with failing rows withholds a genuine answer', async () => {
    const w = await world();
    const { s, sessionKey } = await onAnswer(w, idOf(1), idOf(2));
    for (let i = 0; i < 20; i++) {
      const a = await w.ch.answer(idOf(100 + i), s, sessionKey, {}, { at: `2026-12-03T10:00:${String(i).padStart(2, '0')}.000Z`, signature: flipByte((await w.ch.answer(idOf(100 + i), s, sessionKey)).signature) });
      putAnswer(w, a);
    }
    putAnswer(w, await w.ch.answer(idOf(200), s, sessionKey, {}, { at: '2026-12-03T10:05:00.000Z' }));
    const spy = spyDb(w.db);
    const store = d1AnswerStore(spy.wrapped, w.verify);
    const r = await store.ready(P, 20);
    expect(r.answers).toEqual([]);
    expect(await w.store.countReady(P)).toBe(21);
    expect(w.spy.raw).toBeLessThanOrEqual(REVERIFY_PER_CALL);
    const q = spy.seen.find((x) => /FROM answers/.test(x.sql))!;
    expect(q.params[q.params.length - 1]).toBe(REVERIFY_PER_CALL);
  });

  it('switchOf gives a switch only after re-verifying it', async () => {
    const w = await world();
    const device = await madeUpKey();
    const sw = await w.ch.offSwitch(idOf(5), device);
    put(w.raw, 'switches', sw);
    expect(await w.store.switchOf(P, idOf(5))).toEqual(sw);
    expect(await w.store.switchOf(P, idOf(6))).toBeNull();
    expect(await w.store.switchOf('other-project', idOf(5))).toBeNull();
    w.raw.prepare('UPDATE switches SET device_key = ? WHERE id = ?').run(rawKeyText(await madeUpKey()), idOf(5));
    expect(await w.store.switchOf(P, idOf(5))).toBeNull();
    const w2 = await world();
    const bad = await w2.ch.offSwitch(idOf(5), device, {}, { signature: flipByte((await w2.ch.offSwitch(idOf(5), device)).signature!) });
    for (let i = 0; i < REVERIFY_PER_CALL; i++) put(w2.raw, 'switches', { ...bad, id: idOf(300 + i) });
    for (let i = 0; i < REVERIFY_PER_CALL; i++) expect(await w2.store.switchOf(P, idOf(300 + i))).toBeNull();
    const genuine = await w2.ch.offSwitch(idOf(7), device);
    put(w2.raw, 'switches', genuine);
    expect(await w2.store.switchOf(P, idOf(7))).toBeNull();
    const w3 = await world();
    put(w3.raw, 'switches', genuine);
    expect(await d1AnswerStore(w3.db, w3.verify).switchOf(P, idOf(7))).toBeNull();
  });

  it('held gives only ids it holds after re-verifying', async () => {
    const w = await world();
    const { s, sessionKey, a } = await onAnswer(w, idOf(1), idOf(2));
    const forged = await w.ch.answer(idOf(3), s, await madeUpKey());
    putAnswer(w, a);
    putAnswer(w, forged);
    expect(await w.store.held(P, [a.id, forged.id, 'lowercase', a.id])).toEqual([a.id]);
    const b = await w.ch.answer(idOf(4), s, sessionKey);
    putAnswer(w, b);
    expect(await w.store.held(P, [b.id, a.id])).toEqual([b.id, a.id]);
    expect(await w.store.held('other-project', [a.id])).toEqual([]);
    const many = Array.from({ length: 60 }, (_, i) => idOf(1000 + i));
    many[55] = a.id;
    expect(await w.store.held(P, many)).toEqual([]);
    expect(await w.store.held(P, 'x' as unknown as string[])).toEqual([]);
    const junk = Array.from({ length: 60 }, (_, i) => 'junk' + i);
    expect(await w.store.held(P, [...junk, a.id])).toEqual([a.id]);
  });

  it('receipts move forward only', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    putAnswer(w, a);
    const state = () => w.raw.prepare('SELECT state, landed_commit, reason FROM answer_receipts').get() as Record<string, unknown> | undefined;
    const now = '2026-12-03T10:30:00.000Z';
    expect(await w.store.putReceipts('other-project', [{ id: a.id, state: 'picked-up', commit: null, reason: null }], now)).toBe(0);
    expect(count(w, 'answer_receipts')).toBe(0);
    expect(await w.store.putReceipts(P, [{ id: a.id, state: 'picked-up', commit: null, reason: null }], now)).toBe(1);
    expect(await w.store.putReceipts(P, [{ id: a.id, state: 'picked-up', commit: null, reason: null }], now)).toBe(0);
    expect(await w.store.putReceipts(P, [{ id: a.id, state: 'landed', commit: BUILT, reason: null }], now)).toBe(1);
    expect(state()).toEqual({ state: 'landed', landed_commit: BUILT, reason: null });
    expect(await w.store.putReceipts(P, [{ id: a.id, state: 'picked-up', commit: null, reason: null }], now)).toBe(0);
    expect(await w.store.putReceipts(P, [{ id: a.id, state: 'not-recorded', commit: null, reason: 'barred' }], now)).toBe(0);
    expect(state()).toEqual({ state: 'landed', landed_commit: BUILT, reason: null });
    expect(await w.store.putReceipts(P, [{ id: idOf(77), state: 'picked-up', commit: null, reason: null }], now)).toBe(0);
    expect(await w.store.putReceipts('other-project', [{ id: a.id, state: 'picked-up', commit: null, reason: null }], now)).toBe(0);
    const w2 = await world();
    const two = await onAnswer(w2, idOf(1), idOf(2));
    putAnswer(w2, two.a);
    expect(await w2.store.putReceipts(P, [{ id: two.a.id, state: 'landed', commit: BUILT, reason: 'x' }], now)).toBe(0);
    expect(count(w2, 'answer_receipts')).toBe(0);
    expect(await w2.store.putReceipts(P, [{ id: two.a.id, state: 'picked-up', commit: null, reason: null }], '2026-12-03')).toBe(0);
    expect(count(w2, 'answer_receipts')).toBe(0);
    expect(await w2.store.putReceipts(P, [{ id: two.a.id, state: 'picked-up', commit: null, reason: null }], now)).toBe(1);
    expect(await w2.store.putReceipts(P, [{ id: two.a.id, state: 'not-recorded', commit: null, reason: 'barred' }], now)).toBe(1);
    expect((w2.raw.prepare('SELECT state FROM answer_receipts').get() as { state: string }).state).toBe('not-recorded');
    expect(await w2.store.putReceipts(P, 'x' as never, now)).toBe(0);
    const w4 = await world();
    const four = await onAnswer(w4, idOf(1), idOf(2));
    putAnswer(w4, four.a);
    const mk = (n: number) => Array.from({ length: n }, () => ({ id: four.a.id, state: 'picked-up' as const, commit: null, reason: null }));
    expect(await w4.store.putReceipts(P, mk(201), now)).toBe(0);
    expect(count(w4, 'answer_receipts')).toBe(0);
    expect(await w4.store.putReceipts(P, mk(200), now)).toBe(1);
  });

  it('yours gives the newest first, each with its receipt, kept only when its chain holds', async () => {
    const w = await world();
    const { s, sessionKey, a } = await onAnswer(w, idOf(1), idOf(2));
    const b = await w.ch.answer(idOf(3), s, sessionKey, {}, { at: '2026-12-03T10:05:00.000Z' });
    const bad = await w.ch.answer(idOf(4), s, await madeUpKey(), {}, { at: '2026-12-03T10:09:00.000Z' });
    for (const x of [a, b, bad]) putAnswer(w, x);
    put(w.raw, 'answer_receipts', { answer: a.id, project: P, state: 'landed', commit: BUILT, reason: null, at: AT });
    put(w.raw, 'answer_receipts', { answer: b.id, project: 'other-project', state: 'landed', commit: BUILT, reason: null, at: AT });
    const r = await w.store.yours(P, 10);
    expect(r.map((x) => x.id)).toEqual([b.id, a.id]);
    expect(r[0]!.receipt).toBeNull();
    expect(r[1]!.receipt).toEqual({ answer: a.id, state: 'landed', commit: BUILT, reason: null, at: AT });
    expect(await w.store.yours(P, 1)).toEqual([]);
    const spy = spyDb(w.db);
    await d1AnswerStore(spy.wrapped, w.verify).yours(P, 500);
    const q = spy.seen.find((x) => /FROM answers/.test(x.sql))!;
    expect(q.params[q.params.length - 1]).toBe(YOURS_MAX);
  });

  it('countReady is an integer', async () => {
    const w = await world();
    const { s, sessionKey } = await onAnswer(w, idOf(1), idOf(2));
    for (let i = 0; i < 3; i++) putAnswer(w, await w.ch.answer(idOf(30 + i), s, sessionKey));
    const n = await w.store.countReady(P);
    expect(n).toBe(3);
    expect(typeof n).toBe('number');
    expect(await w.store.countReady('other-project')).toBe(0);
    const odd = tampered(w.db, (sql, row) => (/COUNT/.test(sql) ? { n: '3' } : row));
    expect(await d1AnswerStore(odd, w.verify).countReady(P)).toBe(0);
    const neg = tampered(w.db, (sql, row) => (/COUNT/.test(sql) ? { n: -1 } : row));
    expect(await d1AnswerStore(neg, w.verify).countReady(P)).toBe(0);
  });
});

describe('a misshapen stored row', () => {
  it('R7: a misshapen row is served as absent, and nothing throws', async () => {
    const A = '0'.repeat(25) + 'A';
    // The stored answer's text is the number 5.
    const w1 = await world();
    const x1 = await onAnswer(w1, idOf(1), idOf(2));
    putAnswer(w1, x1.a);
    const five = tampered(w1.db, (sql, row) => (/FROM answers/.test(sql) && 'text' in row ? { ...row, text: 5 } : row));
    const s1 = d1AnswerStore(five, w1.verify);
    expect(await s1.liveAnswer(P, 'q-1')).toBeNull();
    expect(await s1.held(P, [x1.a.id])).toEqual([]);
    expect(await s1.ready(P, 20)).toEqual({ answers: [], sessions: [] });
    expect(await s1.yours(P, 20)).toEqual([]);
    // The session's key is NULL.
    const w2 = await world();
    const x2 = await onAnswer(w2, idOf(1), idOf(2));
    putAnswer(w2, x2.a);
    w2.raw.exec('UPDATE sessions SET key = NULL');
    expect(await w2.store.liveSession(P, idOf(1))).toBeNull();
    expect(await w2.store.liveAnswer(P, 'q-1')).toBeNull();
    expect(await w2.store.ready(P, 20)).toEqual({ answers: [], sessions: [] });
    // A switch's from has an offset.
    const w3 = await world();
    const sw = await w3.ch.onSwitch(idOf(5));
    put(w3.raw, 'switches', sw);
    expect((await w3.store.currentMode(P)).switch).toEqual(sw);
    w3.raw.exec("UPDATE switches SET from_at = '2026-12-03T10:00:00+00:00'");
    expect(await w3.store.currentMode(P)).toEqual({ mode: 'on', switch: null });
    expect(await w3.store.switchOf(P, idOf(5))).toBeNull();
    // An id in lower case.
    const w4 = await world();
    const x4 = await onAnswer(w4, idOf(1), A);
    putAnswer(w4, x4.a);
    expect(await w4.store.liveAnswer(P, 'q-1')).toEqual(x4.a);
    w4.raw.exec('UPDATE answers SET id = lower(id)');
    expect(await w4.store.liveAnswer(P, 'q-1')).toBeNull();
    expect(await w4.store.ready(P, 20)).toEqual({ answers: [], sessions: [] });
    expect(await w4.store.yours(P, 20)).toEqual([]);
    expect(await w4.store.held(P, [A.toLowerCase()])).toEqual([]);
    expect(await w4.store.issued(P, A.toLowerCase())).toBeNull();
    // A verifier that throws.
    const w5 = await world({ wrap: (real) => ({ ...real, chain: () => Promise.reject(new Error('no')) }) });
    const x5 = await onAnswer(w5, idOf(1), idOf(2));
    putAnswer(w5, x5.a);
    expect(await w5.store.liveAnswer(P, 'q-1')).toBeNull();
    expect(await w5.store.ready(P, 20)).toEqual({ answers: [], sessions: [] });
  });

  it('a verifier that gives anything but true refuses the row', async () => {
    for (const v of ['yes', 1, {}, undefined]) {
      const w = await world({ wrap: (real) => ({ ...real, chain: async () => v as unknown as boolean }) });
      const x = await onAnswer(w, idOf(1), idOf(2));
      putAnswer(w, x.a);
      expect([v, await w.store.liveAnswer(P, 'q-1'), await w.store.liveSession(P, idOf(1)), (await w.store.ready(P, 5)).answers]).toEqual([v, null, null, []]);
    }
  });

  it('a statement that throws after the guard gives the empty answers', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    putAnswer(w, a);
    const odd: D1Like = {
      prepare: (sql) => {
        if (!/sqlite_master/.test(sql)) throw new Error('down');
        return w.db.prepare(sql);
      },
      batch: (s) => w.db.batch(s),
    };
    const s = d1AnswerStore(odd, w.verify);
    expect(await s.liveAnswer(P, 'q-1')).toBeNull();
    expect(await s.issued(P, a.id)).toBeNull();
    expect(await s.held(P, [a.id])).toEqual([]);
    expect(await s.yours(P, 5)).toEqual([]);
    expect(await s.keep(a)).toBe('guard');
    expect(await s.startSession(idOf(1), {}, T10)).toBe('guard');
    expect(await s.putReceipts(P, [{ id: a.id, state: 'picked-up', commit: null, reason: null }], T10)).toBe(0);
    await s.endSession(P, idOf(1), T10);
  });

  it('a database that throws gives the empty answers and the refusing writes', async () => {
    const w = await world();
    const broken: D1Like = { prepare: () => { throw new Error('down'); }, batch: () => Promise.reject(new Error('down')) };
    const s = d1AnswerStore(broken, w.verify);
    expect(await s.issued(P, idOf(1))).toBeNull();
    expect(await s.currentMode(P)).toEqual({ mode: 'on', switch: null });
    expect(await s.ready(P, 5)).toEqual({ answers: [], sessions: [] });
    expect(await s.countReady(P)).toBe(0);
    expect(await s.putReceipts(P, [], T0)).toBe(0);
    expect(await s.beginSwitch({ id: idOf(5), project: P, to: 'on', deviceKey: null, from: FROM })).toBe('guard');
    await s.issue({ answer: idOf(2), project: P, item: 'q-1', day: DAY, builtFrom: BUILT, issuedAt: T0 });
    await s.endSession(P, idOf(1), T0);
  });
});

describe('the guard runs inside each write\'s batch', () => {
  it('a trigger made after the pre-check is caught by keep, beginSession, startSession, beginSwitch and useSwitch', async () => {
    const mk = async () => {
      const w = await world();
      return { w, late: d1AnswerStore(beforeBatch(w, () => w.raw.exec(LATE)), w.verify) };
    };
    {
      const { w, late } = await mk();
      const { a } = await onAnswer(w, idOf(1), idOf(2));
      await w.store.issue(issueOf(a));
      expect(await late.keep(a)).toBe('guard');
    }
    {
      const { late } = await mk();
      expect(await late.beginSession({ id: idOf(21), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 })).toBe('guard');
    }
    {
      const { w, late } = await mk();
      const { row } = await w.ch.onSession(idOf(21));
      await w.store.beginSession({ id: idOf(21), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 });
      expect(await late.startSession(idOf(21), onFields(row), T10)).toBe('guard');
    }
    {
      const { late } = await mk();
      expect(await late.beginSwitch({ id: idOf(5), project: P, to: 'on', deviceKey: null, from: FROM })).toBe('guard');
    }
    {
      const { w, late } = await mk();
      const sw = await w.ch.onSwitch(idOf(5));
      await w.store.beginSwitch({ id: idOf(5), project: P, to: 'on', deviceKey: null, from: FROM });
      expect(await late.useSwitch(idOf(5), sw, T10)).toBe('guard');
    }
  });
});

describe('writes that lose a race or meet a changed row', () => {
  it('two starts of one session: exactly one is stored, and the second does not overwrite the first', async () => {
    const w = await world();
    const a = (await w.ch.onSession(idOf(21))).row;
    const b = (await w.ch.onSession(idOf(21))).row;
    await w.store.beginSession({ id: idOf(21), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 });
    const [x, y] = await Promise.all([w.store.startSession(idOf(21), onFields(a), T10), w.store.startSession(idOf(21), onFields(b), T10)]);
    expect([x, y].filter((r) => r === 'ok').length).toBe(1);
    const stored = one(w, 'SELECT * FROM sessions WHERE id = ?', idOf(21));
    const winner = x === 'ok' ? [a, T10] : [b, T10];
    expect([stored.public_key, stored.started_at]).toEqual([(winner[0] as SessionRow).publicKey, winner[1]]);
  });

  it('a start that meets a session another call just started does not overwrite it', async () => {
    const w = await world();
    const a = (await w.ch.onSession(idOf(21))).row;
    const b = (await w.ch.onSession(idOf(21))).row;
    await w.store.beginSession({ id: idOf(21), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 });
    const first = `UPDATE sessions SET started_at = '${T10}', key = '${a.key}', public_key = '${a.publicKey}', authenticator_data = '${a.authenticatorData}', client_data_json = '${a.clientDataJSON}', signature = '${a.signature}'`;
    const late = d1AnswerStore(beforeBatch(w, () => w.raw.exec(first)), w.verify);
    expect(await late.startSession(idOf(21), onFields(b), T10)).toBe('read-back');
    const stored = one(w, 'SELECT * FROM sessions');
    expect([stored.public_key, stored.started_at]).toEqual([a.publicKey, T10]);
  });

  it('a stored answer whose read-back failed says read-back, never live', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    await w.store.issue(issueOf(a));
    const odd = afterBatch(w, (out) => out.map((r, i) => (i === out.length - 1 ? { ...(r as object), results: [] } : r)));
    expect(await d1AnswerStore(odd, w.verify).keep(a)).toBe('read-back');
    expect(count(w, 'answers')).toBe(1);
  });

  it('a session ended between the check and the batch is not started', async () => {
    const w = await world();
    const { row } = await w.ch.onSession(idOf(21));
    await w.store.beginSession({ id: idOf(21), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 });
    const late = d1AnswerStore(beforeBatch(w, () => w.raw.exec(`UPDATE sessions SET ended_at = '${T10}'`)), w.verify);
    expect(await late.startSession(idOf(21), onFields(row), T10)).not.toBe('ok');
    expect(one(w, 'SELECT started_at FROM sessions').started_at).toBeNull();
  });

  it('an answer is never stored while keep refuses with read-back (the issued row used meanwhile)', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    await w.store.issue(issueOf(a));
    const late = d1AnswerStore(beforeBatch(w, () => w.raw.exec("UPDATE issued SET used_at = '2026-12-03T10:00:30.000Z'")), w.verify);
    expect(await late.keep(a)).toBe('read-back');
    expect(count(w, 'answers')).toBe(0);
  });

  it('M5: two keeps for one item under two issued ids, interleaved: one is stored, the other says live', async () => {
    const w = await world();
    const { s, sessionKey, a } = await onAnswer(w, idOf(1), idOf(2));
    const b = await w.ch.answer(idOf(3), s, sessionKey, {}, { at: '2026-12-03T10:02:00.000Z' });
    await w.store.issue(issueOf(a));
    await w.store.issue(issueOf(b));
    const [x, y] = await Promise.all([w.store.keep(a), w.store.keep(b)]);
    expect([x, y].sort()).toEqual(['live', 'ok']);
    expect(count(w, 'answers')).toBe(1);
  });

  it('keep refuses behind any stored row of the item, and says read-back when that row is not live', async () => {
    const w = await world();
    const { s, sessionKey, a } = await onAnswer(w, idOf(1), idOf(2));
    putAnswer(w, await w.ch.answer(idOf(4), s, await madeUpKey()));
    await w.store.issue(issueOf(a));
    expect(await w.store.keep(a)).toBe('read-back');
    expect(count(w, 'answers')).toBe(1);
    const other = await w.ch.answer(idOf(5), s, sessionKey, { item: 'q-2' });
    await w.store.issue(issueOf(other));
    expect(await w.store.keep(other)).toBe('ok');
  });
});

describe('the project is bound in every read and in the sessions a switch ends', () => {
  it('another project gets nothing from liveSession, liveAnswer, ready, yours and countReady', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    putAnswer(w, a);
    expect(await w.store.liveSession(P, idOf(1))).not.toBeNull();
    expect(await w.store.liveAnswer(P, 'q-1')).not.toBeNull();
    expect(await w.store.liveSession('other-project', idOf(1))).toBeNull();
    expect(await w.store.liveAnswer('other-project', 'q-1')).toBeNull();
    expect(await w.store.ready('other-project', 20)).toEqual({ answers: [], sessions: [] });
    expect(await w.store.yours('other-project', 20)).toEqual([]);
    // Rows of another project never fill the rows a call reads or its budget.
    for (let i = 0; i < REVERIFY_PER_CALL; i++) putAnswer(w, { ...a, id: idOf(500 + i), project: 'other-project', at: `2026-12-03T09:00:${String(i).padStart(2, '0')}.000Z` });
    expect((await w.store.ready(P, 20)).answers.map((x) => x.id)).toEqual([a.id]);
    expect((await w.store.yours(P, 20)).map((x) => x.id)).toEqual([a.id]);
  });

  it('using a switch ends the sessions of its own project only', async () => {
    const w = await world();
    const sw = await w.ch.onSwitch(idOf(5));
    await w.store.beginSession({ id: idOf(21), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 });
    await w.store.beginSession({ id: idOf(22), project: 'other-project', mode: 'on', from: FROM, until: UNTIL, begunAt: T0 });
    await w.store.beginSwitch({ id: idOf(5), project: P, to: 'on', deviceKey: null, from: FROM });
    expect(await w.store.useSwitch(idOf(5), sw, T10)).toBe('ok');
    expect(one(w, 'SELECT ended_at FROM sessions WHERE id = ?', idOf(21)).ended_at).toBe(T10);
    expect(one(w, 'SELECT ended_at FROM sessions WHERE id = ?', idOf(22)).ended_at).toBeNull();
  });
});

describe('putReceipts, in more detail', () => {
  const rec = (id: string) => ({ id, state: 'picked-up' as const, commit: null, reason: null });
  const now = '2026-12-03T10:30:00.000Z';

  it('stores the project, counts each write, and yours shows the receipt', async () => {
    const w = await world();
    const { s, sessionKey, a } = await onAnswer(w, idOf(1), idOf(2));
    const b = await w.ch.answer(idOf(3), s, sessionKey, { item: 'q-2' });
    putAnswer(w, a);
    putAnswer(w, b);
    expect(await w.store.putReceipts(P, [rec(a.id), rec(b.id)], now)).toBe(2);
    expect(w.raw.prepare('SELECT project FROM answer_receipts').all().map((r) => (r as { project: string }).project)).toEqual([P, P]);
    expect((await w.store.yours(P, 5)).map((x) => x.receipt?.state)).toEqual(['picked-up', 'picked-up']);
    expect(await w.store.putReceipts(P, [rec(a.id), { ...rec(b.id), state: 'landed', commit: BUILT }], now)).toBe(1);
  });

  it('refuses odd results: a wrong count, a change other than 0 or 1, a result of another kind', async () => {
    const mk = async (change: (out: unknown[]) => unknown) => {
      const w = await world();
      const { a } = await onAnswer(w, idOf(1), idOf(2));
      putAnswer(w, a);
      return d1AnswerStore(afterBatch(w, change), w.verify).putReceipts(P, [rec(a.id)], now);
    };
    const mk2 = async (change: (out: unknown[]) => unknown) => {
      const w = await world();
      const one1 = await onAnswer(w, idOf(1), idOf(2));
      const two = await w.ch.answer(idOf(3), one1.s, one1.sessionKey, { item: 'q-2' });
      putAnswer(w, one1.a);
      putAnswer(w, two);
      return d1AnswerStore(afterBatch(w, change), w.verify).putReceipts(P, [rec(one1.a.id), rec(two.id)], now);
    };
    const withChanges = (c: unknown) => (out: unknown[]) => out.map((r) => ({ ...(r as object), meta: { changes: c } }));
    expect(await mk((out) => out)).toBe(1);
    for (const c of [2, -1, 1.5, '1', true, null, undefined, Number.MAX_SAFE_INTEGER]) expect([c, await mk(withChanges(c))]).toEqual([c, 0]);
    expect(await mk((out) => [...out, ...out, ...out])).toBe(0);
    expect(await mk(() => [])).toBe(0);
    expect(await mk2((out) => out.slice(0, 1))).toBe(0);
    expect(await mk2((out) => [...out, { meta: { changes: 0 } }])).toBe(0);
    expect(await mk2((out) => out)).toBe(2);
    expect(await mk((out) => out.map(() => ({ meta: { changes: 1 } })).concat([{ meta: { changes: 1 } }, { meta: { changes: 1 } }]))).toBe(0);
    expect(await mk(() => 'x')).toBe(0);
    expect(await mk((out) => out.map(() => ({ meta: 1 })))).toBe(0);
    expect(await mk((out) => out.map(() => null))).toBe(0);
  });
});

describe('startSession takes only an exact ISO time', () => {
  it('a now without milliseconds is refused and the row is unchanged', async () => {
    const w = await world();
    const { row } = await w.ch.onSession(idOf(21));
    await w.store.beginSession({ id: idOf(21), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 });
    const before = dump(w, 'sessions');
    for (const bad of ['2026-12-03T10:05:00Z', '2026-12-03', '2026-12-03T10:05:00.000+00:00']) {
      expect([bad, await w.store.startSession(idOf(21), onFields(row), bad)]).toEqual([bad, 'guard']);
    }
    expect(dump(w, 'sessions')).toBe(before);
  });
});

describe('the fail-closed mode is a fresh answer each time', () => {
  it('changing one result changes no later one', async () => {
    const w = await world({ answers: false });
    const first = await w.store.currentMode(P);
    (first as { mode: string }).mode = 'off';
    expect(await w.store.currentMode(P)).toEqual({ mode: 'on', switch: null });
    const w2 = await world();
    const a = await w2.store.currentMode(P);
    (a as { mode: string }).mode = 'off';
    expect(await w2.store.currentMode(P)).toEqual({ mode: 'on', switch: null });
    expect(await w2.store.currentMode('Bad Id')).toEqual({ mode: 'on', switch: null });
  });
});

/** An honest answer under a passkey the Worker no longer trusts: its session's key is another fingerprint. */
async function retiredAnswer(w: World, sid: string, aid: string, post: Partial<AnswerRow> = {}, pre: Partial<AnswerRow> = {}) {
  const old = await makeChains();
  const { row: s, sessionKey } = await old.onSession(sid);
  put(w.raw, 'sessions', s);
  const a = await old.answer(aid, s, sessionKey, pre, post);
  putAnswer(w, a);
  return { s, a };
}

describe('a key retired: one key at a time', () => {
  it('an answer under a retired key does not block keep; a second under the current key says live', async () => {
    const w = await world();
    await retiredAnswer(w, idOf(51), idOf(52));
    const { s, sessionKey, a } = await onAnswer(w, idOf(1), idOf(2));
    expect(await w.store.liveAnswer(P, 'q-1')).toBeNull();
    await w.store.issue(issueOf(a));
    expect(await w.store.keep(a)).toBe('ok');
    expect(count(w, 'answers')).toBe(2);
    const b = await w.ch.answer(idOf(3), s, sessionKey, {}, { at: '2026-12-03T10:02:00.000Z' });
    await w.store.issue(issueOf(b));
    expect(await w.store.keep(b)).toBe('live');
    expect(count(w, 'answers')).toBe(2);
  });

  it('with a row under each key for one item, every read serves only the current-key row', async () => {
    const w = await world();
    const old = await retiredAnswer(w, idOf(51), idOf(52), { at: '2026-12-03T10:05:00.000Z' });
    const cur = await onAnswer(w, idOf(1), idOf(2));
    putAnswer(w, cur.a);
    expect(await w.store.liveAnswer(P, 'q-1')).toEqual(cur.a);
    expect((await w.store.yours(P, 20)).map((x) => x.id)).toEqual([cur.a.id]);
    const r = await w.store.ready(P, 20);
    expect(r.answers.map((x) => x.id)).toEqual([cur.a.id]);
    expect(r.sessions.map((x) => x.id)).toEqual([idOf(1)]);
    expect(await w.store.held(P, [old.a.id, cur.a.id])).toEqual([cur.a.id]);
    expect(await w.store.liveSession(P, old.s.id)).toBeNull();
  });

  it('retired-key rows take no slot of yours: fifty newer ones leave the live answer in view', async () => {
    const w = await world();
    const cur = await onAnswer(w, idOf(1), idOf(2));
    putAnswer(w, cur.a);
    for (let i = 0; i < YOURS_MAX; i++) await retiredAnswer(w, idOf(600 + i), idOf(700 + i), { item: 'q-2', at: `2026-12-03T11:${String(i).padStart(2, '0')}:00.000Z` });
    const calls = w.spy.raw;
    expect((await w.store.yours(P, YOURS_MAX)).map((x) => x.id)).toEqual([cur.a.id]);
    // Only the one current answer is verified; the retired rows reach no verifier.
    expect(w.spy.raw - calls).toBe(1);
    expect(await w.store.liveAnswer(P, 'q-1')).toEqual(cur.a);
  });
});

describe('ready and countReady skip rows under a retired key', () => {
  const pad = (i: number) => String(i).padStart(2, '0');
  const crypto: ChainCrypto = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw };

  for (const n of [20, 25]) {
    it(`with ${n} retired-key rows and one current answer, ready gives the current answer and countReady counts it alone`, async () => {
      const w = await world();
      for (let i = 0; i < n; i++) await retiredAnswer(w, idOf(800 + i), idOf(900 + i), { item: 'q-2', at: `2026-12-03T09:${pad(i)}:00.000Z` });
      const cur = await onAnswer(w, idOf(1), idOf(2));
      putAnswer(w, cur.a);
      expect((await w.store.ready(P, 20)).answers.map((x) => x.id)).toEqual([cur.a.id]);
      expect((await w.store.ready(P, 20)).sessions.map((x) => x.id)).toEqual([idOf(1)]);
      expect(await w.store.countReady(P)).toBe(1);
    });
  }

  it('with no trusted key, or an empty one, ready is empty, countReady 0, and no answers row is read', async () => {
    const cases: [string, (w: World) => Reverify][] = [
      ['no trust', (w) => reverifier(w.db, null, newReverifyCache(), crypto)],
      ['empty fingerprint', (w) => reverifier(w.db, { ...w.ch.trust, fingerprint: '' }, newReverifyCache(), crypto)],
      ['key null', (w) => ({ ...w.real, key: null })],
      ['key empty', (w) => ({ ...w.real, key: '' })],
      ['key not text', (w) => ({ ...w.real, key: 5 as unknown as string })],
      ['no key at all', (w) => ({ chain: w.real.chain }) as Reverify],
      ['key throws', (w) => ({ chain: w.real.chain, get key(): string { throw new Error('no'); } })],
    ];
    for (const [name, make] of cases) {
      const w = await world();
      const { a } = await onAnswer(w, idOf(1), idOf(2));
      putAnswer(w, a);
      const spy = spyDb(w.db);
      const s = d1AnswerStore(spy.wrapped, make(w));
      expect([name, await s.ready(P, 20)]).toEqual([name, { answers: [], sessions: [] }]);
      expect([name, await s.countReady(P)]).toEqual([name, 0]);
      expect([name, await s.yours(P, 20)]).toEqual([name, []]);
      expect([name, spy.seen.filter((x) => /FROM answers/.test(x.sql)).length]).toEqual([name, 0]);
    }
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    putAnswer(w, a);
    expect((await w.store.ready(P, 20)).answers.map((x) => x.id)).toEqual([a.id]);
  });

  it('rows whose session is of another project do not fill the window', async () => {
    const w = await world();
    for (let i = 0; i < REVERIFY_PER_CALL; i++) {
      const { row: s2, sessionKey } = await w.ch.onSession(idOf(950 + i));
      put(w.raw, 'sessions', { ...s2, project: 'other-project' });
      putAnswer(w, { ...(await w.ch.answer(idOf(980 + i), s2, sessionKey, { item: 'q-2' })), at: `2026-12-03T09:${pad(i)}:00.000Z` });
    }
    const cur = await onAnswer(w, idOf(1), idOf(2));
    putAnswer(w, cur.a);
    expect((await w.store.ready(P, 20)).answers.map((x) => x.id)).toEqual([cur.a.id]);
    expect(await w.store.countReady(P)).toBe(1);
  });

  it('the filter is not the check: a row under the current key that fails re-verification is never handed out, and twenty hold the window (the named residual)', async () => {
    const w = await world();
    const { s, sessionKey, a } = await onAnswer(w, idOf(1), idOf(2));
    const bad = async (i: number) => {
      const good = await w.ch.answer(idOf(100 + i), s, sessionKey);
      return { ...good, at: `2026-12-03T09:${pad(i)}:00.000Z`, signature: flipByte(good.signature) };
    };
    putAnswer(w, await bad(0));
    putAnswer(w, a);
    expect((await w.store.ready(P, 20)).answers.map((x) => x.id)).toEqual([a.id]);
    expect(await w.store.countReady(P)).toBe(2);
    const w2 = await world();
    const two = await onAnswer(w2, idOf(1), idOf(2));
    for (let i = 0; i < REVERIFY_PER_CALL; i++) {
      const good = await w2.ch.answer(idOf(100 + i), two.s, two.sessionKey);
      putAnswer(w2, { ...good, at: `2026-12-03T09:${pad(i)}:00.000Z`, signature: flipByte(good.signature) });
    }
    putAnswer(w2, two.a);
    expect(await w2.store.ready(P, 20)).toEqual({ answers: [], sessions: [] });
  });
});

describe('no key, no store', () => {
  const noStore = async (w: World, a: AnswerRow) => {
    await w.store.issue(issueOf(a));
    expect(await w.store.keep(a)).not.toBe('ok');
    expect(count(w, 'answers')).toBe(0);
  };

  it('an answer whose session is missing never stores', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    w.raw.exec('DELETE FROM sessions');
    await noStore(w, a);
  });

  it('an answer whose session is of another project never stores', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    w.raw.exec("UPDATE sessions SET project = 'other-project'");
    await noStore(w, a);
  });

  it('a row of the item under a session of another project does not block', async () => {
    const w = await world();
    const { row: s2, sessionKey } = await w.ch.onSession(idOf(61));
    put(w.raw, 'sessions', { ...s2, project: 'other-project' });
    putAnswer(w, await w.ch.answer(idOf(62), s2, sessionKey));
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    await w.store.issue(issueOf(a));
    expect(await w.store.keep(a)).toBe('ok');
  });

  it('an answer whose session has a null key never stores, and a null-key row never blocks', async () => {
    const w = await world();
    const { a } = await onAnswer(w, idOf(1), idOf(2));
    w.raw.exec('UPDATE sessions SET key = NULL');
    await noStore(w, a);
    const w2 = await world();
    const nullKeyed = await retiredAnswer(w2, idOf(51), idOf(52));
    w2.raw.prepare('UPDATE sessions SET key = NULL WHERE id = ?').run(nullKeyed.s.id);
    const { a: b } = await onAnswer(w2, idOf(1), idOf(2));
    await w2.store.issue(issueOf(b));
    expect(await w2.store.keep(b)).toBe('ok');
  });
});

describe('no answering tables, no reads', () => {
  it('every read gives its empty answer, every write guard, and only sqlite_master is read', async () => {
    const w = await world({ answers: false });
    const s = w.store;
    const sw = await w.ch.onSwitch(idOf(5));
    const { row } = await w.ch.onSession(idOf(1));
    expect(await s.issued(P, idOf(1))).toBeNull();
    expect(await s.liveSession(P, idOf(1))).toBeNull();
    expect(await s.currentMode(P)).toEqual({ mode: 'on', switch: null });
    expect(await s.switchOf(P, idOf(5))).toBeNull();
    expect(await s.liveAnswer(P, 'q-1')).toBeNull();
    expect(await s.held(P, [idOf(1)])).toEqual([]);
    expect(await s.ready(P, 20)).toEqual({ answers: [], sessions: [] });
    expect(await s.countReady(P)).toBe(0);
    expect(await s.yours(P, 20)).toEqual([]);
    expect(await s.putReceipts(P, [{ id: idOf(1), state: 'picked-up', commit: null, reason: null }], T0)).toBe(0);
    expect(await s.beginSession({ id: idOf(1), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: T0 })).toBe('guard');
    expect(await s.startSession(idOf(1), onFields(row), T10)).toBe('guard');
    expect(await s.beginSwitch({ id: idOf(5), project: P, to: 'on', deviceKey: null, from: FROM })).toBe('guard');
    expect(await s.useSwitch(idOf(5), sw, T10)).toBe('guard');
    const a = await w.ch.answer(idOf(2), row, await madeUpKey());
    expect(await s.keep(a)).toBe('guard');
    await s.issue({ answer: idOf(2), project: P, item: 'q-1', day: DAY, builtFrom: BUILT, issuedAt: T0 });
    await s.endSession(P, idOf(1), T10);
    expect(w.log.length).toBeGreaterThan(0);
    expect(w.log.every((q) => /sqlite_master/.test(q))).toBe(true);
  });
});

describe('the edges', () => {
  it('a wait is fresh only when both times parse and 0 <= elapsed <= the maximum', () => {
    const M = 600_000;
    const t = '2026-12-03T10:00:00.000Z';
    expect(waitFresh(t, t, M)).toBe(true);
    expect(waitFresh(t, T10, M)).toBe(true);
    expect(waitFresh(t, T10_1, M)).toBe(false);
    expect(waitFresh('2026-12-03T10:00:00.001Z', t, M)).toBe(false);
    expect(waitFresh('2026-13-03T10:00:00.000Z', T10, M)).toBe(false);
    expect(waitFresh(t, '2026-12-03T99:00:00.000Z', M)).toBe(false);
    expect(waitFresh('2026-12-03T99:00:00Z', T10, M)).toBe(false);
    expect(waitFresh(t, T10, Number.NaN)).toBe(false);
    expect(waitFresh(new Date(t) as unknown, t, M)).toBe(false);
    expect(waitFresh(t, new Date(t) as unknown, M)).toBe(false);
    expect(waitFresh(t, t, '600000' as unknown as number)).toBe(false);
    for (const bad of [undefined, null, 5, {}]) {
      expect(waitFresh(bad, t, M)).toBe(false);
      expect(waitFresh(t, bad, M)).toBe(false);
    }
  });
});
