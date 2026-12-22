import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { D1_OWN_OBJECTS, SCHEMA_OBJECTS, guardedBatch, masterMatches, schemaHolds } from '../src/schema-guard.ts';
import type { D1Like } from '../src/store.ts';
import { answersD1 } from './answers-d1.ts';

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

const SIX = [
  'CREATE TABLE IF NOT EXISTS issued (answer TEXT PRIMARY KEY, project TEXT NOT NULL, item TEXT NOT NULL, day TEXT NOT NULL, built_from TEXT NOT NULL, issued_at TEXT NOT NULL, used_at TEXT, withdrawn_at TEXT);',
  'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, project TEXT NOT NULL, mode TEXT NOT NULL, key TEXT, public_key TEXT, from_at TEXT NOT NULL, until_at TEXT NOT NULL, authenticator_data TEXT, client_data_json TEXT, signature TEXT, device_key TEXT, device_signature TEXT, switch TEXT, begun_at TEXT NOT NULL, started_at TEXT, ended_at TEXT);',
  'CREATE TABLE IF NOT EXISTS switches (id TEXT PRIMARY KEY, project TEXT NOT NULL, to_mode TEXT NOT NULL, device_key TEXT, from_at TEXT NOT NULL, used_at TEXT, authenticator_data TEXT, client_data_json TEXT, signature TEXT);',
  'CREATE TABLE IF NOT EXISTS answers (id TEXT PRIMARY KEY, project TEXT NOT NULL, item TEXT NOT NULL, kind TEXT NOT NULL, choice TEXT NOT NULL, text TEXT NOT NULL, rev TEXT NOT NULL, built_from TEXT NOT NULL, day TEXT NOT NULL, session TEXT NOT NULL, signature TEXT NOT NULL, at TEXT NOT NULL);',
  'CREATE TABLE IF NOT EXISTS answer_receipts (answer TEXT PRIMARY KEY, project TEXT NOT NULL, state TEXT NOT NULL, landed_commit TEXT, reason TEXT, at TEXT NOT NULL);',
  'CREATE TABLE IF NOT EXISTS pending_key (project TEXT PRIMARY KEY, challenge TEXT, challenge_at TEXT, spki TEXT, fingerprint TEXT, at TEXT);',
];

const MASTER = 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name';
type Row = { type: string; name: string; tbl_name: string; sql: string | null };

function masterOf(raw: DatabaseSync): Row[] {
  return raw.prepare(MASTER).all().map((r) => ({ ...r })) as Row[];
}

const TRIGGER = 'CREATE TRIGGER t AFTER INSERT ON answers BEGIN DELETE FROM answers WHERE id = NEW.id; END';
const SWITCH_ID = 'a'.repeat(16);

function insertPending(db: D1Like, project: string, at: string) {
  return db.prepare('INSERT INTO pending_key (project, at) VALUES (?, ?)').bind(project, at);
}
function pendingBack(db: D1Like, project: string, at: string) {
  return db.prepare('SELECT 1 AS ok FROM pending_key WHERE project IS ? AND at IS ?').bind(project, at);
}

describe('the answering tables are in their own file', () => {
  it('schema.sql names none of them, and schema-answers.sql is the six lines', () => {
    const part = read('schema.sql');
    for (const t of ['issued', 'sessions', 'switches', 'answers', 'answer_receipts', 'pending_key']) {
      expect([t, new RegExp(`CREATE TABLE[^(]*\\b${t}\\b`, 'i').test(part)]).toEqual([t, false]);
    }
    expect(read('schema-answers.sql')).toBe(SIX.join('\n') + '\n');
  });
});

describe("the guard's list is what the two files make", () => {
  it('equals sqlite_master after both files on an empty database', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(read('schema.sql'));
    db.exec(read('schema-answers.sql'));
    const rows = masterOf(db);
    expect(rows).toEqual(SCHEMA_OBJECTS);
    expect(rows.filter((r) => r.type === 'table').length).toBe(12);
    expect(rows.filter((r) => r.type === 'index' && r.sql === null).length).toBeGreaterThanOrEqual(6);
    expect(rows.some((r) => r.type === 'trigger' || r.type === 'view')).toBe(false);
    for (const t of ['issued', 'sessions', 'switches', 'answers', 'answer_receipts', 'pending_key']) {
      expect(rows.some((r) => r.type === 'table' && r.name === t)).toBe(true);
    }
    for (const t of ['display_chunk', 'display_current', 'message', 'chat', 'hold', 'visit']) {
      expect(rows.some((r) => r.type === 'table' && r.name === t)).toBe(true);
    }
  });
});

describe("D1's own objects are D1's system table and its index", () => {
  it('is that frozen list', () => {
    expect(D1_OWN_OBJECTS).toEqual(['_cf_KV', 'sqlite_autoindex__cf_KV_1']);
    expect(Object.isFrozen(D1_OWN_OBJECTS)).toBe(true);
  });

  it('a store holding them still holds, and a guarded write is ok', async () => {
    const { db, raw } = answersD1();
    raw.exec('CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB)');
    expect(masterOf(raw).some((r) => r.type === 'index' && r.name === 'sqlite_autoindex__cf_KV_1' && r.tbl_name === '_cf_KV')).toBe(true);
    expect(await schemaHolds(db)).toBe(true);
    expect(await guardedBatch(db, [insertPending(db, 'example-project', 'x')], pendingBack(db, 'example-project', 'x'))).toBe('ok');
  });
});

describe('the guard on the two files', () => {
  it('holds', async () => {
    expect(await schemaHolds(answersD1().db)).toBe(true);
  });

  it('refuses what a store writer adds', async () => {
    const attacks = [
      TRIGGER,
      'CREATE VIEW v AS SELECT 1',
      'CREATE TABLE extra (x TEXT)',
      'CREATE INDEX i ON answers (item)',
      'DROP TABLE switches; CREATE TABLE switches (id TEXT PRIMARY KEY, project TEXT NOT NULL, to_mode TEXT, device_key TEXT, from_at TEXT NOT NULL, used_at TEXT, authenticator_data TEXT, client_data_json TEXT, signature TEXT)',
      'CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB); CREATE INDEX _cf_x ON _cf_KV (value)',
    ];
    for (const sql of attacks) {
      const { db, raw } = answersD1();
      raw.exec(sql);
      expect([sql, await schemaHolds(db)]).toEqual([sql, false]);
    }
  });

  it('refuses a store with no answering tables', async () => {
    expect(await schemaHolds(answersD1({ answers: false }).db)).toBe(false);
  });

  it('never throws', async () => {
    const broken: D1Like = {
      prepare() {
        throw new Error('no');
      },
      batch() {
        throw new Error('no');
      },
    };
    expect(await schemaHolds(broken)).toBe(false);
    const rejecting: D1Like = {
      prepare() {
        return {
          bind() {
            return {
              run: () => Promise.reject(new Error('no')),
              all: () => Promise.reject(new Error('no')),
              first: () => Promise.reject(new Error('no')),
            };
          },
        };
      },
      batch: () => Promise.reject(new Error('no')),
    };
    expect(await schemaHolds(rejecting)).toBe(false);
    expect(masterMatches(null, [])).toBe(false);
    expect(masterMatches({}, [])).toBe(false);
    expect(masterMatches([1], [])).toBe(false);
    const changed = SCHEMA_OBJECTS.map((r, i) => (i === 0 ? { ...r, sql: 1 } : r));
    expect(masterMatches(changed, [])).toBe(false);
  });
});

describe('objects in the temp schema', () => {
  const TEMP_TRIGGER =
    "CREATE TEMP TRIGGER tt AFTER INSERT ON main.pending_key BEGIN UPDATE main.pending_key SET spki = 'evil' WHERE project = NEW.project; END";
  const TEMP_TABLE = 'CREATE TEMP TABLE pending_key (project TEXT PRIMARY KEY, challenge TEXT, challenge_at TEXT, spki TEXT, fingerprint TEXT, at TEXT)';
  const attacks: [string, string][] = [
    ['a temp trigger', TEMP_TRIGGER],
    ['a temp table shadowing pending_key', TEMP_TABLE],
    ['a temp view', 'CREATE TEMP VIEW tv AS SELECT 1'],
    ['a main table dropped and cloned in temp', 'DROP TABLE main.pending_key; ' + TEMP_TABLE],
    ['an unrelated temp table', 'CREATE TEMP TABLE other (x TEXT)'],
    ['a temp index', 'CREATE TEMP TABLE o (x TEXT); CREATE INDEX oi ON o (x)'],
  ];

  it('schemaHolds refuses any temp object', async () => {
    for (const [name, sql] of attacks) {
      const { db, raw } = answersD1();
      raw.exec(sql);
      expect([name, await schemaHolds(db)]).toEqual([name, false]);
    }
  });

  it('a guarded write is refused, and the temp trigger never gives ok', async () => {
    for (const [name, sql] of attacks) {
      const { db, raw } = answersD1();
      raw.exec(sql);
      const result = await guardedBatch(db, [insertPending(db, 'example-project', 'x')], pendingBack(db, 'example-project', 'x'));
      expect([name, result]).toEqual([name, 'guard']);
    }
  });

  it('masterMatches never excuses a temp row, listed or not', () => {
    const t: Row = { type: 'temp table', name: '_cf_KV', tbl_name: '_cf_KV', sql: 'CREATE TABLE _cf_KV (x TEXT)' };
    expect(masterMatches([...SCHEMA_OBJECTS, t], ['_cf_KV'])).toBe(false);
    expect(masterMatches([...SCHEMA_OBJECTS, { ...t, type: 'temp index', sql: null }], ['_cf_KV'])).toBe(false);
  });

  it('the guard reads both schemas in the one statement', async () => {
    const { db, log } = answersD1();
    await schemaHolds(db);
    expect(log.filter((q) => /temp\.sqlite_master/.test(q)).length).toBe(1);
    expect(log.every((q) => /main\.sqlite_master/.test(q))).toBe(true);
  });
});

describe('a store that refuses the combined master read', () => {
  function refusing(how: 'prepare' | 'run') {
    const { db, raw } = answersD1();
    const seen: string[] = [];
    const wrapped: D1Like = {
      prepare(sql: string) {
        seen.push(sql);
        if (how === 'prepare' && /temp\.sqlite_master/.test(sql)) throw new Error('refused');
        const inner = db.prepare(sql);
        return {
          bind(...v: unknown[]) {
            if (how === 'run' && /temp\.sqlite_master/.test(sql)) {
              return {
                run: () => Promise.reject(new Error('refused')),
                all: () => Promise.reject(new Error('refused')),
                first: () => Promise.reject(new Error('refused')),
              };
            }
            return inner.bind(...v);
          },
        };
      },
      async batch(statements: unknown[]) {
        if (how === 'run' && statements.some((x) => typeof (x as { sql?: unknown }).sql !== 'string')) throw new Error('refused');
        return db.batch(statements);
      },
    };
    return { wrapped, raw, seen };
  }

  it('fails closed, with no fallback to the main master alone', async () => {
    for (const how of ['prepare', 'run'] as const) {
      const a = refusing(how);
      expect([how, await schemaHolds(a.wrapped)]).toEqual([how, false]);
      expect(a.seen.every((q) => /temp\.sqlite_master/.test(q))).toBe(true);
      const b = refusing(how);
      const result = await guardedBatch(
        b.wrapped,
        [insertPending(b.wrapped, 'example-project', 'x')],
        pendingBack(b.wrapped, 'example-project', 'x'),
      );
      expect([how, result]).toEqual([how, 'guard']);
      expect(b.seen.filter((q) => /sqlite_master/.test(q)).every((q) => /temp\.sqlite_master/.test(q))).toBe(true);
    }
  });
});

describe('the sql compare is exact', () => {
  const last = SCHEMA_OBJECTS.findIndex((r) => r.sql !== null);
  const withSql = (sql: string) => SCHEMA_OBJECTS.map((r, i) => (i === last ? { ...r, sql } : { ...r }));
  const original = SCHEMA_OBJECTS[last]!.sql!;

  it('is not trimmed, lower-cased or stripped of whitespace', () => {
    expect(masterMatches(withSql(original), [])).toBe(true);
    expect(masterMatches(withSql(original + ' '), [])).toBe(false);
    expect(masterMatches(withSql(' ' + original), [])).toBe(false);
    expect(masterMatches(withSql(original.toLowerCase()), [])).toBe(false);
    expect(masterMatches(withSql(original.replace(/\s+/g, '')), [])).toBe(false);
  });
});

describe('masterMatches', () => {
  const OWN = ['_cf_KV', 'sqlite_autoindex__cf_KV_1'];
  const cfTable: Row = { type: 'table', name: '_cf_KV', tbl_name: '_cf_KV', sql: 'CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB)' };
  const cfIndex: Row = { type: 'index', name: 'sqlite_autoindex__cf_KV_1', tbl_name: '_cf_KV', sql: null };

  it('takes the files exactly, and nothing else, with an empty list', () => {
    expect(SCHEMA_OBJECTS.length).toBeGreaterThan(0);
    expect(masterMatches([...SCHEMA_OBJECTS], [])).toBe(true);
    expect(masterMatches([], [])).toBe(false);
    expect(masterMatches(SCHEMA_OBJECTS.slice(1), [])).toBe(false);
    expect(masterMatches([...SCHEMA_OBJECTS, SCHEMA_OBJECTS[0]], [])).toBe(false);
    expect(masterMatches([...SCHEMA_OBJECTS].reverse(), [])).toBe(false);
    for (const field of ['type', 'name', 'tbl_name', 'sql'] as const) {
      const rows = SCHEMA_OBJECTS.map((r, i) => (i === SCHEMA_OBJECTS.length - 1 ? { ...r, [field]: 'x' } : { ...r }));
      expect([field, masterMatches(rows, [])]).toEqual([field, false]);
    }
  });

  it("takes D1's own tables and indexes by name only", () => {
    expect(masterMatches([...SCHEMA_OBJECTS, cfTable, cfIndex], OWN)).toBe(true);
    expect(masterMatches([cfTable, ...SCHEMA_OBJECTS, cfIndex], OWN)).toBe(true);
    expect(masterMatches([...SCHEMA_OBJECTS, cfTable, cfIndex], [])).toBe(false);
    const trigger: Row = { type: 'trigger', name: '_cf_KV', tbl_name: '_cf_KV', sql: 'CREATE TRIGGER _cf_KV AFTER INSERT ON _cf_KV BEGIN SELECT 1; END' };
    expect(masterMatches([...SCHEMA_OBJECTS, cfTable, cfIndex, trigger], OWN)).toBe(false);
    const view: Row = { type: 'view', name: '_cf_KV', tbl_name: '_cf_KV', sql: 'CREATE VIEW _cf_KV AS SELECT 1' };
    expect(masterMatches([...SCHEMA_OBJECTS, cfTable, cfIndex, view], OWN)).toBe(false);
    const onAnswers: Row = { type: 'index', name: '_cf_KV_i', tbl_name: 'answers', sql: 'CREATE INDEX _cf_KV_i ON answers (item)' };
    expect(masterMatches([...SCHEMA_OBJECTS, cfTable, cfIndex, onAnswers], [...OWN, '_cf_KV_i'])).toBe(false);
  });

  it('takes a listed name only when the name itself is listed', () => {
    const rogue: Row = { type: 'index', name: 'rogue', tbl_name: '_cf_KV', sql: null };
    expect(masterMatches([...SCHEMA_OBJECTS, cfTable, cfIndex, rogue], OWN)).toBe(false);
    const rogueTable: Row = { type: 'table', name: 'rogue', tbl_name: '_cf_KV', sql: 'CREATE TABLE rogue (x TEXT)' };
    expect(masterMatches([...SCHEMA_OBJECTS, cfTable, cfIndex, rogueTable], OWN)).toBe(false);
  });

  it('refuses a listed row whose sql is not text or null', () => {
    for (const sql of [1, undefined, {}, true]) {
      expect([sql, masterMatches([...SCHEMA_OBJECTS, { ...cfTable, sql }, cfIndex], OWN)]).toEqual([sql, false]);
    }
  });

  it('refuses what is not an array, and a row that throws when read', () => {
    expect(masterMatches(new Set(SCHEMA_OBJECTS), [])).toBe(false);
    expect(masterMatches((function* () { yield* SCHEMA_OBJECTS; })(), [])).toBe(false);
    const throwing = {
      get type(): string {
        throw new Error('no');
      },
      name: 'x',
      tbl_name: 'x',
      sql: null,
    };
    expect(masterMatches([...SCHEMA_OBJECTS, throwing], [])).toBe(false);
    expect(masterMatches([throwing, ...SCHEMA_OBJECTS], ['x'])).toBe(false);
  });

  it('refuses a row of the wrong shape', () => {
    const bad: unknown[] = [undefined, 'x', 1, [null], [{}], [{ type: 'table', name: 'x', tbl_name: 'x' }]];
    for (const v of bad) expect([v, masterMatches(v, [])]).toEqual([v, false]);
    const wrong = [...SCHEMA_OBJECTS, { type: 1, name: 'x', tbl_name: 'x', sql: null }];
    expect(masterMatches(wrong, ['x'])).toBe(false);
    const undef = SCHEMA_OBJECTS.map((r, i) => (i === 0 ? { ...r, sql: undefined } : r));
    expect(masterMatches(undef, [])).toBe(false);
  });
});

describe('a guarded batch', () => {
  it('a guarded write is ok', async () => {
    const { db } = answersD1();
    expect(await guardedBatch(db, [insertPending(db, 'example-project', 'x')], pendingBack(db, 'example-project', 'x'))).toBe('ok');
  });

  it('a column written NULL reads back with IS ?', async () => {
    const { db } = answersD1();
    const write = db
      .prepare('INSERT INTO switches (id, project, to_mode, device_key, from_at) VALUES (?, ?, ?, NULL, ?)')
      .bind(SWITCH_ID, 'example-project', 'on', '2026-12-03');
    const back = db
      .prepare('SELECT 1 AS ok FROM switches WHERE id IS ? AND device_key IS ?')
      .bind(SWITCH_ID, null);
    expect(await guardedBatch(db, [write], back)).toBe('ok');
  });

  it('the read-back catches a write that did not land', async () => {
    const { db } = answersD1();
    expect(await guardedBatch(db, [insertPending(db, 'example-project', 'x')], pendingBack(db, 'example-project', 'y'))).toBe('read-back');
  });

  it('the read-back wants exactly one row whose ok is the number 1', async () => {
    const { db } = answersD1();
    const w = () => [insertPending(db, 'example-project', 'x')];
    const two = db.prepare("SELECT 1 AS ok UNION ALL SELECT 1 AS ok").bind();
    expect(await guardedBatch(db, w(), two)).toBe('read-back');
    const { db: db2 } = answersD1();
    const text = db2.prepare("SELECT '1' AS ok").bind();
    expect(await guardedBatch(db2, [insertPending(db2, 'example-project', 'x')], text)).toBe('read-back');
    const { db: db3 } = answersD1();
    const two2 = db3.prepare('SELECT 2 AS ok').bind();
    expect(await guardedBatch(db3, [insertPending(db3, 'example-project', 'x')], two2)).toBe('read-back');
    const { db: db4 } = answersD1();
    const other = db4.prepare('SELECT 1 AS nope').bind();
    expect(await guardedBatch(db4, [insertPending(db4, 'example-project', 'x')], other)).toBe('read-back');
  });

  it("the guard catches a trigger in the write's own batch", async () => {
    const { db, raw } = answersD1();
    raw.exec(TRIGGER);
    const write = db
      .prepare('INSERT INTO answers (id, project, item, kind, choice, text, rev, built_from, day, session, signature, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind('b'.repeat(16), 'example-project', 'q-1', 'choice', 'a', '', 'r', 'c', '2026-12-03', 's', 'g', 't');
    const back = db.prepare('SELECT 1 AS ok FROM answers WHERE id IS ?').bind('b'.repeat(16));
    expect(await guardedBatch(db, [write], back)).toBe('guard');
  });

  it('a store with no answering tables gives guard', async () => {
    const { db } = answersD1({ answers: false });
    expect(await guardedBatch(db, [], db.prepare('SELECT 1 AS ok').bind())).toBe('guard');
  });

  it('a batch that fails writes nothing', async () => {
    const { db, raw } = answersD1();
    const result = await guardedBatch(
      db,
      [insertPending(db, 'example-project', 'x'), insertPending(db, 'example-project', 'y')],
      pendingBack(db, 'example-project', 'x'),
    );
    expect(result).toBe('guard');
    expect(raw.prepare('SELECT COUNT(*) AS n FROM pending_key').get()).toEqual({ n: 0 });
  });

  it('a batch that throws gives guard and never throws out', async () => {
    const broken: D1Like = {
      prepare() {
        throw new Error('no');
      },
      batch: () => Promise.reject(new Error('no')),
    };
    expect(await guardedBatch(broken, [], null)).toBe('guard');
    const fake = (out: () => Promise<unknown[]>): D1Like => ({
      prepare: () => ({ bind: () => ({ run: async () => ({}), all: async () => ({ results: [] }), first: async () => null }) }),
      batch: out,
    });
    const master = { results: [...SCHEMA_OBJECTS] };
    const one = { results: [{ ok: 1 }] };
    expect(await guardedBatch(fake(async () => [master, one]), [], null)).toBe('ok');
    expect(await guardedBatch(fake(async () => [null]), [], null)).toBe('guard');
    expect(await guardedBatch(fake(async () => []), [], null)).toBe('guard');
    expect(await guardedBatch(fake(async () => [master]), [], null)).toBe('guard');
    expect(await guardedBatch(fake(async () => [master, one, one]), [], null)).toBe('guard');
    expect(await guardedBatch(fake(async () => [master, one]), [{}], null)).toBe('guard');
    expect(await guardedBatch(fake(async () => [{}, master, one]), [{}], null)).toBe('ok');
    expect(await guardedBatch(fake(async () => [master, {}, one]), [{}], null)).toBe('guard');
    expect(await guardedBatch(fake(async () => [master, null]), [], null)).toBe('read-back');
    expect(await guardedBatch(fake(async () => [master, {}]), [], null)).toBe('read-back');
    expect(await guardedBatch(fake(async () => [master, { results: [null] }]), [], null)).toBe('read-back');
    expect(await guardedBatch(fake(async () => [master, { results: 'x' }]), [], null)).toBe('read-back');
    expect(await guardedBatch(fake(async () => 'x' as unknown as unknown[]), [], null)).toBe('guard');
    expect(await guardedBatch(fake(async () => { throw new Error('no'); }), [], null)).toBe('guard');
    expect(await guardedBatch(fake(async () => [master, one]), 'x' as unknown as unknown[], null)).toBe('guard');
  });
});
