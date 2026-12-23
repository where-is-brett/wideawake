import { decodeChunks } from '../../format/store-sql.ts';
import { validateDisplay } from '../../format/display.ts';
import type { Display } from '../../format/display.ts';

export interface Message { id: string; item: string; from: string; text: string; at: string; pickedUpAt: string | null }
export interface ChatView { settledAt: string | null; messages: Message[] }

export interface D1Like {
  prepare(sql: string): {
    bind(...v: unknown[]): {
      run(): Promise<unknown>;
      all<T>(): Promise<{ results: T[] }>;
      first<T>(): Promise<T | null>;
    };
  };
  batch(s: unknown[]): Promise<unknown[]>;
}

export interface Store {
  display(project: string): Promise<{ display: Display; receivedAt: string } | null>;
  replaceDisplay(prepared: { display: Display; statements: string[] }, now: string): Promise<void>;
  holds(project: string): Promise<string[]>;
  setHold(project: string, item: string, now: string): Promise<void>;
  liftHold(project: string, item: string): Promise<void>;
  chats(project: string): Promise<Record<string, ChatView>>;
  addMessage(m: { project: string; item: string; from: string; text: string }, id: string, now: string): Promise<void>;
  waitingMessages(project: string): Promise<Message[]>;
  markPickedUp(project: string, ids: string[], now: string): Promise<number>;
  settle(project: string, item: string, now: string): Promise<void>;
  visit(reader: string, project: string, now: string): Promise<string | null>;
  previousVisit(reader: string, project: string): Promise<string | null>;
  lastVisit(reader: string, project: string): Promise<string | null>;
  forgetSettled(before: string, keep?: { project: string; item: string }[], skip?: string[]): Promise<number>;
}

// The author label of the owner's messages, and of the lead's replies.
export const OWNER_AUTHOR = 'owner';
export const LEAD_AUTHOR = 'lead';
export const STAND_IN_AUTHOR = 'stand-in';

interface MessageRow { id: string; item: string; author: string; text: string; at: string; picked_up_at: string | null }

function toMessage(r: MessageRow): Message {
  return { id: r.id, item: r.item, from: r.author, text: r.text, at: r.at, pickedUpAt: r.picked_up_at };
}

function changes(result: unknown): number {
  const meta = (result as { meta?: { changes?: number } } | null)?.meta;
  return typeof meta?.changes === 'number' ? meta.changes : 0;
}

export function d1Store(db: D1Like): Store {
  const q = (sql: string, ...v: unknown[]) => db.prepare(sql).bind(...v);

  const atOf = async (reader: string, project: string): Promise<string | null> => {
    const r = await q('SELECT at FROM visit WHERE reader = ? AND project = ?', reader, project).first<{ at: string }>();
    return r?.at ?? null;
  };

  return {
    async display(project) {
      const cur = await q('SELECT project, version, received_at FROM display_current WHERE project = ?', project).first<{ project: string; version: string; received_at: string }>();
      if (!cur) return null;
      const rows = await q('SELECT data FROM display_chunk WHERE project = ? AND version = ? ORDER BY seq', cur.project, cur.version).all<{ data: string }>();
      if (rows.results.length === 0) return null;
      const checked = validateDisplay(JSON.parse(decodeChunks(rows.results.map((r) => r.data))));
      if (!checked.ok) throw new Error('stored display is not valid');
      return { display: checked.display, receivedAt: cur.received_at };
    },

    async replaceDisplay(prepared, now) {
      const project = prepared.display.project.id;
      const live = JSON.stringify([...prepared.display.items.map((i) => i.id), ...prepared.display.decided.map((d) => d.id)]);
      const heads = prepared.display.reworked?.filter((r) => r.replacedBy === null).map((r) => r.id) ?? [];
      const unsettled = JSON.stringify([...JSON.parse(live), ...heads]);
      await db.batch([
        ...prepared.statements.map((s) => db.prepare(s).bind()),
        q('UPDATE chat SET settled_at = ? WHERE project = ? AND settled_at IS NULL AND item NOT IN (SELECT value FROM json_each(?))', now, project, unsettled),
        q('DELETE FROM hold WHERE project = ? AND item NOT IN (SELECT value FROM json_each(?))', project, live),
      ]);
    },

    async holds(project) {
      const r = await q('SELECT item FROM hold WHERE project = ? ORDER BY item', project).all<{ item: string }>();
      return r.results.map((x) => x.item);
    },

    async setHold(project, item, now) {
      await q('INSERT OR IGNORE INTO hold (project, item, at) VALUES (?, ?, ?)', project, item, now).run();
    },

    async liftHold(project, item) {
      await q('DELETE FROM hold WHERE project = ? AND item = ?', project, item).run();
    },

    async chats(project) {
      const rows = await q('SELECT item, settled_at FROM chat WHERE project = ?', project).all<{ item: string; settled_at: string | null }>();
      const msgs = await q('SELECT id, item, author, text, at, picked_up_at FROM message WHERE project = ? ORDER BY at, id', project).all<MessageRow>();
      const out: Record<string, ChatView> = {};
      for (const r of rows.results) out[r.item] = { settledAt: r.settled_at, messages: [] };
      for (const m of msgs.results) (out[m.item] ??= { settledAt: null, messages: [] }).messages.push(toMessage(m));
      return out;
    },

    async addMessage(m, id, now) {
      const ops = [
        q('INSERT INTO message (id, project, item, author, text, at, picked_up_at) VALUES (?, ?, ?, ?, ?, ?, NULL)', id, m.project, m.item, m.from, m.text, now),
        q('INSERT OR IGNORE INTO chat (project, item, settled_at) VALUES (?, ?, NULL)', m.project, m.item),
      ];
      if (m.from === OWNER_AUTHOR) ops.push(q('UPDATE chat SET settled_at = NULL WHERE project = ? AND item = ?', m.project, m.item));
      await db.batch(ops);
    },

    async waitingMessages(project) {
      const r = await q(
        `SELECT m.id, m.item, m.author, m.text, m.at, m.picked_up_at FROM message m
         LEFT JOIN chat c ON c.project = m.project AND c.item = m.item
         WHERE m.project = ? AND m.author = ? AND m.picked_up_at IS NULL AND c.settled_at IS NULL
         ORDER BY m.at, m.id`,
        project,
        OWNER_AUTHOR,
      ).all<MessageRow>();
      return r.results.map(toMessage);
    },

    async markPickedUp(project, ids, now) {
      if (ids.length === 0) return 0;
      const results = await db.batch(
        ids.map((id) => q(
          `UPDATE message SET picked_up_at = ? WHERE id = ? AND project = ? AND author = ? AND picked_up_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM chat c WHERE c.project = message.project AND c.item = message.item AND c.settled_at IS NOT NULL)`,
          now, id, project, OWNER_AUTHOR,
        )),
      );
      return results.reduce<number>((n, r) => n + changes(r), 0);
    },

    async settle(project, item, now) {
      await db.batch([
        q('INSERT OR IGNORE INTO chat (project, item, settled_at) VALUES (?, ?, NULL)', project, item),
        q('UPDATE chat SET settled_at = ? WHERE project = ? AND item = ? AND settled_at IS NULL', now, project, item),
      ]);
    },

    async visit(reader, project, now) {
      const prev = await atOf(reader, project);
      await q(
        'INSERT INTO visit (reader, project, at, previous_at) VALUES (?, ?, ?, ?) ON CONFLICT (reader, project) DO UPDATE SET at = excluded.at, previous_at = excluded.previous_at',
        reader, project, now, prev,
      ).run();
      return prev;
    },

    async lastVisit(reader, project) {
      return atOf(reader, project);
    },

    async previousVisit(reader, project) {
      const r = await q('SELECT previous_at FROM visit WHERE reader = ? AND project = ?', reader, project).first<{ previous_at: string | null }>();
      return r?.previous_at ?? null;
    },

    async forgetSettled(before, keep = [], skipProjects = []) {
      // Threads still drawn as a replacement chain are kept: the pairs go in as one JSON parameter.
      // Projects whose display could not be read are skipped whole, also as one JSON parameter.
      const skip = (col: string) =>
        (keep.length === 0 ? '' : ` AND NOT EXISTS (SELECT 1 FROM json_each(?) k WHERE json_extract(k.value, '$.p') = ${col}project AND json_extract(k.value, '$.i') = ${col}item)`) +
        (skipProjects.length === 0 ? '' : ` AND ${col}project NOT IN (SELECT value FROM json_each(?))`);
      const pairs = [
        ...(keep.length === 0 ? [] : [JSON.stringify(keep.map((k) => ({ p: k.project, i: k.item })))]),
        ...(skipProjects.length === 0 ? [] : [JSON.stringify(skipProjects)]),
      ];
      const n = await q(`SELECT COUNT(*) AS n FROM chat WHERE settled_at IS NOT NULL AND settled_at < ?${skip('')}`, before, ...pairs).first<{ n: number }>();
      await db.batch([
        q(`DELETE FROM message WHERE EXISTS (SELECT 1 FROM chat c WHERE c.project = message.project AND c.item = message.item AND c.settled_at IS NOT NULL AND c.settled_at < ?${skip('c.')})`, before, ...pairs),
        q(`DELETE FROM chat WHERE settled_at IS NOT NULL AND settled_at < ?${skip('')}`, before, ...pairs),
      ]);
      return n?.n ?? 0;
    },
  };
}
