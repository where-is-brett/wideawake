import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { D1Like } from '../src/store.ts';
import { answersD1 } from './answers-d1.ts';

const SCHEMA_HEAVY = readFileSync(join(import.meta.dirname, '..', 'schema-heavy.sql'), 'utf8');

/**
 * A store over node:sqlite with schema.sql, schema-answers.sql and schema-heavy.sql, under the test clock (the answers
 * store's, `clockedStrftime`). `heavy: false` leaves the heavy file out; `answers: false` leaves the answering file out.
 */
export function heavyD1(opts?: { heavy?: boolean; answers?: boolean }): { db: D1Like; raw: DatabaseSync; log: string[] } {
  const t = answersD1({ answers: opts?.answers });
  if (opts?.heavy !== false) t.raw.exec(SCHEMA_HEAVY);
  return t;
}
