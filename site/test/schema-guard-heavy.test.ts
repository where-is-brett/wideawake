import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import {
  ACCEPTED_SETS,
  ACCEPTED_WITH_HEAVY,
  SCHEMA_OBJECTS_WITH_PULSE,
  SCHEMA_OBJECTS_WITH_PULSE_AND_HEAVY,
  D1_OWN_OBJECTS,
  HEAVY_ROWS,
  SCHEMA_OBJECTS,
  SCHEMA_OBJECTS_WITH_HEAVY,
  equalRows,
  guardedBatch,
  masterMatches,
  schemaHolds,
} from '../src/schema-guard.ts';
import { heavyD1 } from './heavy-d1.ts';

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

type Row = { type: string; name: string; tbl_name: string; sql: string | null };
const MASTER = 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name';
const masterOf = (raw: DatabaseSync): Row[] => raw.prepare(MASTER).all().map((r) => ({ ...r })) as Row[];

const FOUR = [
  'CREATE TABLE IF NOT EXISTS heavy_items (key TEXT PRIMARY KEY, project TEXT NOT NULL, action TEXT NOT NULL, params TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, group_key TEXT NOT NULL, asked_at TEXT NOT NULL, gone_at TEXT);',
  'CREATE TABLE IF NOT EXISTS heavy_approvals (id TEXT PRIMARY KEY, project TEXT NOT NULL, key TEXT NOT NULL, text_hash TEXT NOT NULL, from_at TEXT NOT NULL, issued_at TEXT NOT NULL, approved_at TEXT, authenticator_data TEXT, client_data_json TEXT, signature TEXT, withdrawn_at TEXT, withdrawn_by TEXT, handed_at TEXT, delivered_at TEXT);',
  'CREATE TABLE IF NOT EXISTS heavy_receipts (id TEXT PRIMARY KEY, project TEXT NOT NULL, at TEXT NOT NULL);',
  'CREATE TABLE IF NOT EXISTS paused (project TEXT PRIMARY KEY, since TEXT, resume_id TEXT, resume_from TEXT);',
];

const HEAVY_LITERAL: Row[] = [
  { type: 'index', name: 'sqlite_autoindex_heavy_approvals_1', tbl_name: 'heavy_approvals', sql: null },
  { type: 'index', name: 'sqlite_autoindex_heavy_items_1', tbl_name: 'heavy_items', sql: null },
  { type: 'index', name: 'sqlite_autoindex_heavy_receipts_1', tbl_name: 'heavy_receipts', sql: null },
  { type: 'index', name: 'sqlite_autoindex_paused_1', tbl_name: 'paused', sql: null },
  { type: 'table', name: 'heavy_approvals', tbl_name: 'heavy_approvals', sql: FOUR[1]!.replace('IF NOT EXISTS ', '').replace(/;$/, '') },
  { type: 'table', name: 'heavy_items', tbl_name: 'heavy_items', sql: FOUR[0]!.replace('IF NOT EXISTS ', '').replace(/;$/, '') },
  { type: 'table', name: 'heavy_receipts', tbl_name: 'heavy_receipts', sql: FOUR[2]!.replace('IF NOT EXISTS ', '').replace(/;$/, '') },
  { type: 'table', name: 'paused', tbl_name: 'paused', sql: FOUR[3]!.replace('IF NOT EXISTS ', '').replace(/;$/, '') },
];

const MERGED_SORTED = (rows: readonly Row[]) =>
  [...rows].sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

describe('the heavy tables are in their own file', () => {
  it('schema-heavy.sql is the four lines, and the other two files name none of them', () => {
    expect(read('schema-heavy.sql')).toBe(FOUR.join('\n') + '\n');
    for (const file of ['schema.sql', 'schema-answers.sql']) {
      for (const t of ['heavy_items', 'heavy_approvals', 'heavy_receipts', 'paused']) {
        expect([file, t, new RegExp(`\\b${t}\\b`, 'i').test(read(file))]).toEqual([file, t, false]);
      }
    }
  });
});

describe("the guard's heavy list is what the file adds", () => {
  it('HEAVY_ROWS is the eight rows, sql as SQLite stores it', () => {
    expect(HEAVY_ROWS.length).toBe(8);
    expect(HEAVY_ROWS).toEqual(HEAVY_LITERAL);
    expect(Object.isFrozen(HEAVY_ROWS)).toBe(true);
    for (const r of HEAVY_ROWS) expect(Object.isFrozen(r)).toBe(true);
  });

  it('the list with heavy equals sqlite_master after all three files on an empty database', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(read('schema.sql'));
    db.exec(read('schema-answers.sql'));
    db.exec(read('schema-heavy.sql'));
    const rows = masterOf(db);
    expect(rows).toEqual(SCHEMA_OBJECTS_WITH_HEAVY);
    expect(rows.length).toBe(SCHEMA_OBJECTS.length + 8);
    expect(rows.filter((r) => r.type === 'table').length).toBe(16);
    expect(rows).toEqual(MERGED_SORTED([...SCHEMA_OBJECTS, ...HEAVY_LITERAL]));
  });

  it('the list with heavy is frozen, and the base list is unchanged', () => {
    expect(Object.isFrozen(SCHEMA_OBJECTS_WITH_HEAVY)).toBe(true);
    for (const r of SCHEMA_OBJECTS_WITH_HEAVY) expect(Object.isFrozen(r)).toBe(true);
    expect(SCHEMA_OBJECTS.length).toBe(24);
    expect(SCHEMA_OBJECTS.some((r) => HEAVY_LITERAL.some((h) => h.name === r.name))).toBe(false);
    expect(D1_OWN_OBJECTS).toEqual(['_cf_KV', 'sqlite_autoindex__cf_KV_1']);
  });
});

describe('equalRows', () => {
  it('is true for the same rows in the same order, false for any difference', () => {
    expect(equalRows(SCHEMA_OBJECTS, SCHEMA_OBJECTS)).toBe(true);
    expect(equalRows([...SCHEMA_OBJECTS].map((r) => ({ ...r })), SCHEMA_OBJECTS)).toBe(true);
    expect(equalRows([], [])).toBe(true);
    expect(equalRows(SCHEMA_OBJECTS, SCHEMA_OBJECTS_WITH_HEAVY)).toBe(false);
    expect(equalRows(SCHEMA_OBJECTS.slice(1), SCHEMA_OBJECTS)).toBe(false);
    expect(equalRows([...SCHEMA_OBJECTS].reverse(), SCHEMA_OBJECTS)).toBe(false);
    for (const field of ['type', 'name', 'tbl_name', 'sql'] as const) {
      const changed = SCHEMA_OBJECTS.map((r, i) => (i === 3 ? { ...r, [field]: 'x' } : { ...r }));
      expect([field, equalRows(changed, SCHEMA_OBJECTS)]).toEqual([field, false]);
    }
  });
});

describe('the guard accepts exactly the schemas main has at build time', () => {
  it('base alone passes', async () => {
    expect(await schemaHolds(heavyD1({ heavy: false }).db)).toBe(true);
  });

  it('base with the heavy file passes', async () => {
    expect(await schemaHolds(heavyD1().db)).toBe(true);
  });

  it('masterMatches takes either list, and neither with a row missing or added', () => {
    expect(masterMatches([...SCHEMA_OBJECTS], [])).toBe(true);
    expect(masterMatches([...SCHEMA_OBJECTS_WITH_HEAVY], [])).toBe(true);
    expect(masterMatches(SCHEMA_OBJECTS_WITH_HEAVY.slice(1), [])).toBe(false);
    expect(masterMatches(SCHEMA_OBJECTS_WITH_HEAVY.slice(0, -1), [])).toBe(false);
    expect(masterMatches([...SCHEMA_OBJECTS_WITH_HEAVY, HEAVY_LITERAL[0]], [])).toBe(false);
    expect(masterMatches([...SCHEMA_OBJECTS_WITH_HEAVY].reverse(), [])).toBe(false);
    const half = MERGED_SORTED([...SCHEMA_OBJECTS, ...HEAVY_LITERAL.filter((r) => r.tbl_name !== 'paused')]);
    expect(masterMatches(half, [])).toBe(false);
  });

  it("D1's own objects are still excused beside either list", () => {
    const own: Row[] = [
      { type: 'index', name: 'sqlite_autoindex__cf_KV_1', tbl_name: '_cf_KV', sql: null },
      { type: 'table', name: '_cf_KV', tbl_name: '_cf_KV', sql: 'CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB)' },
    ];
    expect(masterMatches([...SCHEMA_OBJECTS_WITH_HEAVY, ...own], [...D1_OWN_OBJECTS])).toBe(true);
    expect(masterMatches([...SCHEMA_OBJECTS, ...own], [...D1_OWN_OBJECTS])).toBe(true);
    expect(masterMatches([...SCHEMA_OBJECTS_WITH_HEAVY, ...own], [])).toBe(false);
  });

  it('a store with the heavy file but not the answering file fails', async () => {
    expect(await schemaHolds(heavyD1({ answers: false }).db)).toBe(false);
  });

  it('a store with neither optional file fails', async () => {
    expect(await schemaHolds(heavyD1({ answers: false, heavy: false }).db)).toBe(false);
  });

  it('a guarded write is ok on either', async () => {
    for (const heavy of [false, true]) {
      const { db } = heavyD1({ heavy });
      const write = db.prepare('INSERT INTO pending_key (project, at) VALUES (?, ?)').bind('example-project', 'x');
      const back = db.prepare('SELECT 1 AS ok FROM pending_key WHERE project IS ? AND at IS ?').bind('example-project', 'x');
      expect([heavy, await guardedBatch(db, [write], back)]).toEqual([heavy, 'ok']);
    }
  });
});

describe('with the pulse file (held-connection): four accepted sets', () => {
  const withPulse = (heavy: boolean): Row[] => {
    const db = new DatabaseSync(':memory:');
    db.exec(read('schema.sql'));
    db.exec(read('schema-answers.sql'));
    if (heavy) db.exec(read('schema-heavy.sql'));
    db.exec(read('schema-pulse.sql'));
    return masterOf(db);
  };

  it('the pulse lists equal sqlite_master after the files, with and without heavy', () => {
    expect(withPulse(false)).toEqual(SCHEMA_OBJECTS_WITH_PULSE);
    expect(withPulse(true)).toEqual(SCHEMA_OBJECTS_WITH_PULSE_AND_HEAVY);
    expect(SCHEMA_OBJECTS_WITH_PULSE_AND_HEAVY).toEqual(MERGED_SORTED([...SCHEMA_OBJECTS_WITH_PULSE, ...HEAVY_LITERAL]));
    expect(Object.isFrozen(SCHEMA_OBJECTS_WITH_PULSE_AND_HEAVY)).toBe(true);
    for (const r of SCHEMA_OBJECTS_WITH_PULSE_AND_HEAVY) expect(Object.isFrozen(r)).toBe(true);
  });

  it('ACCEPTED_SETS is exactly base, base+heavy, base+pulse, base+pulse+heavy, then those four with the live rows; the heavy ones are the four with heavy', async () => {
    const { LIVE_ROWS, RELEASE_ROWS } = await import('../src/schema-guard.ts');
    const four = [SCHEMA_OBJECTS, SCHEMA_OBJECTS_WITH_HEAVY, SCHEMA_OBJECTS_WITH_PULSE, SCHEMA_OBJECTS_WITH_PULSE_AND_HEAVY];
    const eight = [...four, ...four.map((set) => MERGED_SORTED([...set, ...LIVE_ROWS]))];
    expect(ACCEPTED_SETS.length).toBe(16);
    expect(ACCEPTED_SETS).toEqual([...eight, ...eight.map((set) => MERGED_SORTED([...set, ...RELEASE_ROWS]))]);
    expect(Object.isFrozen(ACCEPTED_SETS)).toBe(true);
    expect(ACCEPTED_WITH_HEAVY).toEqual([1, 3, 5, 7, 9, 11, 13, 15].map((i) => ACCEPTED_SETS[i]));
  });

  it('masterMatches takes pulse with heavy, and not with a heavy or pulse row missing', () => {
    expect(masterMatches(withPulse(true), [])).toBe(true);
    expect(masterMatches(withPulse(false), [])).toBe(true);
    expect(masterMatches(withPulse(true).filter((r) => r.name !== 'paused'), [])).toBe(false);
    expect(masterMatches(withPulse(true).filter((r) => r.name !== 'pulse'), [])).toBe(false);
  });
});

describe('heavy with something changed fails', () => {
  const attacks: [string, string][] = [
    ['one column changed', 'DROP TABLE paused; CREATE TABLE paused (project TEXT PRIMARY KEY, since TEXT NOT NULL, resume_id TEXT, resume_from TEXT)'],
    ['one column added', 'DROP TABLE heavy_receipts; CREATE TABLE heavy_receipts (id TEXT PRIMARY KEY, project TEXT NOT NULL, at TEXT NOT NULL, extra TEXT)'],
    ['the old heavy_approvals, without handed_at', 'DROP TABLE heavy_approvals; CREATE TABLE heavy_approvals (id TEXT PRIMARY KEY, project TEXT NOT NULL, key TEXT NOT NULL, text_hash TEXT NOT NULL, from_at TEXT NOT NULL, issued_at TEXT NOT NULL, approved_at TEXT, authenticator_data TEXT, client_data_json TEXT, signature TEXT, withdrawn_at TEXT, withdrawn_by TEXT, delivered_at TEXT)'],
    ['handed_at in another place', 'DROP TABLE heavy_approvals; CREATE TABLE heavy_approvals (id TEXT PRIMARY KEY, project TEXT NOT NULL, key TEXT NOT NULL, text_hash TEXT NOT NULL, from_at TEXT NOT NULL, issued_at TEXT NOT NULL, approved_at TEXT, authenticator_data TEXT, client_data_json TEXT, signature TEXT, withdrawn_at TEXT, withdrawn_by TEXT, delivered_at TEXT, handed_at TEXT)'],
    ['one column dropped', 'ALTER TABLE heavy_items DROP COLUMN gone_at'],
    ['an extra index', 'CREATE INDEX hi ON heavy_items (group_key)'],
    ['an extra index on a base table', 'CREATE INDEX bi ON answers (item)'],
    ['a trigger', 'CREATE TRIGGER ht AFTER INSERT ON heavy_approvals BEGIN DELETE FROM heavy_approvals WHERE id = NEW.id; END'],
    ['a view', 'CREATE VIEW hv AS SELECT 1'],
    ['a temp table', 'CREATE TEMP TABLE heavy_extra (x TEXT)'],
    ['a temp table shadowing a heavy table', 'CREATE TEMP TABLE paused (project TEXT PRIMARY KEY, since TEXT, resume_id TEXT, resume_from TEXT)'],
    ['a temp trigger', 'CREATE TEMP TRIGGER tt AFTER INSERT ON main.heavy_items BEGIN DELETE FROM main.heavy_items; END'],
    ['an extra table', 'CREATE TABLE heavy_more (x TEXT)'],
    ['only three of the four tables', 'DROP TABLE paused'],
    ['only three of the four tables, the receipts gone', 'DROP TABLE heavy_receipts'],
  ];

  it('schemaHolds refuses each', async () => {
    for (const [name, sql] of attacks) {
      const { db, raw } = heavyD1();
      raw.exec(sql);
      expect([name, await schemaHolds(db)]).toEqual([name, false]);
    }
  });

  it('a guarded write answers guard on each', async () => {
    for (const [name, sql] of attacks) {
      const { db, raw } = heavyD1();
      raw.exec(sql);
      const write = db.prepare('SELECT 1').bind();
      const back = db.prepare('SELECT 1 AS ok').bind();
      expect([name, await guardedBatch(db, [write], back)]).toEqual([name, 'guard']);
    }
  });
});

describe('the sql of a heavy row is compared exactly', () => {
  it('a heavy table whose sql differs by one character fails', () => {
    const i = SCHEMA_OBJECTS_WITH_HEAVY.findIndex((r) => r.name === 'heavy_items' && r.type === 'table');
    expect(i).toBeGreaterThan(-1);
    const rows = (sql: string) => SCHEMA_OBJECTS_WITH_HEAVY.map((r, k) => (k === i ? { ...r, sql } : { ...r }));
    const original = SCHEMA_OBJECTS_WITH_HEAVY[i]!.sql!;
    expect(masterMatches(rows(original), [])).toBe(true);
    expect(masterMatches(rows(original + ' '), [])).toBe(false);
    expect(masterMatches(rows(original.toLowerCase()), [])).toBe(false);
    expect(masterMatches(rows(original.replace('gone_at TEXT', 'gone_at TEXT NOT NULL')), [])).toBe(false);
  });
});
