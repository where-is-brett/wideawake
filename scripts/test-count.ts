import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RunnerCounts {
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  ms: number;
}

export interface Counts {
  vitest: RunnerCounts;
  node: RunnerCounts;
}

function readText(dir: string, name: string): string {
  try {
    return readFileSync(join(dir, name), 'utf8');
  } catch {
    throw new Error(`${name}: missing or unreadable in ${dir.replace(/\s+/g, ' ')}`);
  }
}

function isCount(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

function readVitest(dir: string): RunnerCounts {
  const bad = new Error('vitest.json: not a Vitest JSON report');
  let data: unknown;
  try {
    data = JSON.parse(readText(dir, 'vitest.json'));
  } catch (e) {
    if (e instanceof SyntaxError) throw bad;
    throw e;
  }
  if (typeof data !== 'object' || data === null) throw bad;
  const d = data as Record<string, unknown>;
  const { numTotalTests: total, numPassedTests: passed, numFailedTests: failed, numPendingTests: pending, numTodoTests: todo } = d;
  if (!isCount(total) || !isCount(passed) || !isCount(failed) || !isCount(pending) || !isCount(todo)) throw bad;
  let first = Infinity;
  let last = -Infinity;
  let notLoaded = 0;
  if (d.testResults !== undefined) {
    if (!Array.isArray(d.testResults)) throw bad;
    for (const r of d.testResults as Array<Record<string, unknown>>) {
      if (typeof r !== 'object' || r === null || !isCount(r.startTime) || !isCount(r.endTime)) throw bad;
      // A file that failed to load has no tests of its own: it counts as one failed test.
      if (r.status === 'failed' && Array.isArray(r.assertionResults) && r.assertionResults.length === 0) notLoaded += 1;
      first = Math.min(first, r.startTime);
      last = Math.max(last, r.endTime);
    }
  }
  return { passed, failed: failed + notLoaded, skipped: pending + todo, total: total + notLoaded, ms: last >= first ? Math.round(last - first) : 0 };
}

function readNode(dir: string): RunnerCounts {
  const whole = readText(dir, 'node-test.tap');
  // A test's own output can hold "# tests" lines; the real summary is the last block.
  const starts = [...whole.matchAll(/^# tests \d/gm)];
  const text = starts.length > 0 ? whole.slice(starts[starts.length - 1].index) : whole;
  const num = (key: string): number | undefined => {
    const m = new RegExp(`^# ${key} (\\d+(?:\\.\\d+)?)\\s*$`, 'm').exec(text);
    return m ? Number(m[1]) : undefined;
  };
  const total = num('tests');
  if (total === undefined) throw new Error('node-test.tap: no "# tests" summary line');
  return {
    passed: num('pass') ?? 0,
    failed: (num('fail') ?? 0) + (num('cancelled') ?? 0),
    skipped: (num('skipped') ?? 0) + (num('todo') ?? 0),
    total,
    ms: Math.round(num('duration_ms') ?? 0),
  };
}

export function readCounts(dir: string): Counts {
  return { vitest: readVitest(dir), node: readNode(dir) };
}

function line(label: string, c: RunnerCounts, withTime: boolean): string {
  const base = `${label}: ${c.passed} passed, ${c.failed} failed, ${c.skipped} skipped, ${c.total} in all`;
  return withTime ? `${base}, ${c.ms} ms` : base;
}

export function formatCounts(c: Counts): string {
  const sum = (k: 'passed' | 'failed' | 'skipped' | 'total') => c.vitest[k] + c.node[k];
  const all: RunnerCounts = { passed: sum('passed'), failed: sum('failed'), skipped: sum('skipped'), total: sum('total'), ms: 0 };
  return [line('Vitest', c.vitest, true), line('node:test', c.node, true), line('In all', all, false)].join('\n');
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('usage: node scripts/test-count.ts <dir>');
    process.exit(1);
  }
  try {
    console.log(formatCounts(readCounts(dir)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
