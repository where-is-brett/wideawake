import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collect, type CollectOptions } from './collect.ts';
import { gitFacts } from './git.ts';
import { toCsv, toSummary } from './output.ts';

// Collects, adds git facts per piece, and rewrites both files whole. Returns false when a record could not be read.
export function runLedger(o: CollectOptions & { out: string }): boolean {
  const ledger = collect(o);
  if (ledger === null) return false;
  for (const p of ledger.pieces) p.git = gitFacts(o.repos, p.name);
  mkdirSync(o.out, { recursive: true });
  for (const [name, text] of [['ledger.csv', toCsv(ledger)], ['summary.md', toSummary(ledger)]] as const) {
    const tmp = join(o.out, `.${name}.tmp`);
    writeFileSync(tmp, text);
    renameSync(tmp, join(o.out, name));
  }
  return true;
}
