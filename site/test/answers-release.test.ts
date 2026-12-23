// An answer let go before its Undo wait is over: the answer store's half.
import { createHash } from 'node:crypto';
import { base64urlEncode } from '../../format/contract.js';
import { d1AnswerStore, newReverifyCache, reverifier, signatureBudget, yoursCut, yoursPast } from '../src/answers-store.ts';
import type { AnswerRow, AnswerStore, ChainCrypto } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import type { D1Like } from '../src/store.ts';
import { AT, BUILT, DAY, FROM, P, UNTIL, idOf, makeChains, put } from './answer-chains.ts';
import { answersD1, d1Calls } from './answers-d1.ts';

const NOW = Date.parse('2026-12-03T10:10:00.000Z');
/** The time `s` seconds before NOW (after it when `s` is negative), as the store writes times. */
const ago = (s: number): string => new Date(NOW - s * 1000).toISOString();
const OTHER = 'other-project';

const crypto: ChainCrypto = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw };
const ch = await makeChains();
const SESSION = await ch.onSession(idOf(1));
const ASSERTION = { authenticatorData: 'a'.repeat(60), clientDataJSON: 'c', signature: 'sssssssssss' };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

/** A store of its own for each call, as for each request: nothing is remembered between them. */
const storeOver = (db: D1Like): AnswerStore => d1AnswerStore(db, reverifier(db, ch.trust, newReverifyCache(), crypto, signatureBudget()));

function world(opts: { releases?: boolean } = {}) {
  const t = answersD1({ releases: opts.releases !== false });
  put(t.raw, 'sessions', SESSION.row);
  const store = (): AnswerStore => storeOver(t.db);
  /** A stored answer signed `seconds` ago, with its issued row used. */
  const kept = async (n: number, seconds: number): Promise<AnswerRow> => {
    const a = await ch.answer(idOf(n), SESSION.row, SESSION.sessionKey, { item: `q-${n}` }, { at: ago(seconds) });
    put(t.raw, 'answers', a);
    put(t.raw, 'issued', { answer: a.id, project: P, item: a.item, day: DAY, builtFrom: BUILT, issuedAt: AT, usedAt: a.at });
    return a;
  };
  const releases = (): unknown[] => t.raw.prepare('SELECT answer, project, at FROM releases ORDER BY answer').all().map((r) => ({ ...r }));
  const isStored = (id: string): boolean => t.raw.prepare('SELECT 1 FROM answers WHERE id = ?').get(id) !== undefined;
  const withdrawnAt = (id: string): unknown => t.raw.prepare('SELECT withdrawn_at AS w FROM issued WHERE answer = ?').get(id)?.w;
  const receipt = (a: AnswerRow, state: 'picked-up' | 'landed' | 'not-recorded' = 'picked-up'): void =>
    put(t.raw, 'answer_receipts', { answer: a.id, project: P, state, commit: null, reason: null, at: ago(0) });
  /** A used wait row: the project's Undo wait is `seconds` from here on. */
  const waitIs = (seconds: 0 | 10 | 30 | 60): void =>
    void t.raw.prepare('INSERT INTO switches (id, project, to_mode, device_key, from_at, used_at) VALUES (?, ?, ?, NULL, ?, ?)').run(idOf(90), P, `wait-${seconds}`, FROM, AT);
  return { ...t, store, kept, releases, isStored, withdrawnAt, receipt, waitIs };
}

/** What the three reads of the wait give, and the ids `ready` hands to the Mac. */
async function waiting(store: () => AnswerStore) {
  const ready = await store().ready(P, 20);
  return {
    ready: ready.answers.map((a) => a.id),
    sessions: ready.sessions.map((s) => s.id),
    count: await store().countReady(P),
    state: await store().readyState(P),
  };
}

describe('an answer let go in its wait', () => {
  it('is in ready, countReady and readyState, and no longer in nextAt; one still waiting is not, and gives nextAt', async () => {
    const w = world();
    const first = await w.kept(10, 20);
    const second = await w.kept(11, 5);
    expect(await waiting(w.store)).toEqual({ ready: [], sessions: [], count: 0, state: { n: 0, nextAt: ago(-40) } });

    expect(await w.store().release(P, first.id)).toBe('released');
    expect(await waiting(w.store)).toEqual({ ready: [first.id], sessions: [SESSION.row.id], count: 1, state: { n: 1, nextAt: ago(-55) } });

    expect(await w.store().release(P, second.id)).toBe('released');
    expect(await waiting(w.store)).toEqual({ ready: [first.id, second.id], sessions: [SESSION.row.id], count: 2, state: { n: 2, nextAt: null } });
  });

  it('is counted once beside one whose wait is over', async () => {
    const w = world();
    const past = await w.kept(10, 120);
    const gone = await w.kept(11, 5);
    await w.store().release(P, gone.id);
    expect(await waiting(w.store)).toEqual({ ready: [past.id, gone.id], sessions: [SESSION.row.id], count: 2, state: { n: 2, nextAt: null } });
  });

  it('leaves ready and the count when it has a receipt', async () => {
    const w = world();
    const a = await w.kept(10, 5);
    await w.store().release(P, a.id);
    w.receipt(a);
    expect(await waiting(w.store)).toEqual({ ready: [], sessions: [], count: 0, state: { n: 0, nextAt: null } });
  });

  it('over the table, an answer past its wait with a receipt is not ready', async () => {
    const w = world();
    w.receipt(await w.kept(10, 120));
    expect(await waiting(w.store)).toEqual({ ready: [], sessions: [], count: 0, state: { n: 0, nextAt: null } });
  });

  it('is in releasedOf, without a receipt and of that project only', async () => {
    const w = world();
    const a = await w.kept(10, 5);
    const b = await w.kept(11, 5);
    const c = await w.kept(12, 5);
    const all = [a.id, b.id, c.id];
    expect(await w.store().releasedOf(P, all)).toEqual(new Set());
    await w.store().release(P, a.id);
    await w.store().release(P, b.id);
    expect(await w.store().releasedOf(P, all)).toEqual(new Set([a.id, b.id]));
    expect(await w.store().releasedOf(OTHER, all)).toEqual(new Set());
    w.receipt(b);
    expect(await w.store().releasedOf(P, all)).toEqual(new Set([a.id]));
  });

  it('releasedOf reads by the ids it is given: the key is searched, and releases is never scanned', async () => {
    const w = world();
    const row = w.raw.prepare('INSERT INTO releases (answer, project, at) VALUES (?, ?, ?)');
    for (let i = 0; i < 300; i++) row.run(idOf(2000 + i), i % 2 === 0 ? P : OTHER, ago(5));
    const a = await w.kept(10, 5);
    await w.store().release(P, a.id);
    // A row of this project not asked for, and a row of another project asked for: neither is given.
    expect(await w.store().releasedOf(P, [a.id, idOf(2001), idOf(11)])).toEqual(new Set([a.id]));
    const sql = w.log.find((s) => s.startsWith('SELECT l.answer FROM releases l '))!;
    const plan = w.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(P, '[]').map((r) => String(r.detail));
    expect(plan.filter((d) => /^SEARCH l USING .*\(answer=\?\)/.test(d))).toHaveLength(1);
    expect(plan.filter((d) => /^SCAN (l|releases)\b/.test(d))).toEqual([]);
  });

  it('can be let go: canRelease is true over a store with the table', async () => {
    expect(await world().store().canRelease(P)).toBe(true);
  });

  it('stays let go when the wait is made longer', async () => {
    const w = world();
    w.waitIs(10);
    const a = await w.kept(10, 5);
    expect(await w.store().release(P, a.id)).toBe('released');
    expect(await w.store().setLonger(P, idOf(91), 60, 10)).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(60);
    expect(await waiting(w.store)).toEqual({ ready: [a.id], sessions: [SESSION.row.id], count: 1, state: { n: 1, nextAt: null } });
    expect(await w.store().withdraw(P, a.id, ago(0))).toBe('held');
  });
});

describe('the busy check of the Undo setting', () => {
  it('setLonger passes over a let-go answer, and refuses for one that waits', async () => {
    const w = world();
    w.waitIs(10);
    const a = await w.kept(10, 5);
    const b = await w.kept(11, 5);
    await w.store().release(P, a.id);
    expect(await w.store().setLonger(P, idOf(91), 60, 10)).toBe('busy');
    await w.store().release(P, b.id);
    expect(await w.store().setLonger(P, idOf(91), 60, 10)).toBe('ok');
  });

  it('setLonger with a wait the site no longer has says stale, not busy, when the only young answer was let go', async () => {
    const w = world();
    const a = await w.kept(10, 5);
    await w.store().release(P, a.id);
    expect(await w.store().setLonger(P, idOf(91), 60, 10)).toBe('stale');
  });

  it('useWait passes over a let-go answer, and refuses for one that waits', async () => {
    const w = world();
    const a = await w.kept(10, 5);
    const b = await w.kept(11, 5);
    await w.store().release(P, a.id);
    expect(await w.store().beginWait({ id: idOf(92), project: P, seconds: 10, from: '2026-12-03T10:10:00Z', shown: 60 })).toBe('ok');
    expect(await w.store().useWait(idOf(92), ASSERTION, ago(0))).toBe('busy');
    await w.store().release(P, b.id);
    expect(await w.store().useWait(idOf(92), ASSERTION, ago(0))).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(10);
  });
});

describe('the replies of release, and its rows', () => {
  it('twice: released both times, one row, with the time of the first', async () => {
    const w = world();
    const a = await w.kept(10, 5);
    expect(await w.store().release(P, a.id)).toBe('released');
    vi.setSystemTime(NOW + 3000);
    expect(await w.store().release(P, a.id)).toBe('released');
    expect(w.releases()).toEqual([{ answer: a.id, project: P, at: ago(0) }]);
  });

  it("of another project's answer, and of an id never issued: withdrawn, no row, and nothing else changes", async () => {
    const w = world();
    const a = await w.kept(10, 5);
    expect(await w.store().release(OTHER, a.id)).toBe('withdrawn');
    expect(await w.store().release(P, idOf(77))).toBe('withdrawn');
    expect(w.releases()).toEqual([]);
    expect(w.isStored(a.id)).toBe(true);
    expect((await waiting(w.store)).ready).toEqual([]);
  });

  it.each([
    ['an id too short', P, 'x'],
    ['an empty id', P, ''],
    ['an id that is not text', P, 7 as unknown as string],
    ['a project that is not a name', 'Not A Project!', idOf(10)],
    ['an empty project', '', idOf(10)],
  ])('%s: withdrawn, no row, and no write is sent', async (_name, project, id) => {
    const w = world();
    await w.kept(10, 5);
    const from = w.log.length;
    expect(await w.store().release(project, id)).toBe('withdrawn');
    expect(w.log.slice(from).filter((sql) => /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql))).toEqual([]);
    expect(w.releases()).toEqual([]);
  });

  it.each(['picked-up', 'landed', 'not-recorded'] as const)('with a receipt (%s), still in its wait: released, no row', async (state) => {
    const w = world();
    const a = await w.kept(10, 5);
    w.receipt(a, state);
    expect(await w.store().release(P, a.id)).toBe('released');
    expect(w.releases()).toEqual([]);
  });

  it('after the wait, and at the moment it ends: released, and its row is written', async () => {
    const w = world();
    const past = await w.kept(10, 120);
    const edge = await w.kept(11, 60);
    expect(await w.store().release(P, past.id)).toBe('released');
    expect(await w.store().release(P, edge.id)).toBe('released');
    expect(w.releases()).toEqual([past, edge].map((a) => ({ answer: a.id, project: P, at: ago(0) })));
  });

  it("whatever the project's wait, past it or inside it, the row is written", async () => {
    const w = world();
    w.waitIs(10);
    const past = await w.kept(10, 11);
    const inside = await w.kept(11, 9);
    expect(await w.store().release(P, past.id)).toBe('released');
    expect(await w.store().release(P, inside.id)).toBe('released');
    expect(w.releases()).toEqual([past, inside].map((a) => ({ answer: a.id, project: P, at: ago(0) })));
  });

  it("released just past its wait, then the store's clock steps back: Undo is held, the answer stays, and the Mac still has it", async () => {
    const w = world();
    const a = await w.kept(10, 60);
    expect(await w.store().release(P, a.id)).toBe('released');
    vi.setSystemTime(NOW - 1000);
    expect(await w.store().withdraw(P, a.id, ago(1))).toBe('held');
    expect(w.isStored(a.id)).toBe(true);
    expect(w.withdrawnAt(a.id)).toBe(null);
    expect((await waiting(w.store)).ready).toEqual([a.id]);
  });
});

describe('Undo and release', () => {
  it('withdraw after release is held, and the answer stays', async () => {
    const w = world();
    const a = await w.kept(10, 5);
    await w.store().release(P, a.id);
    expect(await w.store().withdraw(P, a.id, ago(0))).toBe('held');
    expect(w.isStored(a.id)).toBe(true);
    expect(w.withdrawnAt(a.id)).toBeNull();
    expect((await waiting(w.store)).ready).toEqual([a.id]);
  });

  it('release after withdraw is withdrawn, and no row is written', async () => {
    const w = world();
    const a = await w.kept(10, 5);
    expect(await w.store().withdraw(P, a.id, ago(0))).toBe('withdrawn');
    expect(await w.store().release(P, a.id)).toBe('withdrawn');
    expect(w.releases()).toEqual([]);
    expect(w.isStored(a.id)).toBe(false);
  });

  type Call = 'release' | 'withdraw';
  /** Holds each call's batch until both have asked for theirs, then runs the two in the order given. */
  function gate(real: D1Like, first: Call) {
    const order: Call[] = first === 'release' ? ['release', 'withdraw'] : ['withdraw', 'release'];
    const held = new Map<Call, () => void>();
    const ran: Call[] = [];
    /** Runs what is held; also used when a call ends, so that one which asks for no batch cannot hang the other. */
    const flush = (): void => {
      for (const name of order) {
        held.get(name)?.();
        held.delete(name);
      }
    };
    const dbFor = (name: Call): D1Like => ({
      prepare: (sql) => real.prepare(sql),
      batch: (statements) =>
        new Promise((resolve, reject) => {
          held.set(name, () => {
            ran.push(name);
            real.batch(statements).then(resolve, reject);
          });
          if (held.size === 2) flush();
        }),
    });
    return { dbFor, flush, ran };
  }

  it.each([
    { first: 'release' as const, released: 'released', withdrawn: 'held', stays: true },
    { first: 'withdraw' as const, released: 'withdrawn', withdrawn: 'withdrawn', stays: false },
  ])('both at once, each through its one batch, $first first', async ({ first, released, withdrawn, stays }) => {
    const w = world();
    const a = await w.kept(10, 5);
    const g = gate(w.db, first);
    const got = await Promise.all([
      storeOver(g.dbFor('release')).release(P, a.id).finally(g.flush),
      storeOver(g.dbFor('withdraw')).withdraw(P, a.id, ago(0)).finally(g.flush),
    ]);
    expect(g.ran).toEqual(first === 'release' ? ['release', 'withdraw'] : ['withdraw', 'release']);
    expect(got).toEqual([released, withdrawn]);
    expect(w.isStored(a.id)).toBe(stays);
    expect(w.releases().length).toBe(stays ? 1 : 0);
  });

  it('both at once over 200 random rounds: never deleted and let go, never neither', async () => {
    // A seeded generator, so a failing round can be run again.
    let seed = 1;
    const random = (n: number): number => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const w = world();
    const template = await ch.answer(idOf(10), SESSION.row, SESSION.sessionKey, {}, { at: ago(5) });
    const batches: Call[] = [];
    /**
     * Each call to the store waits a random number of ticks first; what D1 does in one call stays in one piece.
     * `release` makes two calls where `withdraw` makes four, so its waits are longer, and either can get there first.
     */
    const slowed = (name: Call): D1Like => {
      const pause = async (): Promise<void> => {
        for (let i = random(name === 'release' ? 14 : 6); i > 0; i--) await new Promise((r) => setImmediate(r));
      };
      return {
        prepare: (sql) => {
          const p = w.db.prepare(sql);
          return {
            bind: (...v: unknown[]) => {
              const b = p.bind(...v);
              return {
                ...b,
                run: async () => (await pause(), b.run()),
                all: async <T>() => (await pause(), b.all<T>()),
                first: async <T>() => (await pause(), b.first<T>()),
              };
            },
          };
        },
        batch: async (statements) => {
          await pause();
          batches.push(name);
          return w.db.batch(statements);
        },
      };
    };
    const ends = { stayed: 0, deleted: 0 };
    const firsts = { release: 0, withdraw: 0 };
    for (let i = 0; i < 200; i++) {
      const id = idOf(1000 + i);
      const a = { ...template, id, item: `q-${1000 + i}` };
      put(w.raw, 'answers', a);
      put(w.raw, 'issued', { answer: id, project: P, item: a.item, day: DAY, builtFrom: BUILT, issuedAt: AT, usedAt: a.at });
      batches.length = 0;
      const [released, withdrawn] = await Promise.all([storeOver(slowed('release')).release(P, id), storeOver(slowed('withdraw')).withdraw(P, id, ago(0))]);
      const stayed = w.isStored(id);
      const letGo = w.raw.prepare('SELECT 1 FROM releases WHERE answer = ?').get(id) !== undefined;
      // Stored and let go, or deleted and not let go.
      expect([i, letGo]).toEqual([i, stayed]);
      expect([i, released, withdrawn]).toEqual(stayed ? [i, 'released', 'held'] : [i, 'withdrawn', 'withdrawn']);
      ends[stayed ? 'stayed' : 'deleted']++;
      if (batches[0] !== undefined) firsts[batches[0]]++;
    }
    // Both ends, and both orders of the writes, really happened.
    expect(Math.min(ends.stayed, ends.deleted)).toBeGreaterThan(20);
    expect(Math.min(firsts.release, firsts.withdraw)).toBeGreaterThan(20);
  });
});

describe('a store without the table', () => {
  it('release gives guard, canRelease is false, releasedOf is empty, and the wait is read as before', async () => {
    const w = world({ releases: false });
    const past = await w.kept(10, 120);
    const inside = await w.kept(11, 5);
    expect(await w.store().release(P, inside.id)).toBe('guard');
    expect(await w.store().canRelease(P)).toBe(false);
    expect(await w.store().releasedOf(P, [inside.id])).toEqual(new Set());
    expect(await waiting(w.store)).toEqual({ ready: [past.id], sessions: [SESSION.row.id], count: 1, state: { n: 1, nextAt: ago(-55) } });
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE tbl_name = 'releases'").get()?.n).toBe(0);
  });

  // For each call, the number of statements it prepares and the first 16 hex digits of the SHA-256 of their texts in
  // order. Recorded from the code before the table of releases, by running this test over it. A hash and not
  // the texts themselves, because the list is long.
  const RECORDED: Record<string, string> = {
    beginSession: '4 720bf352be614a77',
    beginSwitch: '4 7945373a24cd5d45',
    beginWait: '4 9ff6996f067f211e',
    begunSession: '2 35fd76da8a81b306',
    countReady: '2 ba5326ddb7e37b8f',
    currentMode: '2 b322701b989fa98e',
    currentWait: '2 93c38e4d8d7de867',
    endSession: '2 0f2582102f0a3d2c',
    forgetBegun: '9 1a9f251de38843df',
    forgetIssued: '5 ccd295a42fdcee32',
    held: '4 1c322ff1dce5590a',
    issue: '4 984426fff31eb614',
    issued: '2 1b2ac6c3ecaf3de6',
    keep: '8 5a484ed26e873c0b',
    liveAnswer: '4 0cbe20a74d29a8ff',
    liveSession: '2 35fd76da8a81b306',
    pendingKey: '2 542fa466d47c73d8',
    'pendingSince session': '1 898e70e6ffa5b4f1',
    'pendingSince switch': '2 ae2ddd51f11ed4d9',
    pendingSwitch: '2 796de99523bebcc4',
    pendingWait: '2 796de99523bebcc4',
    putPendingKey: '4 8d67766a386d901b',
    putReceipts: '2 4987cde0b05e7952',
    ready: '4 a0e84e2c69a98869',
    readyState: '2 ba5326ddb7e37b8f',
    sessionOf: '2 35fd76da8a81b306',
    setChallenge: '4 fceebfd7b2a657a4',
    setLonger: '4 d7bab4be062c8ccd',
    'setLonger busy': '5 d820596202fa6474',
    startSession: '5 2e2e0cc0f58ea814',
    switchOf: '2 796de99523bebcc4',
    takeChallenge: '5 984a480fa786e5e9',
    useSwitch: '6 766d55b4214fe6a6',
    useWait: '5 a3b08aebcd61b634',
    'useWait busy': '7 7418ebfba88de5d6',
    'withdraw again': '8 658a42c81300883f',
    'withdraw held': '8 27f0c516cf47ae2d',
    'withdraw stored': '9 6c2ea3307bd772d1',
    yours: '5 cbdf08e8017e9210',
    yoursCut: '5 cbdf08e8017e9210',
    yoursPast: '5 cbdf08e8017e9210',
  };

  /**
   * Calls every method the store had before the table of releases, on `w`, and gives for each call, in the order of the calls, what it
   * prepared and how many D1 calls it made.
   */
  async function everyCall(w: ReturnType<typeof world>) {
    const got: [string, { statements: number; calls: number; hash: string }][] = [];
    const called = new Set<string>();
    /** One call on a store of its own; it is kept under `label`, which starts with the method's name. */
    const run = async <T>(label: string, call: (s: AnswerStore) => Promise<T>): Promise<T> => {
      const s = w.store();
      const from = w.log.length;
      const before = d1Calls(w.db);
      const out = await call(s);
      const texts = w.log.slice(from);
      const hash = createHash('sha256').update(JSON.stringify(texts)).digest('hex').slice(0, 16);
      got.push([label, { statements: texts.length, calls: d1Calls(w.db) - before, hash }]);
      called.add(label.split(' ')[0]!);
      return out;
    };

    const past = await w.kept(10, 300);
    const inside = await w.kept(11, 5);
    const started = await ch.onSession(idOf(2));
    const s = started.row;
    const keep = await ch.answer(idOf(13), SESSION.row, SESSION.sessionKey, { item: 'q-13' }, { at: ago(400) });
    const spki = base64urlEncode(ch.key.spki);
    const challenge = base64urlEncode(new Uint8Array(32));

    await run('issue', (a) => a.issue({ answer: keep.id, project: P, item: keep.item, day: DAY, builtFrom: BUILT, issuedAt: AT }));
    await run('issued', (a) => a.issued(P, keep.id));
    expect(await run('keep', (a) => a.keep(keep))).toBe('ok');
    await run('liveAnswer', (a) => a.liveAnswer(P, keep.item));
    await run('beginSession', (a) => a.beginSession({ id: s.id, project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: ago(10) }));
    await run('begunSession', (a) => a.begunSession(P, s.id));
    expect(
      await run('startSession', (a) =>
        a.startSession(s.id, { key: s.key, publicKey: s.publicKey, authenticatorData: s.authenticatorData, clientDataJSON: s.clientDataJSON, signature: s.signature }, ago(0)),
      ),
    ).toBe('ok');
    await run('liveSession', (a) => a.liveSession(P, s.id));
    await run('sessionOf', (a) => a.sessionOf(P, s.id));
    await run('endSession', (a) => a.endSession(P, s.id, ago(0)));
    await run('held', (a) => a.held(P, [past.id]));
    await run('ready', (a) => a.ready(P, 20));
    await run('countReady', (a) => a.countReady(P));
    await run('readyState', (a) => a.readyState(P));
    await run('yours', (a) => a.yours(P, 20));
    await run('yoursCut', (a) => yoursCut(a, P, 20));
    await run('yoursPast', (a) => yoursPast(a, P, 20));
    await run('currentWait', (a) => a.currentWait(P));
    expect(await run('beginWait', (a) => a.beginWait({ id: idOf(92), project: P, seconds: 10, from: '2026-12-03T10:10:00Z', shown: 60 }))).toBe('ok');
    await run('pendingWait', (a) => a.pendingWait(P, idOf(92)));
    expect(await run('useWait busy', (a) => a.useWait(idOf(92), ASSERTION, ago(0)))).toBe('busy');
    expect(await run('withdraw stored', (a) => a.withdraw(P, inside.id, ago(0)))).toBe('withdrawn');
    expect(await run('withdraw again', (a) => a.withdraw(P, inside.id, ago(0)))).toBe('withdrawn');
    expect(await run('withdraw held', (a) => a.withdraw(P, past.id, ago(0)))).toBe('held');
    expect(await run('useWait', (a) => a.useWait(idOf(92), ASSERTION, ago(0)))).toBe('ok');
    expect(await run('setLonger', (a) => a.setLonger(P, idOf(93), 30, 10))).toBe('ok');
    await w.kept(14, 5);
    expect(await run('setLonger busy', (a) => a.setLonger(P, idOf(94), 60, 30))).toBe('busy');
    await run('beginSwitch', (a) => a.beginSwitch({ id: idOf(95), project: P, to: 'on', deviceKey: null, from: '2026-12-03T10:10:00Z' }));
    await run('pendingSwitch', (a) => a.pendingSwitch(P, idOf(95)));
    expect(await run('useSwitch', (a) => a.useSwitch(idOf(95), ASSERTION, ago(0)))).toBe('ok');
    await run('switchOf', (a) => a.switchOf(P, idOf(95)));
    await run('currentMode', (a) => a.currentMode(P));
    expect(await run('putReceipts', (a) => a.putReceipts(P, [{ id: past.id, state: 'picked-up', commit: null, reason: null }], ago(0)))).toBe(1);
    await run('setChallenge', (a) => a.setChallenge(P, challenge, ago(0)));
    expect(await run('takeChallenge', (a) => a.takeChallenge(P, ago(0)))).toBe(challenge);
    await run('putPendingKey', (a) => a.putPendingKey(P, spki, ch.trust.fingerprint, ago(0)));
    await run('pendingKey', (a) => a.pendingKey(P));
    await run('pendingSince session', (a) => a.pendingSince('session', P, FROM));
    await run('pendingSince switch', (a) => a.pendingSince('switch', P, FROM));
    // One unstarted session and one unused switch, so that both deletes run.
    await storeOver(w.db).beginSession({ id: idOf(96), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: ago(0) });
    await storeOver(w.db).beginSwitch({ id: idOf(97), project: P, to: 'on', deviceKey: null, from: '2026-12-03T10:10:00Z' });
    expect(await run('forgetBegun', (a) => a.forgetBegun(ago(-86_400)))).toBe(2);
    expect(await run('forgetIssued', (a) => a.forgetIssued(ago(-86_400)))).toBeGreaterThan(0);

    // Every method the store had before the table of releases was called.
    const added = ['release', 'releasedOf', 'canRelease'];
    expect(Object.keys(w.store()).filter((m) => !added.includes(m) && !called.has(m))).toEqual([]);
    return got;
  }

  it('without the table, every statement the store runs has the text it had before', async () => {
    const got = await everyCall(world({ releases: false }));
    expect(Object.fromEntries(got.map(([label, c]) => [label, `${c.statements} ${c.hash}`]))).toEqual(RECORDED);
  });

  it('no query more: with the table each call makes as many D1 calls, and prepares as many statements, as without it', async () => {
    const counts = (got: Awaited<ReturnType<typeof everyCall>>) => got.map(([label, c]) => `${label}: ${c.statements} statements, ${c.calls} calls`);
    const without = counts(await everyCall(world({ releases: false })));
    expect(counts(await everyCall(world()))).toEqual(without);
  });

  // The scan of the source's statements knows this table too; here its statements are looked at as prepared.
  it('over the table, every statement that reads or writes releases also names the project', async () => {
    const w = world();
    await everyCall(w);
    await w.store().release(P, idOf(13));
    await w.store().releasedOf(P, [idOf(13)]);
    const touching = w.log.filter((sql) => /\b(?:FROM|INTO)\s+releases\b/.test(sql));
    expect(touching.filter((sql) => !/\bproject\s*(=|IS\b|IN\b)/.test(sql))).toEqual([]);
    // Both statements of the table's own are among them.
    expect(touching.some((sql) => sql.startsWith('INSERT INTO releases '))).toBe(true);
    expect(touching.some((sql) => sql.startsWith('SELECT l.answer FROM releases l '))).toBe(true);
  });
});

describe('a store whose table of releases has the wrong shape', () => {
  it('does not hold: nothing is released and nothing is read', async () => {
    const w = world();
    const past = await w.kept(10, 120);
    const inside = await w.kept(11, 5);
    expect((await waiting(w.store)).ready).toEqual([past.id]);
    w.raw.exec('ALTER TABLE releases ADD COLUMN extra TEXT');
    expect(await w.store().release(P, inside.id)).toBe('guard');
    expect(await w.store().canRelease(P)).toBe(false);
    expect(await w.store().releasedOf(P, [inside.id])).toEqual(new Set());
    expect(await waiting(w.store)).toEqual({ ready: [], sessions: [], count: 0, state: { n: 0, nextAt: null } });
    expect(w.releases()).toEqual([]);
    expect(d1Calls(w.db)).toBeGreaterThan(0);
  });
});
