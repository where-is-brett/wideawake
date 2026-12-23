import { accessSync, constants, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { exitProblem, loadNote, parseRun, runProblems } from './check-cpu.ts';
import { largestProblems, overLimit, parseLargest } from './check-cpu.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

const PASSING = [
  ' RUN  v3.0.0 /tmp/x',
  'stdout | site/test/state-cpu.test.ts > worst case, on',
  'state-cpu on: 3100, 3200, 3300 µs',
  'stdout | site/test/state-cpu.test.ts > worst case, off',
  'state-cpu off: 2900, 3000, 3100 µs',
  'stdout | site/test/lock-cost.test.ts > CPU of the ordinary case',
  'lock-cost cpu: 4100 µs',
  ' Test Files  2 passed (2)',
  '      Tests  9 passed (9)',
].join('\n');

describe('parseRun', () => {
  it('reads the on and off figures, the lock-cost figure and no skips', () => {
    expect(parseRun(PASSING)).toEqual({ on: [3100, 3200, 3300], off: [2900, 3000, 3100], lockCost: 4100, skipped: 0 });
  });
  it('counts skipped tests', () => {
    const out = PASSING.replace('Tests  9 passed (9)', 'Tests  6 passed | 3 skipped (9)');
    expect(parseRun(out).skipped).toBe(3);
  });
  it('gives null for a missing lock-cost line', () => {
    const out = PASSING.replace('lock-cost cpu: 4100 µs', '');
    expect(parseRun(out).lockCost).toBeNull();
  });
});

describe('parseRun with colour codes', () => {
  it('reads the same figures from coloured output', () => {
    const coloured = PASSING.split('\n')
      .map((l) => (/^(state-cpu|lock-cost)/.test(l) ? `\u001b[22m\u001b[39m${l}` : /^\s*Tests/.test(l) ? `\u001b[2m${l}` : l))
      .join('\n');
    expect(coloured).not.toBe(PASSING);
    expect(parseRun(coloured)).toEqual(parseRun(PASSING));
  });
});

describe('exitProblem', () => {
  it('is null for status 0', () => {
    expect(exitProblem({ status: 0, signal: null })).toBeNull();
  });
  it('names a non-zero status', () => {
    expect(exitProblem({ status: 1, signal: null })).toBe('vitest exited 1');
  });
  it('names the error when the command did not run', () => {
    expect(exitProblem({ status: null, signal: null, error: new Error('spawn npx ENOENT') })).toBe('vitest did not run: spawn npx ENOENT');
  });
  it('names the signal when the command was killed', () => {
    expect(exitProblem({ status: null, signal: 'SIGKILL' })).toBe('vitest killed by SIGKILL');
  });
});

describe('runProblems', () => {
  it('gives none for a full passing run', () => {
    expect(runProblems(parseRun(PASSING), null)).toEqual([]);
  });
  it('gives the exit reason as its one problem', () => {
    expect(runProblems(parseRun(PASSING), 'vitest exited 1')).toEqual(['vitest exited 1']);
  });
  it('gives one for a missing lock-cost figure', () => {
    const out = PASSING.replace('lock-cost cpu: 4100 µs', '');
    expect(runProblems(parseRun(out), null)).toHaveLength(1);
  });
  it('gives one for a missing state-cpu on line', () => {
    const out = PASSING.replace('state-cpu on: 3100, 3200, 3300 µs', '');
    expect(runProblems(parseRun(out), null)).toHaveLength(1);
  });
  it('gives one for a missing state-cpu off line', () => {
    const out = PASSING.replace('state-cpu off: 2900, 3000, 3100 µs', '');
    expect(runProblems(parseRun(out), null)).toHaveLength(1);
  });
  it('gives one for a skip', () => {
    const out = PASSING.replace('Tests  9 passed (9)', 'Tests  6 passed | 3 skipped (9)');
    expect(runProblems(parseRun(out), null)).toHaveLength(1);
  });
});

describe('loadNote', () => {
  it('is null under a quarter of the CPUs', () => {
    expect(loadNote(2.9, 12)).toBeNull();
  });
  it.each([3, 11])('names the load and the CPU count at load %d', (load) => {
    const note = loadNote(load, 12);
    expect(note).not.toBeNull();
    expect(note).toContain(String(load));
    expect(note).toContain('12');
  });
  it('prints the load to two decimals', () => {
    const note = loadNote(4.2978515625, 12);
    expect(note).toContain('4.30');
    expect(note).not.toContain('4.297');
  });
});

describe('the scripts', () => {
  it('scripts/check has exactly one line that runs the tests, and it sets the switch', () => {
    const lines = readFileSync(join(HERE, 'check'), 'utf8').split('\n').map((l) => l.trim());
    const testing = lines.filter((l) => /vitest|npm test|npm run test/.test(l));
    expect(testing).toEqual(['CPU_TIMING_OFF=1 npm test']);
  });
  it('scripts/check-cpu.ts runs as the entry point through import.meta.main', () => {
    const text = readFileSync(join(HERE, 'check-cpu.ts'), 'utf8');
    expect(text).toContain('import.meta.main');
    expect(text).not.toContain('pathToFileURL(process.argv');
  });
  it('scripts/check-cpu exists and is executable by its owner', () => {
    expect(() => accessSync(join(HERE, 'check-cpu'), constants.X_OK)).not.toThrow();
  });
});

const LARGEST_ON = 'state-cpu on, largest plan: 4100, 4200, 4300 µs';
const LARGEST_OFF = 'state-cpu off, largest plan: 3900, 4000, 4100 µs';
const WITH_LARGEST = [PASSING, LARGEST_ON, LARGEST_OFF].join('\n');

describe('parseLargest', () => {
  it('reads both lines', () => {
    expect(parseLargest(WITH_LARGEST)).toEqual({ on: [4100, 4200, 4300], off: [3900, 4000, 4100] });
  });
  it('reads them from coloured output', () => {
    const coloured = WITH_LARGEST.split('\n')
      .map((l) => (l.startsWith('state-cpu') ? `\u001b[22m\u001b[39m${l}\u001b[2m` : l))
      .join('\n');
    expect(coloured).not.toBe(WITH_LARGEST);
    expect(parseLargest(coloured)).toEqual(parseLargest(WITH_LARGEST));
  });
  it('does not take the old lines for the new ones', () => {
    expect(parseLargest(PASSING)).toEqual({ on: [], off: [] });
  });
  it('leaves the old lines to parseRun, which does not take the new ones', () => {
    expect(parseRun([LARGEST_ON, LARGEST_OFF].join('\n'))).toMatchObject({ on: [], off: [] });
    expect(parseRun(WITH_LARGEST)).toEqual(parseRun(PASSING));
  });
});

describe('largestProblems', () => {
  it('gives none when both lines are there', () => {
    expect(largestProblems(parseLargest(WITH_LARGEST))).toEqual([]);
  });
  it('names a missing on line', () => {
    expect(largestProblems(parseLargest(WITH_LARGEST.replace(LARGEST_ON, '')))).toEqual(['state-cpu on, largest plan: figure missing']);
  });
  it('names a missing off line', () => {
    expect(largestProblems(parseLargest(WITH_LARGEST.replace(LARGEST_OFF, '')))).toEqual(['state-cpu off, largest plan: figure missing']);
  });
  it('names both when both are missing', () => {
    expect(largestProblems(parseLargest(PASSING))).toEqual([
      'state-cpu on, largest plan: figure missing',
      'state-cpu off, largest plan: figure missing',
    ]);
  });
});

describe('overLimit', () => {
  it('gives none just under both limits', () => {
    expect(overLimit('state-cpu on', [4999, 4999, 7499])).toEqual([]);
  });
  it('names a median at the limit', () => {
    expect(overLimit('state-cpu on', [4000, 5000, 6000])).toEqual(['state-cpu on: median 5000 µs, not under 5000 µs']);
  });
  it('names a median above the limit, whatever the order', () => {
    expect(overLimit('state-cpu off', [6000, 4000, 5100])).toEqual(['state-cpu off: median 5100 µs, not under 5000 µs']);
  });
  it('names a single run at the ceiling', () => {
    expect(overLimit('state-cpu on', [3000, 3100, 7500])).toEqual(['state-cpu on: single run 7500 µs, not under 7500 µs']);
  });
  it('names every single run above the ceiling in one line', () => {
    expect(overLimit('state-cpu on', [3000, 7600, 3100, 3200, 7700])).toEqual(['state-cpu on: single run 7600, 7700 µs, not under 7500 µs']);
  });
  it('names both at once', () => {
    expect(overLimit('state-cpu off, largest plan', [5200, 5300, 8000])).toEqual([
      'state-cpu off, largest plan: median 5300 µs, not under 5000 µs',
      'state-cpu off, largest plan: single run 8000 µs, not under 7500 µs',
    ]);
  });
  it('takes the median by number, not by text', () => {
    // As text these sort 4000, 6000, 900, whose middle is over the limit.
    expect(overLimit('state-cpu on', [900, 4000, 6000])).toEqual([]);
  });
  it('leaves the list handed in as it was', () => {
    const figures = [6000, 4000, 5100];
    overLimit('state-cpu on', figures);
    expect(figures).toEqual([6000, 4000, 5100]);
  });
  it('gives none for no figures', () => {
    expect(overLimit('state-cpu on', [])).toEqual([]);
  });
});
