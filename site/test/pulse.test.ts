import { DatabaseSync } from 'node:sqlite';
import { bump, holdUntil, macSeen, markSeen, readSeq, wakeOf } from '../src/pulse.ts';
import type { D1Like } from '../src/store.ts';
import { answersD1 } from './answers-d1.ts';

const PULSE =
  'CREATE TABLE IF NOT EXISTS pulse (project TEXT PRIMARY KEY, mac_seq INTEGER NOT NULL DEFAULT 0, page_seq INTEGER NOT NULL DEFAULT 0, mac_seen_at TEXT, wake TEXT);';

function withPulse() {
  const made = answersD1();
  made.raw.exec(PULSE);
  return made;
}

type Counters = { mac_seq: number; page_seq: number; mac_seen_at: string | null; wake: string | null };
function row(raw: DatabaseSync, project: string): Counters | undefined {
  const r = raw.prepare('SELECT mac_seq, page_seq, mac_seen_at, wake FROM pulse WHERE project = ?').get(project);
  return r === undefined ? undefined : ({ ...r } as Counters);
}

describe('bump', () => {
  it('creates the row, then adds one to the counter it names', async () => {
    const { db, raw } = withPulse();
    expect(row(raw, 'example-project')).toBeUndefined();
    await bump(db, 'example-project', 'mac');
    expect(row(raw, 'example-project')).toMatchObject({ mac_seq: 1, page_seq: 0 });
    await bump(db, 'example-project', 'mac');
    expect(row(raw, 'example-project')).toMatchObject({ mac_seq: 2, page_seq: 0 });
    await bump(db, 'example-project', 'page');
    expect(row(raw, 'example-project')).toMatchObject({ mac_seq: 2, page_seq: 1 });
    await bump(db, 'example-project', 'both');
    expect(row(raw, 'example-project')).toMatchObject({ mac_seq: 3, page_seq: 2 });
  });

  it('creates the row with the page counter alone, and with both', async () => {
    const a = withPulse();
    await bump(a.db, 'example-project', 'page');
    expect(row(a.raw, 'example-project')).toMatchObject({ mac_seq: 0, page_seq: 1 });
    const b = withPulse();
    await bump(b.db, 'example-project', 'both');
    expect(row(b.raw, 'example-project')).toMatchObject({ mac_seq: 1, page_seq: 1 });
  });

  it('keeps one row for each project', async () => {
    const { db, raw } = withPulse();
    await bump(db, 'project-a', 'mac');
    await bump(db, 'project-b', 'page');
    expect(row(raw, 'project-a')).toMatchObject({ mac_seq: 1, page_seq: 0 });
    expect(row(raw, 'project-b')).toMatchObject({ mac_seq: 0, page_seq: 1 });
  });

  it('is one upsert statement', async () => {
    const { db, log } = withPulse();
    log.length = 0;
    await bump(db, 'example-project', 'both');
    expect(log).toEqual([
      'INSERT INTO pulse (project, mac_seq, page_seq) VALUES (?, ?, ?) ON CONFLICT(project) DO UPDATE SET mac_seq = mac_seq + excluded.mac_seq, page_seq = page_seq + excluded.page_seq',
    ]);
  });

  it('resolves without throwing on a database without pulse, and logs with no values', async () => {
    const { db } = answersD1();
    const spies = (['error', 'warn', 'log', 'info'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      await expect(bump(db, 'example-project', 'mac')).resolves.toBeUndefined();
      const calls = spies.flatMap((s) => s.mock.calls);
      expect(calls).toEqual([['pulse: bump failed']]);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  it('resolves without throwing when the store throws or rejects', async () => {
    const throwing: D1Like = {
      prepare() {
        throw new Error('boom');
      },
      batch: () => Promise.reject(new Error('boom')),
    };
    const rejecting: D1Like = {
      prepare: () => ({
        bind: () => ({
          run: () => Promise.reject(new Error('boom')),
          all: () => Promise.reject(new Error('boom')),
          first: () => Promise.reject(new Error('boom')),
        }),
      }),
      batch: () => Promise.reject(new Error('boom')),
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(bump(throwing, 'example-project', 'both')).resolves.toBeUndefined();
      await expect(bump(rejecting, 'example-project', 'page')).resolves.toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('readSeq', () => {
  it('gives zero when there is no row', async () => {
    const { db } = withPulse();
    expect(await readSeq(db, 'example-project', 'mac')).toEqual({ ok: true, seq: 0 });
    expect(await readSeq(db, 'example-project', 'page')).toEqual({ ok: true, seq: 0 });
  });

  it('reads the counter it names, with one keyed one-row select', async () => {
    const { db, log } = withPulse();
    await bump(db, 'example-project', 'mac');
    await bump(db, 'example-project', 'mac');
    await bump(db, 'example-project', 'page');
    log.length = 0;
    expect(await readSeq(db, 'example-project', 'mac')).toEqual({ ok: true, seq: 2 });
    expect(await readSeq(db, 'example-project', 'page')).toEqual({ ok: true, seq: 1 });
    expect(log).toEqual(['SELECT mac_seq FROM pulse WHERE project = ?', 'SELECT page_seq FROM pulse WHERE project = ?']);
  });

  it('says missing when the table is absent', async () => {
    const { db } = answersD1();
    expect(await readSeq(db, 'example-project', 'mac')).toEqual({ ok: false, missing: true });
  });

  it('says not missing for a table whose name only starts with pulse', async () => {
    const old: D1Like = {
      prepare: () => ({
        bind: () => ({
          run: () => Promise.reject(new Error('no such table: pulse_old')),
          all: () => Promise.reject(new Error('no such table: pulse_old')),
          first: () => Promise.reject(new Error('no such table: pulse_old')),
        }),
      }),
      batch: () => Promise.reject(new Error('x')),
    };
    expect(await readSeq(old, 'example-project', 'mac')).toEqual({ ok: false, missing: false });
    expect(await readSeq(old, 'example-project', 'page')).toEqual({ ok: false, missing: false });
  });

  it('says not missing when the stored value is not a number', async () => {
    const { db, raw } = withPulse();
    raw.prepare("INSERT INTO pulse (project, mac_seq, page_seq) VALUES ('example-project', 'abc', 'abc')").run();
    expect(await readSeq(db, 'example-project', 'mac')).toEqual({ ok: false, missing: false });
    expect(await readSeq(db, 'example-project', 'page')).toEqual({ ok: false, missing: false });
  });

  it('says not missing on any other error', async () => {
    const throwing: D1Like = {
      prepare() {
        throw new Error('network lost');
      },
      batch: () => Promise.reject(new Error('network lost')),
    };
    expect(await readSeq(throwing, 'example-project', 'page')).toEqual({ ok: false, missing: false });
    const rejecting: D1Like = {
      prepare: () => ({
        bind: () => ({
          run: () => Promise.reject(new Error('D1_ERROR: no such table: other')),
          all: () => Promise.reject(new Error('D1_ERROR: no such table: other')),
          first: () => Promise.reject(new Error('D1_ERROR: no such table: other')),
        }),
      }),
      batch: () => Promise.reject(new Error('x')),
    };
    expect(await readSeq(rejecting, 'example-project', 'mac')).toEqual({ ok: false, missing: false });
  });
});

describe('markSeen and macSeen', () => {
  it('writes mac_seen_at and wake, and macSeen reads them', async () => {
    const { db, raw } = withPulse();
    expect(await macSeen(db, 'example-project')).toBeNull();
    await markSeen(db, 'example-project', '2026-12-09T10:00:00.000Z', 'on');
    expect(row(raw, 'example-project')).toEqual({ mac_seq: 0, page_seq: 0, mac_seen_at: '2026-12-09T10:00:00.000Z', wake: 'on' });
    expect(await macSeen(db, 'example-project')).toEqual({ seenAt: '2026-12-09T10:00:00.000Z', wake: 'on' });
    await markSeen(db, 'example-project', '2026-12-09T10:01:00.000Z', 'unloaded');
    expect(await macSeen(db, 'example-project')).toEqual({ seenAt: '2026-12-09T10:01:00.000Z', wake: 'unloaded' });
  });

  it('leaves both counters alone, and is not undone by a bump', async () => {
    const { db, raw } = withPulse();
    await bump(db, 'example-project', 'both');
    await markSeen(db, 'example-project', '2026-12-09T10:00:00.000Z', 'off');
    expect(row(raw, 'example-project')).toMatchObject({ mac_seq: 1, page_seq: 1, wake: 'off' });
    await bump(db, 'example-project', 'mac');
    expect(await macSeen(db, 'example-project')).toEqual({ seenAt: '2026-12-09T10:00:00.000Z', wake: 'off' });
  });

  it('is null for a row that no Mac has marked', async () => {
    const { db } = withPulse();
    await bump(db, 'example-project', 'mac');
    expect(await macSeen(db, 'example-project')).toBeNull();
  });

  it('reads a stored word that is not one of the five as unknown', async () => {
    const { db, raw } = withPulse();
    raw.prepare("INSERT INTO pulse (project, mac_seen_at, wake) VALUES ('example-project', '2026-12-09T10:00:00.000Z', 'ON ')").run();
    expect(await macSeen(db, 'example-project')).toEqual({ seenAt: '2026-12-09T10:00:00.000Z', wake: 'unknown' });
  });

  it('gives null on a database without pulse', async () => {
    const { db } = answersD1();
    expect(await macSeen(db, 'example-project')).toBeNull();
  });

  it('never throws, on a database without pulse or one that throws', async () => {
    const { db } = answersD1();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(markSeen(db, 'example-project', '2026-12-09T10:00:00.000Z', 'on')).resolves.toBeUndefined();
      const throwing: D1Like = {
        prepare() {
          throw new Error('boom');
        },
        batch: () => Promise.reject(new Error('boom')),
      };
      await expect(markSeen(throwing, 'example-project', '2026-12-09T10:00:00.000Z', 'on')).resolves.toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('wakeOf', () => {
  it('keeps exactly the four words, and unknown', () => {
    for (const w of ['on', 'off', 'unloaded', 'missing', 'unknown']) expect(wakeOf(w)).toBe(w);
  });

  it('gives unknown for anything else', () => {
    for (const v of ['ON', 'on ', ' on', 'On', '', 'enabled', 1, 0, null, undefined, true, {}, ['on'], String]) {
      expect([v, wakeOf(v)]).toEqual([v, 'unknown']);
    }
  });
});

describe('holdUntil', () => {
  function clock() {
    let t = 1_000_000;
    return {
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
    };
  }

  function run(o: {
    deadlineMs: number;
    checkMs?: number;
    maxChecks?: number;
    check?: (n: number) => 'changed' | 'same' | 'error';
    budget?: (n: number) => boolean;
  }) {
    const c = clock();
    const checks: number[] = [];
    const t0 = c.now();
    const result = holdUntil({
      deadlineMs: o.deadlineMs,
      checkMs: o.checkMs ?? 2000,
      maxChecks: o.maxChecks ?? 1000,
      now: c.now,
      sleep: c.sleep,
      check: async () => {
        checks.push(c.now() - t0);
        return (o.check ?? (() => 'same'))(checks.length);
      },
      budget: () => (o.budget ?? (() => true))(checks.length),
    });
    return { result, checks };
  }

  it('checks at once, and returns changed on the check after a change', async () => {
    const { result, checks } = run({ deadlineMs: 45000, check: (n) => (n === 3 ? 'changed' : 'same') });
    expect(await result).toBe('changed');
    expect(checks).toEqual([0, 2000, 4000]);
  });

  it('returns changed on the very first check', async () => {
    const { result, checks } = run({ deadlineMs: 45000, check: () => 'changed' });
    expect(await result).toBe('changed');
    expect(checks).toEqual([0]);
  });

  it('times out at the deadline, with ceil(deadline / checkMs) + 1 checks', async () => {
    for (const [deadlineMs, checkMs] of [
      [10000, 2000],
      [9000, 2000],
      [45000, 2000],
      [1000, 2000],
      [0, 2000],
    ] as const) {
      const { result, checks } = run({ deadlineMs, checkMs });
      expect([deadlineMs, checkMs, await result]).toEqual([deadlineMs, checkMs, 'timeout']);
      expect([deadlineMs, checkMs, checks.length]).toEqual([deadlineMs, checkMs, Math.ceil(deadlineMs / checkMs) + 1]);
    }
  });

  it('times out at maxChecks when that is fewer', async () => {
    const { result, checks } = run({ deadlineMs: 45000, maxChecks: 3 });
    expect(await result).toBe('timeout');
    expect(checks).toEqual([0, 2000, 4000]);
  });

  it('never sleeps past the deadline', async () => {
    const c = clock();
    const t0 = c.now();
    const out = await holdUntil({
      deadlineMs: 5000,
      checkMs: 2000,
      maxChecks: 100,
      now: c.now,
      sleep: c.sleep,
      check: async () => 'same',
      budget: () => true,
    });
    expect(out).toBe('timeout');
    expect(c.now() - t0).toBeLessThanOrEqual(5000);
  });

  it('a deadline that is not a multiple of checkMs gets its last check at the deadline, with no sleep past it', async () => {
    const sleeps: number[] = [];
    const c = clock();
    const t0 = c.now();
    const checks: number[] = [];
    const out = await holdUntil({
      deadlineMs: 5000,
      checkMs: 2000,
      maxChecks: 100,
      now: c.now,
      sleep: async (ms) => {
        sleeps.push(ms);
        await c.sleep(ms);
      },
      check: async () => {
        checks.push(c.now() - t0);
        return 'same';
      },
      budget: () => true,
    });
    expect(out).toBe('timeout');
    expect(checks).toEqual([0, 2000, 4000, 5000]);
    expect(sleeps).toEqual([2000, 2000, 1000]);
    expect(c.now() - t0).toBe(5000);
  });

  it('returns error at the first error', async () => {
    const { result, checks } = run({ deadlineMs: 45000, check: (n) => (n === 2 ? 'error' : 'same') });
    expect(await result).toBe('error');
    expect(checks).toEqual([0, 2000]);
  });

  it('returns budget when budget goes false, with no further check', async () => {
    const { result, checks } = run({ deadlineMs: 45000, budget: (n) => n < 2 });
    expect(await result).toBe('budget');
    expect(checks).toEqual([0, 2000]);
  });

  it('returns budget before the first check when there is none left', async () => {
    const { result, checks } = run({ deadlineMs: 45000, budget: () => false });
    expect(await result).toBe('budget');
    expect(checks).toEqual([]);
  });
});
