// The CPU one cold /api/state may use at the worst case, held to half the free plan's 10 ms.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { answersWorld } from './answers-world.ts';
import { idOf, put } from './answer-chains.ts';
import { signedInit } from './lock-sign.ts';
import { cpuTimingOff } from './cpu-timing.ts';

const NOW = Date.parse('2026-12-03T10:05:00Z');
const BASE_AT = Date.parse('2026-12-03T10:00:00.000Z');
/** Half the free plan's CPU per request, held by the median of the runs. */
const LIMIT_MICROS = 5_000;
/**
 * Held by every single run: three quarters of the free plan's CPU per HTTP request. Workers limits,
 * https://developers.cloudflare.com/workers/platform/limits/, read 2026-12-09: 10 ms CPU per HTTP request on Free.
 * It is above the first-run figures seen (5.7 to 6.5 ms) and below one slow run in three.
 */
const CEILING_MICROS = 7_500;
const RUNS = 3;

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

type World = Awaited<ReturnType<typeof answersWorld>>;

/** `n` honest answers, each in a session of its own (of the world's mode), each with its own text and time. */
async function seedDistinct(w: World, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const { row, sessionKey } = w.sw === null || w.device === null
      ? await w.chains.onSession(idOf(5000 + i))
      : await w.chains.offSession(idOf(5000 + i), w.sw, w.device);
    put(w.raw, 'sessions', row);
    const at = new Date(BASE_AT + (i + 1) * 1000).toISOString();
    put(w.raw, 'answers', await w.chains.answer(idOf(300 + i), row, sessionKey, { item: 'v2-tap', text: `answer ${i}` }, { at }));
  }
}

/** An id of the longest shape, 96 characters. */
const longId = (kind: string, i: number): string => `${kind}-${i}-`.padEnd(96, 'x');
const LONG_TITLE = 'x'.repeat(200);
const several = <T>(n: number, one: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => one(i));

/** The version-2 example with a place on each area and the largest plan the format allows. */
const LARGEST_PLAN_DISPLAY = {
  ...exampleDisplayV2,
  groups: exampleDisplayV2.groups.map((g, place) => ({ ...g, place })),
  plan: {
    now: {
      id: longId('goal', 0),
      title: LONG_TITLE,
      short: 'x'.repeat(28),
      done: 40,
      total: 40,
      pieces: several(40, (i) => ({
        id: longId('piece', i),
        title: LONG_TITLE,
        group: longId('area', i),
        state: 'done',
        day: '2026-12-01',
        waits: several(10, (j) => longId('wait', j)),
      })),
    },
    next: several(20, (i) => ({ id: longId('next', i), title: LONG_TITLE })),
    later: several(20, () => LONG_TITLE),
    past: several(20, (i) => ({ id: longId('past', i), title: LONG_TITLE, day: '2026-11-01' })),
    asks: several(10, (i) => longId('ask', i)),
  },
};

/** The CPU of one cold locked GET /api/state on a fresh world with 20 answers in 20 sessions, in microseconds. */
async function coldMicros(mode: 'on' | 'off', display?: object, env?: Record<string, unknown>, seen?: (body: string) => void): Promise<number> {
  const w = await answersWorld(mode, { locked: true, display, env });
  await seedDistinct(w, 20);
  const init = await signedInit(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW);
  const before = process.cpuUsage();
  const res = await w.send('owner', '/api/state', init);
  const used = process.cpuUsage(before);
  expect(res.status).toBe(200);
  const body = await res.text();
  seen?.(body);
  return used.user + used.system;
}

/** The answer holds the plan's pieces, so a largest-plan case cannot pass on a plan the site left out. */
const holdsThePlan = (body: string): void => expect(JSON.parse(body).display.plan?.now.pieces).toHaveLength(40);

async function timedRuns(mode: 'on' | 'off', display?: object, env?: Record<string, unknown>): Promise<number[]> {
  const all: number[] = [];
  for (let run = 0; run < RUNS; run++) all.push(await coldMicros(mode, display, env));
  return all;
}

const median = (xs: readonly number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] as number;

describe('the CPU of the worst case of /api/state', () => {
  it.skipIf(LOCK_HELD || cpuTimingOff(process.env))('worst case, on, locked, 20 answers in 20 sessions, cold: median under 5 000 µs, each run under 7 500 µs (half and three quarters of the free plan)', async () => {
    // One untimed call first: a process's first calls pay for JIT and lazy setup, which no later request does.
    await coldMicros('on');
    const all = await timedRuns('on');
    console.log(`state-cpu on: ${all.join(', ')} µs`);
    expect(median(all), `${all.join(', ')} µs`).toBeLessThan(LIMIT_MICROS);
    for (const micros of all) expect(micros, `${all.join(', ')} µs`).toBeLessThan(CEILING_MICROS);
  });

  it.skipIf(LOCK_HELD || cpuTimingOff(process.env))('worst case, off, the same: median under 5 000 µs, each run under 7 500 µs', async () => {
    await coldMicros('off');
    const all = await timedRuns('off');
    console.log(`state-cpu off: ${all.join(', ')} µs`);
    expect(median(all), `${all.join(', ')} µs`).toBeLessThan(LIMIT_MICROS);
    for (const micros of all) expect(micros, `${all.join(', ')} µs`).toBeLessThan(CEILING_MICROS);
  });

  it.skipIf(LOCK_HELD || cpuTimingOff(process.env))('the largest plan, on, locked, 20 answers in 20 sessions, cold: median under 5 000 µs, each run under 7 500 µs', async () => {
    await coldMicros('on', LARGEST_PLAN_DISPLAY, { PLAN: 'on' }, holdsThePlan);
    const all = await timedRuns('on', LARGEST_PLAN_DISPLAY, { PLAN: 'on' });
    console.log(`state-cpu on, largest plan: ${all.join(', ')} µs`);
    expect(median(all), `${all.join(', ')} µs`).toBeLessThan(LIMIT_MICROS);
    for (const micros of all) expect(micros, `${all.join(', ')} µs`).toBeLessThan(CEILING_MICROS);
  });

  it.skipIf(LOCK_HELD || cpuTimingOff(process.env))('the largest plan, off, the same: median under 5 000 µs, each run under 7 500 µs', async () => {
    await coldMicros('off', LARGEST_PLAN_DISPLAY, { PLAN: 'on' }, holdsThePlan);
    const all = await timedRuns('off', LARGEST_PLAN_DISPLAY, { PLAN: 'on' });
    console.log(`state-cpu off, largest plan: ${all.join(', ')} µs`);
    expect(median(all), `${all.join(', ')} µs`).toBeLessThan(LIMIT_MICROS);
    for (const micros of all) expect(micros, `${all.join(', ')} µs`).toBeLessThan(CEILING_MICROS);
  });
});
