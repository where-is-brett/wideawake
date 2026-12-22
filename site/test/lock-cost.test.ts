// The cost bound of the Worker's lock gate: how many D1 calls and signature checks a request adds, and one CPU timing.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as passkey from '../src/passkey.ts';
import { answersWorld } from './answers-world.ts';
import { d1Calls } from './answers-d1.ts';
import { idOf, put } from './answer-chains.ts';
import { signedInit } from './lock-sign.ts';
import { cpuTimingOff } from './cpu-timing.ts';

const NOW = Date.parse('2026-12-03T10:05:00Z');

/** The owner's run lock (a directory) in the main checkout, found through git from a worktree or from main alike; null when git gives no answer. */
function runLockPath(): string | null {
  try {
    const commonDir = execFileSync('/usr/bin/git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: dirname(fileURLToPath(import.meta.url)),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return commonDir === '' ? null : join(dirname(commonDir), '.superpowers', 'full-run.lock');
  } catch {
    return null;
  }
}
const RUN_LOCK = runLockPath();
/** A failing git call means no lock was found, so the timing runs. */
const LOCK_HELD = RUN_LOCK !== null && existsSync(RUN_LOCK);

type Mode = 'on' | 'off';
type World = Awaited<ReturnType<typeof answersWorld>>;

/** GET /api/state: signed by the world's session key when locked; with no header when the world has the seam. */
async function state(w: World, locked: boolean): Promise<Response> {
  return w.send('owner', '/api/state', locked ? await signedInit(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW) : {});
}

/**
 * Keeps `n` honest answers, each in a session of its own (of the world's mode, off ones under the world's used switch),
 * each with its own text, so that no session chain and no answer can hit the cache.
 */
async function seedDistinct(w: World, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const { row, sessionKey } = w.sw === null || w.device === null
      ? await w.chains.onSession(idOf(5000 + i))
      : await w.chains.offSession(idOf(5000 + i), w.sw, w.device);
    put(w.raw, 'sessions', row);
    const a = await w.chains.answer(idOf(300 + i), row, sessionKey, { item: 'v2-tap', text: `answer ${i}` });
    put(w.raw, 'answers', a);
  }
}

/** Counts the calls of both signature checks the world uses: raw (session keys, device keys) and DER (passkeys). Spied before a world is built. */
function countVerifies(): { raw: () => number; der: () => number; reset: () => void } {
  const raw = vi.spyOn(passkey, 'webcryptoVerifyRaw');
  const der = vi.spyOn(passkey, 'webcryptoVerifyDer');
  return {
    raw: () => raw.mock.calls.length,
    der: () => der.mock.calls.length,
    reset: () => {
      raw.mockClear();
      der.mockClear();
    },
  };
}

type Cost = { status: number; calls: number; statements: number; raw: number; der: number; shown: number; cut: boolean };

/** One /api/state on a fresh world of `mode` (locked, or with the seam) with `n` answers in distinct sessions: what it cost. */
async function costOf(mode: Mode, n: number, locked: boolean): Promise<Cost> {
  const count = countVerifies();
  const w = locked ? await answersWorld(mode, { locked: true }) : await answersWorld(mode);
  await seedDistinct(w, n);
  const init = locked ? await signedInit(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW) : {};
  count.reset();
  const before = d1Calls(w.db);
  const res = await w.send('owner', '/api/state', init);
  const calls = d1Calls(w.db) - before;
  const body = (await res.json()) as { yourAnswers: unknown[]; yourAnswersCut: boolean };
  return { status: res.status, calls, statements: w.log.length, raw: count.raw(), der: count.der(), shown: body.yourAnswers.length, cut: body.yourAnswersCut };
}

/** The lock's own share, the same in every world of a mode: locked minus unlocked. */
const SHARE: Record<Mode, { statements: number; raw: number; der: number }> = {
  // Under the request's signature budget the lock's verifies come out of the rows' share, so it adds none.
  on: { statements: 2, raw: 0, der: 0 },
  off: { statements: 5, raw: 0, der: 0 },
};

/** The worst cases of /api/state, locked, as measured: D1 calls with a batch as one, statements one by one, verifies, the rows shown, and the cut. */
const WORST: { mode: Mode; n: number; calls: number; statements: number; raw: number; der: number; shown: number; cut: boolean }[] = [
  { mode: 'on', n: 20, calls: 14, statements: 15, raw: 8, der: 8, shown: 7, cut: true },
  { mode: 'off', n: 20, calls: 19, statements: 20, raw: 14, der: 1, shown: 6, cut: true },
  { mode: 'on', n: 21, calls: 14, statements: 15, raw: 8, der: 8, shown: 7, cut: true },
  { mode: 'on', n: 50, calls: 14, statements: 15, raw: 8, der: 8, shown: 7, cut: true },
  { mode: 'off', n: 50, calls: 19, statements: 20, raw: 14, der: 1, shown: 6, cut: true },
];

afterEach(() => vi.restoreAllMocks());

// Vitest 5.1.2 has no describe.sequential; tests of one file run one after another unless made concurrent, and none here is.
describe('the cost of the gate', () => {
  it('the gate verifies 2 signatures on a miss (1 passkey chain, 1 request) and 1 on a hit (1 request)', async () => {
    const count = countVerifies();
    const w = await answersWorld('on', { locked: true });
    count.reset();
    expect((await state(w, true)).status).toBe(200);
    expect({ raw: count.raw(), der: count.der() }).toEqual({ raw: 1, der: 1 });
    count.reset();
    expect((await state(w, true)).status).toBe(200);
    expect({ raw: count.raw(), der: count.der() }).toEqual({ raw: 1, der: 0 });
  });

  for (const c of WORST) {
    const s = SHARE[c.mode];
    it(
      `${c.mode}, ${c.n} answers in ${c.n} sessions: ${c.calls} D1 calls (at most 40; ${c.statements} statements), ${c.raw} raw and ${c.der} DER verifies, cut ${c.cut}; ` +
        `the lock adds ${s.statements} statements, ${s.raw} raw, ${s.der} DER`,
      async () => {
        const locked = await costOf(c.mode, c.n, true);
        const open = await costOf(c.mode, c.n, false);
        expect(locked.status).toBe(200);
        expect(open.status).toBe(200);
        expect(locked.calls).toBeLessThanOrEqual(40);
        expect(locked).toEqual({ status: 200, calls: c.calls, statements: c.statements, raw: c.raw, der: c.der, shown: c.shown, cut: c.cut });
        expect({ statements: locked.statements - open.statements, raw: locked.raw - open.raw, der: locked.der - open.der }).toEqual(s);
        expect(open.cut).toBe(c.cut);
      },
    );
  }

  it.skipIf(LOCK_HELD || cpuTimingOff(process.env))(
    'CPU of the ordinary case (on, locked, one session, 3 answers) stays under 8 000 microseconds (skipped while the full-run lock exists: nothing may time itself then)',
    async () => {
      const w = await answersWorld('on', { locked: true });
      for (let i = 0; i < 3; i++) {
        put(w.raw, 'answers', await w.chains.answer(idOf(300 + i), w.session, w.sessionKey, { item: 'v2-tap', text: `answer ${i}` }));
      }
      const init = await signedInit(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW);
      const before = process.cpuUsage();
      const res = await w.send('owner', '/api/state', init);
      const used = process.cpuUsage(before);
      expect(res.status).toBe(200);
      const micros = used.user + used.system;
      console.log(`lock-cost cpu: ${micros} µs`);
      expect(micros, `${micros} microseconds`).toBeLessThan(8_000);
    },
  );
});
