import { describe, expect, it } from 'vitest';
import { guardedRows } from '../src/schema-guard.ts';
import { liveD1 } from './live-d1.ts';

function world() {
  const t = liveD1();
  const q = (sql: string) => t.db.prepare(sql).bind();
  const add = (project: string) => q(`INSERT INTO hold (project, item, at) VALUES ('${project}', 'i-1', 'now') RETURNING project`);
  return { ...t, q, add };
}

describe('guardedRows', () => {
  it('gives ok with the rows each write returned, in the order of the writes', async () => {
    const w = world();
    const got = await guardedRows(w.db, [w.add('b'), w.q("UPDATE hold SET at = 'later' WHERE project = 'none' RETURNING project"), w.add('a')], w.q('SELECT 1 AS ok'));
    expect(got).toEqual({ write: 'ok', rows: [[{ project: 'b' }], [], [{ project: 'a' }]] });
  });

  it('gives guard with no rows when the schema is not an accepted one, or a write fails', async () => {
    const w = world();
    w.raw.exec('CREATE TRIGGER t AFTER INSERT ON hold BEGIN SELECT 1; END');
    expect(await guardedRows(w.db, [w.add('a')], w.q('SELECT 1 AS ok'))).toEqual({ write: 'guard', rows: [] });
    const x = world();
    expect(await guardedRows(x.db, [x.add('a'), x.add('a')], x.q('SELECT 1 AS ok'))).toEqual({ write: 'guard', rows: [] });
  });

  it('gives read-back with no rows when the read back is not one row with ok 1', async () => {
    const w = world();
    expect(await guardedRows(w.db, [w.add('a')], w.q('SELECT 1 AS ok WHERE 0'))).toEqual({ write: 'read-back', rows: [] });
  });
});
