import { join } from 'node:path';
import { spoolDir, writeAtomic } from './spool.ts';

export function runAllowance(usedPercent: number, now: Date, adapterSpool: string): void {
  if (!Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) {
    throw new Error('allowance must be a number from 0 to 100');
  }
  writeAtomic(join(spoolDir(adapterSpool), 'allowance.json'), JSON.stringify({ usedPercent, at: now.toISOString() }));
}
