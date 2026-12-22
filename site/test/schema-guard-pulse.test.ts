import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCHEMA_OBJECTS, SCHEMA_OBJECTS_WITH_PULSE, guardedBatch, masterMatches, schemaHolds } from '../src/schema-guard.ts';
import type { D1Like } from '../src/store.ts';
import { answersD1 } from './answers-d1.ts';

const PULSE_SQL = readFileSync(join(import.meta.dirname, '..', 'schema-pulse.sql'), 'utf8');
const PULSE_TABLE =
  'CREATE TABLE IF NOT EXISTS pulse (project TEXT PRIMARY KEY, mac_seq INTEGER NOT NULL DEFAULT 0, page_seq INTEGER NOT NULL DEFAULT 0, mac_seen_at TEXT, wake TEXT);';

const MASTER = 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name';
type Row = { type: string; name: string; tbl_name: string; sql: string | null };
const masterOf = (raw: DatabaseSync): Row[] => raw.prepare(MASTER).all().map((r) => ({ ...r })) as Row[];

function insertPending(db: D1Like, project: string, at: string) {
  return db.prepare('INSERT INTO pending_key (project, at) VALUES (?, ?)').bind(project, at);
}
function pendingBack(db: D1Like, project: string, at: string) {
  return db.prepare('SELECT 1 AS ok FROM pending_key WHERE project IS ? AND at IS ?').bind(project, at);
}

describe('the pulse schema file', () => {
  it('is the one line', () => {
    expect(PULSE_SQL).toBe(PULSE_TABLE + '\n');
  });
});

describe('the two accepted lists', () => {
  it('leaves the first list as it was', () => {
    expect(SCHEMA_OBJECTS.length).toBe(24);
    expect(SCHEMA_OBJECTS.some((r) => r.name.includes('pulse'))).toBe(false);
  });

  it('makes the second equal to sqlite_master after the three files, and one table and one index more', () => {
    const { raw } = answersD1();
    raw.exec(PULSE_SQL);
    const rows = masterOf(raw);
    expect(rows).toEqual(SCHEMA_OBJECTS_WITH_PULSE);
    expect(SCHEMA_OBJECTS_WITH_PULSE.length).toBe(SCHEMA_OBJECTS.length + 2);
    expect(SCHEMA_OBJECTS_WITH_PULSE.filter((r) => r.name.includes('pulse')).map((r) => [r.type, r.name])).toEqual([
      ['index', 'sqlite_autoindex_pulse_1'],
      ['table', 'pulse'],
    ]);
    expect(Object.isFrozen(SCHEMA_OBJECTS_WITH_PULSE)).toBe(true);
  });
});

describe('the guard on the two schemas', () => {
  it("holds on today's schema", async () => {
    expect(await schemaHolds(answersD1().db)).toBe(true);
  });

  it("holds on today's plus pulse", async () => {
    const { db, raw } = answersD1();
    raw.exec(PULSE_SQL);
    expect(await schemaHolds(db)).toBe(true);
  });

  it('lets a guarded write through on either schema', async () => {
    const a = answersD1();
    expect(await guardedBatch(a.db, [insertPending(a.db, 'example-project', 'x')], pendingBack(a.db, 'example-project', 'x'))).toBe('ok');
    const b = answersD1();
    b.raw.exec(PULSE_SQL);
    expect(await guardedBatch(b.db, [insertPending(b.db, 'example-project', 'x')], pendingBack(b.db, 'example-project', 'x'))).toBe('ok');
  });

  it('still takes D1 own objects on both', async () => {
    for (const withPulse of [false, true]) {
      const { db, raw } = answersD1();
      if (withPulse) raw.exec(PULSE_SQL);
      raw.exec('CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB)');
      expect([withPulse, await schemaHolds(db)]).toEqual([withPulse, true]);
    }
  });

  it('refuses pulse with one changed column', async () => {
    const changes = [
      'CREATE TABLE IF NOT EXISTS pulse (project TEXT PRIMARY KEY, mac_seq INTEGER NOT NULL DEFAULT 0, page_seq INTEGER NOT NULL DEFAULT 1, mac_seen_at TEXT, wake TEXT);',
      'CREATE TABLE IF NOT EXISTS pulse (project TEXT PRIMARY KEY, mac_seq INTEGER NOT NULL DEFAULT 0, page_seq INTEGER NOT NULL DEFAULT 0, mac_seen_at TEXT, wake TEXT, extra TEXT);',
      'CREATE TABLE IF NOT EXISTS pulse (project TEXT PRIMARY KEY, mac_seq INTEGER NOT NULL DEFAULT 0, page_seq INTEGER NOT NULL DEFAULT 0, mac_seen_at TEXT);',
      'CREATE TABLE IF NOT EXISTS pulse (project TEXT PRIMARY KEY, mac_seq INTEGER NOT NULL DEFAULT 0, page_seq INTEGER DEFAULT 0, mac_seen_at TEXT, wake TEXT);',
      'CREATE TABLE IF NOT EXISTS pulse (project TEXT PRIMARY KEY, mac_seq INTEGER NOT NULL DEFAULT 0, page_seq INTEGER NOT NULL DEFAULT 0, mac_seen_at TEXT, wake  TEXT);',
    ];
    for (const sql of changes) {
      const { db, raw } = answersD1();
      raw.exec(sql);
      expect([sql, await schemaHolds(db)]).toEqual([sql, false]);
    }
  });

  it('refuses a pulse index of another name', async () => {
    const { db, raw } = answersD1();
    raw.exec(PULSE_SQL);
    raw.exec('CREATE INDEX pulse_extra ON pulse (mac_seen_at)');
    expect(await schemaHolds(db)).toBe(false);
    const other = answersD1();
    other.raw.exec(
      'CREATE TABLE IF NOT EXISTS pulse (project TEXT, mac_seq INTEGER NOT NULL DEFAULT 0, page_seq INTEGER NOT NULL DEFAULT 0, mac_seen_at TEXT, wake TEXT);',
    );
    other.raw.exec('CREATE UNIQUE INDEX pulse_project ON pulse (project)');
    expect(await schemaHolds(other.db)).toBe(false);
  });

  it("refuses today's schema less one object, plus pulse", async () => {
    const { db, raw } = answersD1();
    raw.exec('DROP TABLE visit');
    raw.exec(PULSE_SQL);
    expect(await schemaHolds(db)).toBe(false);
    expect(await guardedBatch(db, [insertPending(db, 'example-project', 'x')], pendingBack(db, 'example-project', 'x'))).toBe('guard');
  });

  it('refuses either schema less one object', async () => {
    for (const withPulse of [false, true]) {
      const { db, raw } = answersD1();
      if (withPulse) raw.exec(PULSE_SQL);
      raw.exec('DROP TABLE hold');
      expect([withPulse, await schemaHolds(db)]).toEqual([withPulse, false]);
    }
  });

  it('refuses a trigger, a view and an extra table on either schema', async () => {
    const attacks = [
      'CREATE TRIGGER t AFTER INSERT ON answers BEGIN DELETE FROM answers WHERE id = NEW.id; END',
      'CREATE VIEW v AS SELECT 1',
      'CREATE TABLE extra (x TEXT)',
      'CREATE TEMP TABLE other (x TEXT)',
    ];
    for (const withPulse of [false, true]) {
      for (const sql of attacks) {
        const { db, raw } = answersD1();
        if (withPulse) raw.exec(PULSE_SQL);
        raw.exec(sql);
        expect([withPulse, sql, await schemaHolds(db)]).toEqual([withPulse, sql, false]);
      }
    }
  });

  it('refuses a mixture of the two lists', () => {
    const half = [...SCHEMA_OBJECTS_WITH_PULSE].filter((r) => r.name !== 'pulse');
    expect(masterMatches(half, [])).toBe(false);
    expect(masterMatches([...SCHEMA_OBJECTS, ...SCHEMA_OBJECTS_WITH_PULSE], [])).toBe(false);
    expect(masterMatches([...SCHEMA_OBJECTS], [])).toBe(true);
    expect(masterMatches([...SCHEMA_OBJECTS_WITH_PULSE], [])).toBe(true);
  });

  it('refuses a changed column in the list, field by field', () => {
    for (const field of ['type', 'name', 'tbl_name', 'sql'] as const) {
      const rows = SCHEMA_OBJECTS_WITH_PULSE.map((r) => (r.name === 'pulse' ? { ...r, [field]: 'x' } : { ...r }));
      expect([field, masterMatches(rows, [])]).toEqual([field, false]);
    }
  });
});
