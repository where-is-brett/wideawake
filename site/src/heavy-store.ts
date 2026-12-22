import type { HeavyEntry } from '../../format/display.ts';
import { guardedBatch, heavyAbsent, heavySchemaHolds } from './schema-guard.ts';
import type { Write } from './schema-guard.ts';
import type { D1Like } from './store.ts';

export type WithdrawnBy = 'undo' | 'pause' | 'replaced';

export interface HeavyItemRow {
  key: string;
  project: string;
  action: string;
  params: Record<string, string>;
  title: string;
  text: string[];
  group: string;
  askedAt: string;
  goneAt: string | null;
}

export interface ApprovalRow {
  id: string;
  project: string;
  key: string;
  textHash: string;
  from: string;
  issuedAt: string;
  approvedAt: string | null;
  authenticatorData: string | null;
  clientDataJSON: string | null;
  signature: string | null;
  withdrawnAt: string | null;
  withdrawnBy: WithdrawnBy | null;
  handedAt: string | null;
  deliveredAt: string | null;
}

export interface HeavyRecordRow {
  id: string;
  key: string;
  action: string;
  title: string;
  text: string[];
  group: string;
  from: string;
  approvedAt: string;
  state: 'approved' | 'withdrawn' | 'delivered' | 'expired';
  withdrawnBy: WithdrawnBy | null;
  withdrawnAt: string | null;
  handedAt: string | null;
  deliveredAt: string | null;
}

export interface HeavyAssertion {
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}

/**
 * Every write goes through `guardedBatch`. Methods whose type has no `guard` word throw when the write cannot be made,
 * and reads answer empty when the heavy schema does not hold. `pausedSince` throws on a failed read.
 */
export interface HeavyStore {
  putItems(project: string, entries: HeavyEntry[], at: string): Promise<'ok' | 'guard'>;
  item(project: string, key: string): Promise<HeavyItemRow | null>;
  liveItems(project: string): Promise<HeavyItemRow[]>;
  issue(project: string, key: string, id: string): Promise<{ from: string } | 'guard'>;
  issuedRow(project: string, id: string): Promise<ApprovalRow | null>;
  approve(project: string, id: string, textHash: string, assertion: HeavyAssertion): Promise<'ok' | 'used' | 'expired' | 'paused' | 'decided' | 'guard'>;
  withdraw(project: string, id: string, by: WithdrawnBy): Promise<'ok' | 'late' | 'none'>;
  ready(project: string, limit: number): Promise<ApprovalRow[]>;
  heavyCount(project: string): Promise<number>;
  nextHeavyEdge(project: string): Promise<string | null>;
  receipts(project: string, ids: string[]): Promise<void>;
  records(project: string): Promise<HeavyRecordRow[]>;
  pause(project: string): Promise<'ok' | 'already'>;
  issueResume(project: string, id: string): Promise<{ from: string } | 'not-paused'>;
  resume(project: string, id: string): Promise<'ok' | 'not-paused' | 'used' | 'expired'>;
  pausedSince(project: string): Promise<string | null>;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const BY: readonly string[] = ['undo', 'pause', 'replaced'];

// Every "now" is D1's own clock, in the one format the stored times have, so they compare as text.
const F = "'%Y-%m-%dT%H:%M:%fZ'";
const NOW = `strftime(${F},'now')`;
const ago = (span: string): string => `strftime(${F},'now','-${span}')`;
const AGO_HOLD = ago('60 seconds'); // approved_at after this: still inside the hold
const AGO_FRESH = ago('10 minutes'); // issued_at or resume_from after this: still fresh
const AGO_LIFE = ago('24 hours'); // from_at after this: still inside the lifetime
const HOLD_END = `strftime(${F}, approved_at, '+60 seconds')`;

type Stmt = ReturnType<ReturnType<D1Like['prepare']>['bind']>;
type Rec = Record<string, unknown>;

const isStr = (v: unknown): v is string => typeof v === 'string';
const strOrNull = (v: unknown): string | null => (isStr(v) ? v : null);

export async function heavyHolds(db: D1Like): Promise<boolean> {
  return heavySchemaHolds(db);
}

/** An approval row's own conditions, shared by the write, the replace and the read-back. Params: id, project. */
function approvable(t: string): string {
  return (
    `${t}.id = ? AND ${t}.project = ? AND ${t}.approved_at IS NULL AND ${t}.withdrawn_at IS NULL AND ${AGO_FRESH} < ${t}.issued_at` +
    ` AND NOT EXISTS (SELECT 1 FROM paused p WHERE p.project = ${t}.project AND p.since IS NOT NULL)` +
    ` AND NOT EXISTS (${decided(t)})`
  );
}
function decided(t: string): string {
  return (
    'SELECT 1 FROM heavy_approvals o JOIN heavy_items oi ON oi.key = o.key AND oi.project = o.project' +
    ` JOIN heavy_items ai ON ai.key = ${t}.key AND ai.project = ${t}.project` +
    ` WHERE o.project = ${t}.project AND o.id <> ${t}.id AND oi.group_key = ai.group_key AND o.approved_at IS NOT NULL` +
    ` AND (o.delivered_at IS NOT NULL OR EXISTS (SELECT 1 FROM heavy_receipts rr WHERE rr.id = o.id)` +
    ` OR (o.withdrawn_at IS NULL AND o.approved_at <= ${AGO_HOLD} AND ${AGO_LIFE} < o.from_at))`
  );
}
/** Another approval of the same project and group has a receipt row: the group is decided, so this one is not handed over. */
function receiptedOther(t: string): string {
  return (
    'SELECT 1 FROM heavy_approvals o JOIN heavy_items oi ON oi.key = o.key AND oi.project = o.project' +
    ` JOIN heavy_items ti ON ti.key = ${t}.key AND ti.project = ${t}.project` +
    ` WHERE o.project = ${t}.project AND o.id <> ${t}.id AND oi.group_key = ti.group_key` +
    ' AND EXISTS (SELECT 1 FROM heavy_receipts rc WHERE rc.id = o.id)'
  );
}
/** Ready to hand over. First param: project. */
function readyCond(t: string): string {
  return (
    `${t}.project = ? AND ${t}.approved_at IS NOT NULL AND ${t}.withdrawn_at IS NULL AND ${t}.delivered_at IS NULL` +
    ` AND NOT EXISTS (SELECT 1 FROM heavy_receipts r WHERE r.id = ${t}.id) AND ${t}.approved_at <= ${AGO_HOLD}` +
    ` AND ${AGO_LIFE} < ${t}.from_at AND NOT EXISTS (SELECT 1 FROM paused p WHERE p.project = ${t}.project AND p.since IS NOT NULL)` +
    ` AND NOT EXISTS (${receiptedOther(t)})`
  );
}

/**
 * What `receipts` takes: an approval of the project that `ready` handed over (handed_at set) and that has no receipt
 * yet, whatever has happened to it since (withdrawn by the pause, expired, past its hold). First param: project.
 */
function receivableCond(t: string): string {
  return `${t}.project = ? AND ${t}.handed_at IS NOT NULL AND ${t}.delivered_at IS NULL AND NOT EXISTS (SELECT 1 FROM heavy_receipts r WHERE r.id = ${t}.id)`;
}

function itemOf(r: unknown): HeavyItemRow | null {
  try {
    if (typeof r !== 'object' || r === null) return null;
    const o = r as Rec;
    const params: unknown = JSON.parse(String(o.params));
    const text: unknown = JSON.parse(String(o.text));
    if (typeof params !== 'object' || params === null || Array.isArray(params) || !Array.isArray(text)) return null;
    if (!isStr(o.key) || !isStr(o.project) || !isStr(o.action) || !isStr(o.title) || !isStr(o.group_key) || !isStr(o.asked_at)) return null;
    return {
      key: o.key,
      project: o.project,
      action: o.action,
      params: params as Record<string, string>,
      title: o.title,
      text: text as string[],
      group: o.group_key,
      askedAt: o.asked_at,
      goneAt: strOrNull(o.gone_at),
    };
  } catch {
    return null;
  }
}

function approvalOf(r: unknown): ApprovalRow | null {
  try {
    if (typeof r !== 'object' || r === null) return null;
    const o = r as Rec;
    if (!isStr(o.id) || !isStr(o.project) || !isStr(o.key) || !isStr(o.text_hash) || !isStr(o.from_at) || !isStr(o.issued_at)) return null;
    const by = o.withdrawn_by;
    return {
      id: o.id,
      project: o.project,
      key: o.key,
      textHash: o.text_hash,
      from: o.from_at,
      issuedAt: o.issued_at,
      approvedAt: strOrNull(o.approved_at),
      authenticatorData: strOrNull(o.authenticator_data),
      clientDataJSON: strOrNull(o.client_data_json),
      signature: strOrNull(o.signature),
      withdrawnAt: strOrNull(o.withdrawn_at),
      withdrawnBy: by === 'undo' || by === 'pause' || by === 'replaced' ? by : null,
      handedAt: strOrNull(o.handed_at),
      deliveredAt: strOrNull(o.delivered_at),
    };
  } catch {
    return null;
  }
}

function recordOf(r: unknown): HeavyRecordRow | null {
  try {
    if (typeof r !== 'object' || r === null) return null;
    const o = r as Rec;
    const text: unknown = JSON.parse(String(o.text));
    if (!Array.isArray(text)) return null;
    if (!isStr(o.id) || !isStr(o.key) || !isStr(o.action) || !isStr(o.title) || !isStr(o.group_key) || !isStr(o.from_at) || !isStr(o.approved_at)) return null;
    const by = o.withdrawn_by;
    const state: HeavyRecordRow['state'] =
      o.delivered_at !== null && o.delivered_at !== undefined ? 'delivered' : o.withdrawn_at !== null && o.withdrawn_at !== undefined ? 'withdrawn' : o.lapsed === 1 ? 'expired' : 'approved';
    return {
      id: o.id,
      key: o.key,
      action: o.action,
      title: o.title,
      text: text as string[],
      group: o.group_key,
      from: o.from_at,
      approvedAt: o.approved_at,
      state,
      withdrawnBy: by === 'undo' || by === 'pause' || by === 'replaced' ? by : null,
      withdrawnAt: strOrNull(o.withdrawn_at),
      handedAt: strOrNull(o.handed_at),
      deliveredAt: strOrNull(o.delivered_at),
    };
  } catch {
    return null;
  }
}

function entryOk(e: unknown): e is HeavyEntry {
  if (typeof e !== 'object' || e === null) return false;
  const o = e as Rec;
  return isStr(o.key) && isStr(o.action) && isStr(o.group) && isStr(o.title) && typeof o.params === 'object' && o.params !== null && Array.isArray(o.text);
}

export function heavyStore(db: D1Like): HeavyStore {
  const q = (sql: string, ...v: unknown[]): Stmt => db.prepare(sql).bind(...v);
  const first = async (s: Stmt): Promise<unknown> => (await s.first<unknown>()) ?? null;
  const all = async (s: Stmt): Promise<unknown[]> => {
    const out: unknown = await s.all<unknown>();
    const results = typeof out === 'object' && out !== null ? (out as { results?: unknown }).results : undefined;
    return Array.isArray(results) ? (results as unknown[]) : [];
  };
  /** Runs `body` only while the heavy schema holds; a throw or a failed guard gives `empty`. */
  const read = async <T>(empty: T, body: () => Promise<T>): Promise<T> => {
    try {
      if (!(await heavyHolds(db))) return empty;
      return await body();
    } catch {
      return empty;
    }
  };
  const must = (w: Write, what: string): void => {
    if (w !== 'ok') throw new Error(`heavy store: ${what} was not written (${w})`);
  };
  const placeholders = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

  const sinceOf = async (project: string): Promise<string | null> => {
    const row = await first(q('SELECT since FROM paused WHERE project = ?', project));
    if (row === null) return null;
    if (typeof row !== 'object') throw new Error('heavy store: the paused row is not a row');
    const since = (row as Rec).since;
    if (since === null) return null;
    if (!isStr(since) || !ISO_RE.test(since)) throw new Error('heavy store: the paused time is not a time');
    return since;
  };

  /** What can be said of an approval for a withdrawal: none, late, or withdrawable (null). */
  const withdrawStatus = async (project: string, id: string, by: WithdrawnBy): Promise<'none' | 'late' | null> => {
    const row = (await first(
      q(`SELECT approved_at, withdrawn_at, delivered_at, (approved_at > ${AGO_HOLD}) AS inhold FROM heavy_approvals WHERE id = ? AND project = ?`, id, project),
    )) as Rec | null;
    if (row === null || row.approved_at === null || row.withdrawn_at !== null) return 'none';
    if (row.delivered_at !== null) return 'late';
    if (by === 'undo' && row.inhold !== 1) return 'late';
    return null;
  };

  /** Why an approval is refused, in the order used, expired, paused, decided; null when nothing refuses it. */
  const approveRefusal = async (project: string, id: string): Promise<'used' | 'expired' | 'paused' | 'decided' | null> => {
    const row = (await first(
      q(
        `SELECT (approved_at IS NOT NULL OR withdrawn_at IS NOT NULL) AS used, (${AGO_FRESH} >= issued_at) AS expired,` +
          ' EXISTS (SELECT 1 FROM paused p WHERE p.project = heavy_approvals.project AND p.since IS NOT NULL) AS paused,' +
          ` EXISTS (${decided('heavy_approvals')}) AS decided FROM heavy_approvals WHERE id = ? AND project = ?`,
        id, project,
      ),
    )) as Rec | null;
    if (row === null || row.used === 1) return 'used';
    if (row.expired === 1) return 'expired';
    if (row.paused === 1) return 'paused';
    if (row.decided === 1) return 'decided';
    return null;
  };

  const resumeStatus = async (project: string, id: string): Promise<'not-paused' | 'used' | 'expired' | null> => {
    const row = (await first(q(`SELECT since, resume_id, (${AGO_FRESH} < resume_from) AS fresh FROM paused WHERE project = ?`, project))) as Rec | null;
    if (row === null || row.since === null) return 'not-paused';
    if (row.resume_id === null || row.resume_id !== id) return 'used';
    if (row.fresh !== 1) return 'expired';
    return null;
  };

  return {
    async putItems(project, entries, at) {
      try {
        if (!isStr(project) || !isStr(at) || !Array.isArray(entries) ||!entries.every(entryOk)) return 'guard';
        const keys = [...new Set(entries.map((e) => e.key))];
        const writes: Stmt[] = entries.map((e) =>
          q(
            'INSERT INTO heavy_items (key, project, action, params, title, text, group_key, asked_at, gone_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)' +
              ' ON CONFLICT(key) DO UPDATE SET gone_at = NULL WHERE heavy_items.project = excluded.project',
            e.key, project, e.action, JSON.stringify(e.params), e.title, JSON.stringify(e.text), e.group, at,
          ),
        );
        const notSent = keys.length === 0 ? '' : ` AND key NOT IN (${placeholders(keys.length)})`;
        writes.push(q(`UPDATE heavy_items SET gone_at = ? WHERE project = ? AND gone_at IS NULL${notSent}`, at, project, ...keys));
        const back = q(`SELECT 1 AS ok WHERE NOT EXISTS (SELECT 1 FROM heavy_items WHERE project IS ? AND gone_at IS NULL${notSent})`, project, ...keys);
        return (await guardedBatch(db, writes, back)) === 'ok' ? 'ok' : 'guard';
      } catch {
        return 'guard';
      }
    },

    item: (project, key) =>
      read<HeavyItemRow | null>(null, async () => itemOf(await first(q('SELECT * FROM heavy_items WHERE project = ? AND key = ?', project, key)))),

    liveItems: (project) =>
      read<HeavyItemRow[]>([], async () =>
        (await all(q('SELECT * FROM heavy_items WHERE project = ? AND gone_at IS NULL ORDER BY asked_at, key', project))).map(itemOf).filter((r): r is HeavyItemRow => r !== null),
      ),

    async issue(project, key, id) {
      try {
        if (!isStr(project) || !isStr(key) || !isStr(id)) return 'guard';
        const w = await guardedBatch(
          db,
          [
            q(
              `INSERT INTO heavy_approvals (id, project, key, text_hash, from_at, issued_at) SELECT ?, project, key, '', ${NOW}, ${NOW} FROM heavy_items WHERE project = ? AND key = ? AND gone_at IS NULL`,
              id, project, key,
            ),
          ],
          q('SELECT 1 AS ok FROM heavy_approvals WHERE id IS ? AND project IS ? AND key IS ? AND approved_at IS NULL', id, project, key),
        );
        if (w !== 'ok') return 'guard';
        const row = (await first(q('SELECT from_at FROM heavy_approvals WHERE id = ? AND project = ?', id, project))) as Rec | null;
        return row !== null && isStr(row.from_at) ? { from: row.from_at } : 'guard';
      } catch {
        return 'guard';
      }
    },

    issuedRow: (project, id) =>
      read<ApprovalRow | null>(null, async () => approvalOf(await first(q('SELECT * FROM heavy_approvals WHERE id = ? AND project = ?', id, project)))),

    async approve(project, id, textHash, assertion) {
      try {
        if (!isStr(project) || !isStr(id) || !isStr(textHash) || typeof assertion !== 'object' || assertion === null) return 'guard';
        const { authenticatorData, clientDataJSON, signature } = assertion;
        if (!isStr(authenticatorData) || !isStr(clientDataJSON) || !isStr(signature)) return 'guard';
        const refused = await approveRefusal(project, id);
        if (refused !== null) return refused;
        const group = '(SELECT i3.group_key FROM heavy_items i3 JOIN heavy_approvals t ON t.key = i3.key AND t.project = i3.project WHERE t.id = ? AND t.project = ?)';
        const w = await guardedBatch(
          db,
          [
            q(
              `UPDATE heavy_approvals SET withdrawn_at = ${NOW}, withdrawn_by = 'replaced' WHERE project = ? AND id <> ? AND approved_at IS NOT NULL AND withdrawn_at IS NULL AND delivered_at IS NULL` +
                ` AND approved_at > ${AGO_HOLD} AND key IN (SELECT i2.key FROM heavy_items i2 WHERE i2.project = ? AND i2.group_key = ${group})` +
                ` AND EXISTS (SELECT 1 FROM heavy_approvals a WHERE ${approvable('a')})`,
              project, id, project, id, project, id, project,
            ),
            q(
              `UPDATE heavy_approvals SET approved_at = ${NOW}, text_hash = ?, authenticator_data = ?, client_data_json = ?, signature = ? WHERE ${approvable('heavy_approvals')}`,
              textHash, authenticatorData, clientDataJSON, signature, id, project,
            ),
          ],
          q(
            'SELECT 1 AS ok FROM heavy_approvals WHERE id IS ? AND project IS ? AND approved_at IS NOT NULL AND withdrawn_at IS NULL AND text_hash IS ? AND authenticator_data IS ? AND client_data_json IS ? AND signature IS ?',
            id, project, textHash, authenticatorData, clientDataJSON, signature,
          ),
        );
        if (w === 'ok') return 'ok';
        if (w === 'guard') return 'guard';
        return (await approveRefusal(project, id)) ?? 'guard';
      } catch {
        return 'guard';
      }
    },

    async withdraw(project, id, by) {
      if (!isStr(project) || !isStr(id) || !BY.includes(by)) return 'none';
      const status = await withdrawStatus(project, id, by);
      if (status !== null) return status;
      const w = await guardedBatch(
        db,
        [
          q(
            `UPDATE heavy_approvals SET withdrawn_at = ${NOW}, withdrawn_by = ? WHERE id = ? AND project = ? AND approved_at IS NOT NULL AND withdrawn_at IS NULL AND delivered_at IS NULL` +
              (by === 'undo' ? ` AND approved_at > ${AGO_HOLD}` : ''),
            by, id, project,
          ),
        ],
        q('SELECT 1 AS ok FROM heavy_approvals WHERE id IS ? AND project IS ? AND withdrawn_by IS ? AND withdrawn_at IS NOT NULL', id, project, by),
      );
      if (w === 'ok') return 'ok';
      if (w === 'read-back') {
        const again = await withdrawStatus(project, id, by);
        if (again !== null) return again;
      }
      throw new Error(`heavy store: the withdrawal was not written (${w})`);
    },

    // Marks the first `limit` ready rows (handed_at, once) in one guarded batch, then gives the ready rows that are marked.
    // If the write cannot be made it gives [], so a row is never given unmarked.
    async ready(project, limit) {
      try {
        if (!isStr(project) || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) return [];
        const marked = await guardedBatch(
          db,
          [
            q(
              `UPDATE heavy_approvals SET handed_at = ${NOW} WHERE handed_at IS NULL AND id IN (SELECT a.id FROM heavy_approvals a WHERE ${readyCond('a')} ORDER BY a.approved_at, a.id LIMIT ?)`,
              project, limit,
            ),
          ],
          q('SELECT 1 AS ok'),
        );
        if (marked !== 'ok') return [];
        const rows = await all(q(`SELECT a.* FROM heavy_approvals a WHERE ${readyCond('a')} AND a.handed_at IS NOT NULL ORDER BY a.approved_at, a.id LIMIT ?`, project, limit));
        return rows.map(approvalOf).filter((r): r is ApprovalRow => r !== null);
      } catch {
        return [];
      }
    },

    heavyCount: (project) =>
      read<number>(0, async () => {
        const row = (await first(q(`SELECT COUNT(*) AS n FROM heavy_approvals a WHERE ${readyCond('a')}`, project))) as Rec | null;
        return row !== null && typeof row.n === 'number' ? row.n : 0;
      }),

    nextHeavyEdge: (project) =>
      read<string | null>(null, async () => {
        const row = (await first(
          q(
            `SELECT MIN(${HOLD_END}) AS edge FROM heavy_approvals WHERE project = ? AND approved_at IS NOT NULL AND withdrawn_at IS NULL AND delivered_at IS NULL` +
              ` AND approved_at > ${AGO_HOLD} AND ${AGO_LIFE} < from_at AND NOT EXISTS (SELECT 1 FROM paused p WHERE p.project = heavy_approvals.project AND p.since IS NOT NULL)`,
            project,
          ),
        )) as Rec | null;
        return row !== null && isStr(row.edge) ? row.edge : null;
      }),

    async receipts(project, ids) {
      if (!isStr(project) || !Array.isArray(ids)) return;
      const list = [...new Set(ids.filter(isStr))];
      if (list.length === 0) return;
      const inList = placeholders(list.length);
      const w = await guardedBatch(
        db,
        [
          q(`UPDATE heavy_approvals SET delivered_at = ${NOW} WHERE id IN (${inList}) AND ${receivableCond('heavy_approvals')}`, ...list, project),
          q(`INSERT OR IGNORE INTO heavy_receipts (id, project, at) SELECT id, project, delivered_at FROM heavy_approvals WHERE project = ? AND id IN (${inList}) AND delivered_at IS NOT NULL`, project, ...list),
          // One decision per group: every other approval of the group that is approved, not withdrawn, not handed over
          // and without a receipt is withdrawn as replaced. One already handed over is left alone.
          q(
            `UPDATE heavy_approvals SET withdrawn_at = ${NOW}, withdrawn_by = 'replaced' WHERE project = ? AND approved_at IS NOT NULL AND withdrawn_at IS NULL AND handed_at IS NULL` +
              ' AND NOT EXISTS (SELECT 1 FROM heavy_receipts r WHERE r.id = heavy_approvals.id)' +
              ' AND EXISTS (SELECT 1 FROM heavy_approvals d JOIN heavy_items di ON di.key = d.key AND di.project = d.project' +
              ' JOIN heavy_items ti ON ti.key = heavy_approvals.key AND ti.project = heavy_approvals.project' +
              ` WHERE d.project = heavy_approvals.project AND d.id IN (${inList}) AND d.id <> heavy_approvals.id AND di.group_key = ti.group_key` +
              ' AND EXISTS (SELECT 1 FROM heavy_receipts dr WHERE dr.id = d.id))',
            project, ...list,
          ),
        ],
        q(
          `SELECT 1 AS ok WHERE NOT EXISTS (SELECT 1 FROM heavy_approvals a WHERE a.project = ? AND a.id IN (${inList}) AND a.handed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM heavy_receipts r WHERE r.id = a.id))`,
          project, ...list,
        ),
      );
      must(w, 'the receipt');
    },

    records: (project) =>
      read<HeavyRecordRow[]>([], async () => {
        const rows = await all(
          q(
            'SELECT a.id, a.key, i.action, i.title, i.text, i.group_key, a.from_at, a.approved_at, a.withdrawn_at, a.withdrawn_by, a.handed_at, a.delivered_at,' +
              ` (${AGO_LIFE} >= a.from_at) AS lapsed FROM heavy_approvals a JOIN heavy_items i ON i.key = a.key AND i.project = a.project` +
              ' WHERE a.project = ? AND a.approved_at IS NOT NULL ORDER BY a.approved_at DESC, a.id DESC',
            project,
          ),
        );
        return rows.map(recordOf).filter((r): r is HeavyRecordRow => r !== null);
      }),

    async pause(project) {
      if (!isStr(project)) throw new Error('heavy store: no project');
      if ((await sinceOf(project)) !== null) return 'already';
      const w = await guardedBatch(
        db,
        [
          q(
            `INSERT INTO paused (project, since, resume_id, resume_from) VALUES (?, ${NOW}, NULL, NULL) ON CONFLICT(project) DO UPDATE SET since = ${NOW}, resume_id = NULL, resume_from = NULL WHERE paused.since IS NULL`,
            project,
          ),
          q(
            `UPDATE heavy_approvals SET withdrawn_at = ${NOW}, withdrawn_by = 'pause' WHERE project = ? AND approved_at IS NOT NULL AND withdrawn_at IS NULL AND delivered_at IS NULL` +
              ' AND NOT EXISTS (SELECT 1 FROM heavy_receipts r WHERE r.id = heavy_approvals.id)',
            project,
          ),
        ],
        q(
          'SELECT 1 AS ok FROM paused WHERE project IS ? AND since IS NOT NULL AND resume_id IS NULL AND resume_from IS NULL' +
            ' AND NOT EXISTS (SELECT 1 FROM heavy_approvals a WHERE a.project = paused.project AND a.approved_at IS NOT NULL AND a.withdrawn_at IS NULL AND a.delivered_at IS NULL)',
          project,
        ),
      );
      if (w === 'ok') return 'ok';
      if (w === 'read-back' && (await sinceOf(project)) !== null) return 'already';
      throw new Error(`heavy store: the pause was not written (${w})`);
    },

    async issueResume(project, id) {
      if (!isStr(project) || !isStr(id)) throw new Error('heavy store: no project or id');
      if ((await sinceOf(project)) === null) return 'not-paused';
      const w = await guardedBatch(
        db,
        [q(`UPDATE paused SET resume_id = ?, resume_from = ${NOW} WHERE project = ? AND since IS NOT NULL`, id, project)],
        q('SELECT 1 AS ok FROM paused WHERE project IS ? AND since IS NOT NULL AND resume_id IS ?', project, id),
      );
      if (w === 'ok') {
        const row = (await first(q('SELECT resume_from FROM paused WHERE project = ?', project))) as Rec | null;
        if (row !== null && isStr(row.resume_from)) return { from: row.resume_from };
      } else if (w === 'read-back' && (await sinceOf(project)) === null) {
        return 'not-paused';
      }
      throw new Error(`heavy store: the resume id was not written (${w})`);
    },

    async resume(project, id) {
      if (!isStr(project) || !isStr(id)) throw new Error('heavy store: no project or id');
      const status = await resumeStatus(project, id);
      if (status !== null) return status;
      const w = await guardedBatch(
        db,
        [
          q(
            `UPDATE paused SET since = NULL, resume_id = NULL, resume_from = NULL WHERE project = ? AND since IS NOT NULL AND resume_id = ? AND ${AGO_FRESH} < resume_from`,
            project, id,
          ),
        ],
        q('SELECT 1 AS ok FROM paused WHERE project IS ? AND since IS NULL AND resume_id IS NULL AND resume_from IS NULL', project),
      );
      if (w === 'ok') return 'ok';
      if (w === 'read-back') {
        const again = await resumeStatus(project, id);
        if (again !== null) return again;
      }
      throw new Error(`heavy store: the resume was not written (${w})`);
    },

    // With the heavy tables absent it answers as if HEAVY were off (null); any other failed read throws.
    async pausedSince(project) {
      if (await heavyAbsent(db)) return null;
      return sinceOf(project);
    },
  };
}
