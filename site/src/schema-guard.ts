import type { D1Like } from './store.ts';

export type Write = 'ok' | 'guard' | 'read-back';

interface MasterRow {
  type: string;
  name: string;
  tbl_name: string;
  sql: string | null;
}

// The rows of sqlite_master after site/schema.sql then site/schema-answers.sql run on an empty database.
export const SCHEMA_OBJECTS: readonly MasterRow[] = [
  { type: 'index', name: 'sqlite_autoindex_answer_receipts_1', tbl_name: 'answer_receipts', sql: null },
  { type: 'index', name: 'sqlite_autoindex_answers_1', tbl_name: 'answers', sql: null },
  { type: 'index', name: 'sqlite_autoindex_chat_1', tbl_name: 'chat', sql: null },
  { type: 'index', name: 'sqlite_autoindex_display_chunk_1', tbl_name: 'display_chunk', sql: null },
  { type: 'index', name: 'sqlite_autoindex_display_current_1', tbl_name: 'display_current', sql: null },
  { type: 'index', name: 'sqlite_autoindex_hold_1', tbl_name: 'hold', sql: null },
  { type: 'index', name: 'sqlite_autoindex_issued_1', tbl_name: 'issued', sql: null },
  { type: 'index', name: 'sqlite_autoindex_message_1', tbl_name: 'message', sql: null },
  { type: 'index', name: 'sqlite_autoindex_pending_key_1', tbl_name: 'pending_key', sql: null },
  { type: 'index', name: 'sqlite_autoindex_sessions_1', tbl_name: 'sessions', sql: null },
  { type: 'index', name: 'sqlite_autoindex_switches_1', tbl_name: 'switches', sql: null },
  { type: 'index', name: 'sqlite_autoindex_visit_1', tbl_name: 'visit', sql: null },
  { type: 'table', name: 'answer_receipts', tbl_name: 'answer_receipts', sql: 'CREATE TABLE answer_receipts (answer TEXT PRIMARY KEY, project TEXT NOT NULL, state TEXT NOT NULL, landed_commit TEXT, reason TEXT, at TEXT NOT NULL)' },
  { type: 'table', name: 'answers', tbl_name: 'answers', sql: 'CREATE TABLE answers (id TEXT PRIMARY KEY, project TEXT NOT NULL, item TEXT NOT NULL, kind TEXT NOT NULL, choice TEXT NOT NULL, text TEXT NOT NULL, rev TEXT NOT NULL, built_from TEXT NOT NULL, day TEXT NOT NULL, session TEXT NOT NULL, signature TEXT NOT NULL, at TEXT NOT NULL)' },
  { type: 'table', name: 'chat', tbl_name: 'chat', sql: 'CREATE TABLE chat (project TEXT, item TEXT, settled_at TEXT, PRIMARY KEY (project, item))' },
  { type: 'table', name: 'display_chunk', tbl_name: 'display_chunk', sql: 'CREATE TABLE display_chunk (project TEXT, version TEXT, seq INTEGER, data TEXT NOT NULL, PRIMARY KEY (project, version, seq))' },
  { type: 'table', name: 'display_current', tbl_name: 'display_current', sql: 'CREATE TABLE display_current (project TEXT PRIMARY KEY, version TEXT NOT NULL, built_commit TEXT NOT NULL, built_at TEXT NOT NULL, received_at TEXT NOT NULL)' },
  { type: 'table', name: 'hold', tbl_name: 'hold', sql: 'CREATE TABLE hold (project TEXT, item TEXT, at TEXT NOT NULL, PRIMARY KEY (project, item))' },
  { type: 'table', name: 'issued', tbl_name: 'issued', sql: 'CREATE TABLE issued (answer TEXT PRIMARY KEY, project TEXT NOT NULL, item TEXT NOT NULL, day TEXT NOT NULL, built_from TEXT NOT NULL, issued_at TEXT NOT NULL, used_at TEXT, withdrawn_at TEXT)' },
  { type: 'table', name: 'message', tbl_name: 'message', sql: 'CREATE TABLE message (id TEXT PRIMARY KEY, project TEXT NOT NULL, item TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL, picked_up_at TEXT)' },
  { type: 'table', name: 'pending_key', tbl_name: 'pending_key', sql: 'CREATE TABLE pending_key (project TEXT PRIMARY KEY, challenge TEXT, challenge_at TEXT, spki TEXT, fingerprint TEXT, at TEXT)' },
  { type: 'table', name: 'sessions', tbl_name: 'sessions', sql: 'CREATE TABLE sessions (id TEXT PRIMARY KEY, project TEXT NOT NULL, mode TEXT NOT NULL, key TEXT, public_key TEXT, from_at TEXT NOT NULL, until_at TEXT NOT NULL, authenticator_data TEXT, client_data_json TEXT, signature TEXT, device_key TEXT, device_signature TEXT, switch TEXT, begun_at TEXT NOT NULL, started_at TEXT, ended_at TEXT)' },
  { type: 'table', name: 'switches', tbl_name: 'switches', sql: 'CREATE TABLE switches (id TEXT PRIMARY KEY, project TEXT NOT NULL, to_mode TEXT NOT NULL, device_key TEXT, from_at TEXT NOT NULL, used_at TEXT, authenticator_data TEXT, client_data_json TEXT, signature TEXT)' },
  { type: 'table', name: 'visit', tbl_name: 'visit', sql: 'CREATE TABLE visit (reader TEXT, project TEXT, at TEXT NOT NULL, previous_at TEXT, PRIMARY KEY (reader, project))' },
];
for (const r of SCHEMA_OBJECTS) Object.freeze(r);
Object.freeze(SCHEMA_OBJECTS);

// The rows site/schema-heavy.sql adds, sql as SQLite stores it (no IF NOT EXISTS, no semicolon).
export const HEAVY_ROWS: readonly MasterRow[] = Object.freeze(
  [
    { type: 'index', name: 'sqlite_autoindex_heavy_approvals_1', tbl_name: 'heavy_approvals', sql: null },
    { type: 'index', name: 'sqlite_autoindex_heavy_items_1', tbl_name: 'heavy_items', sql: null },
    { type: 'index', name: 'sqlite_autoindex_heavy_receipts_1', tbl_name: 'heavy_receipts', sql: null },
    { type: 'index', name: 'sqlite_autoindex_paused_1', tbl_name: 'paused', sql: null },
    { type: 'table', name: 'heavy_approvals', tbl_name: 'heavy_approvals', sql: 'CREATE TABLE heavy_approvals (id TEXT PRIMARY KEY, project TEXT NOT NULL, key TEXT NOT NULL, text_hash TEXT NOT NULL, from_at TEXT NOT NULL, issued_at TEXT NOT NULL, approved_at TEXT, authenticator_data TEXT, client_data_json TEXT, signature TEXT, withdrawn_at TEXT, withdrawn_by TEXT, handed_at TEXT, delivered_at TEXT)' },
    { type: 'table', name: 'heavy_items', tbl_name: 'heavy_items', sql: 'CREATE TABLE heavy_items (key TEXT PRIMARY KEY, project TEXT NOT NULL, action TEXT NOT NULL, params TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, group_key TEXT NOT NULL, asked_at TEXT NOT NULL, gone_at TEXT)' },
    { type: 'table', name: 'heavy_receipts', tbl_name: 'heavy_receipts', sql: 'CREATE TABLE heavy_receipts (id TEXT PRIMARY KEY, project TEXT NOT NULL, at TEXT NOT NULL)' },
    { type: 'table', name: 'paused', tbl_name: 'paused', sql: 'CREATE TABLE paused (project TEXT PRIMARY KEY, since TEXT, resume_id TEXT, resume_from TEXT)' },
  ].map((r) => Object.freeze(r)),
);

/** A frozen copy of `base` plus `extra`, sorted by type then name as the master read is. */
function withRows(base: readonly MasterRow[], extra: readonly MasterRow[]): readonly MasterRow[] {
  const all = [...base, ...extra].map((r) => Object.freeze({ ...r }));
  all.sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return Object.freeze(all);
}

export const SCHEMA_OBJECTS_WITH_HEAVY: readonly MasterRow[] = withRows(SCHEMA_OBJECTS, HEAVY_ROWS);

// The same rows plus the pulse table (site/schema-pulse.sql) and the index SQLite names for its primary key.
const PULSE_ROWS: readonly MasterRow[] = [
  { type: 'index', name: 'sqlite_autoindex_pulse_1', tbl_name: 'pulse', sql: null },
  { type: 'table', name: 'pulse', tbl_name: 'pulse', sql: 'CREATE TABLE pulse (project TEXT PRIMARY KEY, mac_seq INTEGER NOT NULL DEFAULT 0, page_seq INTEGER NOT NULL DEFAULT 0, mac_seen_at TEXT, wake TEXT)' },
];
export const SCHEMA_OBJECTS_WITH_PULSE: readonly MasterRow[] = withRows(SCHEMA_OBJECTS, PULSE_ROWS);
export const SCHEMA_OBJECTS_WITH_PULSE_AND_HEAVY: readonly MasterRow[] = withRows(SCHEMA_OBJECTS_WITH_PULSE, HEAVY_ROWS);

// The rows site/schema-live.sql adds, sql as SQLite stores it.
export const LIVE_ROWS: readonly MasterRow[] = Object.freeze(
  [
    { type: 'index', name: 'live_card_waiting', tbl_name: 'live_card', sql: "CREATE INDEX live_card_waiting ON live_card (project, seq) WHERE state = 'sent'" },
    { type: 'index', name: 'live_message_chat', tbl_name: 'live_message', sql: 'CREATE INDEX live_message_chat ON live_message (project, chat, seq)' },
    { type: 'index', name: 'live_message_recent', tbl_name: 'live_message', sql: 'CREATE INDEX live_message_recent ON live_message (project, received_at)' },
    { type: 'index', name: 'live_message_waiting', tbl_name: 'live_message', sql: "CREATE INDEX live_message_waiting ON live_message (project, seq) WHERE state = 'waiting'" },
    { type: 'index', name: 'sqlite_autoindex_live_card_1', tbl_name: 'live_card', sql: null },
    { type: 'index', name: 'sqlite_autoindex_live_card_2', tbl_name: 'live_card', sql: null },
    { type: 'index', name: 'sqlite_autoindex_live_message_1', tbl_name: 'live_message', sql: null },
    { type: 'table', name: 'live_card', tbl_name: 'live_card', sql: 'CREATE TABLE live_card (seq INTEGER PRIMARY KEY, project TEXT NOT NULL, id TEXT NOT NULL, chat TEXT NOT NULL, reply TEXT NOT NULL, words TEXT, settles TEXT, why TEXT, replaces TEXT, item TEXT, state TEXT NOT NULL, line TEXT, session TEXT, signature TEXT, at TEXT, sent_at TEXT, had_at TEXT, done_at TEXT, UNIQUE (project, id), UNIQUE (project, reply))' },
    { type: 'table', name: 'live_message', tbl_name: 'live_message', sql: 'CREATE TABLE live_message (seq INTEGER PRIMARY KEY, project TEXT NOT NULL, id TEXT NOT NULL, chat TEXT NOT NULL, kind TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL, names TEXT, at TEXT NOT NULL, received_at TEXT NOT NULL, session TEXT, signature TEXT, model TEXT, effort TEXT, state TEXT NOT NULL, reason TEXT, read_at TEXT, tries INTEGER NOT NULL DEFAULT 0, reply TEXT, again TEXT, UNIQUE (project, id))' },
  ].map((r) => Object.freeze(r)),
);

// The rows site/schema-release.sql adds, sql as SQLite stores it.
export const RELEASE_ROWS: readonly MasterRow[] = Object.freeze(
  [
    { type: 'index', name: 'sqlite_autoindex_releases_1', tbl_name: 'releases', sql: null },
    { type: 'table', name: 'releases', tbl_name: 'releases', sql: 'CREATE TABLE releases (answer TEXT PRIMARY KEY, project TEXT NOT NULL, at TEXT NOT NULL)' },
  ].map((r) => Object.freeze(r)),
);

export function equalRows(kept: readonly MasterRow[], want: readonly MasterRow[]): boolean {
  if (kept.length !== want.length) return false;
  for (let i = 0; i < kept.length; i++) {
    const a = kept[i]!;
    const b = want[i]!;
    if (a.type !== b.type || a.name !== b.name || a.tbl_name !== b.tbl_name || a.sql !== b.sql) return false;
  }
  return true;
}

const WITHOUT_LIVE: readonly (readonly MasterRow[])[] = [
  SCHEMA_OBJECTS,
  SCHEMA_OBJECTS_WITH_HEAVY,
  SCHEMA_OBJECTS_WITH_PULSE,
  SCHEMA_OBJECTS_WITH_PULSE_AND_HEAVY,
];

const WITHOUT_RELEASES: readonly (readonly MasterRow[])[] = [...WITHOUT_LIVE, ...WITHOUT_LIVE.map((s) => withRows(s, LIVE_ROWS))];

/**
 * The schemas this build accepts: base, base with pulse, and each of those with the heavy objects; then the same four
 * with the live chat's objects; then those eight with the table of releases.
 */
export const ACCEPTED_SETS: readonly (readonly MasterRow[])[] = Object.freeze([...WITHOUT_RELEASES, ...WITHOUT_RELEASES.map((s) => withRows(s, RELEASE_ROWS))]);

/** The accepted sets that include every one of the given rows. */
const acceptedWith = (rows: readonly MasterRow[]): readonly (readonly MasterRow[])[] =>
  Object.freeze(ACCEPTED_SETS.filter((s) => rows.every((h) => s.some((r) => equalRows([r], [h])))));

/** The accepted sets that include the heavy rows. */
export const ACCEPTED_WITH_HEAVY = acceptedWith(HEAVY_ROWS);
/** The accepted sets that include the live rows. */
export const ACCEPTED_WITH_LIVE = acceptedWith(LIVE_ROWS);
/** The accepted sets that include the table of releases. */
const ACCEPTED_WITH_RELEASES = acceptedWith(RELEASE_ROWS);

// Objects D1 makes itself, by name: its system table _cf_KV ("the system tables maintained by D1",
// https://developers.cloudflare.com/d1/sql-api/sql-statements/) and the index SQLite names for its primary key.
export const D1_OWN_OBJECTS: readonly string[] = Object.freeze(['_cf_KV', 'sqlite_autoindex__cf_KV_1']);

// Both schemas in the one statement: a temp trigger, view or table is seen as a row of type 'temp ...',
// which no list excuses, so any temp object fails the guard.
const MASTER =
  "SELECT type, name, tbl_name, sql FROM main.sqlite_master UNION ALL SELECT 'temp ' || type, name, tbl_name, sql FROM temp.sqlite_master ORDER BY 1, 2";

export function masterMatches(rows: unknown, own: readonly string[]): boolean {
  return masterMatchesAny(rows, own, ACCEPTED_SETS);
}

/** True when the rows, less D1's own objects, equal one of the given sets exactly. Never throws. */
export function masterMatchesAny(rows: unknown, own: readonly string[], sets: readonly (readonly MasterRow[])[]): boolean {
  try {
    if (!Array.isArray(rows)) return false;
    const kept: MasterRow[] = [];
    for (const row of rows as unknown[]) {
      if (typeof row !== 'object' || row === null) return false;
      const r = row as Record<string, unknown>;
      const type = r.type;
      const name = r.name;
      const tbl = r.tbl_name;
      const sql = r.sql;
      if (typeof type !== 'string' || typeof name !== 'string' || typeof tbl !== 'string') return false;
      if (typeof sql !== 'string' && sql !== null) return false;
      if ((type === 'table' || type === 'index') && own.includes(name) && own.includes(tbl)) continue;
      kept.push({ type, name, tbl_name: tbl, sql });
    }
    return sets.some((want) => equalRows(kept, want));
  } catch {
    return false;
  }
}

function resultsOf(out: unknown): unknown {
  if (typeof out !== 'object' || out === null) return null;
  return (out as { results?: unknown }).results;
}

export async function schemaHolds(db: D1Like): Promise<boolean> {
  try {
    const read = await db.prepare(MASTER).bind().all<unknown>();
    return masterMatches(resultsOf(read), D1_OWN_OBJECTS);
  } catch {
    return false;
  }
}

/**
 * `schemaHolds` and, from the same one read, whether the table of releases is there. A schema that does not hold, or a
 * read that fails, says false to both. Never throws.
 */
export async function schemaOf(db: D1Like): Promise<{ holds: boolean; releases: boolean }> {
  try {
    const rows = resultsOf(await db.prepare(MASTER).bind().all<unknown>());
    if (!masterMatches(rows, D1_OWN_OBJECTS)) return { holds: false, releases: false };
    return { holds: true, releases: masterMatchesAny(rows, D1_OWN_OBJECTS, ACCEPTED_WITH_RELEASES) };
  } catch {
    return { holds: false, releases: false };
  }
}

/** True only when the master read matches one of the given sets; a failed read is false. */
async function holdsOneOf(db: D1Like, sets: readonly (readonly MasterRow[])[]): Promise<boolean> {
  try {
    const read = await db.prepare(MASTER).bind().all<unknown>();
    return masterMatchesAny(resultsOf(read), D1_OWN_OBJECTS, sets);
  } catch {
    return false;
  }
}

/** True only when the master read matches one of the accepted sets that include the heavy rows. Never throws. */
export async function heavySchemaHolds(db: D1Like): Promise<boolean> {
  return holdsOneOf(db, ACCEPTED_WITH_HEAVY);
}

/** True only when the master read matches one of the accepted sets that include the live rows. Never throws. */
export async function liveSchemaHolds(db: D1Like): Promise<boolean> {
  return holdsOneOf(db, ACCEPTED_WITH_LIVE);
}

/**
 * True when the master read matches an accepted set that does not include the heavy rows (the heavy tables are absent).
 * A failed read throws: unlike `heavySchemaHolds`, it never makes an answer of a failure.
 */
export async function heavyAbsent(db: D1Like): Promise<boolean> {
  const read = await db.prepare(MASTER).bind().all<unknown>();
  const without = ACCEPTED_SETS.filter((s) => !ACCEPTED_WITH_HEAVY.includes(s));
  return masterMatchesAny(resultsOf(read), D1_OWN_OBJECTS, without);
}

/**
 * One batch of the writes, the master read and the read back. `guard`: the batch failed, or the schema is not an accepted
 * one. `read-back`: the read back is not one row with `ok` 1. With `ok`, the rows each write returned, in the order of the
 * writes; with any other result, no rows.
 */
export async function guardedRows(db: D1Like, writes: unknown[], readBack: unknown): Promise<{ write: Write; rows: unknown[][] }> {
  const no = (write: Write): { write: Write; rows: unknown[][] } => ({ write, rows: [] });
  try {
    const out = await db.batch([...writes, db.prepare(MASTER).bind(), readBack]);
    if (!Array.isArray(out) || out.length !== writes.length + 2) return no('guard');
    if (!masterMatches(resultsOf(out[writes.length]), D1_OWN_OBJECTS)) return no('guard');
    const back = resultsOf(out[writes.length + 1]);
    if (!Array.isArray(back) || back.length !== 1) return no('read-back');
    const row: unknown = back[0];
    if (typeof row !== 'object' || row === null || (row as { ok?: unknown }).ok !== 1) return no('read-back');
    const rows = out.slice(0, writes.length).map((o): unknown[] => {
      const r = resultsOf(o);
      return Array.isArray(r) ? r : [];
    });
    return { write: 'ok', rows };
  } catch {
    return no('guard');
  }
}

export async function guardedBatch(db: D1Like, writes: unknown[], readBack: unknown): Promise<Write> {
  return (await guardedRows(db, writes, readBack)).write;
}
