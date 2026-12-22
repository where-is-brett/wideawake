import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeBin, passThroughPlutil, runZsh, testCopy } from './harness.ts';
import { realisticDisplay } from './realistic-display.ts';

const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-courier-timing-'));
const home = join(dir, 'home');
mkdirSync(home);
const shipped = testCopy(script, join(dir, 'bin'), 'real');
const lifted = testCopy(script, join(dir, 'lifted'), 'lifted');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Under WIDEAWAKE_QUIET=1 the shipped clock and the time bounds. Otherwise (scripts/check runs many files at once)
// the clock is lifted and only the verdict and the number of plutil calls are asserted (the counting wrapper
// slows each call, so the timed run does not use it).
const quiet = process.env.WIDEAWAKE_QUIET === '1';
const CALLS27 = 1300;
const CALLS60 = 2400;
const plain = fakeBin(join(dir, 'plain'), {});
let n = 0;
function timedCheck(d: unknown, useShipped = quiet): { out: string; seconds: number; calls: number } {
  const file = join(dir, `f${n++}.json`);
  const log = join(dir, `calls${n}.log`);
  writeFileSync(file, JSON.stringify(d));
  const t0 = Date.now();
  const r = runZsh(useShipped ? shipped : lifted, ['--check', file, '--kind', 'display'], { path: useShipped ? plain : fakeBin(join(dir, `fb${n}`), { plutil: passThroughPlutil(log) }), home, cwd: dir });
  const seconds = (Date.now() - t0) / 1000;
  const calls = useShipped ? 0 : readFileSync(log, 'utf8').split('\n').filter((l) => l !== '').length;
  return { out: `${r.code} ${r.out.trimEnd()}`, seconds, calls };
}

describe('the real walk on a realistic display, at version 1', () => {
  it('27 items at version 1', () => {
    const r = timedCheck(realisticDisplay(27));
    console.log(`27 items at version 1: ${r.seconds.toFixed(1)} s, ${r.calls} calls`);
    expect(r.out).toBe('0 ok');
    if (quiet) expect(r.seconds).toBeLessThan(6);
    if (!quiet) expect(r.calls).toBeLessThanOrEqual(CALLS27);
  }, 60_000);

  it('60 items at version 1', () => {
    const r = timedCheck(realisticDisplay(60));
    console.log(`60 items at version 1: ${r.seconds.toFixed(1)} s, ${r.calls} calls`);
    expect(r.out).toBe('0 ok');
    if (quiet) expect(r.seconds).toBeLessThan(12);
    if (!quiet) expect(r.calls).toBeLessThanOrEqual(CALLS60);
  }, 120_000);

  it('the node budget at version 1', () => {
    const d = realisticDisplay(27) as unknown as Record<string, unknown>;
    const keyOf = (i: number) => [0, 1, 2, 3].map((p) => String.fromCharCode(97 + (Math.floor(i / 26 ** p) % 26))).join('');
    d.vocab = Object.fromEntries(Array.from({ length: 5_001 }, (_, i) => [keyOf(i), 'x']));
    expect(timedCheck(d).out).toMatch(/^\d refused vocab\.[a-z]{4} too-large$/);
  }, 60_000);
});
