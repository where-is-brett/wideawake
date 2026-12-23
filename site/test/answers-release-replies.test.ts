// What a release says where its batch finds no answer, or gives a result that cannot be used.
import { d1AnswerStore, newReverifyCache, reverifier, signatureBudget } from '../src/answers-store.ts';
import type { AnswerStore, ChainCrypto } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import type { D1Like } from '../src/store.ts';
import { AT, BUILT, DAY, P, idOf, makeChains, put } from './answer-chains.ts';
import { answersD1, d1Calls } from './answers-d1.ts';

const NOW = Date.parse('2026-12-03T10:10:00.000Z');
const ago = (s: number): string => new Date(NOW - s * 1000).toISOString();

const crypto: ChainCrypto = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw };
const ch = await makeChains();
const SESSION = await ch.onSession(idOf(1));
const ID = idOf(10);
const ANSWER = await ch.answer(ID, SESSION.row, SESSION.sessionKey, { item: 'q-10' }, { at: ago(5) });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const storeOver = (db: D1Like): AnswerStore => d1AnswerStore(db, reverifier(db, ch.trust, newReverifyCache(), crypto, signatureBudget()));

function world() {
  const t = answersD1({ releases: true });
  put(t.raw, 'sessions', SESSION.row);
  const issue = (usedAt: string | null, withdrawnAt: string | null = null): void =>
    put(t.raw, 'issued', { answer: ID, project: P, item: ANSWER.item, day: DAY, builtFrom: BUILT, issuedAt: AT, usedAt, withdrawn_at: withdrawnAt });
  /** The answer stored as signed at `at`, its issued row used. */
  const keep = (at: string = ANSWER.at): void => {
    put(t.raw, 'answers', { ...ANSWER, at });
    t.raw.prepare('DELETE FROM issued WHERE answer = ?').run(ID);
    issue(at);
  };
  const rows = () => ({
    releases: t.raw.prepare('SELECT answer FROM releases').all().map((r) => String(r.answer)),
    answers: t.raw.prepare('SELECT * FROM answers').all(),
    issued: t.raw.prepare('SELECT * FROM issued').all(),
  });
  return { ...t, issue, keep, rows, release: (db: D1Like = t.db) => storeOver(db).release(P, ID) };
}
type World = ReturnType<typeof world>;

/** The D1 of a world, with its batch or its single read changed. */
function faulty(
  db: D1Like,
  o: { after?: (out: unknown[]) => unknown; read?: () => Promise<unknown> },
): D1Like {
  return {
    prepare: (sql) => {
      const p = db.prepare(sql);
      return {
        bind: (...v: unknown[]) => {
          const b = p.bind(...v);
          return o.read !== undefined && /\bAS stored\b/.test(sql) ? { ...b, first: o.read as <T>() => Promise<T> } : b;
        },
      };
    },
    batch: async (s) => {
      const out = (await db.batch(s)) as unknown[];
      return (o.after === undefined ? out : o.after(out)) as never;
    },
  };
}

describe('the four replies', () => {
  const cases: [string, (w: World) => void, string][] = [
    ['stored', (w) => w.keep(), 'released'],
    ['never issued', () => undefined, 'withdrawn'],
    ['taken back before it was sent', (w) => w.issue(ago(1), ago(1)), 'withdrawn'],
    ['marked withdrawn and not used', (w) => w.issue(null, ago(1)), 'withdrawn'],
    ['issued, not used, not withdrawn', (w) => w.issue(null), 'not-stored'],
    ['used, not withdrawn, and nothing stored', (w) => w.issue(ago(1)), 'withdrawn'],
  ];

  it.each(cases)('%s: %s', async (_name, set, want) => {
    const w = world();
    set(w);
    const before = w.rows();
    expect(await w.release()).toBe(want);
    expect(w.rows()).toEqual(want === 'released' ? { ...before, releases: [ID] } : before);
  });

  it('one read more only where the batch found no answer', async () => {
    const calls = async (w: World): Promise<number> => {
      const from = d1Calls(w.db);
      await w.release();
      return d1Calls(w.db) - from;
    };
    const stored = world();
    stored.keep();
    const found = await calls(stored);
    expect(found).toBe(2);
    expect(await calls(world())).toBe(found + 1);
  });

  it('the later read names the project wherever it reads', async () => {
    const w = world();
    await w.release();
    const read = w.log.filter((sql) => /\bAS stored\b/.test(sql));
    expect(read.length).toBe(1);
    expect(read[0]!.match(/\bFROM (answers|releases|issued)\b/g)!.length).toBe(read[0]!.match(/\bproject = \?/g)!.length);
  });
});

describe('what the last schema read said of the table', () => {
  /** The D1 calls `f` makes, and what it gives. */
  const cost = async <T>(db: D1Like, f: () => Promise<T>): Promise<[T, number]> => {
    const from = d1Calls(db);
    const out = await f();
    return [out, d1Calls(db) - from];
  };

  it.each([true, false])('canRelease reads only where the store has read nothing yet (table: %s)', async (releases) => {
    const t = answersD1({ releases });
    const fresh = storeOver(t.db);
    expect(await cost(t.db, () => fresh.canRelease(P))).toEqual([releases, 1]);
    expect(await cost(t.db, () => fresh.canRelease(P))).toEqual([releases, 0]);
    const used = storeOver(t.db);
    await used.issued(P, ID);
    expect(await cost(t.db, () => used.canRelease(P))).toEqual([releases, 0]);
  });

  it('releasedOf reads nothing once a read said there is no table', async () => {
    const t = answersD1();
    const fresh = storeOver(t.db);
    expect(await cost(t.db, () => fresh.releasedOf(P, [ID]))).toEqual([new Set(), 1]);
    expect(await cost(t.db, () => fresh.releasedOf(P, [ID]))).toEqual([new Set(), 0]);
  });

  it('releasedOf reads as before where the table is there', async () => {
    const w = world();
    const store = storeOver(w.db);
    await store.issued(P, ID);
    expect(await cost(w.db, () => store.releasedOf(P, [ID]))).toEqual([new Set(), 2]);
  });
});

describe('an id used up by a post that stored nothing', () => {
  it('is withdrawn to a release and to an Undo', async () => {
    const w = world();
    const second = await ch.answer(idOf(11), SESSION.row, SESSION.sessionKey, { item: ANSWER.item }, { at: ago(4) });
    w.issue(null);
    put(w.raw, 'issued', { answer: second.id, project: P, item: second.item, day: DAY, builtFrom: BUILT, issuedAt: AT, usedAt: null });
    // Two posts for one item: the first is stored after the second has passed its checks, so its batch refuses it.
    let first: (() => Promise<unknown>) | null = () => storeOver(w.db).keep(ANSWER);
    const late: D1Like = {
      prepare: (sql) => w.db.prepare(sql),
      batch: async (s) => {
        const go = first;
        first = null;
        if (go !== null) expect(await go()).toBe('ok');
        return (await w.db.batch(s)) as never;
      },
    };
    expect(await storeOver(late).keep(second)).toBe('live');
    expect((await storeOver(w.db).issued(P, second.id))?.usedAt).toBe(second.at);
    expect(await storeOver(w.db).release(P, second.id)).toBe('withdrawn');
    expect(await storeOver(w.db).withdraw(P, second.id, ago(0))).toBe('withdrawn');
    expect(w.rows().answers.map((r) => r.id)).toEqual([ID]);
  });
});

describe('an answer stored between the batch and the read', () => {
  it('is read-back, and released when asked again', async () => {
    const w = world();
    w.issue(null);
    const db = faulty(w.db, {
      after: (out) => {
        w.keep();
        return out;
      },
    });
    expect(await w.release(db)).toBe('read-back');
    expect(w.rows().releases).toEqual([]);
    expect(await w.release()).toBe('released');
  });
});

describe('a batch whose result cannot be used', () => {
  const last = (v: unknown) => (out: unknown[]) => [...out.slice(0, -1), v];
  const faults: [string, (out: unknown[]) => unknown][] = [
    ['no results', last({ success: true, meta: {} })],
    ['results: null', last({ success: true, results: null, meta: {} })],
    ['success: false and an empty list', last({ success: false, results: [], meta: {} })],
    ['a null element', last(null)],
    ["ok: '1'", last({ success: true, results: [{ ok: '1' }], meta: {} })],
  ];

  it.each(faults)('%s: a stored answer just let go is released', async (_name, after) => {
    const w = world();
    w.keep();
    expect(await w.release(faulty(w.db, { after }))).toBe('released');
    expect(w.rows().releases).toEqual([ID]);
  });

  it.each(faults)('%s: a stored answer with no row in releases is read-back', async (_name, after) => {
    const w = world();
    w.keep();
    // With a receipt the batch writes no row.
    put(w.raw, 'answer_receipts', { answer: ID, project: P, state: 'picked-up', commit: null, reason: null, at: ago(0) });
    expect(await w.release(faulty(w.db, { after }))).toBe('read-back');
    expect(w.rows().releases).toEqual([]);
  });
});

describe('a later read that cannot be used is read-back', () => {
  const right = { stored: 0, let_go: 0, issued: 0, used: 0, withdrawn: 0 };
  const reads: [string, () => Promise<unknown>][] = [
    ['it throws', () => Promise.reject(new Error('down'))],
    ['no row', async () => null],
    ['an empty row', async () => ({})],
    ['a column missing', async () => ({ stored: 0, let_go: 0, issued: 0, used: 0 })],
    ['a text for a number', async () => ({ ...right, issued: '0' })],
    ['a number that is neither 0 nor 1', async () => ({ ...right, stored: 2 })],
    ['not an object', async () => 1],
  ];

  it.each(reads)('%s', async (_name, read) => {
    const w = world();
    expect(await w.release(faulty(w.db, { read }))).toBe('read-back');
    w.issue(null);
    expect(await w.release(faulty(w.db, { read }))).toBe('read-back');
  });

  it('the control: the same read with the right form says withdrawn', async () => {
    const w = world();
    expect(await w.release(faulty(w.db, { read: async () => right }))).toBe('withdrawn');
  });
});
