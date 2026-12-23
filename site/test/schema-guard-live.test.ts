import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import {
  ACCEPTED_SETS,
  ACCEPTED_WITH_HEAVY,
  ACCEPTED_WITH_LIVE,
  D1_OWN_OBJECTS,
  LIVE_ROWS,
  SCHEMA_OBJECTS,
  guardedBatch,
  heavyAbsent,
  heavySchemaHolds,
  liveSchemaHolds,
  masterMatches,
  schemaHolds,
} from '../src/schema-guard.ts';
import { heavyD1 } from './heavy-d1.ts';

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

type Row = { type: string; name: string; tbl_name: string; sql: string | null };
const MASTER = 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name';
const masterOf = (raw: DatabaseSync): Row[] => raw.prepare(MASTER).all().map((r) => ({ ...r })) as Row[];

const LINES = [
  'CREATE TABLE IF NOT EXISTS live_message (seq INTEGER PRIMARY KEY, project TEXT NOT NULL, id TEXT NOT NULL, chat TEXT NOT NULL, kind TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL, names TEXT, at TEXT NOT NULL, received_at TEXT NOT NULL, session TEXT, signature TEXT, model TEXT, effort TEXT, state TEXT NOT NULL, reason TEXT, read_at TEXT, tries INTEGER NOT NULL DEFAULT 0, reply TEXT, again TEXT, UNIQUE (project, id));',
  'CREATE INDEX IF NOT EXISTS live_message_chat ON live_message (project, chat, seq);',
  'CREATE INDEX IF NOT EXISTS live_message_recent ON live_message (project, received_at);',
  "CREATE INDEX IF NOT EXISTS live_message_waiting ON live_message (project, seq) WHERE state = 'waiting';",
  'CREATE TABLE IF NOT EXISTS live_card (seq INTEGER PRIMARY KEY, project TEXT NOT NULL, id TEXT NOT NULL, chat TEXT NOT NULL, reply TEXT NOT NULL, words TEXT, settles TEXT, why TEXT, replaces TEXT, item TEXT, state TEXT NOT NULL, line TEXT, session TEXT, signature TEXT, at TEXT, sent_at TEXT, had_at TEXT, done_at TEXT, UNIQUE (project, id), UNIQUE (project, reply));',
  "CREATE INDEX IF NOT EXISTS live_card_waiting ON live_card (project, seq) WHERE state = 'sent';",
];

const stored = (line: string): string => line.replace('IF NOT EXISTS ', '').replace(/;$/, '');
const index = (name: string, tbl_name: string, line: string | null): Row => ({ type: 'index', name, tbl_name, sql: line === null ? null : stored(line) });
const table = (name: string, line: string): Row => ({ type: 'table', name, tbl_name: name, sql: stored(line) });

const LIVE_LITERAL: Row[] = [
  index('live_card_waiting', 'live_card', LINES[5]!),
  index('live_message_chat', 'live_message', LINES[1]!),
  index('live_message_recent', 'live_message', LINES[2]!),
  index('live_message_waiting', 'live_message', LINES[3]!),
  index('sqlite_autoindex_live_card_1', 'live_card', null),
  index('sqlite_autoindex_live_card_2', 'live_card', null),
  index('sqlite_autoindex_live_message_1', 'live_message', null),
  table('live_card', LINES[4]!),
  table('live_message', LINES[0]!),
];

/** The four older stores, in the order of the guard's first four sets. */
const OLDER: readonly { heavy: boolean; pulse: boolean }[] = [
  { heavy: false, pulse: false },
  { heavy: true, pulse: false },
  { heavy: false, pulse: true },
  { heavy: true, pulse: true },
];

/** One of the older stores, with the live file over it unless `live` is false. */
function store(o: { heavy?: boolean; pulse?: boolean; live?: boolean } = {}) {
  const t = heavyD1({ heavy: o.heavy === true });
  if (o.pulse === true) t.raw.exec(read('schema-pulse.sql'));
  if (o.live !== false) t.raw.exec(read('schema-live.sql'));
  return t;
}

const probe = (db: ReturnType<typeof store>['db']) =>
  guardedBatch(db, [db.prepare('SELECT 1').bind()], db.prepare('SELECT 1 AS ok').bind());

describe("the guard's live list is what the file adds", () => {
  it('schema-live.sql is the six lines, and the other files name neither table', () => {
    expect(read('schema-live.sql')).toBe(LINES.join('\n') + '\n');
    for (const file of ['schema.sql', 'schema-answers.sql', 'schema-heavy.sql', 'schema-pulse.sql']) {
      expect([file, /\blive_(message|card)\b/i.test(read(file))]).toEqual([file, false]);
    }
  });

  it('LIVE_ROWS equals what sqlite_master holds after the file', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(read('schema-live.sql'));
    expect(masterOf(db)).toEqual(LIVE_LITERAL);
    expect(LIVE_ROWS).toEqual(LIVE_LITERAL);
    expect(Object.isFrozen(LIVE_ROWS)).toBe(true);
    for (const r of LIVE_ROWS) expect(Object.isFrozen(r)).toBe(true);
  });
});

describe('the live tables beside each of the four older stores', () => {
  it('accepts the live tables beside each of the four older stores; holds the schema for each', async () => {
    expect(ACCEPTED_SETS.length).toBe(16);
    expect(ACCEPTED_WITH_LIVE).toEqual([...ACCEPTED_SETS.slice(4, 8), ...ACCEPTED_SETS.slice(12)]);
    expect(Object.isFrozen(ACCEPTED_WITH_LIVE)).toBe(true);
    for (const [i, older] of OLDER.entries()) {
      const { db, raw } = store(older);
      expect([i, masterOf(raw)]).toEqual([i, ACCEPTED_SETS[4 + i]]);
      expect([i, masterMatches(masterOf(raw), [...D1_OWN_OBJECTS])]).toEqual([i, true]);
      expect([i, await schemaHolds(db)]).toEqual([i, true]);
      expect([i, await liveSchemaHolds(db)]).toEqual([i, true]);
      expect([i, await heavySchemaHolds(db)]).toEqual([i, older.heavy]);
      expect([i, await probe(db)]).toEqual([i, 'ok']);
      for (const r of ACCEPTED_SETS[4 + i]!) expect(Object.isFrozen(r)).toBe(true);
    }
    expect(ACCEPTED_WITH_HEAVY.length).toBe(8);
  });

  it('liveSchemaHolds is false for each older store without the live tables, which is still held', async () => {
    for (const [i, older] of OLDER.entries()) {
      const { db } = store({ ...older, live: false });
      expect([i, await schemaHolds(db)]).toEqual([i, true]);
      expect([i, await liveSchemaHolds(db)]).toEqual([i, false]);
    }
  });
});

describe('a read that fails', () => {
  it('liveSchemaHolds gives false, and never throws', async () => {
    const down = async (): Promise<never> => {
      throw new Error('down');
    };
    const bound = { run: down, all: down, first: down };
    const dbs = [
      { prepare: () => ({ bind: () => bound }), batch: down },
      {
        prepare: () => {
          throw new Error('down');
        },
        batch: down,
      },
    ];
    for (const [i, db] of dbs.entries()) expect([i, await liveSchemaHolds(db)]).toEqual([i, false]);
  });
});

describe('the live tables with something changed fail', () => {
  const only = (from: number, to: number) => LINES.slice(from, to).join('\n');
  const attacks: [string, (raw: DatabaseSync) => void][] = [
    ['live_message alone', (raw) => raw.exec('DROP TABLE live_card')],
    ['live_card alone', (raw) => raw.exec('DROP TABLE live_message')],
    ['a column more on live_message', (raw) => raw.exec('ALTER TABLE live_message ADD COLUMN extra TEXT')],
    ['a column more on live_card', (raw) => raw.exec('ALTER TABLE live_card ADD COLUMN extra TEXT')],
    ['a missing index', (raw) => raw.exec('DROP INDEX live_message_recent')],
    ['a missing partial index', (raw) => raw.exec('DROP INDEX live_card_waiting')],
    [
      'the message index without its WHERE',
      (raw) => raw.exec('DROP INDEX live_message_waiting; CREATE INDEX live_message_waiting ON live_message (project, seq)'),
    ],
    [
      'the card index without its WHERE',
      (raw) => raw.exec('DROP INDEX live_card_waiting; CREATE INDEX live_card_waiting ON live_card (project, seq)'),
    ],
    [
      'a trigger on live_message',
      (raw) => raw.exec('CREATE TRIGGER lt AFTER INSERT ON live_message BEGIN DELETE FROM live_message WHERE seq = NEW.seq; END'),
    ],
  ];

  it('refuses one table alone, a column more, a missing index, an index without its WHERE, a trigger on live_message', async () => {
    for (const [name, attack] of attacks) {
      const { db, raw } = store({ heavy: true, pulse: true });
      // The store is held before the change, so the refusal is the change's.
      expect([name, await schemaHolds(db)]).toEqual([name, true]);
      attack(raw);
      expect([name, await schemaHolds(db)]).toEqual([name, false]);
      expect([name, await liveSchemaHolds(db)]).toEqual([name, false]);
      expect([name, await probe(db)]).toEqual([name, 'guard']);
    }
  });

  it('refuses a half of the file laid over the base store', async () => {
    for (const [name, sql] of [['the message lines', only(0, 4)], ['the card lines', only(4, 6)]] as const) {
      const { db, raw } = store({ live: false });
      raw.exec(sql);
      expect([name, await schemaHolds(db)]).toEqual([name, false]);
    }
    expect(masterMatches([...SCHEMA_OBJECTS, ...LIVE_LITERAL], [])).toBe(false);
  });
});

describe('heavyAbsent beside the live tables', () => {
  it('heavyAbsent stays true beside the live tables', async () => {
    for (const pulse of [false, true]) {
      expect([pulse, await heavyAbsent(store({ pulse }).db)]).toEqual([pulse, true]);
      expect([pulse, await heavyAbsent(store({ pulse, heavy: true }).db)]).toEqual([pulse, false]);
    }
  });
});
