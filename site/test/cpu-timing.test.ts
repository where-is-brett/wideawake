import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CPU_TIMING_OFF, cpuTimingOff } from './cpu-timing.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

describe('the two CPU files use the switch', () => {
  it.each([
    ['state-cpu.test.ts', 2],
    ['lock-cost.test.ts', 1],
  ])('%s skips every timing case on the lock or the switch, and imports the switch', (file, count) => {
    const text = readFileSync(join(HERE, file), 'utf8');
    const skips = text.match(/it\.skipIf\(/g) ?? [];
    const full = text.match(/it\.skipIf\(LOCK_HELD \|\| cpuTimingOff\(process\.env\)\)/g) ?? [];
    expect(skips).toHaveLength(count);
    expect(full).toHaveLength(count);
    expect(text).toMatch(/import \{[^}]*\bcpuTimingOff\b[^}]*\} from '\.\/cpu-timing\.ts';/);
  });
});

describe('the CPU timing switch', () => {
  it('names the variable CPU_TIMING_OFF', () => {
    expect(CPU_TIMING_OFF).toBe('CPU_TIMING_OFF');
  });
  it('is not off when the variable is absent', () => {
    expect(cpuTimingOff({})).toBe(false);
  });
  it('is off only for the value 1', () => {
    expect(cpuTimingOff({ CPU_TIMING_OFF: '1' })).toBe(true);
  });
  it.each(['0', '', 'true'])('is not off for %j', (value) => {
    expect(cpuTimingOff({ CPU_TIMING_OFF: value })).toBe(false);
  });
});
