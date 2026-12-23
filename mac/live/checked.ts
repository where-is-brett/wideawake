// What waits on the site, held to what the principal signed. The site is not trusted to say who wrote what: a message
// reaches a copy only if its own signature, under a session that holds, says so, and the Mac's record lets it be acted
// on. Of a message that is refused only its id, its `again` and the reason are given back.
import { plainCopy } from '../../format/certificate.js';
import type { Certificate } from '../../format/certificate.js';
import { ANSWER_ID_RE, CHECK_OFF_COUNTS, verifyRawSignature } from '../../format/contract.js';
import { ITEM_ID_RE, RUNNING_CHAT, againFault, againMessage, isTime, sayFault, sayMessage, timeFault } from '../../format/live-message.js';
import { certificateHolds } from '../certificates.ts';
import type { CertificateRecords } from '../certificates.ts';
import { nodeVerifyRaw } from '../node-crypto.ts';
import type { OwnRecord } from './record.ts';

// Of a row and a card, `author`, `state`, `reason`, `line` and the times are the site's own words, held to their type
// alone: no log line and no copy gets them. A time is handed on only of a signed message, checked with it, and of a
// reply, held to the one form of a time.
export interface Row {
  seq: number; id: string; chat: string; kind: 'say' | 'reply' | 'again'; author: string; text: string; names: string[]; at: string; receivedAt: string;
  session: string | null; signature: string | null; model: string | null; effort: string | null; state: 'waiting' | 'answered' | 'stopped' | 'kept';
  reason: string | null; readAt: string | null; tries: number; reply: string | null; again: string | null;
}
export interface CardRow {
  seq: number; id: string; chat: string; reply: string; words: string | null; settles: string[]; why: string | null;
  replaces: null | { card: string } | { item: string }; item: string | null; state: string; line: string | null; at: string | null;
  session: string | null; signature: string | null; sentAt: string | null; hadAt: string | null; doneAt: string | null;
}
/** As sent: whether it holds is asked only of a session a row names. */
export type SessionPart = Certificate;
export interface FetchedChat { chat: string; waiting: string[]; soFar: Row[] }
export interface Fetched { chats: FetchedChat[]; others: Row[]; cards: CardRow[]; sessions: SessionPart[]; more: boolean }
export interface Say { id: string; again: string | null; text: string; model: string | null; effort: string | null; at: string }
export interface Told { from: 'principal' | 'copy'; chat: string; text: string; at: string }
export interface CheckedChat {
  chat: string;
  answer: Say[];
  stop: { id: string; again: string | null; reason: 'check' | 'old' }[];
  soFar: Told[];
}

// --- the frame: each reader gives a copy of what it read, or throws.

type Read<T> = (v: unknown) => T;

const no = (): never => {
  throw new Error('not the answer of the route');
};
const is = <T>(ok: (v: unknown) => boolean): Read<T> => (v) => (ok(v) ? (v as T) : no());
const string = is<string>((v) => typeof v === 'string');
const number = is<number>((v) => Number.isSafeInteger(v));
const yesNo = is<boolean>((v) => typeof v === 'boolean');
// Ids and chat names are given back for what is refused, so they must be unable to hold words.
const id = is<string>((v) => typeof v === 'string' && ANSWER_ID_RE.test(v));
const chatName = is<string>((v) => v === RUNNING_CHAT || (typeof v === 'string' && ITEM_ID_RE.test(v)));
const kind = is<Row['kind']>((v) => v === 'say' || v === 'reply' || v === 'again');
const orNull = <T>(read: Read<T>): Read<T | null> => (v) => (v === null ? null : read(v));

const list = <T>(read: Read<T>): Read<T[]> => (v) => {
  if (!Array.isArray(v)) return no();
  return Array.from({ length: v.length }, (_, i) => {
    // A hole has no descriptor, and an accessor no value: neither is called.
    const d = Object.getOwnPropertyDescriptor(v, i);
    return d !== undefined && 'value' in d ? read(d.value) : no();
  });
};

const object = <T>(shape: { [K in keyof T]: Read<T[K]> }): Read<T> => (v) => {
  const copy = plainCopy(v, Object.keys(shape)) ?? no();
  return Object.fromEntries(Object.entries<Read<unknown>>(shape).map(([key, read]) => [key, read(copy[key])])) as T;
};

const text = orNull(string);
const row = object<Row>({
  seq: number, id, chat: chatName, kind, author: string, text: string, names: list(id), at: string, receivedAt: string,
  session: text, signature: text, model: text, effort: text, state: string as Read<Row['state']>,
  reason: text, readAt: text, tries: number, reply: orNull(id), again: orNull(id),
});

const replaces: Read<CardRow['replaces']> = (v) => {
  if (v === null) return null;
  return plainCopy(v, ['card']) !== null ? object<{ card: string }>({ card: string })(v) : object<{ item: string }>({ item: string })(v);
};
const card = object<CardRow>({
  seq: number, id, chat: chatName, reply: id, words: text, settles: list(string), why: text, replaces, item: text,
  state: string, line: text, at: text, session: text, signature: text, sentAt: text, hadAt: text, doneAt: text,
});

const part = text as Read<string>;
const sessionPart = object<SessionPart>({
  id: part, mode: text as Read<SessionPart['mode']>, key: part, publicKey: part, from: part, until: part, authenticatorData: part,
  clientDataJSON: part, signature: part, deviceKey: text, deviceSignature: text, switch: text, switchFrom: text,
});

const answer = object<Fetched>({
  chats: list(object<FetchedChat>({ chat: chatName, waiting: list(id), soFar: list(row) })),
  others: list(row), cards: list(card), sessions: list(sessionPart), more: yesNo,
});

/** The answer of GET /mac/live/waiting as a copy of its own, or null when any of its shapes is not the route's. */
export function fetchedOf(body: unknown): Fetched | null {
  try {
    const f = answer(body);
    return new Set(f.chats.map((c) => c.chat)).size === f.chats.length ? f : null;
  } catch {
    return null;
  }
}

// --- what holds

const MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/** Those of the values that are there more than once. */
const twice = (values: string[]): Set<string> => {
  const seen = new Set<string>();
  return new Set(values.filter((v) => seen.size === seen.add(v).size));
};

/**
 * `ahead`: a waiting message that is signed well was said later than this clock can believe. The site itself takes no
 * such time, so it is the clock here that is behind: the message is neither answered nor stopped.
 */
export async function checkedOf(
  f: Fetched,
  w: { project: string; records: CertificateRecords; record: OwnRecord; since: number; now: number },
): Promise<{ chats: CheckedChat[]; others: Told[]; ahead: boolean }> {
  const { project, records, record, since, now } = w;
  // Every value is read here, once, before anything is waited for. Only these copies are checked and handed on.
  const copy = (r: Row): Row => ({ ...r, names: [...r.names] });
  const chats = f.chats.map(({ chat, waiting, soFar }) => ({ chat, waiting: [...new Set(waiting)], soFar: soFar.map(copy) }));
  const others = f.others.map(copy);
  const sessions = f.sessions.map((s) => ({ ...s }));

  const rows = [...chats.flatMap((c) => c.soFar), ...others];
  const doubled = twice(rows.map((r) => r.id));
  const waits = chats.flatMap((c) => c.waiting);
  const inTwoChats = twice(waits);
  const isWaiting = new Set(waits);

  const certificateOfSession = async (session: string): Promise<Certificate | null> => {
    const [certificate, another] = sessions.filter((s) => s.id === session);
    if (certificate === undefined || another !== undefined || !(await certificateHolds(records, certificate))) return null;
    // `timeFault` refuses such a session too, its `until` being '-': both have to change if `CHECK_OFF_COUNTS` ever does.
    return certificate.mode === 'off' && !CHECK_OFF_COUNTS ? null : certificate;
  };
  const asked = new Map<string, Promise<Certificate | null>>();
  const holding = (session: string): Promise<Certificate | null> => {
    const known = asked.get(session) ?? certificateOfSession(session);
    asked.set(session, known);
    return known;
  };

  /** Why a signed row does not hold as a `kind` of this chat, or null when it does. */
  const signedFault = async (r: Row, as: 'say' | 'again', chat: string, maxAgeMs: number): Promise<'check' | 'old' | 'ahead' | null> => {
    const { id, session, signature, at } = r;
    if (r.kind !== as || r.chat !== chat || session === null || signature === null) return 'check';
    let message: string;
    if (as === 'say') {
      const say = { id, project, chat, text: r.text, model: r.model, effort: r.effort, at };
      if (sayFault(say) !== null) return 'check';
      message = sayMessage(session, say);
    } else {
      const again = { id, project, chat, messages: r.names, at };
      if (againFault(again) !== null) return 'check';
      message = againMessage(session, again);
    }
    const certificate = await holding(session);
    if (certificate === null || !(await verifyRawSignature(certificate.publicKey, signature, message, nodeVerifyRaw))) return 'check';
    const time = timeFault(at, certificate, now, maxAgeMs);
    return time === 'session' ? 'check' : time;
  };

  /** Why a waiting message is not to be answered, or null when it is. */
  const waitingFault = async (r: Row, chat: string, soFar: Row[]): Promise<'check' | 'old' | 'ahead' | null> => {
    if (doubled.has(r.id) || inTwoChats.has(r.id)) return 'check';
    // Asked again, the again's age counts in place of the message's, which must still lie in its own session.
    const own = await signedFault(r, 'say', chat, r.again === null ? MAX_AGE_MS : Infinity);
    if (own === 'check' || own === 'old') return own;
    let ahead = own === 'ahead';
    let { at } = r;
    if (r.again !== null) {
      const again = soFar.find((o) => o.id === r.again);
      if (again === undefined || doubled.has(again.id) || !again.names.includes(r.id)) return 'check';
      const fault = await signedFault(again, 'again', chat, MAX_AGE_MS);
      if (fault === 'check' || fault === 'old') return fault;
      ahead ||= fault === 'ahead';
      at = again.at;
    }
    if (ahead) return 'ahead';
    // Asked this way round, a `since` that is no number lets nothing through.
    if (!(Date.parse(at) >= since)) return 'old';
    return record.isNew(r.id, r.again) ? null : 'check';
  };

  /** The rows of a chat so far that may be told, in the site's order. There is no age limit there. */
  const toldOf = async (list: Row[], chatOf: (r: Row) => string): Promise<Told[]> => {
    const told: Told[] = [];
    for (const r of [...list].sort((a, b) => a.seq - b.seq)) {
      const chat = chatOf(r);
      // A waiting message is answered or stopped, never also told.
      if (doubled.has(r.id) || isWaiting.has(r.id)) continue;
      if (r.kind === 'reply') {
        // The record holds nothing of a reply's time, so the site could put any words there.
        if (r.chat === chat && isTime(r.at) && record.knowsReply({ id: r.id, chat, answers: r.names, text: r.text })) told.push({ from: 'copy', chat, text: r.text, at: r.at });
      } else if ((await signedFault(r, 'say', chat, Infinity)) === null) {
        told.push({ from: 'principal', chat, text: r.text, at: r.at });
      }
    }
    return told;
  };

  const done = new Set<string>();
  const out: CheckedChat[] = [];
  let ahead = false;
  for (const { chat, waiting, soFar } of chats) {
    const say: Say[] = [];
    const stop: CheckedChat['stop'] = [];
    for (const id of waiting) {
      // Named in an earlier chat too: it was stopped there, and one stop entry is all there is.
      if (done.has(id)) continue;
      done.add(id);
      const r = soFar.find((o) => o.id === id);
      const reason = r === undefined ? 'check' : await waitingFault(r, chat, soFar);
      if (reason === 'ahead') ahead = true;
      else if (reason !== null) stop.push({ id, again: r?.again ?? null, reason });
      else say.push({ id, again: r!.again, text: r!.text, model: r!.model, effort: r!.effort, at: r!.at });
    }
    say.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    out.push({ chat, answer: say, stop, soFar: await toldOf(soFar, () => chat) });
  }
  return { chats: out, others: await toldOf(others, (r) => r.chat), ahead };
}
