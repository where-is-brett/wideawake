import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { D1Like } from '../src/store.ts';

// By path, as answers-d1.ts reads: under happy-dom `import.meta.url` is not a file URL.
const SCHEMA = readFileSync(join(import.meta.dirname, '..', 'schema.sql'), 'utf8');

interface Bound {
  sql: string;
  params: SQLInputValue[];
  run(): Promise<unknown>;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
}

/**
 * Puts the test clock under SQLite's `strftime`: a call whose time is `'now'` (or missing) is read at
 * `new Date()`, the faked clock under fake timers, with the same format and modifiers. Every other call is
 * the built-in's, run on a plain inner database.
 */
export function clockedStrftime(db: DatabaseSync): void {
  const inner = new DatabaseSync(':memory:');
  db.function('strftime', { varargs: true, deterministic: false }, (...args: SQLInputValue[]) => {
    const [fmt, t, ...mods] = args;
    const now = t === undefined || (typeof t === 'string' && t.toLowerCase() === 'now');
    const vals: SQLInputValue[] = [fmt ?? null, now ? new Date().toISOString() : t, ...mods];
    const sql = `SELECT strftime(${vals.map(() => '?').join(', ')}) AS v`;
    return (inner.prepare(sql).get(...vals) as { v: SQLInputValue }).v;
  });
}

export function memoryD1(): D1Like {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  clockedStrftime(db);
  const exec = (sql: string, params: SQLInputValue[]) => {
    const r = db.prepare(sql).run(...params);
    return { success: true, meta: { changes: Number(r.changes) } };
  };
  return {
    prepare(sql: string) {
      return {
        bind(...v: unknown[]) {
          const params = v as SQLInputValue[];
          const bound: Bound = {
            sql,
            params,
            async run() {
              return exec(sql, params);
            },
            async all<T>() {
              return { results: db.prepare(sql).all(...params) as T[] };
            },
            async first<T>() {
              return (db.prepare(sql).get(...params) as T | undefined) ?? null;
            },
          };
          return bound;
        },
      };
    },
    async batch(statements: unknown[]) {
      db.exec('BEGIN');
      try {
        const out = (statements as Bound[]).map((s) => exec(s.sql, s.params));
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
