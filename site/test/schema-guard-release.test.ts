// The table of releases in the guard: the accepted shapes, and the one read that says whether the table is there.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ACCEPTED_SETS,
  RELEASE_ROWS,
  guardedBatch,
  heavyAbsent,
  heavySchemaHolds,
  liveSchemaHolds,
  schemaHolds,
  schemaOf,
} from '../src/schema-guard.ts';
import type { D1Like } from '../src/store.ts';
import { answersD1, d1Calls } from './answers-d1.ts';

const read = (name: string) => readFileSync(join(import.meta.dirname, '..', name), 'utf8');

type Row = { type: string; name: string; tbl_name: string; sql: string | null };
const MASTER = 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name';
const masterOf = (raw: DatabaseSync): Row[] => raw.prepare(MASTER).all().map((r) => ({ ...r })) as Row[];

const LINE = 'CREATE TABLE IF NOT EXISTS releases (answer TEXT PRIMARY KEY, project TEXT NOT NULL, at TEXT NOT NULL);';
const LITERAL: Row[] = [
  { type: 'index', name: 'sqlite_autoindex_releases_1', tbl_name: 'releases', sql: null },
  { type: 'table', name: 'releases', tbl_name: 'releases', sql: LINE.replace('IF NOT EXISTS ', '').replace(/;$/, '') },
];

/** The store of the accepted set `i` of the first eight: bit 0 the heavy file, bit 1 the pulse file, bit 2 the live one. */
function older(i: number, releases: boolean) {
  const t = answersD1({ releases });
  if ((i & 1) !== 0) t.raw.exec(read('schema-heavy.sql'));
  if ((i & 2) !== 0) t.raw.exec(read('schema-pulse.sql'));
  if ((i & 4) !== 0) t.raw.exec(read('schema-live.sql'));
  return t;
}
const EIGHT = [0, 1, 2, 3, 4, 5, 6, 7];

const probe = (db: D1Like) => guardedBatch(db, [db.prepare('SELECT 1').bind()], db.prepare('SELECT 1 AS ok').bind());

describe('the table of releases is in its own file', () => {
  it('schema-release.sql is the one line, and no other schema file names the table', () => {
    expect(read('schema-release.sql')).toBe(LINE + '\n');
    for (const file of ['schema.sql', 'schema-answers.sql', 'schema-heavy.sql', 'schema-pulse.sql', 'schema-live.sql']) {
      expect([file, /\breleases\b/i.test(read(file))]).toEqual([file, false]);
    }
  });

  it('RELEASE_ROWS equals what sqlite_master holds after the file, and is frozen', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(read('schema-release.sql'));
    expect(masterOf(db)).toEqual(LITERAL);
    expect(RELEASE_ROWS).toEqual(LITERAL);
    expect(Object.isFrozen(RELEASE_ROWS)).toBe(true);
    for (const r of RELEASE_ROWS) expect(Object.isFrozen(r)).toBe(true);
  });
});

describe('the sixteen accepted shapes', () => {
  it('each of the eight without the table holds, and says the table is not there', async () => {
    for (const i of EIGHT) {
      const { db } = older(i, false);
      expect([i, await schemaOf(db)]).toEqual([i, { holds: true, releases: false }]);
    }
  });

  it('each of the eight with the table is the set eight places on, holds, and says the table is there', async () => {
    expect(ACCEPTED_SETS.length).toBe(16);
    for (const i of EIGHT) {
      const { db, raw } = older(i, true);
      expect([i, masterOf(raw)]).toEqual([i, ACCEPTED_SETS[8 + i]]);
      expect([i, await schemaOf(db)]).toEqual([i, { holds: true, releases: true }]);
      expect([i, await schemaHolds(db)]).toEqual([i, true]);
      expect([i, await heavySchemaHolds(db)]).toEqual([i, (i & 1) !== 0]);
      expect([i, await heavyAbsent(db)]).toEqual([i, (i & 1) === 0]);
      expect([i, await liveSchemaHolds(db)]).toEqual([i, (i & 4) !== 0]);
      expect([i, await probe(db)]).toEqual([i, 'ok']);
    }
  });

  it('schemaOf is one read, with the table and without it', async () => {
    for (const releases of [false, true]) {
      const { db } = older(0, releases);
      const before = d1Calls(db);
      await schemaOf(db);
      expect([releases, d1Calls(db) - before]).toEqual([releases, 1]);
    }
  });

  it('schemaOf never throws: a failed read holds nothing', async () => {
    const down = async (): Promise<never> => {
      throw new Error('down');
    };
    const bound = { run: down, all: down, first: down };
    const dbs: D1Like[] = [
      { prepare: () => ({ bind: () => bound }), batch: down },
      {
        prepare: () => {
          throw new Error('down');
        },
        batch: down,
      },
    ];
    for (const [i, db] of dbs.entries()) expect([i, await schemaOf(db)]).toEqual([i, { holds: false, releases: false }]);
  });
});

describe('a table of releases of the wrong shape', () => {
  const instead = (table: string) => `DROP TABLE releases; CREATE TABLE releases (${table})`;
  const attacks: [string, string][] = [
    ['a column more', 'ALTER TABLE releases ADD COLUMN extra TEXT'],
    ['a column less', instead('answer TEXT PRIMARY KEY, project TEXT NOT NULL')],
    ['without its key', instead('answer TEXT, project TEXT NOT NULL, at TEXT NOT NULL')],
    ['a column that may be empty', instead('answer TEXT PRIMARY KEY, project TEXT NOT NULL, at TEXT')],
    ['the columns in another order', instead('answer TEXT PRIMARY KEY, at TEXT NOT NULL, project TEXT NOT NULL')],
    ['a view in its place', 'DROP TABLE releases; CREATE VIEW releases AS SELECT 1 AS answer'],
    ['an extra index', 'CREATE INDEX releases_project ON releases (project)'],
    ['a trigger', 'CREATE TRIGGER rt AFTER INSERT ON releases BEGIN DELETE FROM releases WHERE answer = NEW.answer; END'],
    ['a temp table over it', 'CREATE TEMP TABLE releases (answer TEXT PRIMARY KEY, project TEXT NOT NULL, at TEXT NOT NULL)'],
  ];

  it('does not hold, as a wrong shape does not today', async () => {
    for (const [name, sql] of attacks) {
      const { db, raw } = answersD1({ releases: true });
      // The store is held before the change, so the refusal is the change's.
      expect([name, await schemaOf(db)]).toEqual([name, { holds: true, releases: true }]);
      raw.exec(sql);
      expect([name, await schemaOf(db)]).toEqual([name, { holds: false, releases: false }]);
      expect([name, await schemaHolds(db)]).toEqual([name, false]);
      expect([name, await probe(db)]).toEqual([name, 'guard']);
    }
  });

  it('the table alone, without the answering file, does not hold', async () => {
    const { db } = answersD1({ answers: false, releases: true });
    expect(await schemaOf(db)).toEqual({ holds: false, releases: false });
  });
});
