import { accessSync, constants, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { exitProblem, loadNote, parseRun, runProblems } from './check-cpu.ts';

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
