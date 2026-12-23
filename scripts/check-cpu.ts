import { spawnSync } from 'node:child_process';
import { availableParallelism, loadavg } from 'node:os';

export type Run = { on: number[]; off: number[]; lockCost: number | null; skipped: number };

const RUNS = 3;
const ANSI = /\u001b\[[0-9;]*m/g;

function figures(text: string): number[] {
  return text.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
}

/** Reads the printed figures and the skipped count out of one vitest output. */
export function parseRun(output: string): Run {
  const text = output.replace(ANSI, '');
  const on = text.match(/^state-cpu on: (.+?) µs\s*$/m);
  const off = text.match(/^state-cpu off: (.+?) µs\s*$/m);
  const lock = text.match(/^lock-cost cpu: (\d+(?:\.\d+)?) µs\s*$/m);
  const tests = text.match(/^\s*Tests\s+(.*)$/m);
  const skipped = tests?.[1].match(/(\d+) skipped/);
  return {
    on: on ? figures(on[1]) : [],
    off: off ? figures(off[1]) : [],
    lockCost: lock ? Number(lock[1]) : null,
    skipped: skipped ? Number(skipped[1]) : 0,
  };
}

/** Reads the two largest-plan lines of the same output. */
export function parseLargest(output: string): { on: number[]; off: number[] } {
  const text = output.replace(ANSI, '');
  const on = text.match(/^state-cpu on, largest plan: (.+?) µs\s*$/m);
  const off = text.match(/^state-cpu off, largest plan: (.+?) µs\s*$/m);
  return { on: on ? figures(on[1]) : [], off: off ? figures(off[1]) : [] };
}

export function largestProblems(l: { on: number[]; off: number[] }): string[] {
  const problems: string[] = [];
  if (l.on.length === 0) problems.push('state-cpu on, largest plan: figure missing');
  if (l.off.length === 0) problems.push('state-cpu off, largest plan: figure missing');
  return problems;
}

// The limits of site/test/state-cpu.test.ts, where LIMIT_MICROS holds the median and CEILING_MICROS each single run.
const LIMIT_MICROS = 5_000;
const CEILING_MICROS = 7_500;

/** Which limit a line of figures missed, and by what figure; empty when it missed none. */
export function overLimit(name: string, figures: number[]): string[] {
  if (figures.length === 0) return [];
  const problems: string[] = [];
  const median = [...figures].sort((a, b) => a - b)[Math.floor(figures.length / 2)]!;
  if (median >= LIMIT_MICROS) problems.push(`${name}: median ${median} µs, not under ${LIMIT_MICROS} µs`);
  const over = figures.filter((n) => n >= CEILING_MICROS);
  if (over.length > 0) problems.push(`${name}: single run ${over.join(', ')} µs, not under ${CEILING_MICROS} µs`);
  return problems;
}

/** Why the child did not finish cleanly, or null when it exited 0. */
export function exitProblem(res: { status: number | null; signal: string | null; error?: Error }): string | null {
  if (res.error) return `vitest did not run: ${res.error.message}`;
  if (res.signal) return `vitest killed by ${res.signal}`;
  if (res.status !== 0) return `vitest exited ${res.status}`;
  return null;
}

/** What is wrong with one run (exit is exitProblem's answer); an empty list means it counts. */
export function runProblems(r: Run, exit: string | null): string[] {
  const problems: string[] = [];
  if (exit !== null) problems.push(exit);
  if (r.on.length === 0) problems.push('state-cpu on: figure missing');
  if (r.off.length === 0) problems.push('state-cpu off: figure missing');
  if (r.lockCost === null) problems.push('lock-cost cpu: figure missing');
  if (r.skipped > 0) {
    problems.push(`${r.skipped} test(s) skipped in state-cpu or lock-cost (the run lock was held, or ${'CPU_TIMING_OFF'} leaked in)`);
  }
  return problems;
}

/** One line when the machine was busy before a run; null when it was quiet. */
export function loadNote(load1: number, cpus: number): string | null {
  if (load1 < cpus / 4) return null;
  return `one-minute load ${load1.toFixed(2)} on ${cpus} logical CPUs: a miss on such a run should be re-read on a quiet machine, not believed.`;
}

function main(): number {
  const cpus = availableParallelism();
  const env = { ...process.env };
  delete env.CPU_TIMING_OFF;
  let failed = false;
  let busy: string | null = null;
  for (let n = 1; n <= RUNS; n++) {
    const load1 = loadavg()[0];
    busy = busy ?? loadNote(load1, cpus);
    const res = spawnSync('npx', ['vitest', 'run', 'site/test/state-cpu.test.ts', 'site/test/lock-cost.test.ts', '--silent=false'], { encoding: 'utf8', env });
    const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
    const r = parseRun(output);
    const largest = parseLargest(output);
    const problems = [
      ...runProblems(r, exitProblem(res)),
      ...largestProblems(largest),
      ...overLimit('state-cpu on', r.on),
      ...overLimit('state-cpu off', r.off),
      ...overLimit('state-cpu on, largest plan', largest.on),
      ...overLimit('state-cpu off, largest plan', largest.off),
    ];
    if (problems.length > 0) failed = true;
    const fmt = (a: number[]) => (a.length > 0 ? `${a.join(', ')} µs` : 'missing');
    console.log(
      `run ${n}: load ${load1.toFixed(2)}; state-cpu on: ${fmt(r.on)}; state-cpu off: ${fmt(r.off)}; state-cpu on, largest plan: ${fmt(largest.on)}; state-cpu off, largest plan: ${fmt(largest.off)}; lock-cost cpu: ${r.lockCost === null ? 'missing' : `${r.lockCost} µs`}; ${problems.length === 0 ? 'pass' : 'fail'}`,
    );
    for (const p of problems) console.log(`  problem: ${p}`);
  }
  if (busy !== null) console.log(busy);
  return failed ? 1 : 0;
}

if (import.meta.main) process.exit(main());
