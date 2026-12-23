import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { D1Like } from '../src/store.ts';
import { answersD1 } from './answers-d1.ts';

const SCHEMA_PULSE = readFileSync(join(import.meta.dirname, '..', 'schema-pulse.sql'), 'utf8');
const SCHEMA_LIVE = readFileSync(join(import.meta.dirname, '..', 'schema-live.sql'), 'utf8');

/**
 * A store over node:sqlite with schema.sql, schema-answers.sql, schema-pulse.sql and schema-live.sql, under the test
 * clock. `live: false` leaves the live chat's file out.
 */
export function liveD1(opts?: { live?: boolean }): { db: D1Like; raw: DatabaseSync; log: string[] } {
  const t = answersD1();
  t.raw.exec(SCHEMA_PULSE);
  if (opts?.live !== false) t.raw.exec(SCHEMA_LIVE);
  return t;
}
