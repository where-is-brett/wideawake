import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ISO_RE, d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import type { D1Like } from '../src/store.ts';
import { BUILT, DAY, P, idOf, put } from './answer-chains.ts';
import { answersWorld } from './answers-world.ts';
import { memoryD1 } from './sqlite-d1.ts';

const A = '/api/answers';
const W = '/api/answers/withdraw';
const RELEASE_SQL = readFileSync(join(import.meta.dirname, '..', 'schema-release.sql'), 'utf8');
/** The keep's time: the world's own clock, so the route stamps `at` with it. */
const T = Date.parse('2026-12-03T10:05:00.000Z');
const FMT = '%Y-%m-%dT%H:%M:%fZ';
const iso = (ms: number): string => new Date(ms).toISOString();
const at = (ms: number): void => {
  vi.setSystemTime(T + ms);
};

type World = Awaited<ReturnType<typeof answersWorld>>;

async function reply(r: Response) {
  return { status: r.status, type: r.headers.get('Content-Type'), text: await r.text() };
}
const word = (status: number, error: string) => ({ status, type: 'application/json', text: JSON.stringify({ error }) });
const state = (s: string) => ({ status: 200, type: 'application/json', text: JSON.stringify({ state: s }) });

/** The store over a world's database, `db` standing in for it when given; a fresh one each call, so nothing is remembered. */
function storeOf(w: World, db: D1Like = w.db) {
  const verify = reverifier(w.db, w.chains.trust, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw });
  return d1AnswerStore(db, verify);
}
const readyIds = async (w: World): Promise<string[]> => (await storeOf(w).ready(P, 20)).answers.map((a) => a.id);
const answerRows = (w: World, id: string) => w.raw.prepare('SELECT * FROM answers WHERE id = ?').all(id);
const issuedRow = (w: World, id: string) => w.raw.prepare('SELECT * FROM issued WHERE answer = ?').get(id) as Record<string, unknown>;
const withdraw = (w: World, id: string) => w.call('owner', 'POST', W, { id });

/** A world on the test clock, and an answer to the tap item signed, issued and kept through the route at T. */
async function keptAtT(id = idOf(200)) {
  at(0);
  const w = await answersWorld('on');
  w.issue(id, 'v2-tap');
  const body = await w.signed(id, 'v2-tap', 'proposed', 'No, email only.');
  expect((await w.call('owner', 'POST', A, body)).status).toBe(201);
  return { w, id, body };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the one time format', () => {
  it("SQLite's own strftime in the hold's format matches ISO_RE, now and a minute back", () => {
    vi.useRealTimers();
    const plain = new DatabaseSync(':memory:');
    const row = plain.prepare(`SELECT strftime('${FMT}', 'now') AS a, strftime('${FMT}', 'now', '-60 seconds') AS b`).get() as { a: string; b: string };
    expect(row.a).toMatch(ISO_RE);
    expect(row.b).toMatch(ISO_RE);
  });

  it('the format gives the very text toISOString gives, for a fixed time and for the test clock', async () => {
    at(123);
    const db = memoryD1();
    const fixed = await db.prepare(`SELECT strftime('${FMT}', ?) AS v`).bind(iso(T + 7)).first<{ v: string }>();
    expect(fixed?.v).toBe(iso(T + 7));
    const now = await db.prepare(`SELECT strftime('${FMT}', 'now', '-60 seconds') AS v`).bind().first<{ v: string }>();
    expect(now?.v).toBe(iso(T + 123 - 60_000));
    expect(now?.v).toMatch(ISO_RE);
  });

  it('keep refuses (guard) an answer whose at is not in the one format, and stores nothing', async () => {
    at(0);
    const w = await answersWorld('on');
    for (const [n, bad] of [[201, '2026-12-03T10:05:00Z'], [202, '2026-12-03T10:05:00.000+00:00'], [203, '2026-12-03T10:05:00.0Z'], [204, '2026-12-03 10:05:00.000Z']] as const) {
      const a = await w.chains.answer(idOf(n), w.session, w.sessionKey, { item: 'v2-tap' }, { at: bad });
      put(w.raw, 'issued', { answer: a.id, project: P, item: a.item, day: DAY, builtFrom: BUILT, issuedAt: '2026-12-03T10:04:00.000Z', usedAt: null });
      expect(await storeOf(w).keep(a), bad).toBe('guard');
      expect(answerRows(w, a.id), bad).toEqual([]);
      expect(issuedRow(w, a.id).used_at, bad).toBeNull();
    }
  });

  it('an answer kept through POST /api/answers is stamped in the one format, at the route time', async () => {
    const { w, id } = await keptAtT();
    const rows = answerRows(w, id) as { at: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].at).toMatch(ISO_RE);
    expect(rows[0].at).toBe(iso(T));
  });
});

describe('the hold and the withdraw of a kept answer', () => {
  it('ready hides a kept answer for its minute', async () => {
    const { w, id } = await keptAtT();
    at(59_999);
    expect(await readyIds(w)).toEqual([]);
    expect(await storeOf(w).countReady(P)).toBe(0);
    at(60_000);
    expect(await readyIds(w)).toEqual([id]);
    expect(await storeOf(w).countReady(P)).toBe(1);
  });

  it('withdraw inside the minute deletes the answer', async () => {
    const { w, id, body } = await keptAtT();
    at(59_000);
    expect(await reply(await withdraw(w, id))).toEqual(state('withdrawn'));
    expect(answerRows(w, id)).toEqual([]);
    expect(issuedRow(w, id).withdrawn_at).not.toBeNull();
    at(120_000);
    expect(await readyIds(w)).toEqual([]);
    expect(await storeOf(w).countReady(P)).toBe(0);
    expect(await reply(await w.call('owner', 'POST', A, body))).toEqual(word(409, 'withdrawn'));
    expect(answerRows(w, id)).toEqual([]);
  });

  it('withdraw after the minute is held', async () => {
    const { w, id } = await keptAtT();
    const before = answerRows(w, id);
    const issuedBefore = issuedRow(w, id);
    at(60_000);
    expect(await reply(await withdraw(w, id))).toEqual(state('held'));
    expect(answerRows(w, id)).toEqual(before);
    expect(issuedRow(w, id)).toEqual(issuedBefore);
  });

  it('withdraw after a receipt is held', async () => {
    const { w, id } = await keptAtT();
    at(61_000);
    expect(await storeOf(w).putReceipts(P, [{ id, state: 'picked-up', commit: null, reason: null }], iso(T + 61_000))).toBe(1);
    const before = answerRows(w, id);
    at(30_000);
    expect(await reply(await withdraw(w, id))).toEqual(state('held'));
    expect(answerRows(w, id)).toEqual(before);
    expect(issuedRow(w, id).withdrawn_at).toBeNull();
  });

  it('the time test runs at the batch, not the request', async () => {
    const { w, id } = await keptAtT();
    const before = answerRows(w, id);
    const issuedBefore = issuedRow(w, id);
    at(59_000);
    const start = iso(Date.now());
    let moved = false;
    const tick = () => {
      if (!moved) {
        moved = true;
        vi.advanceTimersByTime(2_000);
      }
    };
    // The clock moves 2 000 ms at the withdraw's first read, after the request took its time.
    const slow: D1Like = {
      prepare: (sql) => ({
        bind: (...v) => {
          const b = w.db.prepare(sql).bind(...v);
          return {
            ...b,
            run: () => b.run(),
            all: <R>() => {
              tick();
              return b.all<R>();
            },
            first: <R>() => {
              tick();
              return b.first<R>();
            },
          };
        },
      }),
      batch: (s) => w.db.batch(s),
    };
    expect(await storeOf(w, slow).withdraw(P, id, start)).toBe('held');
    expect(moved).toBe(true);
    expect(Date.now()).toBe(T + 61_000);
    expect(answerRows(w, id)).toEqual(before);
    expect(issuedRow(w, id)).toEqual(issuedBefore);
  });

  it("a never-kept id and a burned id take today's path", async () => {
    at(0);
    const w = await answersWorld('on');
    w.issue(idOf(200), 'v2-tap');
    at(10_000);
    expect(await storeOf(w).withdraw(P, idOf(200), iso(T + 10_000))).toBe('withdrawn');
    const never = issuedRow(w, idOf(200));
    expect(never.used_at).toBe(iso(T + 10_000));
    expect(never.withdrawn_at).toBe(iso(T + 10_000));

    w.issue(idOf(300), 'v2-tap');
    w.raw.prepare('UPDATE issued SET used_at = ? WHERE answer = ?').run(iso(T + 5_000), idOf(300));
    expect(await storeOf(w).withdraw(P, idOf(300), iso(T + 10_000))).toBe('withdrawn');
    const burned = issuedRow(w, idOf(300));
    expect(burned.used_at).toBe(iso(T + 5_000));
    expect(burned.withdrawn_at).toBeNull();
    const body = await w.signed(idOf(300), 'v2-tap', 'proposed', 'No, email only.');
    expect(await reply(await w.call('owner', 'POST', A, body))).toEqual(word(409, 'used'));
    expect(answerRows(w, idOf(300))).toEqual([]);
  });

  it('one answer per item frees after a withdraw', async () => {
    const { w, id } = await keptAtT();
    at(59_000);
    expect(await reply(await withdraw(w, id))).toEqual(state('withdrawn'));
    w.issue(idOf(201), 'v2-tap');
    const second = await w.signed(idOf(201), 'v2-tap', 'proposed', 'No, email only.');
    expect((await w.call('owner', 'POST', A, second)).status).toBe(201);
    expect(answerRows(w, idOf(201))).toHaveLength(1);
  });

  it('an answer whose id the site has forgotten is held, and stays', async () => {
    const { w, id } = await keptAtT();
    const before = answerRows(w, id);
    at(8 * 86_400_000);
    expect(await storeOf(w).forgetIssued(iso(T + 86_400_000))).toBe(1);
    expect(issuedRow(w, id)).toBeUndefined();
    expect(await reply(await withdraw(w, id))).toEqual(state('held'));
    expect(answerRows(w, id)).toEqual(before);
  });
});

describe('an Undo and the send of its answer meet at the site', () => {
  const id = idOf(200);
  /** The store, with `other` run to its end just ahead of the store's n-th call. A batch is one call. */
  const meeting = (w: World, n: number, other: () => Promise<void>) => {
    let calls = 0;
    const next = async (): Promise<void> => {
      if (++calls === n) await other();
    };
    return storeOf(w, {
      prepare: (sql) => ({
        bind: (...v) => {
          const b = w.db.prepare(sql).bind(...v);
          return {
            ...b,
            run: async () => (await next(), b.run()),
            all: async <R>() => (await next(), b.all<R>()),
            first: async <R>() => (await next(), b.first<R>()),
          };
        },
      }),
      batch: async (s) => (await next(), w.db.batch(s)),
    });
  };
  /** A world where the answer's id is issued and nothing is stored, and the send of it: `stored`, or the site's refusal. */
  const issued = async () => {
    at(0);
    const w = await answersWorld('on');
    w.raw.exec(RELEASE_SQL);
    w.issue(id, 'v2-tap');
    const body = await w.signed(id, 'v2-tap', 'proposed', 'No, email only.');
    const send = async (): Promise<string> => {
      const r = await w.call('owner', 'POST', A, body);
      return r.status === 201 ? 'stored' : ((await r.json()) as { error: string }).error;
    };
    return { w, send };
  };

  it('the send lands at any store call of the Undo: the answer is taken back, and the same send behind it is refused', async () => {
    const landed: string[] = [];
    for (let n = 1; ; n++) {
      const { w, send } = await issued();
      let got: string | null = null;
      const said = await meeting(w, n, async () => { got = await send(); }).withdraw(P, id, iso(T));
      if (got === null) break;
      landed.push(got);
      expect([n, said, answerRows(w, id)]).toEqual([n, 'withdrawn', []]);
      expect([n, await send(), answerRows(w, id)]).toEqual([n, 'withdrawn', []]);
    }
    expect(new Set(landed)).toEqual(new Set(['stored', 'withdrawn']));
  });

  it('the Undo lands at any store call of the send: the answer is not stored, and the same send behind it is refused', async () => {
    let met = 0;
    for (let n = 1; ; n++) {
      const { w, send } = await issued();
      const a = await w.chains.answer(id, w.session, w.sessionKey, { item: 'v2-tap' }, { at: iso(T) });
      let said: string | null = null;
      const kept = await meeting(w, n, async () => { said = await storeOf(w).withdraw(P, id, iso(T)); }).keep(a);
      if (said === null) break;
      met = n;
      expect([n, said, kept, answerRows(w, id)]).toEqual([n, 'withdrawn', 'withdrawn', []]);
      expect([n, await send(), answerRows(w, id)]).toEqual([n, 'withdrawn', []]);
    }
    expect(met).toBeGreaterThan(3);
  });

  it.each<[string, (w: World) => unknown]>([
    ['let go', async (w) => expect(await storeOf(w).release(P, id)).toBe('released')],
    ['taken by the Mac', (w) => put(w.raw, 'answer_receipts', { answer: id, project: P, state: 'picked-up', commit: null, reason: null, at: iso(T) })],
    ['past its wait', () => at(60_000)],
  ])('the send lands at any store call of the Undo, and the answer is %s at once: held, and it stays', async (_name, then) => {
    let met = 0;
    for (let n = 1; ; n++) {
      const { w, send } = await issued();
      let got: string | null = null;
      const said = await meeting(w, n, async () => {
        got = await send();
        if (got === 'stored') await then(w);
      }).withdraw(P, id, iso(T));
      if (got !== 'stored') break;
      met = n;
      expect([n, said, answerRows(w, id).length, issuedRow(w, id).withdrawn_at]).toEqual([n, 'held', 1, null]);
    }
    expect(met).toBeGreaterThan(3);
  });
});
