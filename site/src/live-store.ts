// The store of the live chat: messages, replies and cards in live_message and live_card (site/schema-live.sql).
// Every write is one guarded batch whose statements hold their own conditions. What a statement returned says what it
// did; when a write did nothing, why is read after it.

import { NAMES_MAX } from '../../format/live-message.js';
import type { Again, Card, Say } from '../../format/live-message.js';
import { sessionRowOfColumns, switchRowOfColumns } from './answers-store.ts';
import type { SessionRow, SwitchRow } from './answers-store.ts';
import { guardedRows, liveSchemaHolds } from './schema-guard.ts';
import { STAND_IN_AUTHOR } from './store.ts';
import type { D1Like } from './store.ts';

export interface Signed { session: string; signature: string }
export interface LiveMessage { seq: number; id: string; chat: string; kind: 'say' | 'reply' | 'again'; author: string; text: string; names: string[]; at: string; receivedAt: string; session: string | null; signature: string | null; model: string | null; effort: string | null; state: 'waiting' | 'answered' | 'stopped' | 'kept'; reason: string | null; readAt: string | null; tries: number; reply: string | null; again: string | null }
export type CardState = 'offered' | 'sent' | 'had' | 'asked' | 'turned-down' | 'replaced' | 'refused';
export interface LiveCard { seq: number; id: string; chat: string; reply: string; words: string | null; settles: string[]; why: string | null; replaces: Card['replaces']; item: string | null; state: CardState; line: string | null; at: string | null; session: string | null; signature: string | null; sentAt: string | null; hadAt: string | null; doneAt: string | null }
export type CardOffer = { id: string; item: string } | { id: string; words: string; settles: string[]; reason: string; replaces: Card['replaces'] };
export interface LiveWaiting { chats: { chat: string; waiting: string[]; soFar: LiveMessage[] }[]; others: LiveMessage[]; cards: LiveCard[]; more: boolean }
type CardChange = { state: 'had' } | { state: 'asked'; item: string } | { state: 'turned-down' | 'refused'; line: string };
type Reply = { id: string; chat: string; text: string; answers: string[]; card: CardOffer | null };

export interface LiveStore {
  holds(): Promise<boolean>;
  message(project: string, id: string): Promise<LiveMessage | null>;
  /** Each chat that holds one of these messages, once. */
  chatsOf(project: string, ids: string[]): Promise<string[]>;
  sessions(project: string, ids: string[]): Promise<{ session: SessionRow; sw: SwitchRow | null }[]>;
  say(m: Say & Signed & { author: string }, now: string): Promise<'ok' | 'same' | 'differs' | 'guard'>;
  again(a: Again & Signed & { author: string }, now: string): Promise<'ok' | 'same' | 'differs' | 'not-stopped' | 'guard'>;
  chat(project: string, chat: string, before: number | null): Promise<{ messages: LiveMessage[]; cards: LiveCard[]; earlier: boolean; nearlyFull: boolean }>;
  card(project: string, id: string): Promise<LiveCard | null>;
  sendCard(project: string, id: string, signed: Signed & { at: string }, now: string): Promise<'ok' | 'same' | 'not-offered' | 'guard'>;
  waiting(project: string, now: string): Promise<LiveWaiting>;
  /** Throws `guard` when the write is refused. */
  read(project: string, ids: string[], now: string): Promise<{ read: string[]; stopped: string[] }>;
  reply(project: string, r: Reply, now: string): Promise<'ok' | 'same' | 'differs' | 'not-waiting' | 'guard'>;
  /** `again` is the one the caller saw on the message. Throws `guard` when the write is refused. */
  stop(project: string, messages: { id: string; again: string | null }[], reason: string, now: string): Promise<number>;
  setCard(project: string, id: string, change: CardChange, now: string): Promise<'ok' | 'same' | 'not-now' | 'guard'>;
}

const PAGE = 50;
const TRIES_MAX = 3;
const CHATS_MAX = 5;
const SO_FAR = { rows: 50, chars: 40_000 };
const OTHERS = { rows: 50, chars: 8000 };
const CARDS_MAX = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const NEARLY_FULL = 400_000_000;
// The states a card may be in to move to each state.
const FROM_STATES: Record<CardChange['state'], CardState[]> = { had: ['sent'], asked: ['sent', 'had'], 'turned-down': ['sent', 'had'], refused: ['sent'] };

type Rec = Record<string, unknown>;

const parsed = <T>(json: unknown, none: T): T => (typeof json === 'string' ? (JSON.parse(json) as T) : none);

const messageOf = (r: Rec): LiveMessage => ({
  seq: r.seq as number, id: r.id as string, chat: r.chat as string, kind: r.kind as LiveMessage['kind'], author: r.author as string,
  text: r.text as string, names: parsed<string[]>(r.names, []), at: r.at as string, receivedAt: r.received_at as string,
  session: r.session as string | null, signature: r.signature as string | null, model: r.model as string | null, effort: r.effort as string | null,
  state: r.state as LiveMessage['state'], reason: r.reason as string | null, readAt: r.read_at as string | null, tries: r.tries as number,
  reply: r.reply as string | null, again: r.again as string | null,
});

const cardOf = (r: Rec): LiveCard => ({
  seq: r.seq as number, id: r.id as string, chat: r.chat as string, reply: r.reply as string, words: r.words as string | null,
  settles: parsed<string[]>(r.settles, []), why: r.why as string | null, replaces: parsed<Card['replaces']>(r.replaces, null),
  item: r.item as string | null, state: r.state as CardState, line: r.line as string | null, at: r.at as string | null,
  session: r.session as string | null, signature: r.signature as string | null, sentAt: r.sent_at as string | null,
  hadAt: r.had_at as string | null, doneAt: r.done_at as string | null,
});

const sameNames = (a: string[], b: string[]): boolean => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

// What a repeat is, for the store and for the routes: the stored row is the very thing now sent.
export const repeatsSay = (row: LiveMessage, m: Pick<Say, 'chat' | 'text' | 'model' | 'effort'>): boolean =>
  row.kind === 'say' && row.chat === m.chat && row.text === m.text && row.model === m.model && row.effort === m.effort;
export const repeatsAgain = (row: LiveMessage, a: Pick<Again, 'chat' | 'messages'>): boolean =>
  row.kind === 'again' && row.chat === a.chat && sameNames(row.names, a.messages);
/** A card that was sent: it holds a signature, and no other card has replaced it. */
export const repeatsCard = (row: LiveCard): boolean => row.signature !== null && row.state !== 'replaced';

/** Whether the stored card of a reply is the one now offered with it. */
function sameCard(stored: LiveCard | null, offered: CardOffer | null): boolean {
  if (stored === null || offered === null) return stored === null && offered === null;
  if (stored.id !== offered.id) return false;
  if ('item' in offered) return stored.words === null && stored.item === offered.item;
  return (
    stored.words === offered.words &&
    stored.why === offered.reason &&
    JSON.stringify(stored.settles) === JSON.stringify(offered.settles) &&
    JSON.stringify(stored.replaces) === JSON.stringify(offered.replaces)
  );
}

const bySeq = (a: { seq: number }, b: { seq: number }): number => a.seq - b.seq;

/**
 * The first `LIMIT` rows of `rows` in `order`, while the characters of their texts, summed in that order, stay within the
 * last bound value: rows past it never leave the database. SQLite counts a character once where JavaScript may count it
 * twice, so this lets a little more through than `filled`, which makes the exact cut.
 */
const withinChars = (rows: string, order: string): string =>
  `SELECT * FROM (SELECT *, SUM(length(text)) OVER (ORDER BY ${order}) AS run FROM (${rows} ORDER BY ${order} LIMIT ?)) WHERE run <= ? ORDER BY ${order}`;

/** `kept`, and the newest of `newest` (newest first) while both limits hold, `kept` counted in them; oldest first. */
function filled(kept: LiveMessage[], newest: LiveMessage[], max: { rows: number; chars: number }): LiveMessage[] {
  const out = [...kept];
  const have = new Set(kept.map((m) => m.seq));
  let chars = kept.reduce((n, m) => n + m.text.length, 0);
  for (const m of newest) {
    if (have.has(m.seq)) continue;
    if (out.length >= max.rows || chars + m.text.length > max.chars) break;
    out.push(m);
    chars += m.text.length;
  }
  return out.sort(bySeq);
}

export function liveStore(db: D1Like): LiveStore {
  const q = (sql: string, ...values: unknown[]) => db.prepare(sql).bind(...values);
  const rowsOf = async (statement: ReturnType<typeof q>): Promise<Rec[]> => (await statement.all<Rec>()).results;

  /** One guarded batch: the rows each statement returned, or null when the batch was refused. */
  const write = async (...writes: unknown[]): Promise<Rec[][] | null> => {
    const done = await guardedRows(db, writes, q('SELECT 1 AS ok'));
    return done.write === 'ok' ? (done.rows as Rec[][]) : null;
  };

  // Why a write did nothing. A refused batch may be an id that is already there, so the row is looked at; but a store
  // whose schema does not hold, or that cannot be read, is `guard` whatever it holds.
  const why = async <T>(look: () => Promise<T>): Promise<T | 'guard'> => {
    try {
      return (await liveSchemaHolds(db)) ? await look() : 'guard';
    } catch {
      return 'guard';
    }
  };

  const message = async (project: string, id: string): Promise<LiveMessage | null> => {
    const row = await q('SELECT * FROM live_message WHERE project = ? AND id = ?', project, id).first<Rec>();
    return row === null ? null : messageOf(row);
  };

  const card = async (project: string, id: string): Promise<LiveCard | null> => {
    const row = await q('SELECT * FROM live_card WHERE project = ? AND id = ?', project, id).first<Rec>();
    return row === null ? null : cardOf(row);
  };

  const chatsOf: LiveStore['chatsOf'] = async (project, ids) => {
    // `+chat`: by the ids, not by the chat index, which would read the whole history.
    const rows = await rowsOf(q('SELECT DISTINCT +chat AS chat FROM live_message WHERE project = ? AND id IN (SELECT value FROM json_each(?))', project, JSON.stringify(ids)));
    return rows.map((r) => r.chat as string).sort();
  };

  const sessions: LiveStore['sessions'] = async (project, ids) => {
    if (ids.length === 0) return [];
    const list = JSON.stringify(ids);
    const out = (await db.batch([
      q('SELECT * FROM sessions WHERE project = ? AND id IN (SELECT value FROM json_each(?))', project, list),
      q(
        "SELECT * FROM switches WHERE project = ? AND id IN (SELECT switch FROM sessions WHERE project = ? AND mode = 'off' AND id IN (SELECT value FROM json_each(?)))",
        project, project, list,
      ),
    ])) as { results: Rec[] }[];
    const switches = new Map(out[1]!.results.map(switchRowOfColumns).flatMap((s) => (s === null ? [] : [[s.id, s] as const])));
    return out[0]!.results.map(sessionRowOfColumns).flatMap((session) =>
      session === null ? [] : [{ session, sw: session.mode === 'off' && session.switch !== null ? (switches.get(session.switch) ?? null) : null }],
    );
  };

  const say: LiveStore['say'] = async (m, now) => {
    const done = await write(
      q(
        "INSERT INTO live_message (project, id, chat, kind, author, text, at, received_at, session, signature, model, effort, state) VALUES (?, ?, ?, 'say', ?, ?, ?, ?, ?, ?, ?, ?, 'waiting') RETURNING id",
        m.project, m.id, m.chat, m.author, m.text, m.at, now, m.session, m.signature, m.model, m.effort,
      ),
    );
    if (done !== null && done[0]!.length === 1) return 'ok';
    return why(async () => {
      const at = await message(m.project, m.id);
      if (at === null) return 'guard';
      return repeatsSay(at, m) ? 'same' : 'differs';
    });
  };

  const again: LiveStore['again'] = async (a, now) => {
    const list = JSON.stringify(a.messages);
    const count = new Set(a.messages).size;
    const done = await write(
      // Reopens all of them or none, and nothing under an id that is taken.
      q(
        "UPDATE live_message SET state = 'waiting', tries = 0, reason = NULL, read_at = NULL, again = ? WHERE project = ? AND id IN (SELECT value FROM json_each(?))" +
          ' AND NOT EXISTS (SELECT 1 FROM live_message WHERE project = ? AND id = ?)' +
          // `+chat`: by the ids, not by the chat index, which would read the whole chat.
          " AND (SELECT COUNT(*) FROM live_message WHERE project = ? AND id IN (SELECT value FROM json_each(?)) AND +chat = ? AND kind = 'say' AND state = 'stopped') = ?",
        a.id, a.project, list, a.project, a.id, a.project, list, a.chat, count,
      ),
      // The row, when the messages wait under its id.
      q(
        "INSERT INTO live_message (project, id, chat, kind, author, text, names, at, received_at, session, signature, state) SELECT ?, ?, ?, 'again', ?, '', ?, ?, ?, ?, ?, 'kept'" +
          " WHERE (SELECT COUNT(*) FROM live_message WHERE project = ? AND id IN (SELECT value FROM json_each(?)) AND again = ? AND state = 'waiting') = ? RETURNING id",
        a.project, a.id, a.chat, a.author, list, a.at, now, a.session, a.signature, a.project, list, a.id, count,
      ),
    );
    if (done !== null && done[1]!.length === 1) return 'ok';
    return why(async () => {
      const at = await message(a.project, a.id);
      if (at === null) return done === null ? 'guard' : 'not-stopped';
      return repeatsAgain(at, a) ? 'same' : 'differs';
    });
  };

  const reply: LiveStore['reply'] = async (project, r, now) => {
    const list = JSON.stringify(r.answers);
    const count = new Set(r.answers).size;
    // Every named message is a waiting message of the chat. `+chat`: by the ids, not by the chat index.
    const allWait =
      "(SELECT COUNT(*) FROM live_message WHERE project = ? AND id IN (SELECT value FROM json_each(?)) AND +chat = ? AND kind = 'say' AND state = 'waiting') = ?";
    const waits = [project, list, r.chat, count];
    const writes = [
      // An id that is taken fails here and ends the batch.
      q(
        "INSERT INTO live_message (project, id, chat, kind, author, text, names, at, received_at, state) SELECT ?, ?, ?, 'reply', ?, ?, ?, ?, ?, 'kept'" +
          ` WHERE ${allWait} RETURNING id`,
        project, r.id, r.chat, STAND_IN_AUTHOR, r.text, list, now, now, ...waits,
      ),
    ];
    const c = r.card;
    if (c !== null) {
      const values =
        'item' in c
          ? [null, null, null, null, c.item, 'asked']
          : [c.words, JSON.stringify(c.settles), c.reason, c.replaces === null ? null : JSON.stringify(c.replaces), null, 'offered'];
      // Before the messages are marked, so that they still wait: then the reply above is the one of this batch.
      writes.push(
        q(
          `INSERT INTO live_card (project, id, chat, reply, words, settles, why, replaces, item, state) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${allWait}`,
          project, c.id, r.chat, r.id, ...values, ...waits,
        ),
      );
    }
    // Marked only beside a reply that names these messages: an older one that does has left none of them waiting.
    writes.push(
      q(
        "UPDATE live_message SET state = 'answered', reply = ? WHERE project = ? AND id IN (SELECT value FROM json_each(?)) AND state = 'waiting'" +
          " AND EXISTS (SELECT 1 FROM live_message WHERE project = ? AND id = ? AND kind = 'reply' AND names = ?)",
        r.id, project, list, project, r.id, list,
      ),
    );
    const done = await write(...writes);
    if (done !== null && done[0]!.length === 1) return 'ok';
    return why(async () => {
      const at = await message(project, r.id);
      if (at !== null) {
        const row = await q('SELECT * FROM live_card WHERE project = ? AND reply = ?', project, r.id).first<Rec>();
        const stored = row === null ? null : cardOf(row);
        const content = at.kind === 'reply' && at.chat === r.chat && at.text === r.text && sameNames(at.names, r.answers);
        return content && sameCard(stored, c) ? 'same' : 'differs';
      }
      // A card id another reply holds is not `guard`: the sender would try for ever.
      if (c !== null && (await card(project, c.id)) !== null) return 'differs';
      return done === null ? 'guard' : 'not-waiting';
    });
  };

  const read: LiveStore['read'] = async (project, ids, now) => {
    const list = JSON.stringify(ids);
    const done = await write(
      q(
        "UPDATE live_message SET state = 'stopped', reason = 'tries' WHERE project = ? AND id IN (SELECT value FROM json_each(?)) AND state = 'waiting' AND tries >= ? RETURNING id",
        project, list, TRIES_MAX,
      ),
      q(
        "UPDATE live_message SET tries = tries + 1, read_at = ? WHERE project = ? AND id IN (SELECT value FROM json_each(?)) AND state = 'waiting' RETURNING id",
        now, project, list,
      ),
    );
    if (done === null) throw new Error('guard');
    return { read: done[1]!.map((r) => r.id as string), stopped: done[0]!.map((r) => r.id as string) };
  };

  // No column holds when a message was stopped, so `now` is not stored.
  const stop: LiveStore['stop'] = async (project, messages, reason) => {
    const list = JSON.stringify(messages.map((m) => ({ id: m.id, again: m.again })));
    const ids = JSON.stringify(messages.map((m) => m.id));
    const done = await write(
      // Each only while its `again` is the one named: a late stop undoes no "ask again" signed since.
      q(
        "UPDATE live_message SET state = 'stopped', reason = ? WHERE project = ? AND id IN (SELECT value FROM json_each(?)) AND state = 'waiting'" +
          " AND EXISTS (SELECT 1 FROM json_each(?) WHERE json_extract(value, '$.id') = live_message.id AND json_extract(value, '$.again') IS live_message.again)" +
          ' RETURNING id',
        reason, project, ids, list,
      ),
      // What a named `again` row reopened and still waits.
      q(
        "UPDATE live_message SET state = 'stopped', reason = ? WHERE project = ? AND state = 'waiting' AND again IN (SELECT value FROM json_each(?)) RETURNING id",
        reason, project, ids,
      ),
      q(
        "UPDATE live_message SET state = 'stopped', reason = ? WHERE project = ? AND id IN (SELECT value FROM json_each(?)) AND kind = 'again' AND state = 'kept'",
        reason, project, ids,
      ),
    );
    if (done === null) throw new Error('guard');
    return done[0]!.length + done[1]!.length;
  };

  const sendCard: LiveStore['sendCard'] = async (project, id, signed, now) => {
    const done = await write(
      // The card this one replaces, while this one is still offered: before the send below ends that.
      q(
        "UPDATE live_card SET state = 'replaced' WHERE project = ? AND id = (SELECT json_extract(replaces, '$.card') FROM live_card WHERE project = ? AND id = ? AND state = 'offered')" +
          " AND chat = (SELECT chat FROM live_card WHERE project = ? AND id = ?) AND state IN ('offered', 'sent', 'had')",
        project, project, id, project, id,
      ),
      q(
        "UPDATE live_card SET state = 'sent', session = ?, signature = ?, at = ?, sent_at = ? WHERE project = ? AND id = ? AND state = 'offered' RETURNING id",
        signed.session, signed.signature, signed.at, now, project, id,
      ),
    );
    if (done !== null && done[1]!.length === 1) return 'ok';
    return why(async () => {
      const at = await card(project, id);
      if (at !== null && repeatsCard(at)) return 'same';
      return done === null ? 'guard' : 'not-offered';
    });
  };

  const setCard: LiveStore['setCard'] = async (project, id, change, now) => {
    const item = change.state === 'asked' ? change.item : null;
    const line = change.state === 'turned-down' || change.state === 'refused' ? change.line : null;
    const had = change.state === 'had';
    const done = await write(
      q(
        'UPDATE live_card SET state = ?, item = COALESCE(?, item), line = ?, had_at = COALESCE(?, had_at), done_at = ?' +
          ' WHERE project = ? AND id = ? AND state IN (SELECT value FROM json_each(?)) RETURNING id',
        change.state, item, line, had ? now : null, had ? null : now, project, id, JSON.stringify(FROM_STATES[change.state]),
      ),
    );
    if (done !== null && done[0]!.length === 1) return 'ok';
    return why(async () => {
      const at = await card(project, id);
      if (at !== null && at.state === change.state && (item === null || at.item === item) && (line === null || at.line === line)) return 'same';
      return done === null ? 'guard' : 'not-now';
    });
  };

  const chat: LiveStore['chat'] = async (project, chatId, before) => {
    const out = (await q(
      "SELECT * FROM live_message WHERE project = ? AND chat = ? AND kind IN ('say', 'reply') AND seq < ? ORDER BY seq DESC LIMIT ?",
      project, chatId, before ?? Number.MAX_SAFE_INTEGER, PAGE + 1,
    ).all<Rec>()) as { results: Rec[]; meta?: { size_after?: number } };
    const messages = out.results.slice(0, PAGE).reverse().map(messageOf);
    const replies = messages.filter((m) => m.kind === 'reply').map((m) => m.id);
    const cards =
      replies.length === 0
        ? []
        : (await rowsOf(q('SELECT * FROM live_card WHERE project = ? AND reply IN (SELECT value FROM json_each(?))', project, JSON.stringify(replies)))).map(cardOf).sort(bySeq);
    return { messages, cards, earlier: out.results.length > PAGE, nearlyFull: (out.meta?.size_after ?? 0) >= NEARLY_FULL };
  };

  const waiting: LiveStore['waiting'] = async (project, now) => {
    // Grouped here: with GROUP BY chat SQLite takes the chat index and reads the whole history.
    const rows = await rowsOf(q("SELECT seq, id, chat, again FROM live_message WHERE project = ? AND state = 'waiting' ORDER BY seq", project));
    const byChat = new Map<string, Rec[]>();
    for (const row of rows) {
      const chatId = row.chat as string;
      const list = byChat.get(chatId);
      if (list === undefined) byChat.set(chatId, [row]);
      else list.push(row);
    }
    let more = byChat.size > CHATS_MAX;
    const chosen = [...byChat].slice(0, CHATS_MAX).map(([chatId, list]) => {
      if (list.length > NAMES_MAX) more = true;
      return { chat: chatId, named: list.slice(0, NAMES_MAX) };
    });
    // One row more than is given, which says there are more.
    const cards = q("SELECT * FROM live_card WHERE project = ? AND state = 'sent' ORDER BY seq LIMIT ?", project, CARDS_MAX + 1);
    const given = (sent: Rec[]): { cards: LiveCard[]; more: boolean } => ({ cards: sent.slice(0, CARDS_MAX).map(cardOf), more: more || sent.length > CARDS_MAX });
    if (chosen.length === 0) return { chats: [], others: [], ...given(await rowsOf(cards)) };

    // The named messages and the `again` rows that reopened them: always given, however old.
    const always = chosen.flatMap((c) => c.named.flatMap((m) => (m.again === null ? [m.id] : [m.id, m.again])));
    const statements = [
      q('SELECT * FROM live_message WHERE project = ? AND id IN (SELECT value FROM json_each(?))', project, JSON.stringify(always)),
      q(
        // A row that alone is longer than all of them is left out here, so that it does not end the list.
        withinChars('SELECT * FROM live_message WHERE project = ? AND received_at >= ? AND chat NOT IN (SELECT value FROM json_each(?)) AND length(text) <= ?', 'received_at DESC, seq DESC'),
        project, new Date(Date.parse(now) - DAY_MS).toISOString(), JSON.stringify(chosen.map((c) => c.chat)), OTHERS.chars, OTHERS.rows, OTHERS.chars,
      ),
      cards,
      // Each chat's newest rows. Waiting messages newer than the last named are left out here, so that they take no room.
      ...chosen.map((c) =>
        q(
          withinChars("SELECT * FROM live_message WHERE project = ? AND chat = ? AND (state <> 'waiting' OR seq <= ?)", 'seq DESC'),
          project, c.chat, c.named.at(-1)!.seq, SO_FAR.rows, SO_FAR.chars,
        ),
      ),
    ];
    const [kept, others, sent, ...recent] = ((await db.batch(statements)) as { results: Rec[] }[]).map((o) => o.results);
    const keptRows = kept!.map(messageOf);
    return {
      chats: chosen.map((c, i) => {
        const named = c.named.map((m) => m.id as string);
        // A row that waits and is not named, such as one asked again since the first read, is left out.
        const told = (m: LiveMessage): boolean => m.state !== 'waiting' || named.includes(m.id);
        return {
          chat: c.chat,
          waiting: named,
          soFar: filled(keptRows.filter((m) => m.chat === c.chat && told(m)), recent[i]!.map(messageOf).filter(told), SO_FAR),
        };
      }),
      others: filled([], others!.map(messageOf), OTHERS),
      ...given(sent!),
    };
  };

  return { holds: () => liveSchemaHolds(db), message, chatsOf, sessions, say, again, chat, card, sendCard, waiting, read, reply, stop, setCard };
}
