import { base64urlEncode } from '../../format/contract.js';
import { CHALLENGE_MAX_MS, d1AnswerStore } from '../src/answers-store.ts';
import type { AnswerStore, Reverify } from '../src/answers-store.ts';
import type { D1Like } from '../src/store.ts';
import { answersD1 } from './answers-d1.ts';

const P = 'example-project';
const SPKI_A =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA';
const SPKI_Z = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE' + 'A'.repeat(86);
const FP = 'cvmlefwxx7jt253vyrk5';
const C32 = base64urlEncode(new Uint8Array(32).fill(7));
const T0 = '2026-12-03T10:00:00.000Z';
const T10 = '2026-12-03T10:10:00.000Z';
const T10_1 = '2026-12-03T10:10:00.001Z';

const NO_CHAIN: Reverify = { key: null, chain: async () => false };

function world(opts: { answers?: boolean } = {}) {
  const t = answersD1(opts);
  const store: AnswerStore = d1AnswerStore(t.db, NO_CHAIN);
  return { ...t, store };
}
type World = ReturnType<typeof world>;

interface PendingRow { project: string; challenge: unknown; challenge_at: unknown; spki: unknown; fingerprint: unknown; at: unknown }
/** The stored row of a project, which must exist: a missing row fails here on its own assertion. */
function row(w: World, project = P): PendingRow {
  const r = w.raw.prepare('SELECT * FROM pending_key WHERE project = ?').get(project);
  expect(r, 'pending_key row').toBeDefined();
  return r as unknown as PendingRow;
}
const rows = (w: World): number => Number((w.raw.prepare('SELECT COUNT(*) AS n FROM pending_key').get() as { n: number }).n);
const issuedCount = (w: World): number => Number((w.raw.prepare('SELECT COUNT(*) AS n FROM issued').get() as { n: number }).n);
const addIssued = (w: World, id: string, at: string) =>
  w.raw
    .prepare('INSERT INTO issued (answer, project, item, day, built_from, issued_at, used_at) VALUES (?, ?, ?, ?, ?, ?, NULL)')
    .run(id, P, 'q-1', '2026-12-03', 'a'.repeat(40), at);
const writes = (w: World): string[] => w.log.filter((s) => /^\s*(INSERT|UPDATE|DELETE)/i.test(s));
/** A D1 whose every call throws. */
const throwing = (): D1Like => ({
  prepare() {
    throw new Error('boom');
  },
  batch: async () => {
    throw new Error('boom');
  },
});

describe('the challenge', () => {
  it('a challenge is taken once, inside its time', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    expect(row(w).challenge).toBe(C32);
    expect(row(w).challenge_at).toBe(T0);
    expect(await w.store.takeChallenge(P, T10)).toBe(C32);
    expect(await w.store.takeChallenge(P, T10)).toBeNull();
    expect(row(w).challenge).toBeNull();
    expect(row(w).challenge_at).toBeNull();
  });

  it('a challenge past its time is refused and cleared', async () => {
    expect(CHALLENGE_MAX_MS).toBe(600_000);
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    expect(await w.store.takeChallenge(P, T10_1)).toBeNull();
    expect(row(w).challenge).toBeNull();
    expect(row(w).challenge_at).toBeNull();
  });

  it('a challenge taken at the very start of its wait is given', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    expect(await w.store.takeChallenge(P, T0)).toBe(C32);
  });

  it('a misshapen challenge is not kept', async () => {
    const w = world();
    const good = C32;
    const lastCharChanged = good.slice(0, 42) + (good[42] === '_' ? '-' : '_');
    for (const bad of [good.slice(0, 42), good + 'A', good + '=', 'A'.repeat(42) + '=', 'A'.repeat(43) + '=', `${good.slice(0, 42)}+`, lastCharChanged, '', 5, null, undefined, {}, [good]]) {
      await w.store.setChallenge(P, bad as string, T0);
      expect(rows(w), String(bad)).toBe(0);
    }
    expect(writes(w)).toEqual([]);
  });

  it('a misshapen project or time keeps no challenge', async () => {
    const w = world();
    for (const [p, n] of [['Bad Project', T0], ['', T0], [P, '2026-12-03T10:00:00Z'], [P, '2026-12-03'], [P, 5], [5, T0]] as [unknown, unknown][]) {
      await w.store.setChallenge(p as string, C32, n as string);
      expect(rows(w), `${String(p)} ${String(n)}`).toBe(0);
    }
  });

  it('a new challenge replaces the old one, and is kept for its own project', async () => {
    const w = world();
    const other = base64urlEncode(new Uint8Array(32).fill(9));
    await w.store.setChallenge(P, C32, T0);
    await w.store.setChallenge('other-project', other, T0);
    await w.store.setChallenge(P, other, '2026-12-03T10:05:00.000Z');
    expect(row(w).challenge).toBe(other);
    expect(row(w).challenge_at).toBe('2026-12-03T10:05:00.000Z');
    expect(await w.store.takeChallenge(P, '2026-12-03T10:05:00.000Z')).toBe(other);
    expect(row(w, 'other-project').challenge).toBe(other);
    expect(await w.store.takeChallenge('other-project', T10)).toBe(other);
  });

  it('a project with no challenge gets null and nothing is written', async () => {
    const w = world();
    expect(await w.store.takeChallenge(P, T10)).toBeNull();
    expect(rows(w)).toBe(0);
    expect(writes(w)).toEqual([]);
  });

  it('a row stored under a project name of the wrong shape is never given', async () => {
    const w = world();
    w.raw.prepare('INSERT INTO pending_key (project, challenge, challenge_at, spki, fingerprint, at) VALUES (?, ?, ?, ?, ?, ?)').run('Bad Project', C32, T0, SPKI_A, FP, T0);
    expect(await w.store.takeChallenge('Bad Project', T10)).toBeNull();
    expect(await w.store.pendingKey('Bad Project')).toBeNull();
    expect(row(w, 'Bad Project').challenge).toBe(C32);
  });

  it('a stored challenge of the wrong shape, or from the future, is not given', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    w.raw.prepare('UPDATE pending_key SET challenge = ? WHERE project = ?').run(C32.slice(0, 42), P);
    expect(await w.store.takeChallenge(P, T10)).toBeNull();
    expect(row(w).challenge).toBeNull();
    expect(row(w).challenge_at).toBeNull();

    await w.store.setChallenge(P, C32, T0);
    w.raw.prepare('UPDATE pending_key SET challenge_at = ? WHERE project = ?').run('2026-12-03T10:20:00.000Z', P);
    expect(await w.store.takeChallenge(P, T10)).toBeNull();
    expect(row(w).challenge).toBeNull();
    expect(row(w).challenge_at).toBeNull();
  });

  it('a stored challenge that is not the canonical text of 32 bytes is not given, and is cleared', async () => {
    const w = world();
    const off = C32.slice(0, 42) + (C32[42] === '_' ? '-' : '_');
    for (const bad of [off, C32 + 'A', C32 + '=', 'A'.repeat(42) + '=', `${C32.slice(0, 42)}+`]) {
      await w.store.setChallenge(P, C32, T0);
      w.raw.prepare('UPDATE pending_key SET challenge = ? WHERE project = ?').run(bad, P);
      expect(await w.store.takeChallenge(P, T10), bad).toBeNull();
      expect(row(w).challenge, bad).toBeNull();
    }
  });

  it('a stored challenge that is a blob is never given, and the next set overwrites it', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    w.raw.prepare('UPDATE pending_key SET challenge = ? WHERE project = ?').run(new Uint8Array(43).fill(65), P);
    expect(await w.store.takeChallenge(P, T10)).toBeNull();
    await w.store.setChallenge(P, C32, T0);
    expect(await w.store.takeChallenge(P, T10)).toBe(C32);
  });

  it('a stored time that is not a time is not given, and is cleared', async () => {
    const w = world();
    for (const bad of ['2026-13-03T10:00:00.000Z', '2026-12-03T10:00:99.000Z', '2026-12-03T10:00:00Z', '2026-12-03T10:00:00.000+01:00', 'soon', '']) {
      await w.store.setChallenge(P, C32, T0);
      w.raw.prepare('UPDATE pending_key SET challenge_at = ? WHERE project = ?').run(bad, P);
      expect(await w.store.takeChallenge(P, T10), bad).toBeNull();
      expect(row(w).challenge, bad).toBeNull();
    }
    await w.store.setChallenge(P, C32, T0);
    w.raw.prepare('UPDATE pending_key SET challenge_at = NULL WHERE project = ?').run(P);
    expect(await w.store.takeChallenge(P, T10)).toBeNull();
    expect(row(w).challenge).toBeNull();
  });

  it('a time now that is not a time gives nothing, and the challenge is cleared', async () => {
    const w = world();
    for (const bad of ['2026-13-03T10:00:00.000Z', '2026-12-03T10:00:00Z', 5, null, undefined]) {
      await w.store.setChallenge(P, C32, T0);
      expect(await w.store.takeChallenge(P, bad as string), String(bad)).toBeNull();
      expect(row(w).challenge, String(bad)).toBeNull();
    }
  });

  it('a challenge set again after a take is taken again, once', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    expect(await w.store.takeChallenge(P, T10)).toBe(C32);
    await w.store.setChallenge(P, C32, T10);
    expect(await w.store.takeChallenge(P, T10)).toBe(C32);
    expect(await w.store.takeChallenge(P, T10)).toBeNull();
  });

  it('two takes together: exactly one gets the challenge', async () => {
    for (let n = 0; n < 5; n++) {
      const w = world();
      await w.store.setChallenge(P, C32, T0);
      const out = await Promise.all([w.store.takeChallenge(P, T10), w.store.takeChallenge(P, T10)]);
      expect(out.filter((x) => x === C32)).toHaveLength(1);
      expect(out.filter((x) => x === null)).toHaveLength(1);
    }
  });

  it('two takes that both read the challenge before either clears it: exactly one gets it', async () => {
    const t = answersD1();
    let reads = 0;
    let release: () => void = () => {};
    const both = new Promise<void>((r) => (release = r));
    // Every read of the pending row waits until two reads have been made, so the two takes interleave at the worst point.
    const gated: D1Like = {
      batch: (s) => t.db.batch(s),
      prepare(sql: string) {
        const p = t.db.prepare(sql);
        if (!/FROM pending_key/i.test(sql) || /^\s*SELECT 1/i.test(sql)) return p;
        return {
          bind(...v: unknown[]) {
            const b = p.bind(...v);
            return {
              ...b,
              async first<T>() {
                const r = await b.first<T>();
                if (++reads >= 2) release();
                await both;
                return r;
              },
            } as typeof b;
          },
        } as typeof p;
      },
    };
    const store = d1AnswerStore(gated, NO_CHAIN);
    await store.setChallenge(P, C32, T0);
    const out = await Promise.all([store.takeChallenge(P, T10), store.takeChallenge(P, T10)]);
    expect(reads).toBe(2);
    expect(out.filter((x) => x === C32)).toHaveLength(1);
    expect(out.filter((x) => x === null)).toHaveLength(1);
  });

  it('a take whose clearing did not change a row of its own gives nothing', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    // A D1 that runs the clearing ahead of the take's own, as another take would.
    const racing: D1Like = {
      prepare: (sql) => w.db.prepare(sql),
      batch: async (s) => {
        w.raw.prepare('UPDATE pending_key SET challenge = NULL, challenge_at = NULL WHERE project = ?').run(P);
        return w.db.batch(s);
      },
    };
    expect(await d1AnswerStore(racing, NO_CHAIN).takeChallenge(P, T10)).toBeNull();
  });

  it('the clearing is one batch with the guard: a refused or odd batch result gives nothing', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    const odd = (out: (real: unknown[]) => unknown): D1Like => ({
      prepare: (sql) => w.db.prepare(sql),
      batch: async (s) => out(await w.db.batch(s)) as never,
    });
    for (const f of [() => [], () => null, (r: unknown[]) => r.slice(1), (r: unknown[]) => [...r, ...r]]) {
      await w.store.setChallenge(P, C32, T0);
      expect(await d1AnswerStore(odd(f), NO_CHAIN).takeChallenge(P, T10)).toBeNull();
    }
  });
});

describe('the pending key', () => {
  it('the pending key is exactly 122 characters of one P-256 key', async () => {
    const w = world();
    expect(SPKI_A).toHaveLength(122);
    await w.store.putPendingKey(P, SPKI_A, FP, T0);
    const k = await w.store.pendingKey(P);
    expect(k).toEqual({ spki: SPKI_A, fingerprint: FP, at: T0 });
    expect(k?.spki.length).toBe(122);
    expect(row(w).spki).toBe(SPKI_A);
    expect(row(w).fingerprint).toBe(FP);
    expect(row(w).at).toBe(T0);
  });

  it('nothing is kept for a key or a fingerprint of another shape', async () => {
    const w = world();
    const hybrid = SPKI_A.slice(0, 35) + 'G' + SPKI_A.slice(36);
    expect(SPKI_A[35]).toBe('E');
    const unusedBits = SPKI_A.slice(0, 121) + 'B';
    for (const spki of [SPKI_A.slice(0, 121), SPKI_A + 'A', hybrid, SPKI_A + '==', SPKI_A.slice(0, 120) + '==', unusedBits, SPKI_A.replace('_', '/'), '', 5, null, undefined, {}, [SPKI_A]]) {
      await w.store.putPendingKey(P, spki as string, FP, T0);
      expect(rows(w), String(spki)).toBe(0);
    }
    for (const fp of [FP.toUpperCase(), FP.slice(0, 19), FP + 'a', FP.slice(0, 19) + '1', FP.slice(0, 19) + '=', '', 5, null, undefined]) {
      await w.store.putPendingKey(P, SPKI_A, fp as string, T0);
      expect(rows(w), String(fp)).toBe(0);
    }
    for (const [p, n] of [['Bad Project', T0], [P, '2026-12-03T10:00:00Z'], [P, 5], [5, T0]] as [unknown, unknown][]) {
      await w.store.putPendingKey(p as string, SPKI_A, FP, n as string);
      expect(rows(w), `${String(p)} ${String(n)}`).toBe(0);
    }
    expect(writes(w)).toEqual([]);
    expect(await w.store.pendingKey(P)).toBeNull();
  });

  it('a second key replaces the first, and the challenge is left as it is', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    await w.store.putPendingKey(P, SPKI_A, FP, T0);
    expect(row(w).challenge).toBe(C32);
    expect(row(w).challenge_at).toBe(T0);
    await w.store.putPendingKey(P, SPKI_Z, 'cyj643p4n3uyufhmqg2b', T10);
    expect(await w.store.pendingKey(P)).toEqual({ spki: SPKI_Z, fingerprint: 'cyj643p4n3uyufhmqg2b', at: T10 });
    expect(row(w).challenge).toBe(C32);
    expect(await w.store.takeChallenge(P, T10)).toBe(C32);
    expect(await w.store.pendingKey(P)).toEqual({ spki: SPKI_Z, fingerprint: 'cyj643p4n3uyufhmqg2b', at: T10 });
  });

  it('a challenge set after the key leaves the key as it is', async () => {
    const w = world();
    await w.store.putPendingKey(P, SPKI_A, FP, T0);
    await w.store.setChallenge(P, C32, T10);
    expect(await w.store.pendingKey(P)).toEqual({ spki: SPKI_A, fingerprint: FP, at: T0 });
  });

  it('the pending key is of its own project only', async () => {
    const w = world();
    await w.store.putPendingKey(P, SPKI_A, FP, T0);
    expect(await w.store.pendingKey('other-project')).toBeNull();
    expect(await w.store.pendingKey('Bad Project')).toBeNull();
    expect(await w.store.pendingKey(5 as unknown as string)).toBeNull();
  });

  it('a stored pending key of the wrong shape is no key', async () => {
    const w = world();
    await w.store.putPendingKey(P, SPKI_A, FP, T0);
    const set = (col: string, v: unknown) => w.raw.prepare(`UPDATE pending_key SET ${col} = ? WHERE project = ?`).run(v as string | null, P);
    expect(await w.store.pendingKey(P)).not.toBeNull();
    set('spki', SPKI_A.slice(0, 121));
    expect(await w.store.pendingKey(P)).toBeNull();
    set('spki', SPKI_A.slice(0, 35) + 'G' + SPKI_A.slice(36));
    expect(await w.store.pendingKey(P)).toBeNull();
    set('spki', SPKI_A.slice(0, 121) + 'B');
    expect(await w.store.pendingKey(P)).toBeNull();
    set('spki', null);
    expect(await w.store.pendingKey(P)).toBeNull();
    set('spki', SPKI_A);
    set('fingerprint', FP.toUpperCase());
    expect(await w.store.pendingKey(P)).toBeNull();
    set('fingerprint', null);
    expect(await w.store.pendingKey(P)).toBeNull();
    set('fingerprint', 7);
    expect(await w.store.pendingKey(P)).toBeNull();
    set('fingerprint', FP);
    set('at', '2026-12-03T10:00:00Z');
    expect(await w.store.pendingKey(P)).toBeNull();
    set('at', null);
    expect(await w.store.pendingKey(P)).toBeNull();
    set('at', T0);
    expect(await w.store.pendingKey(P)).toEqual({ spki: SPKI_A, fingerprint: FP, at: T0 });
  });

  it('R7: a stored fingerprint that is not its key\'s is served as stored', async () => {
    const w = world();
    // SPKI_A's own fingerprint is FP; the store checks the fingerprint's shape only, and the reader works it out from the key.
    await w.store.putPendingKey(P, SPKI_A, 'cyj643p4n3uyufhmqg2b', T0);
    expect(await w.store.pendingKey(P)).toEqual({ spki: SPKI_A, fingerprint: 'cyj643p4n3uyufhmqg2b', at: T0 });
  });

  it('a row with a challenge and no key is no key', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    expect(await w.store.pendingKey(P)).toBeNull();
  });

  it('the answer is a copy: changing it changes no later answer', async () => {
    const w = world();
    await w.store.putPendingKey(P, SPKI_A, FP, T0);
    const k = await w.store.pendingKey(P);
    (k as { at: string }).at = 'changed';
    expect(await w.store.pendingKey(P)).toEqual({ spki: SPKI_A, fingerprint: FP, at: T0 });
  });
});

describe('old ids', () => {
  it('old ids are forgotten, the edge kept', async () => {
    const w = world();
    addIssued(w, 'a'.repeat(32), '2026-11-26T09:59:59.999Z');
    addIssued(w, 'b'.repeat(32), '2026-11-26T10:00:00.000Z');
    expect(await w.store.forgetIssued('2026-11-26T10:00:00.000Z')).toBe(1);
    expect(issuedCount(w)).toBe(1);
    expect((w.raw.prepare('SELECT answer FROM issued').get() as { answer: string }).answer).toBe('b'.repeat(32));
    expect(await w.store.forgetIssued('2026-11-26T10:00:00.000Z')).toBe(0);
    expect(issuedCount(w)).toBe(1);
  });

  it('every id before the edge is counted', async () => {
    const w = world();
    for (let i = 0; i < 5; i++) addIssued(w, String(i).repeat(32), `2026-11-2${i}T10:00:00.000Z`);
    expect(await w.store.forgetIssued('2026-11-23T10:00:00.000Z')).toBe(3);
    expect(issuedCount(w)).toBe(2);
  });

  it('a before that is not a time forgets nothing', async () => {
    const w = world();
    addIssued(w, 'a'.repeat(32), '2026-11-01T00:00:00.000Z');
    for (const bad of ['2026-11-26', '2026-11-26T10:00:00Z', '9999', '', 5, null, undefined, {}]) {
      expect(await w.store.forgetIssued(bad as string), String(bad)).toBe(0);
    }
    expect(issuedCount(w)).toBe(1);
    expect(writes(w)).toEqual([]);
  });
});

describe('with no answering tables, or a store that fails', () => {
  it('no answering tables, no reads', async () => {
    const MASTER = /sqlite_master/;
    for (const call of [
      (s: AnswerStore) => s.takeChallenge(P, T10),
      (s: AnswerStore) => s.pendingKey(P),
      (s: AnswerStore) => s.forgetIssued(T10),
      (s: AnswerStore) => s.setChallenge(P, C32, T0),
      (s: AnswerStore) => s.putPendingKey(P, SPKI_A, FP, T0),
    ]) {
      const w = world({ answers: false });
      const out = await call(w.store);
      expect([null, 0, undefined]).toContainEqual(out);
      expect(w.log).toHaveLength(1);
      expect(w.log[0]).toMatch(MASTER);
    }
    const w = world({ answers: false });
    expect(await w.store.takeChallenge(P, T10)).toBeNull();
    expect(await w.store.pendingKey(P)).toBeNull();
    expect(await w.store.forgetIssued(T10)).toBe(0);
    expect(w.log).toHaveLength(3);
    expect(w.log.every((s) => MASTER.test(s))).toBe(true);
  });

  it('a store with a trigger on a new table gives nothing', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    await w.store.putPendingKey(P, SPKI_A, FP, T0);
    addIssued(w, 'a'.repeat(32), '2026-11-01T00:00:00.000Z');
    w.raw.exec('CREATE TRIGGER t AFTER UPDATE ON pending_key BEGIN SELECT 1; END');
    expect(await w.store.takeChallenge(P, T10)).toBeNull();
    expect(await w.store.pendingKey(P)).toBeNull();
    expect(await w.store.forgetIssued(T10)).toBe(0);
    expect(row(w).challenge).toBe(C32);
    expect(issuedCount(w)).toBe(1);
  });

  it('a trigger made between the check and the batch is caught in the batch', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    const late: D1Like = {
      prepare: (sql) => w.db.prepare(sql),
      batch: async (s) => {
        w.raw.exec('CREATE TEMP TRIGGER late AFTER UPDATE ON pending_key BEGIN SELECT 1; END');
        return w.db.batch(s);
      },
    };
    expect(await d1AnswerStore(late, NO_CHAIN).takeChallenge(P, T10)).toBeNull();
  });

  it('the guard is in the batch: a trigger that lives only while the batch runs is caught', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    addIssued(w, 'a'.repeat(32), '2026-11-01T00:00:00.000Z');
    // The stand-in keeps the real batch's result list, so only the guard's place differs: a check made before or after the
    // batch would find the schema clean.
    const passing = (trigger: string): D1Like => ({
      prepare: (sql) => w.db.prepare(sql),
      batch: async (s) => {
        w.raw.exec(trigger);
        try {
          return await w.db.batch(s);
        } finally {
          w.raw.exec('DROP TRIGGER late');
        }
      },
    });
    const onPending = d1AnswerStore(passing('CREATE TEMP TRIGGER late AFTER UPDATE ON pending_key BEGIN SELECT 1; END'), NO_CHAIN);
    expect(await onPending.takeChallenge(P, T10)).toBeNull();
    const onIssued = d1AnswerStore(passing('CREATE TEMP TRIGGER late AFTER DELETE ON issued BEGIN SELECT 1; END'), NO_CHAIN);
    expect(await onIssued.forgetIssued(T10)).toBe(0);
  });

  it('a D1 that throws gives the refusing answer and throws out nothing', async () => {
    const s = d1AnswerStore(throwing(), NO_CHAIN);
    expect(await s.takeChallenge(P, T10)).toBeNull();
    expect(await s.pendingKey(P)).toBeNull();
    expect(await s.forgetIssued(T10)).toBe(0);
    expect(await s.setChallenge(P, C32, T0)).toBeUndefined();
    expect(await s.putPendingKey(P, SPKI_A, FP, T0)).toBeUndefined();
  });

  it('a D1 that throws only in its batch gives the refusing answer', async () => {
    const w = world();
    await w.store.setChallenge(P, C32, T0);
    addIssued(w, 'a'.repeat(32), '2026-11-01T00:00:00.000Z');
    const s = d1AnswerStore(
      {
        prepare: (sql) => w.db.prepare(sql),
        batch: async () => {
          throw new Error('boom');
        },
      },
      NO_CHAIN,
    );
    expect(await s.takeChallenge(P, T10)).toBeNull();
    expect(await s.forgetIssued(T10)).toBe(0);
    await s.setChallenge(P, C32, T10);
    await s.putPendingKey(P, SPKI_A, FP, T10);
    expect(row(w).challenge_at).toBe(T0);
    expect(row(w).spki).toBeNull();
  });

  it('a forget whose delete changed another number of rows than were counted gives 0', async () => {
    const w = world();
    addIssued(w, 'a'.repeat(32), '2026-11-01T00:00:00.000Z');
    const racing: D1Like = {
      prepare: (sql) => w.db.prepare(sql),
      batch: async (s) => {
        addIssued(w, 'b'.repeat(32), '2026-11-01T00:00:01.000Z');
        return w.db.batch(s);
      },
    };
    expect(await d1AnswerStore(racing, NO_CHAIN).forgetIssued(T10)).toBe(0);
  });
});
