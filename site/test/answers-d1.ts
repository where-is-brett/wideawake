import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { D1Like } from '../src/store.ts';
import { clockedStrftime } from './sqlite-d1.ts';

const SCHEMA = readFileSync(join(import.meta.dirname, '..', 'schema.sql'), 'utf8');
const SCHEMA_ANSWERS = readFileSync(join(import.meta.dirname, '..', 'schema-answers.sql'), 'utf8');

export const NEW_TABLES_RE = /\b(issued|sessions|switches|answers|answer_receipts|pending_key|sqlite_master)\b/;

interface Bound {
  sql: string;
  params: SQLInputValue[];
  run(): Promise<unknown>;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
}

/**
 * The D1 calls each store has made, kept beside (not inside) its per-statement log: one for each `run`, `all` or
 * `first`, and one for a whole `batch`. Cloudflare's D1 limits page (developers.cloudflare.com/d1/platform/limits/,
 * read 2026-12-09) counts a `db.batch()` call as a single query against the per-invocation limit.
 */
const CALLS = new WeakMap<D1Like, { n: number }>();

/** The D1 calls `db` has made so far, a batch counted as one; 0 for a store this file did not make. */
export function d1Calls(db: D1Like): number {
  return CALLS.get(db)?.n ?? 0;
}

/** `releases: true` runs schema-release.sql as well; without it the store has no table of releases. */
export function answersD1(opts?: { answers?: boolean; releases?: boolean }): { db: D1Like; raw: DatabaseSync; log: string[] } {
  const raw = new DatabaseSync(':memory:');
  raw.exec(SCHEMA);
  if (opts?.answers !== false) raw.exec(SCHEMA_ANSWERS);
  if (opts?.releases === true) raw.exec(readFileSync(join(import.meta.dirname, '..', 'schema-release.sql'), 'utf8'));
  clockedStrftime(raw);
  const log: string[] = [];
  const calls = { n: 0 };
  const exec =(sql: string, params: SQLInputValue[]) => {
    const statement = raw.prepare(sql);
    if (statement.columns().length > 0) {
      return { results: statement.all(...params), success: true, meta: { changes: 0 } };
    }
    const r = statement.run(...params);
    return { results: [], success: true, meta: { changes: Number(r.changes) } };
  };
  const db: D1Like = {
    prepare(sql: string) {
      log.push(sql);
      return {
        bind(...v: unknown[]) {
          const params = v as SQLInputValue[];
          const bound: Bound = {
            sql,
            params,
            async run() {
              calls.n++;
              return exec(sql, params);
            },
            async all<T>() {
              calls.n++;
              return { results: raw.prepare(sql).all(...params) as T[] };
            },
            async first<T>() {
              calls.n++;
              return (raw.prepare(sql).get(...params) as T | undefined) ?? null;
            },
          };
          return bound;
        },
      };
    },
    async batch(statements: unknown[]) {
      calls.n++;
      raw.exec('BEGIN');
      try {
        const out = (statements as Bound[]).map((s) => exec(s.sql, s.params));
        raw.exec('COMMIT');
        return out;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
  };
  CALLS.set(db, calls);
  return { db, raw, log };
}
