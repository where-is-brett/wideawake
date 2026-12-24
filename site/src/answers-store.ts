import { ID_RE } from '../../format/display.ts';
import {
  ANSWER_ID_RE,
  ANSWER_KINDS,
  CERT_TIME_RE,
  CHOICES,
  COMMIT40_RE,
  FINGERPRINT_RE,
  HEX64_RE,
  PUBLIC_KEY_RE,
  RAW_SIGNATURE_RE,
  RECEIPT_REASON_RE,
  RECEIPT_STATES,
  SWITCH_PENDING_MS,
  WAIT_SECONDS,
  answerHash,
  answerMessage,
  base64urlDecode,
  certJson,
  certTimesOk,
  challengeOfJson,
  checkTimeZone,
  DEFAULT_DAY_TIME_ZONE,
  isP256Spki,
  sessionDaysOk,
  siteDay,
  switchJson,
  verifyPasskeyOver,
  verifyRawSignature,
} from '../../format/contract.js';
import type { Sha256, VerifyDer, VerifyRaw } from '../../format/contract.js';
import { guardedBatch, schemaOf } from './schema-guard.ts';
import type { Write } from './schema-guard.ts';
import type { D1Like } from './store.ts';

export type { Write };

export const MAC_ANSWERS_PER_CALL = 20;
export const REVERIFY_PER_CALL = 20;
export const REVERIFY_CACHE_MAX = 1_000;
export const SESSION_PENDING_MS = 600_000;
/** Begun-but-unstarted sessions and unused switches allowed inside one window. */
export const BEGUN_MAX = 20;
export const BEGUN_WINDOW_MS = 600_000;
/** The cron forgets a begun row only this long after its window ends, so it never deletes one a request may still be using. */
export const FORGET_MARGIN_MS = 60_000;
export const CHALLENGE_MAX_MS = 600_000;
export const YOURS_MAX = 50;
/**
 * The most signature checks one request to the Worker may make, the lock's own included: 16 of ours; Access's own JWT
 * check (access.ts identify) is outside it, one per request. Tied to the page's HELD_ASK_MAX
 * (site/public/app/answer.js): 16 is the lock's worst 4 (an off session's 2, a different latest off switch's 1, the request's 1) and four worst-case rows of 3. Change both together; site/test/held-ask-tie.test.ts pins the pair.
 */
export const SIGNATURES_PER_CALL = 16;

/** A request's signature allowance: `take` is all or nothing, and false for an n that is not a whole number of 0 or more. */
export interface SignatureBudget {
  take(n: number): boolean;
  left(): number;
}

export function signatureBudget(max: number = SIGNATURES_PER_CALL): SignatureBudget {
  let left = Number.isSafeInteger(max) && max >= 0 ? max : 0;
  return {
    take(n: number): boolean {
      if (!Number.isSafeInteger(n) || n < 0 || n > left) return false;
      left -= n;
      return true;
    },
    left: () => left,
  };
}

export const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** D1's clock as each statement runs, in ISO_RE's format, so it compares with `answers.at` as text. */
const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
export const WAIT_MODES_SQL = "('wait-0','wait-10','wait-30','wait-60')";
/**
 * The seconds of `col`'s project's current wait, as SQL: its latest used wait row (no device key) by `used_at`, then
 * rowid; 60 when it has none. `holdEdge` takes the end of an answer's hold from it.
 */
const currentWaitSql = (col: string): string =>
  `COALESCE((SELECT CAST(substr(w.to_mode, 6) AS INTEGER) FROM switches w WHERE w.project = ${col} AND w.used_at IS NOT NULL AND w.device_key IS NULL AND w.to_mode IN ${WAIT_MODES_SQL} ORDER BY w.used_at DESC, w.rowid DESC LIMIT 1), 60)`;
/** The end of an answer's hold at the site for `col`'s project: D1's clock now minus its current wait. Never a bound value. */
const holdEdge = (col: string): string => `strftime('%Y-%m-%dT%H:%M:%fZ','now','-' || ${currentWaitSql(col)} || ' seconds')`;
// An answer's wait ends early when `releases` holds a row for it. `releases` below says whether the store has that table;
// without it each piece leaves the statement's text as it is with no release at all.
/** Added to a condition that holds only while the answer of id `id` (a `row.column`) waits: it was not let go. */
const notLetGo = (releases: boolean, id: string): string =>
  releases ? ` AND NOT EXISTS (SELECT 1 FROM releases l WHERE l.answer = ${id} AND l.project = ${id.split('.')[0]}.project)` : '';
/** The condition that the wait of the answer `a` is over: the hold at the site has ended, or the answer was let go. */
const waitOver = (releases: boolean): string => {
  const [open, letGo] = releases ? ['(', ' OR EXISTS (SELECT 1 FROM releases l WHERE l.answer = a.id AND l.project = a.project))'] : ['', ''];
  return `${open}a.at <= ${holdEdge('a.project')}${letGo}`;
};
/** False while an answer of the project is in its last 60 s (the longest wait) with no receipt, and not let go. One bound project. */
const busyGuard = (releases: boolean): string =>
  `NOT EXISTS (SELECT 1 FROM answers a WHERE a.project = ? AND a.at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-60 seconds') AND NOT EXISTS (SELECT 1 FROM answer_receipts r WHERE r.answer = a.id)${notLetGo(releases, 'a.id')})`;
/**
 * The stamp of a wait row made used: D1's clock, but never at or before an earlier used wait row of the project, so used
 * wait rows are strictly ordered by `used_at` in write order. One bound project.
 */
const WAIT_STAMP = `max(${NOW_SQL}, COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', (SELECT max(used_at) FROM switches WHERE project = ? AND used_at IS NOT NULL AND device_key IS NULL AND to_mode IN ${WAIT_MODES_SQL}), '+0.001 seconds'), ''))`;
export const AUTH_DATA_RE = /^[A-Za-z0-9_-]{50,1400}$/;
export const CLIENT_DATA_RE = /^[A-Za-z0-9_-]{1,4000}$/;
export const DER_SIGNATURE_RE = /^[A-Za-z0-9_-]{8,96}$/;

// absent when not withdrawn; optional also for older literals
export interface IssuedRow { answer: string; project: string; item: string; day: string; builtFrom: string; issuedAt: string; usedAt: string | null; withdrawnAt?: string | null }
export interface SessionRow { id: string; project: string; mode: 'on' | 'off'; key: string | null; publicKey: string | null; from: string; until: string; authenticatorData: string | null; clientDataJSON: string | null; signature: string | null; deviceKey: string | null; deviceSignature: string | null; switch: string | null; begunAt: string; startedAt: string | null; endedAt: string | null }
export interface SwitchRow { id: string; project: string; to: 'on' | 'off'; deviceKey: string | null; from: string; usedAt: string | null; authenticatorData: string | null; clientDataJSON: string | null; signature: string | null }
export type WaitSeconds = 0 | 10 | 30 | 60;
export interface WaitRow { id: string; project: string; seconds: WaitSeconds; from: string; usedAt: string | null; authenticatorData: string | null; clientDataJSON: string | null; signature: string | null }
export interface AnswerRow { id: string; project: string; item: string; kind: (typeof ANSWER_KINDS)[number]; choice: 'proposed' | 'option'; text: string; rev: string; builtFrom: string; day: string; session: string; signature: string; at: string }
export interface ReceiptRow { answer: string; state: 'picked-up' | 'landed' | 'not-recorded'; commit: string | null; reason: string | null; at: string }
export interface ReceiptIn { id: string; state: ReceiptRow['state']; commit: string | null; reason: string | null }

/** `key` is the fingerprint of the one trusted key the chains are checked under, or null when there is none. */
export interface Reverify { readonly key: string | null; chain(row: AnswerRow | SessionRow | SwitchRow): Promise<boolean> }

export interface AnswerStore {
  issue(row: Omit<IssuedRow, 'usedAt' | 'withdrawnAt'>): Promise<void>;
  issued(project: string, answer: string): Promise<IssuedRow | null>;
  beginSession(row: Pick<SessionRow, 'id' | 'project' | 'mode' | 'from' | 'until' | 'begunAt'>): Promise<Write>;
  startSession(id: string, fields: Partial<SessionRow>, now: string): Promise<Write | 'used' | 'stale'>;
  liveSession(project: string, id: string): Promise<SessionRow | null>;
  begunSession(project: string, id: string): Promise<SessionRow | null>;
  endSession(project: string, id: string, now: string): Promise<void>;
  beginSwitch(row: Pick<SwitchRow, 'id' | 'project' | 'to' | 'deviceKey' | 'from'>): Promise<Write>;
  useSwitch(id: string, assertion: Pick<SwitchRow, 'authenticatorData' | 'clientDataJSON' | 'signature'>, now: string): Promise<Write | 'used' | 'stale'>;
  /** The principal's Undo wait in seconds: 60 when none is set, null when it cannot be read. */
  currentWait(project: string): Promise<WaitSeconds | null>;
  /** `shown` is the wait the page shows; the pending row is made only while the site's wait equals it, else 'stale'. */
  beginWait(row: Pick<WaitRow, 'id' | 'project' | 'seconds' | 'from'> & { shown: WaitSeconds }): Promise<Write | 'stale'>;
  /** Writes a longer wait only when `seconds` > `from` and the site's wait still equals `from`; else 'guard' (not longer) or 'stale'. */
  setLonger(project: string, id: string, seconds: WaitSeconds, from: WaitSeconds): Promise<Write | 'busy' | 'stale'>;
  pendingWait(project: string, id: string): Promise<WaitRow | null>;
  useWait(id: string, assertion: Pick<WaitRow, 'authenticatorData' | 'clientDataJSON' | 'signature'>, now: string): Promise<Write | 'used' | 'stale' | 'busy'>;
  currentMode(project: string): Promise<{ mode: 'on' | 'off'; switch: SwitchRow | null }>;
  switchOf(project: string, id: string): Promise<SwitchRow | null>;
  sessionOf(project: string, id: string): Promise<SessionRow | null>;
  pendingSwitch(project: string, id: string): Promise<SwitchRow | null>;
  keep(a: AnswerRow): Promise<Write | 'used' | 'live' | 'withdrawn'>;
  withdraw(project: string, id: string, now: string): Promise<'held' | 'withdrawn' | Write>;
  /**
   * Ends one answer's Undo wait. `released` when the answer is stored (let go now or before, or past its wait, or with a
   * receipt), `withdrawn` when the id can no longer store one, `not-stored` when it is issued and may still; `read-back`
   * when that is not known, 'guard' without the table of releases.
   */
  release(project: string, id: string): Promise<'released' | 'withdrawn' | 'not-stored' | Write>;
  /** Those of `ids` let go that have no receipt; empty without the table. */
  releasedOf(project: string, ids: readonly string[]): Promise<Set<string>>;
  /** The schema holds and has the table of releases, as this store last read it; reads where it has not yet. */
  canRelease(project: string): Promise<boolean>;
  liveAnswer(project: string, item: string): Promise<AnswerRow | null>;
  held(project: string, ids: string[]): Promise<string[]>;
  ready(project: string, limit: number): Promise<{ answers: AnswerRow[]; sessions: SessionRow[] }>;
  countReady(project: string): Promise<number>;
  /** The count `countReady` gives, and the moment the earliest answer still inside its wait becomes ready (null when none is). */
  readyState(project: string): Promise<{ n: number; nextAt: string | null }>;
  putReceipts(project: string, rs: ReceiptIn[], now: string): Promise<number>;
  yours(project: string, limit: number): Promise<(AnswerRow & { receipt: ReceiptRow | null })[]>;
  setChallenge(project: string, challenge: string, now: string): Promise<void>;
  takeChallenge(project: string, now: string): Promise<string | null>;
  putPendingKey(project: string, spki: string, fingerprint: string, now: string): Promise<void>;
  pendingKey(project: string): Promise<{ spki: string; fingerprint: string; at: string } | null>;
  forgetIssued(before: string): Promise<number>;
  /** Unstarted sessions begun, or unused switches from, at or after `since` (ISO for a session, whole seconds for a switch); 0 on a failed read. */
  pendingSince(kind: 'session' | 'switch', project: string, since: string): Promise<number>;
  /** Deletes unstarted sessions and unused switches past their pending windows; the rows deleted, 0 on a bad `now` or a failure. */
  forgetBegun(now: string): Promise<number>;
}

/** `zone` is the site's day zone; a trust given none takes UTC. */
export type Trust = { spki: Uint8Array; fingerprint: string; hostname: string; project: string; zone?: string };
export type ChainCrypto = { sha256: Sha256; verifyDer: VerifyDer; verifyRaw: VerifyRaw };
export type ReverifyCache = Map<string, boolean>;

const own = (o: object, k: string): boolean => Object.hasOwn(o, k);
const isStr = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v);
const isStrOrNull = (v: unknown, re: RegExp): v is string | null => v === null || isStr(v, re);

/** A real calendar day of the form YYYY-MM-DD, leap years counted, in the years 2000 to 2999. */
export function dayOk(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  const d = Number(day.slice(8, 10));
  if (y < 2000 || y > 2999 || m < 1 || m > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const last = m === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31;
  return d <= last;
}

/** The site's day for a time in the given zone, or null when the zone is refused or the day is not one this era takes. Never throws. */
export function today(ms: number, zone: string): string | null {
  try {
    const day = siteDay(ms, zone);
    return dayOk(day) ? day : null;
  } catch {
    return null;
  }
}

// The readers take an object with the interface's field names, read each field once and copy it.
// Every shape is checked before a row is given; anything off gives null.

export function sessionRowOf(r: unknown): SessionRow | null {
  try {
    if (typeof r !== 'object' || r === null) return null;
    const o = r as Record<string, unknown>;
    const id = o.id;
    const project = o.project;
    const mode = o.mode;
    const key = o.key;
    const publicKey = o.publicKey;
    const from = o.from;
    const until = o.until;
    const authenticatorData = o.authenticatorData;
    const clientDataJSON = o.clientDataJSON;
    const signature = o.signature;
    const deviceKey = o.deviceKey;
    const deviceSignature = o.deviceSignature;
    const sw = o.switch;
    const begunAt = o.begunAt;
    const startedAt = o.startedAt;
    const endedAt = o.endedAt;
    if (!isStr(id, ANSWER_ID_RE) || !isStr(project, ID_RE)) return null;
    if (mode !== 'on' && mode !== 'off') return null;
    if (!isStrOrNull(key, FINGERPRINT_RE) || !isStrOrNull(publicKey, PUBLIC_KEY_RE) || !isStrOrNull(deviceKey, PUBLIC_KEY_RE)) return null;
    if (!isStr(from, CERT_TIME_RE) || !(until === '-' || isStr(until, CERT_TIME_RE))) return null;
    if (!isStrOrNull(authenticatorData, AUTH_DATA_RE) || !isStrOrNull(clientDataJSON, CLIENT_DATA_RE) || !isStrOrNull(signature, DER_SIGNATURE_RE)) return null;
    if (!isStrOrNull(deviceSignature, RAW_SIGNATURE_RE) || !isStrOrNull(sw, ANSWER_ID_RE)) return null;
    if (!isStr(begunAt, ISO_RE) || !isStrOrNull(startedAt, ISO_RE) || !isStrOrNull(endedAt, ISO_RE)) return null;
    return { id, project, mode, key, publicKey, from, until, authenticatorData, clientDataJSON, signature, deviceKey, deviceSignature, switch: sw, begunAt, startedAt, endedAt };
  } catch {
    return null;
  }
}

export function switchRowOf(r: unknown): SwitchRow | null {
  try {
    if (typeof r !== 'object' || r === null) return null;
    const o = r as Record<string, unknown>;
    const id = o.id;
    const project = o.project;
    const to = o.to;
    const deviceKey = o.deviceKey;
    const from = o.from;
    const usedAt = o.usedAt;
    const authenticatorData = o.authenticatorData;
    const clientDataJSON = o.clientDataJSON;
    const signature = o.signature;
    if (!isStr(id, ANSWER_ID_RE) || !isStr(project, ID_RE)) return null;
    if (to !== 'on' && to !== 'off') return null;
    if (!isStrOrNull(deviceKey, PUBLIC_KEY_RE) || !isStr(from, CERT_TIME_RE) || !isStrOrNull(usedAt, ISO_RE)) return null;
    if (!isStrOrNull(authenticatorData, AUTH_DATA_RE) || !isStrOrNull(clientDataJSON, CLIENT_DATA_RE) || !isStrOrNull(signature, DER_SIGNATURE_RE)) return null;
    return { id, project, to, deviceKey, from, usedAt, authenticatorData, clientDataJSON, signature };
  } catch {
    return null;
  }
}

const WAIT_MODE_RE = /^wait-(0|10|30|60)$/;

/** A wait row: a `switches` row whose to_mode is one of the four wait values and which has no device key. */
export function waitRowOf(r: unknown): WaitRow | null {
  try {
    if (typeof r !== 'object' || r === null) return null;
    const o = r as Record<string, unknown>;
    const id = o.id;
    const project = o.project;
    const seconds = o.seconds;
    const from = o.from;
    const usedAt = o.usedAt;
    const authenticatorData = o.authenticatorData;
    const clientDataJSON = o.clientDataJSON;
    const signature = o.signature;
    if (!isStr(id, ANSWER_ID_RE) || !isStr(project, ID_RE)) return null;
    const s = WAIT_SECONDS.find((v) => v === seconds);
    if (s === undefined) return null;
    if (!isStr(from, CERT_TIME_RE) && !isStr(from, ISO_RE)) return null;
    if (!isStrOrNull(usedAt, ISO_RE)) return null;
    if (!isStrOrNull(authenticatorData, AUTH_DATA_RE) || !isStrOrNull(clientDataJSON, CLIENT_DATA_RE) || !isStrOrNull(signature, DER_SIGNATURE_RE)) return null;
    return { id, project, seconds: s, from, usedAt, authenticatorData, clientDataJSON, signature };
  } catch {
    return null;
  }
}

export const waitRowOfColumns = (r: unknown): WaitRow | null =>
  columnsOf(
    r,
    (o) => ({
      id: o.id,
      project: o.project,
      seconds: typeof o.to_mode === 'string' && WAIT_MODE_RE.test(o.to_mode) && o.device_key === null ? Number(o.to_mode.slice(5)) : undefined,
      from: o.from_at,
      usedAt: o.used_at,
      authenticatorData: o.authenticator_data,
      clientDataJSON: o.client_data_json,
      signature: o.signature,
    }),
    waitRowOf,
  );

export function answerRowOf(r: unknown): AnswerRow | null {
  try {
    if (typeof r !== 'object' || r === null) return null;
    const o = r as Record<string, unknown>;
    const id = o.id;
    const project = o.project;
    const item = o.item;
    const kindIn = o.kind;
    const choiceIn = o.choice;
    const text = o.text;
    const rev = o.rev;
    const builtFrom = o.builtFrom;
    const day = o.day;
    const session = o.session;
    const signature = o.signature;
    const at = o.at;
    const kind = ANSWER_KINDS.find((k) => k === kindIn);
    const choice = CHOICES.find((k) => k === choiceIn);
    if (kind === undefined || choice === undefined) return null;
    if (!isStr(id, ANSWER_ID_RE) || !isStr(project, ID_RE) || !isStr(item, ID_RE)) return null;
    if (typeof text !== 'string' || text.length < 1 || text.length > 8000) return null;
    if (!isStr(rev, HEX64_RE) || !isStr(builtFrom, COMMIT40_RE) || !dayOk(day)) return null;
    if (!isStr(session, ANSWER_ID_RE) || !isStr(signature, RAW_SIGNATURE_RE) || !isStr(at, ISO_RE)) return null;
    return { id, project, item, kind, choice, text, rev, builtFrom, day, session, signature, at };
  } catch {
    return null;
  }
}

export function issuedRowOf(r: unknown): IssuedRow | null {
  try {
    if (typeof r !== 'object' || r === null) return null;
    const o = r as Record<string, unknown>;
    const answer = o.answer;
    const project = o.project;
    const item = o.item;
    const day = o.day;
    const builtFrom = o.builtFrom;
    const issuedAt = o.issuedAt;
    const usedAt = o.usedAt;
    const withdrawnAt = o.withdrawnAt;
    if (!isStr(answer, ANSWER_ID_RE) || !isStr(project, ID_RE) || !isStr(item, ID_RE)) return null;
    if (!dayOk(day) || !isStr(builtFrom, COMMIT40_RE) || !isStr(issuedAt, ISO_RE) || !isStrOrNull(usedAt, ISO_RE) || !(withdrawnAt === undefined || isStrOrNull(withdrawnAt, ISO_RE))) return null;
    return withdrawnAt === undefined || withdrawnAt === null ? { answer, project, item, day, builtFrom, issuedAt, usedAt } : { answer, project, item, day, builtFrom, issuedAt, usedAt, withdrawnAt };
  } catch {
    return null;
  }
}

export function receiptRowOf(r: unknown): ReceiptRow | null {
  try {
    if (typeof r !== 'object' || r === null) return null;
    const o = r as Record<string, unknown>;
    const answer = o.answer;
    const stateIn = o.state;
    const commit = o.commit;
    const reason = o.reason;
    const at = o.at;
    const state = RECEIPT_STATES.find((s) => s === stateIn);
    if (state === undefined || !isStr(answer, ANSWER_ID_RE) || !isStr(at, ISO_RE)) return null;
    if (state === 'picked-up') return commit === null && reason === null ? { answer, state, commit: null, reason: null, at } : null;
    if (state === 'landed') return isStr(commit, COMMIT40_RE) && reason === null ? { answer, state, commit, reason: null, at } : null;
    return commit === null && isStr(reason, RECEIPT_REASON_RE) ? { answer, state, commit: null, reason, at } : null;
  } catch {
    return null;
  }
}

// The same readers over a stored row, whose columns are named as the schema names them.
// Each column is read once; a column that is missing reads as undefined and fails its shape.

const columnsOf = <T>(r: unknown, map: (o: Record<string, unknown>) => unknown, read: (v: unknown) => T | null): T | null => {
  try {
    if (typeof r !== 'object' || r === null) return null;
    return read(map(r as Record<string, unknown>));
  } catch {
    return null;
  }
};

export const sessionRowOfColumns = (r: unknown): SessionRow | null =>
  columnsOf(r, (o) => ({ id: o.id, project: o.project, mode: o.mode, key: o.key, publicKey: o.public_key, from: o.from_at, until: o.until_at, authenticatorData: o.authenticator_data, clientDataJSON: o.client_data_json, signature: o.signature, deviceKey: o.device_key, deviceSignature: o.device_signature, switch: o.switch, begunAt: o.begun_at, startedAt: o.started_at, endedAt: o.ended_at }), sessionRowOf);
export const switchRowOfColumns = (r: unknown): SwitchRow | null =>
  columnsOf(r, (o) => ({ id: o.id, project: o.project, to: o.to_mode, deviceKey: o.device_key, from: o.from_at, usedAt: o.used_at, authenticatorData: o.authenticator_data, clientDataJSON: o.client_data_json, signature: o.signature }), switchRowOf);
export const answerRowOfColumns = (r: unknown): AnswerRow | null =>
  columnsOf(r, (o) => ({ id: o.id, project: o.project, item: o.item, kind: o.kind, choice: o.choice, text: o.text, rev: o.rev, builtFrom: o.built_from, day: o.day, session: o.session, signature: o.signature, at: o.at }), answerRowOf);
export const issuedRowOfColumns = (r: unknown): IssuedRow | null =>
  columnsOf(r, (o) => ({ answer: o.answer, project: o.project, item: o.item, day: o.day, builtFrom: o.built_from, issuedAt: o.issued_at, usedAt: o.used_at, withdrawnAt: o.withdrawn_at }), issuedRowOf);
export const receiptRowOfColumns = (r: unknown): ReceiptRow | null =>
  columnsOf(r, (o) => ({ answer: o.answer, state: o.state, commit: o.landed_commit, reason: o.reason, at: o.at }), receiptRowOf);

export function newReverifyCache(): ReverifyCache {
  return new Map();
}

/**
 * The one insert `chain` uses, of a chain's verdict (true when it holds, false when it does not): when the cache is
 * full, the oldest key goes first, whatever its verdict.
 */
export function cachePut(cache: ReverifyCache, key: string, verdict = true): void {
  if (cache.has(key)) return;
  while (cache.size >= REVERIFY_CACHE_MAX) {
    const oldest = cache.keys().next();
    if (oldest.done === true) break;
    cache.delete(oldest.value);
  }
  cache.set(key, verdict === true);
}

// The fields of a row, in the overview's order. The cache key holds every one of them.
const ANSWER_FIELDS = ['id', 'project', 'item', 'kind', 'choice', 'text', 'rev', 'builtFrom', 'day', 'session', 'signature', 'at'] as const;
const SESSION_FIELDS = ['id', 'project', 'mode', 'key', 'publicKey', 'from', 'until', 'authenticatorData', 'clientDataJSON', 'signature', 'deviceKey', 'deviceSignature', 'switch', 'begunAt', 'startedAt', 'endedAt'] as const;
const SWITCH_FIELDS = ['id', 'project', 'to', 'deviceKey', 'from', 'usedAt', 'authenticatorData', 'clientDataJSON', 'signature'] as const;

function pick<T extends object>(row: T, names: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const n of names) out[n] = (row as Record<string, unknown>)[n];
  return out;
}

async function sha256Hex(sha256: Sha256, input: string | Uint8Array): Promise<string> {
  const raw: unknown = await sha256(typeof input === 'string' ? new TextEncoder().encode(input) : input);
  if (!(raw instanceof Uint8Array) && !(raw instanceof ArrayBuffer)) throw new Error('a SHA-256 digest is bytes');
  const digest = new Uint8Array(raw);
  if (digest.length !== 32) throw new Error('a SHA-256 digest is 32 bytes');
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Thrown inside a chain's check when a link not reserved finds the budget spent; `top` reads it as past. */
const PAST_BUDGET = Symbol('past the signature budget');

const REFUSING: Reverify = Object.freeze({ key: null, chain: async () => false });

/**
 * One reverifier's request state, kept here and never exported, so the store of the same request can share it:
 * `memo` the stored session and switch rows read, by kind, project and id (the store fills it with one batch);
 * `past` how many chains were refused only because the budget was spent (unknown, never found false); `closed` true
 * once the store's batch read failed, after which nothing more is read this request and every row not read yet counts
 * as past the budget.
 */
type Loaded = { memo: Map<string, Promise<SessionRow | SwitchRow | null>>; past: number; closed: boolean; budget: SignatureBudget | null };
const LOADED = new WeakMap<Reverify, Loaded>();

/**
 * Takes `n` signatures of the request's budget that `keys` (this request's reverifier) was made with, for a check made
 * outside the reverifier (a route's own fresh passkey check). False when they do not fit; true when `keys` has no budget.
 */
export function takeSignatures(keys: Reverify, n: number): boolean {
  return LOADED.get(keys)?.budget?.take(n) ?? true;
}
const loadedKey = (kind: 'session' | 'switch', project: string, id: string): string => JSON.stringify([kind, project, id]);

/** A row `yours` left out only because the budget was spent: its item, its time, and whether a receipt says not recorded. */
export type PastRow = { item: string; at: string; notRecorded: boolean };

/** For each store `d1AnswerStore` made: whether its `yours` read for a project and limit was cut by the budget, and the rows cut. */
const CUT = new WeakMap<AnswerStore, { cut: (project: string, limit: number) => Promise<boolean>; past: (project: string, limit: number) => Promise<PastRow[]> }>();

/**
 * True when the store's `yours(project, limit)` of this request left out a row only because the re-verification budget
 * was spent: a row not known false, so the list is cut, not complete. False for any other store, and never throws.
 */
export async function yoursCut(store: AnswerStore, project: string, limit: number): Promise<boolean> {
  try {
    const f = CUT.get(store);
    return f === undefined ? false : (await f.cut(project, limit)) === true;
  } catch {
    return false;
  }
}

/** For each store `d1AnswerStore` made: whether its `held` of this request met a failed read. */
const BUSY = new WeakMap<AnswerStore, () => boolean>();

/**
 * True when the store's last `held` of this request met a failed read (its answers read, its schema check or its
 * batch read of the rows' chains): its answer is unknown, not "not held". False for any other store; never throws.
 */
export function heldBusy(store: AnswerStore): boolean {
  try {
    const f = BUSY.get(store);
    return f === undefined ? false : f() === true;
  } catch {
    return false;
  }
}

/**
 * The rows the store's `yours(project, limit)` of this request left out only because the budget was spent, newest
 * first: not verified, not known false. Each is verified on a later call. For a live mark only: never shown as an
 * answer, never served. Empty for any other store, and never throws.
 */
export async function yoursPast(store: AnswerStore, project: string, limit: number): Promise<PastRow[]> {
  try {
    const f = CUT.get(store);
    return f === undefined ? [] : (await f.past(project, limit)).map((r) => ({ ...r }));
  } catch {
    return [];
  }
}

/**
 * One reverifier a request. `chain(row)` gives true only when the row's whole chain holds under the one trusted key:
 * an answer under its session, an off session under its switch, every signature through the contract. A chain verified
 * before, true or false, with every field of every row in it the same, is served from the cache (a verify that threw
 * is not cached); a miss is counted, and after
 * REVERIFY_PER_CALL misses a miss gives false. It never throws.
 */
export function reverifier(db: D1Like, trust: Trust | null, cache: ReverifyCache, c: ChainCrypto, budget?: SignatureBudget): Reverify {
  let t: Trust | null = null;
  let sha256: Sha256;
  let verifyDer: VerifyDer;
  let verifyRaw: VerifyRaw;
  try {
    if (trust === null) return REFUSING;
    const spki = trust.spki;
    const fingerprint = trust.fingerprint;
    const hostname = trust.hostname;
    const project = trust.project;
    if (!(spki instanceof Uint8Array) || typeof fingerprint !== 'string' || typeof hostname !== 'string' || typeof project !== 'string') return REFUSING;
    const zone = trust.zone === undefined ? DEFAULT_DAY_TIME_ZONE : checkTimeZone(trust.zone);
    if (zone === null) return REFUSING;
    t = { spki: new Uint8Array(spki), fingerprint, hostname, project, zone };
    const h = c.sha256;
    const d = c.verifyDer;
    const r = c.verifyRaw;
    if (typeof h !== 'function' || typeof d !== 'function' || typeof r !== 'function') return REFUSING;
    sha256 = h;
    verifyDer = d;
    verifyRaw = r;
  } catch {
    return REFUSING;
  }
  const trusted: Trust = t;
  let used = 0;

  // The hash of the trusted key itself, worked out once, so a trust of the same fingerprint and another key never shares a cached chain.
  let spkiHex: Promise<string> | null = null;
  const keyOf = async (kind: string, row: object, names: readonly string[], session: SessionRow | null, sw: SwitchRow | null): Promise<string> => {
    spkiHex ??= sha256Hex(sha256, trusted.spki);
    const keyHash = await spkiHex;
    return sha256Hex(
      sha256,
      JSON.stringify([
        trusted.fingerprint,
        keyHash,
        trusted.hostname,
        trusted.project,
        trusted.zone,
        kind,
        pick(row, names),
        session === null ? null : pick(session, SESSION_FIELDS),
        sw === null ? null : pick(sw, SWITCH_FIELDS),
      ]),
    );
  };
  const sessionKeyOf = (s: SessionRow, sw: SwitchRow | null) => keyOf('session', s, SESSION_FIELDS, null, sw);
  const switchKeyOf = (sw: SwitchRow) => keyOf('switch', sw, SWITCH_FIELDS, null, null);

  // The stored session and switch rows a chain names, each read at most once in the reverifier's life (one request).
  // The store reads them for all its rows in one batch first; a row not read yet is read here on its own, and not at
  // all once REVERIFY_PER_CALL misses are spent, so a row past the budget costs no query. Once the batch has failed
  // (`closed`), nothing is read on its own either: the row counts as past the budget.
  const state: Loaded = { memo: new Map(), past: 0, closed: false, budget: budget ?? null };
  const memo = state.memo;
  const once = <T extends SessionRow | SwitchRow>(key: string, load: () => Promise<T | null>): Promise<T | null> => {
    const got = memo.get(key);
    if (got !== undefined) return got as Promise<T | null>;
    if (state.closed || used >= REVERIFY_PER_CALL || budget?.left() === 0) {
      state.past++;
      return Promise.resolve(null);
    }
    const p = load();
    memo.set(key, p);
    return p;
  };
  const loadSession = (project: string, id: string): Promise<SessionRow | null> =>
    once(loadedKey('session', project, id), async () =>
      sessionRowOfColumns(await db.prepare('SELECT * FROM sessions WHERE project = ? AND id = ?').bind(project, id).first<Record<string, unknown>>()));
  const loadSwitch = (project: string, id: string): Promise<SwitchRow | null> =>
    once(loadedKey('switch', project, id), async () =>
      switchRowOfColumns(await db.prepare('SELECT * FROM switches WHERE project = ? AND id = ?').bind(project, id).first<Record<string, unknown>>()));

  // The checks that need no signature: each is a function of the row's own fields.
  const switchOwn = (sw: SwitchRow): boolean =>
    sw.project === trusted.project &&
    sw.usedAt !== null &&
    sw.authenticatorData !== null &&
    sw.clientDataJSON !== null &&
    sw.signature !== null &&
    (sw.to === 'off') === (sw.deviceKey !== null);

  const sessionOwn = (s: SessionRow): boolean => {
    if (s.project !== trusted.project || s.key !== trusted.fingerprint || s.publicKey === null) return false;
    if (s.mode === 'on') {
      return (
        s.authenticatorData !== null &&
        s.clientDataJSON !== null &&
        s.signature !== null &&
        s.deviceKey === null &&
        s.deviceSignature === null &&
        s.switch === null &&
        certTimesOk({ mode: 'on', from: s.from, until: s.until })
      );
    }
    return (
      s.authenticatorData === null &&
      s.clientDataJSON === null &&
      s.signature === null &&
      s.deviceKey !== null &&
      s.deviceSignature !== null &&
      s.switch !== null &&
      certTimesOk({ mode: 'off', from: s.from, until: s.until })
    );
  };

  /** An off session's switch: to off, with the session's device key, not after the session's `from`. */
  const linkOk = (s: SessionRow, sw: SwitchRow): boolean =>
    switchOwn(sw) && sw.to === 'off' && sw.id === s.switch && sw.deviceKey === s.deviceKey && sw.from <= s.from;

  // The signatures, each through the contract.
  const verifySwitch = async (sw: SwitchRow): Promise<boolean> => {
    const { id, project, to, deviceKey, from, authenticatorData, clientDataJSON, signature } = sw;
    if (authenticatorData === null || clientDataJSON === null || signature === null) return false;
    let text: string;
    if (to === 'off') {
      if (deviceKey === null) return false;
      text = switchJson({ switch: id, project, to: 'off', deviceKey, from });
    } else {
      text = switchJson({ switch: id, project, to: 'on', from });
    }
    const challenge = await challengeOfJson(text, sha256);
    const r = await verifyPasskeyOver({ authenticatorData, clientDataJSON, signature }, { hostname: trusted.hostname, challenge, spki: trusted.spki }, { sha256, verifyDer });
    return r.ok === true;
  };

  /**
   * A chain's verdict, checked and cached under its whole-row key: true for every kind, false only for an answer row.
   * No reason a chain fails reads the clock, so neither verdict can change while every field in the key stays the same.
   * A switch or session found false is never cached, so `sub` never reads a false link, and a fault inside one
   * check never spreads to the chains that name it. A verify that throws gives no verdict: the throw goes up to
   * `chain` (false), and nothing is cached.
   */
  const settle = async (key: string, verify: () => Promise<boolean>, answer: boolean): Promise<boolean> => {
    const ok = (await verify()) === true;
    if (ok || answer) cachePut(cache, key, ok);
    return ok;
  };

  /**
   * The signatures `top` reserved for the links inside the chains it is checking, not yet spent. A link whose cached
   * verdict is gone since the reserve (the cache evicted it) was not reserved: it is taken from the budget here, and a
   * refusal there is `PAST_BUDGET`, which `top` reads as past the budget: never false, never cached.
   */
  let credit = 0;

  /** A link inside a chain (an off session's switch, an answer's session): a cached verdict is used; only true is cached here. */
  const sub = async (key: string, verify: () => Promise<boolean>): Promise<boolean> => {
    const known = cache.get(key);
    if (known !== undefined) return known;
    if (budget !== undefined) {
      if (credit > 0) credit--;
      else if (!budget.take(1)) throw PAST_BUDGET;
    }
    if (!(await verify())) return false;
    cachePut(cache, key);
    return true;
  };

  const verifySession = async (s: SessionRow, sw: SwitchRow | null): Promise<boolean> => {
    const { id, project, mode, publicKey, from, until, authenticatorData, clientDataJSON, signature, deviceKey, deviceSignature } = s;
    if (publicKey === null) return false;
    if (mode === 'on') {
      if (authenticatorData === null || clientDataJSON === null || signature === null) return false;
      const challenge = await challengeOfJson(certJson({ session: id, project, mode: 'on', publicKey, from, until }), sha256);
      const r = await verifyPasskeyOver({ authenticatorData, clientDataJSON, signature }, { hostname: trusted.hostname, challenge, spki: trusted.spki }, { sha256, verifyDer });
      return r.ok === true;
    }
    if (sw === null || deviceKey === null || deviceSignature === null) return false;
    const text = certJson({ session: id, project, mode: 'off', publicKey, from, until: '-' });
    if (!(await verifyRawSignature(deviceKey, deviceSignature, text, verifyRaw))) return false;
    return sub(await switchKeyOf(sw), () => verifySwitch(sw));
  };

  const verifyAnswer = async (a: AnswerRow, s: SessionRow, sw: SwitchRow | null): Promise<boolean> => {
    if (s.publicKey === null) return false;
    if (!(await sub(await sessionKeyOf(s, sw), () => verifySession(s, sw)))) return false;
    const { id, project, item, kind, choice, text, day, rev, builtFrom, signature } = a;
    const hash = await answerHash({ id, project, item, kind, choice, text, day, rev, builtFrom }, sha256);
    return verifyRawSignature(s.publicKey, signature, answerMessage(s.id, hash), verifyRaw);
  };

  /**
   * The signatures a chain will check, reserved before it verifies: a switch 1; a session 1, plus its switch if an off
   * session's is not cached; an answer 1, plus its session's cost if that is not cached. "Cached" is a cached true.
   */
  const switchCost = async (sw: SwitchRow | null): Promise<number> => (sw === null || cache.get(await switchKeyOf(sw)) === true ? 0 : 1);
  const sessionCost = async (s: SessionRow, sw: SwitchRow | null): Promise<number> => 1 + (s.mode === 'off' ? await switchCost(sw) : 0);
  const answerCost = async (s: SessionRow, sw: SwitchRow | null): Promise<number> =>
    1 + (cache.get(await sessionKeyOf(s, sw)) === true ? 0 : await sessionCost(s, sw));

  /**
   * The top-level check: a hit, true or false, is free; a miss is counted, and refused once the budget is spent.
   * With a signature budget, the chain's whole `cost` is taken first; one that does not fit is past (unknown, never
   * false, never cached).
   */
  const top = async (key: string, verify: () => Promise<boolean>, answer = false, cost = 0): Promise<boolean> => {
    const known = cache.get(key);
    if (known !== undefined) return known;
    if (used >= REVERIFY_PER_CALL) {
      state.past++;
      return false;
    }
    if (budget !== undefined && !budget.take(cost)) {
      state.past++;
      return false;
    }
    if (budget !== undefined) credit += Math.max(0, cost - 1);
    used++;
    try {
      return await settle(key, verify, answer);
    } catch (e) {
      if (e !== PAST_BUDGET) throw e;
      state.past++;
      return false;
    }
  };

  /** The switch an off session names, when it holds the links; null otherwise. */
  const switchOfSession = async (s: SessionRow): Promise<SwitchRow | null> => {
    if (s.switch === null) return null;
    const sw = await loadSwitch(s.project, s.switch);
    return sw !== null && linkOk(s, sw) ? sw : null;
  };

  async function chainOf(row: unknown): Promise<boolean> {
    if (typeof row !== 'object' || row === null) return false;
    const isAnswer = own(row, 'kind');
    const isSession = own(row, 'mode');
    const isSwitch = own(row, 'to');
    if (Number(isAnswer) + Number(isSession) + Number(isSwitch) !== 1) return false;

    if (isSwitch) {
      const sw = switchRowOf(row);
      if (sw === null || !switchOwn(sw)) return false;
      return top(await switchKeyOf(sw), () => verifySwitch(sw), false, 1);
    }

    if (isSession) {
      const s = sessionRowOf(row);
      if (s === null || !sessionOwn(s)) return false;
      let sw: SwitchRow | null = null;
      if (s.mode === 'off') {
        sw = await switchOfSession(s);
        if (sw === null) return false;
      }
      const linked = sw;
      return top(await sessionKeyOf(s, linked), () => verifySession(s, linked), false, await sessionCost(s, linked));
    }

    const a = answerRowOf(row);
    if (a === null || a.project !== trusted.project) return false;
    const s = await loadSession(a.project, a.session);
    if (s === null || s.id !== a.session || !sessionOwn(s)) return false;
    if (s.mode === 'on' ? a.kind !== 'tap' && a.kind !== 'confirmed' : a.kind !== 'tap-off' && a.kind !== 'confirmed-off') return false;
    if (!sessionDaysOk({ mode: s.mode, from: s.from, until: s.until }, a.day, trusted.zone as string)) return false;
    let sw: SwitchRow | null = null;
    if (s.mode === 'off') {
      sw = await switchOfSession(s);
      if (sw === null) return false;
    }
    const linked = sw;
    return top(await keyOf('answer', a, ANSWER_FIELDS, s, linked), () => verifyAnswer(a, s, linked), true, await answerCost(s, linked));
  }

  const out: Reverify = {
    key: trusted.fingerprint,
    async chain(row) {
      try {
        return await chainOf(row);
      } catch {
        return false;
      }
    },
  };
  LOADED.set(out, state);
  return out;
}

/**
 * A wait is fresh only when both times are text that parses to a finite number and 0 <= elapsed <= max.
 * A time that does not parse (month 13, hour 99), a start in the future, or a non-text is stale. Never throws.
 */
export function waitFresh(start: unknown, now: unknown, max: number): boolean {
  try {
    if (typeof start !== 'string' || typeof now !== 'string' || typeof max !== 'number') return false;
    const elapsed = Date.parse(now) - Date.parse(start);
    return Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= max;
  } catch {
    return false;
  }
}

export type AnswerStoreCore = Omit<AnswerStore, 'setChallenge' | 'takeChallenge' | 'putPendingKey' | 'pendingKey' | 'forgetIssued' | 'pendingSince' | 'forgetBegun'>;

type Stmt = ReturnType<ReturnType<D1Like['prepare']>['bind']>;
/** The fail-closed answer, made fresh each time so no caller can change a later one. */
const emptyMode = (): { mode: 'on' | 'off'; switch: SwitchRow | null } => ({ mode: 'on', switch: null });
const RECEIPT_MAX = 200;
const CHALLENGE_LEN = 43;
const CHALLENGE_BYTES = 32;
const SPKI_LEN = 122;
const IDS_MAX = 50;

const ON_KEYS = ['key', 'publicKey', 'authenticatorData', 'clientDataJSON', 'signature'] as const;
const OFF_KEYS = ['key', 'publicKey', 'deviceKey', 'deviceSignature', 'switch'] as const;
for (const a of [ANSWER_FIELDS, SESSION_FIELDS, SWITCH_FIELDS, ON_KEYS, OFF_KEYS]) Object.freeze(a);

/** A positive whole number of rows, at most `cap`, or null. */
const rowsWanted = (limit: unknown, cap: number): number | null =>
  typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 1 ? Math.min(limit, cap) : null;

/**
 * The answer store over D1. D1 is not trusted: every method first checks the schema, every row is read through its
 * reader, and no answer, session or switch row is handed out unless `verify.chain` holds for it. A row the verifier
 * did not pass is never given, and a spent budget gives nothing. Nothing here throws.
 */
export function d1AnswerStore(db: D1Like, verify: Reverify): AnswerStore {
  const q = (sql: string, ...v: unknown[]): Stmt => db.prepare(sql).bind(...v);
  const first = async (s: Stmt): Promise<unknown> => (await s.first<unknown>()) ?? null;
  const all = async (s: Stmt): Promise<unknown[]> => {
    const out: unknown = await s.all<unknown>();
    const results = typeof out === 'object' && out !== null ? (out as { results?: unknown }).results : undefined;
    return Array.isArray(results) ? (results as unknown[]) : [];
  };
  const holds = async (row: AnswerRow | SessionRow | SwitchRow): Promise<boolean> => {
    try {
      return (await verify.chain(row)) === true;
    } catch {
      return false;
    }
  };
  /** What this store's last schema read said of the table of releases (false where the schema did not hold); null before one. */
  let seen: boolean | null = null;
  /**
   * Runs `body` only while the schema holds; a throw or a failed guard gives `empty`. The same read tells `body` whether
   * the table of releases is there.
   */
  const guarded = async <T>(empty: T, body: (releases: boolean) => Promise<T>): Promise<T> => {
    try {
      const { holds: held, releases } = await schemaOf(db);
      seen = held && releases;
      if (!held) return empty;
      return await body(releases);
    } catch {
      return empty;
    }
  };

  const ISO_FORMAT = '%Y-%m-%dT%H:%M:%fZ';
  const readyState = (project: string): Promise<{ n: number; nextAt: string | null }> =>
    guarded({ n: 0, nextAt: null }, async (releases) => {
      const key = trustedKey();
      if (!isStr(project, ID_RE) || key === null) return { n: 0, nextAt: null };
      const row = await first(
        q(
          `SELECT COUNT(CASE WHEN ${waitOver(releases)} THEN 1 END) AS n, strftime('${ISO_FORMAT}', MIN(CASE WHEN a.at > ${holdEdge('a.project')}${notLetGo(releases, 'a.id')} THEN a.at END), '+' || ${currentWaitSql('a.project')} || ' seconds') AS next_at FROM answers a JOIN sessions s ON s.id = a.session AND s.project = a.project WHERE a.project = ? AND s.key = ? AND NOT EXISTS (SELECT 1 FROM answer_receipts r WHERE r.answer = a.id)`,
          project,
          key,
        ),
      );
      if (typeof row !== 'object' || row === null) return { n: 0, nextAt: null };
      const o = row as { n?: unknown; next_at?: unknown };
      const n = typeof o.n === 'number' && Number.isSafeInteger(o.n) && o.n >= 0 ? o.n : 0;
      const nextAt = isStr(o.next_at, ISO_RE) ? o.next_at : null;
      return { n, nextAt };
    });

  /** The one trusted key's fingerprint, read once; null (so nothing is read) unless it has the fingerprint's shape. */
  const trustedKey = (): string | null => {
    try {
      const k: unknown = verify.key;
      return isStr(k, FINGERPRINT_RE) ? k : null;
    } catch {
      return null;
    }
  };

  // The session and switch rows this request's reverifier read for rows a guarded `yours` or `ready` of this store
  // passed. `sessionOf` and `switchOf` reuse them, so a session or switch already read this request costs no query.
  const served = new Set<string>();
  /** The reverifier's row for `key` when a guarded call of this store marked it; undefined when there is none to reuse. */
  const reused = async (key: string): Promise<SessionRow | SwitchRow | null | undefined> => {
    if (!served.has(key)) return undefined;
    const p = LOADED.get(verify)?.memo.get(key);
    return p === undefined ? undefined : await p;
  };
  /** Sessions asked for in one round at least, whatever the budget has left, so a nearly spent budget still reads a few. */
  const SESSIONS_READ_MIN = 8;
  /**
   * Reads, for the rows from `from` on, the next `max(left, SESSIONS_READ_MIN)` distinct sessions not read yet this
   * request, in one batch of two statements: the sessions, then the switches of those that are off. Both read by a
   * list of ids (five bound parameters, no join), into this request's reverifier, so verifying the rows reads nothing
   * more. It reads nothing when the budget is spent or the batch has failed. A session already read this request is
   * not read again; an id asked for and not found is remembered as absent. A batch that throws, gives the wrong
   * number of results, or gives an element whose `results` is not a list, fails closed: nothing more is read this
   * request, no batch included, and every row not read yet counts as past the budget (unknown: its live mark kept,
   * the list cut, not served to the Mac).
   */
  const readRound = async (project: string, rows: readonly AnswerRow[], from: number): Promise<void> => {
    const loaded = LOADED.get(verify);
    if (loaded === undefined) return;
    if (loaded.closed) return;
    const left = loaded.budget === null ? null : loaded.budget.left();
    if (left === 0) return;
    const size = left === null ? Number.POSITIVE_INFINITY : Math.max(left, SESSIONS_READ_MIN);
    const memo = loaded.memo;
    const ids: string[] = [];
    for (let i = from; i < rows.length && ids.length < size; i++) {
      const id = rows[i].session;
      if (!ids.includes(id) && !memo.has(loadedKey('session', project, id))) ids.push(id);
    }
    if (ids.length === 0) return;
    const list = JSON.stringify(ids);
    const writes: Stmt[] = [
      q('SELECT * FROM sessions WHERE project = ? AND id IN (SELECT value FROM json_each(?))', project, list),
      q(
        "SELECT * FROM switches WHERE project = ? AND id IN (SELECT switch FROM sessions WHERE project = ? AND mode = 'off' AND id IN (SELECT value FROM json_each(?)))",
        project,
        project,
        list,
      ),
    ];
    let out: unknown;
    try {
      out = await db.batch(writes);
    } catch {
      loaded.closed = true;
      return;
    }
    if (!Array.isArray(out) || out.length !== writes.length) {
      loaded.closed = true;
      return;
    }
    // An element whose `results` is not an array counts as a short batch: closed.
    const res = (out as unknown[]).map((r) => (typeof r === 'object' && r !== null ? (r as { results?: unknown }).results : undefined));
    if (!res.every((results) => Array.isArray(results))) {
      loaded.closed = true;
      return;
    }
    const sessions = new Map<string, SessionRow>();
    for (const raw of res[0] as unknown[]) {
      const read = sessionRowOfColumns(raw);
      if (read !== null && read.project === project && !sessions.has(read.id)) sessions.set(read.id, read);
    }
    const switches = new Map<string, SwitchRow>();
    for (const raw of res[1] as unknown[]) {
      const read = switchRowOfColumns(raw);
      if (read !== null && read.project === project && !switches.has(read.id)) switches.set(read.id, read);
    }
    for (const id of ids) {
      const s = sessions.get(id) ?? null;
      const sKey = loadedKey('session', project, id);
      if (!memo.has(sKey)) memo.set(sKey, Promise.resolve(s));
      // Only an off session's switch was read: an on session's switch is never remembered, as absent or otherwise.
      if (s === null || s.mode !== 'off' || s.switch === null) continue;
      const wKey = loadedKey('switch', project, s.switch);
      if (!memo.has(wKey)) memo.set(wKey, Promise.resolve(switches.get(s.switch) ?? null));
    }
  };
  /** Whether row `i`'s chain holds, reading the next round of sessions first when its session is not read yet. */
  const verifyAt = async (project: string, rows: readonly AnswerRow[], i: number): Promise<boolean> => {
    const loaded = LOADED.get(verify);
    if (loaded !== undefined && !loaded.memo.has(loadedKey('session', project, rows[i].session))) await readRound(project, rows, i);
    return holds(rows[i]);
  };
  /** A reused row that is still the one asked for and still holds; undefined when there is none to reuse. */
  const reusedHeld = async <T extends SessionRow | SwitchRow>(kind: 'session' | 'switch', project: unknown, id: unknown, of: (r: unknown) => T | null): Promise<T | null | undefined> => {
    if (!isStr(project, ID_RE) || !isStr(id, ANSWER_ID_RE)) return undefined;
    const raw = await reused(loadedKey(kind, project, id));
    if (raw === undefined) return undefined;
    const row = of(raw);
    return row !== null && row.project === project && row.id === id && (await holds(row)) ? row : null;
  };
  /** One `yours` read for each project and limit, kept for the store's life (one request); each caller gets its own list. */
  const yoursOnce = new Map<string, Promise<{ rows: (AnswerRow & { receipt: ReceiptRow | null })[]; cut: boolean; past: PastRow[] }>>();
  /** True when this request's last `held` met a failed read, its batch included (see `heldBusy`). */
  let heldFailed = false;

  const issuedRead = async (project: string, answer: string): Promise<IssuedRow | null> => {
    if (!isStr(project, ID_RE) || !isStr(answer, ANSWER_ID_RE)) return null;
    return issuedRowOfColumns(await first(q('SELECT * FROM issued WHERE project = ? AND answer = ?', project, answer)));
  };
  const sessionRead = async (project: string, id: string): Promise<SessionRow | null> => {
    if (!isStr(project, ID_RE) || !isStr(id, ANSWER_ID_RE)) return null;
    return sessionRowOfColumns(await first(q('SELECT * FROM sessions WHERE project = ? AND id = ?', project, id)));
  };
  /** Whether an answer of the project is in its last 60 s with no receipt and not let go, on D1's clock now. */
  const busyNow = async (project: string, releases: boolean): Promise<boolean> =>
    (await first(q(`SELECT 1 AS x WHERE NOT ${busyGuard(releases)}`, project))) !== null;
  const switchRead = async (project: string, id: string): Promise<SwitchRow | null> => {
    if (!isStr(project, ID_RE) || !isStr(id, ANSWER_ID_RE)) return null;
    return switchRowOfColumns(await first(q('SELECT * FROM switches WHERE project = ? AND id = ?', project, id)));
  };
  const liveAnswerRead = async (project: string, item: string): Promise<AnswerRow | null> => {
    if (!isStr(project, ID_RE) || !isStr(item, ID_RE)) return null;
    const rows = await all(
      q(
        "SELECT a.* FROM answers a WHERE a.project = ? AND a.item = ? AND NOT EXISTS (SELECT 1 FROM answer_receipts r WHERE r.answer = a.id AND r.state = 'not-recorded') ORDER BY a.at DESC, a.id DESC LIMIT ?",
        project,
        item,
        REVERIFY_PER_CALL,
      ),
    );
    const parsed = rows.map(answerRowOfColumns).filter((a): a is AnswerRow => a !== null);
    for (let i = 0; i < parsed.length; i++) if (await verifyAt(project, parsed, i)) return parsed[i];
    return null;
  };

  /**
   * What is there for an answer a release's batch did not find, or could not tell of, from one row. Anything but a row of
   * 0s and 1s is `read-back`.
   */
  const releaseAfter = async (project: string, id: string): Promise<'released' | 'withdrawn' | 'not-stored' | 'read-back'> => {
    try {
      const row = await first(
        q(
          'SELECT EXISTS (SELECT 1 FROM answers WHERE id = ? AND project = ?) AS stored, EXISTS (SELECT 1 FROM releases WHERE answer = ? AND project = ?) AS let_go, EXISTS (SELECT 1 FROM issued WHERE answer = ? AND project = ?) AS issued, EXISTS (SELECT 1 FROM issued WHERE answer = ? AND project = ? AND used_at IS NOT NULL) AS used, EXISTS (SELECT 1 FROM issued WHERE answer = ? AND project = ? AND withdrawn_at IS NOT NULL) AS withdrawn',
          id, project, id, project, id, project, id, project, id, project,
        ),
      );
      if (typeof row !== 'object' || row === null) return 'read-back';
      const o = row as Record<string, unknown>;
      if (![o.stored, o.let_go, o.issued, o.used, o.withdrawn].every((v) => v === 0 || v === 1)) return 'read-back';
      if (o.stored === 1) return o.let_go === 1 ? 'released' : 'read-back';
      // One statement, so one moment, and `keep` marks an id used in the batch that stores: used with nothing stored is over.
      return o.issued === 1 && o.used === 0 && o.withdrawn === 0 ? 'not-stored' : 'withdrawn';
    } catch {
      return 'read-back';
    }
  };

  const core: AnswerStoreCore = {
    async issue(row) {
      await guarded(undefined, async () => {
        if (typeof row !== 'object' || row === null) return;
        const o = row as Record<string, unknown>;
        const answer = o.answer;
        const project = o.project;
        const item = o.item;
        const day = o.day;
        const builtFrom = o.builtFrom;
        const issuedAt = o.issuedAt;
        if (!isStr(answer, ANSWER_ID_RE) || !isStr(project, ID_RE) || !isStr(item, ID_RE)) return;
        if (!dayOk(day) || !isStr(builtFrom, COMMIT40_RE) || !isStr(issuedAt, ISO_RE)) return;
        await guardedBatch(
          db,
          [q('INSERT INTO issued (answer, project, item, day, built_from, issued_at, used_at) VALUES (?, ?, ?, ?, ?, ?, NULL)', answer, project, item, day, builtFrom, issuedAt)],
          q('SELECT 1 AS ok FROM issued WHERE answer IS ? AND project IS ? AND item IS ? AND day IS ? AND built_from IS ? AND issued_at IS ? AND used_at IS NULL', answer, project, item, day, builtFrom, issuedAt),
        );
      });
    },

    issued: (project, answer) => guarded(null, () => issuedRead(project, answer)),

    beginSession: (row) =>
      guarded<Write>('guard', async () => {
        if (typeof row !== 'object' || row === null) return 'guard';
        const o = row as Record<string, unknown>;
        const id = o.id;
        const project = o.project;
        const mode = o.mode;
        const from = o.from;
        const until = o.until;
        const begunAt = o.begunAt;
        if (!isStr(id, ANSWER_ID_RE) || !isStr(project, ID_RE) || (mode !== 'on' && mode !== 'off')) return 'guard';
        if (!isStr(from, CERT_TIME_RE) || !isStr(begunAt, ISO_RE)) return 'guard';
        if (mode === 'on' ? !isStr(until, CERT_TIME_RE) : until !== '-') return 'guard';
        const untilText = until as string;
        return guardedBatch(
          db,
          [q('INSERT INTO sessions (id, project, mode, from_at, until_at, begun_at) VALUES (?, ?, ?, ?, ?, ?)', id, project, mode, from, untilText, begunAt)],
          q(
            'SELECT 1 AS ok FROM sessions WHERE id IS ? AND project IS ? AND mode IS ? AND from_at IS ? AND until_at IS ? AND begun_at IS ? AND key IS NULL AND public_key IS NULL AND authenticator_data IS NULL AND client_data_json IS NULL AND signature IS NULL AND device_key IS NULL AND device_signature IS NULL AND switch IS NULL AND started_at IS NULL AND ended_at IS NULL',
            id, project, mode, from, untilText, begunAt,
          ),
        );
      }),

    startSession: (id, fields, now) =>
      guarded<Write | 'used' | 'stale'>('guard', async () => {
        if (!isStr(id, ANSWER_ID_RE) || !isStr(now, ISO_RE)) return 'guard';
        const row = sessionRowOfColumns(await first(q('SELECT * FROM sessions WHERE id = ?', id)));
        if (row === null) return 'guard';
        if (row.startedAt !== null || row.endedAt !== null) return 'used';
        if (!waitFresh(row.begunAt, now, SESSION_PENDING_MS)) return 'stale';
        if (typeof fields !== 'object' || fields === null) return 'guard';
        const f = fields as Record<string, unknown>;
        const names: readonly string[] = row.mode === 'on' ? ON_KEYS : OFF_KEYS;
        const keys = Object.keys(f);
        if (keys.length !== names.length || !names.every((n) => keys.includes(n))) return 'guard';
        const v: Record<string, unknown> = {};
        for (const n of names) v[n] = f[n];
        if (!isStr(v.key, FINGERPRINT_RE) || !isStr(v.publicKey, PUBLIC_KEY_RE)) return 'guard';
        let sets: [string, unknown][];
        if (row.mode === 'on') {
          if (!isStr(v.authenticatorData, AUTH_DATA_RE) || !isStr(v.clientDataJSON, CLIENT_DATA_RE) || !isStr(v.signature, DER_SIGNATURE_RE)) return 'guard';
          sets = [['key', v.key], ['public_key', v.publicKey], ['authenticator_data', v.authenticatorData], ['client_data_json', v.clientDataJSON], ['signature', v.signature]];
        } else {
          if (!isStr(v.deviceKey, PUBLIC_KEY_RE) || !isStr(v.deviceSignature, RAW_SIGNATURE_RE) || !isStr(v.switch, ANSWER_ID_RE)) return 'guard';
          sets = [['key', v.key], ['public_key', v.publicKey], ['device_key', v.deviceKey], ['device_signature', v.deviceSignature], ['switch', v.switch]];
        }
        sets.push(['started_at', now]);
        const assign = sets.map(([c]) => `${c} = ?`).join(', ');
        const check = sets.map(([c]) => `${c} IS ?`).join(' AND ');
        const vals = sets.map(([, x]) => x);
        return guardedBatch(
          db,
          [q(`UPDATE sessions SET ${assign} WHERE id = ? AND started_at IS NULL AND ended_at IS NULL`, ...vals, id)],
          q(`SELECT 1 AS ok FROM sessions WHERE id IS ? AND ${check} AND ended_at IS NULL`, id, ...vals),
        );
      }),

    /** A row `begin` kept and nothing has started or ended; no chain is checked, because it holds no signature yet. */
    begunSession: (project, id) =>
      guarded<SessionRow | null>(null, async () => {
        const row = await sessionRead(project, id);
        return row !== null && row.startedAt === null && row.endedAt === null ? row : null;
      }),

    liveSession: (project, id) =>
      guarded<SessionRow | null>(null, async () => {
        const row = await sessionRead(project, id);
        if (row === null || row.startedAt === null || row.endedAt !== null) return null;
        return (await holds(row)) ? row : null;
      }),

    async endSession(project, id, now) {
      await guarded(undefined, async () => {
        if (!isStr(project, ID_RE) || !isStr(id, ANSWER_ID_RE) || !isStr(now, ISO_RE)) return;
        await q('UPDATE sessions SET ended_at = ? WHERE project = ? AND id = ? AND ended_at IS NULL', now, project, id).run();
      });
    },

    beginSwitch: (row) =>
      guarded<Write>('guard', async () => {
        if (typeof row !== 'object' || row === null) return 'guard';
        const o = row as Record<string, unknown>;
        const id = o.id;
        const project = o.project;
        const to = o.to;
        const deviceKey = o.deviceKey;
        const from = o.from;
        if (!isStr(id, ANSWER_ID_RE) || !isStr(project, ID_RE) || !isStr(from, CERT_TIME_RE)) return 'guard';
        if (to !== 'on' && to !== 'off') return 'guard';
        if (to === 'off' ? !isStr(deviceKey, PUBLIC_KEY_RE) : deviceKey !== null) return 'guard';
        const dk = deviceKey as string | null;
        return guardedBatch(
          db,
          [q('INSERT INTO switches (id, project, to_mode, device_key, from_at) VALUES (?, ?, ?, ?, ?)', id, project, to, dk, from)],
          q(
            'SELECT 1 AS ok FROM switches WHERE id IS ? AND project IS ? AND to_mode IS ? AND device_key IS ? AND from_at IS ? AND used_at IS NULL AND authenticator_data IS NULL AND client_data_json IS NULL AND signature IS NULL',
            id, project, to, dk, from,
          ),
        );
      }),

    useSwitch: (id, assertion, now) =>
      guarded<Write | 'used' | 'stale'>('guard', async () => {
        if (!isStr(id, ANSWER_ID_RE) || !isStr(now, ISO_RE)) return 'guard';
        const row = switchRowOfColumns(await first(q('SELECT * FROM switches WHERE id = ?', id)));
        if (row === null) return 'guard';
        if (row.usedAt !== null) return 'used';
        if (!waitFresh(row.from, now, SWITCH_PENDING_MS)) return 'stale';
        if (typeof assertion !== 'object' || assertion === null) return 'guard';
        const o = assertion as Record<string, unknown>;
        const authenticatorData = o.authenticatorData;
        const clientDataJSON = o.clientDataJSON;
        const signature = o.signature;
        if (!isStr(authenticatorData, AUTH_DATA_RE) || !isStr(clientDataJSON, CLIENT_DATA_RE) || !isStr(signature, DER_SIGNATURE_RE)) return 'guard';
        return guardedBatch(
          db,
          [
            q('UPDATE switches SET used_at = ?, authenticator_data = ?, client_data_json = ?, signature = ? WHERE id = ? AND used_at IS NULL', now, authenticatorData, clientDataJSON, signature, id),
            q('UPDATE sessions SET ended_at = ? WHERE project = ? AND ended_at IS NULL', now, row.project),
          ],
          q(
            'SELECT 1 AS ok FROM switches WHERE id IS ? AND project IS ? AND to_mode IS ? AND device_key IS ? AND from_at IS ? AND used_at IS ? AND authenticator_data IS ? AND client_data_json IS ? AND signature IS ?',
            id, row.project, row.to, row.deviceKey, row.from, now, authenticatorData, clientDataJSON, signature,
          ),
        );
      }),

    currentWait: (project) =>
      // Null when the wait cannot be read (a failed read or a bad project); 60 only when the project has no used wait row.
      guarded<WaitSeconds | null>(null, async () => {
        if (!isStr(project, ID_RE)) return null;
        const r = await first(
          q(`SELECT CAST(substr(to_mode, 6) AS INTEGER) AS s FROM switches WHERE project = ? AND used_at IS NOT NULL AND device_key IS NULL AND to_mode IN ${WAIT_MODES_SQL} ORDER BY used_at DESC, rowid DESC LIMIT 1`, project),
        );
        const s = typeof r === 'object' && r !== null ? (r as { s?: unknown }).s : undefined;
        return WAIT_SECONDS.find((v) => v === s) ?? 60;
      }),

    beginWait: (row) =>
      guarded<Write | 'stale'>('guard', async () => {
        if (typeof row !== 'object' || row === null) return 'guard';
        const o = row as Record<string, unknown>;
        const id = o.id;
        const project = o.project;
        const seconds = WAIT_SECONDS.find((v) => v === o.seconds);
        const from = o.from;
        const shown = WAIT_SECONDS.find((v) => v === o.shown);
        if (!isStr(id, ANSWER_ID_RE) || !isStr(project, ID_RE) || seconds === undefined || shown === undefined || !isStr(from, CERT_TIME_RE)) return 'guard';
        const mode = `wait-${seconds}`;
        // No busy guard here: a pending row is not the wait, and the use keeps its own busy guard. The pending row is
        // made only while the site's wait still equals the one the page shows.
        const done = await guardedBatch(
          db,
          [q(`INSERT INTO switches (id, project, to_mode, device_key, from_at) SELECT ?, ?, ?, NULL, ? WHERE ${currentWaitSql('?')} = ?`, id, project, mode, from, project, shown)],
          q(
            'SELECT 1 AS ok FROM switches WHERE id IS ? AND project IS ? AND to_mode IS ? AND device_key IS NULL AND from_at IS ? AND used_at IS NULL AND authenticator_data IS NULL AND client_data_json IS NULL AND signature IS NULL',
            id, project, mode, from,
          ),
        );
        return done === 'read-back' ? 'stale' : done;
      }),

    // A lengthening is written only when `seconds` is longer than `from` (the wait the page shows) and the site's wait
    // still equals `from`, in the one statement that holds the busy guard: two tabs with the same `from` cannot both write.
    setLonger: (project, id, seconds, from) =>
      guarded<Write | 'busy' | 'stale'>('guard', async (releases) => {
        const BUSY_GUARD = busyGuard(releases);
        const s = WAIT_SECONDS.find((v) => v === seconds);
        const f = WAIT_SECONDS.find((v) => v === from);
        if (!isStr(project, ID_RE) || !isStr(id, ANSWER_ID_RE) || s === undefined || f === undefined || s <= f) return 'guard';
        const mode = `wait-${s}`;
        const done = await guardedBatch(
          db,
          [
            q(
              `INSERT INTO switches (id, project, to_mode, device_key, from_at, used_at) SELECT ?, ?, ?, NULL, st, st FROM (SELECT ${WAIT_STAMP} AS st) WHERE ? > ? AND ${currentWaitSql('?')} = ? AND ${BUSY_GUARD}`,
              id, project, mode, project, s, f, project, f, project,
            ),
          ],
          q(
            'SELECT 1 AS ok FROM switches WHERE id IS ? AND project IS ? AND to_mode IS ? AND device_key IS NULL AND used_at IS NOT NULL AND used_at IS from_at AND authenticator_data IS NULL AND client_data_json IS NULL AND signature IS NULL',
            id, project, mode,
          ),
        );
        if (done !== 'read-back') return done;
        return (await busyNow(project, releases)) ? 'busy' : 'stale';
      }),

    pendingWait: (project, id) =>
      guarded<WaitRow | null>(null, async () => {
        if (!isStr(project, ID_RE) || !isStr(id, ANSWER_ID_RE)) return null;
        return waitRowOfColumns(await first(q('SELECT * FROM switches WHERE project = ? AND id = ?', project, id)));
      }),

    useWait: (id, assertion, now) =>
      guarded<Write | 'used' | 'stale' | 'busy'>('guard', async (releases) => {
        const BUSY_GUARD = busyGuard(releases);
        if (!isStr(id, ANSWER_ID_RE) || !isStr(now, ISO_RE)) return 'guard';
        const stored = await first(q('SELECT * FROM switches WHERE id = ?', id));
        if (stored === null) return 'guard';
        const row = waitRowOfColumns(stored);
        if (row === null) return 'stale';
        if (row.usedAt !== null) return 'used';
        if (!waitFresh(row.from, now, SWITCH_PENDING_MS)) return 'stale';
        if (typeof assertion !== 'object' || assertion === null) return 'guard';
        const o = assertion as Record<string, unknown>;
        const authenticatorData = o.authenticatorData;
        const clientDataJSON = o.clientDataJSON;
        const signature = o.signature;
        if (!isStr(authenticatorData, AUTH_DATA_RE) || !isStr(clientDataJSON, CLIENT_DATA_RE) || !isStr(signature, DER_SIGNATURE_RE)) return 'guard';
        const done = await guardedBatch(
          db,
          [
            q(
              `UPDATE switches SET used_at = ${WAIT_STAMP}, authenticator_data = ?, client_data_json = ?, signature = ? WHERE id = ? AND to_mode IN ${WAIT_MODES_SQL} AND device_key IS NULL AND used_at IS NULL AND ${BUSY_GUARD}`,
              row.project, authenticatorData, clientDataJSON, signature, id, row.project,
            ),
          ],
          q(
            'SELECT 1 AS ok FROM switches WHERE id IS ? AND project IS ? AND to_mode IS ? AND used_at IS NOT NULL AND authenticator_data IS ? AND client_data_json IS ? AND signature IS ?',
            id, row.project, `wait-${row.seconds}`, authenticatorData, clientDataJSON, signature,
          ),
        );
        if (done !== 'read-back') return done;
        const after = waitRowOfColumns(await first(q('SELECT * FROM switches WHERE id = ?', id)));
        if (after !== null && after.usedAt !== null) return 'used';
        return (await busyNow(row.project, releases)) ? 'busy' : 'stale';
      }),

    currentMode: (project) =>
      guarded<{ mode: 'on' | 'off'; switch: SwitchRow | null }>(emptyMode(), async () => {
        if (!isStr(project, ID_RE)) return emptyMode();
        const row = switchRowOfColumns(
          await first(q("SELECT * FROM switches WHERE project = ? AND used_at IS NOT NULL AND to_mode IN ('on','off') ORDER BY from_at DESC, (to_mode = 'on') DESC LIMIT 1", project)),
        );
        if (row === null) return emptyMode();
        if (row.to === 'on') return { mode: 'on', switch: row };
        return { mode: (await holds(row)) ? 'off' : 'on', switch: row };
      }),

    async switchOf(project, id) {
      try {
        const kept = await reusedHeld('switch', project, id, switchRowOf);
        if (kept !== undefined) return kept;
      } catch {
        return null;
      }
      return guarded<SwitchRow | null>(null, async () => {
        const row = await switchRead(project, id);
        return row !== null && (await holds(row)) ? row : null;
      });
    },

    async sessionOf(project, id) {
      try {
        const kept = await reusedHeld('session', project, id, sessionRowOf);
        if (kept !== undefined) return kept;
      } catch {
        return null;
      }
      return guarded<SessionRow | null>(null, async () => {
        const row = await sessionRead(project, id);
        return row !== null && (await holds(row)) ? row : null;
      });
    },

    /** A switch row of this project by its shape only, used or not; no chain is checked and no budget spent, so it is never proof the row is genuine. */
    pendingSwitch: (project, id) => guarded<SwitchRow | null>(null, () => switchRead(project, id)),

    /**
     * Stores an answer. It checks the answer's SHAPE only, never its chain: the caller (the route that takes
     * `POST /api/answers`) re-verifies the answer and its session before it calls `keep`.
     */
    keep: (a) =>
      guarded<Write | 'used' | 'live' | 'withdrawn'>('guard', async () => {
        const r = answerRowOf(a);
        if (r === null) return 'guard';
        const iss = await issuedRead(r.project, r.id);
        if (iss !== null && (iss.withdrawnAt ?? null) !== null) return 'withdrawn';
        if (iss !== null && iss.usedAt !== null) return 'used';
        if ((await first(q('SELECT 1 AS x FROM answers WHERE id = ?', r.id))) !== null) return 'used';
        if ((await liveAnswerRead(r.project, r.item)) !== null) return 'live';
        const written = await guardedBatch(
          db,
          [
            q('UPDATE issued SET used_at = ? WHERE answer = ? AND used_at IS NULL', r.at, r.id),
            q(
              'INSERT INTO answers (id, project, item, kind, choice, text, rev, built_from, day, session, signature, at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM issued WHERE answer = ? AND project = ? AND item = ? AND day = ? AND built_from = ? AND used_at = ? AND withdrawn_at IS NULL) AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND project = ? AND key IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM answers x JOIN sessions xs ON xs.id = x.session AND xs.project = x.project WHERE x.project = ? AND x.item = ? AND xs.key IS (SELECT key FROM sessions WHERE id = ? AND project = ?) AND NOT EXISTS (SELECT 1 FROM answer_receipts n WHERE n.answer = x.id AND n.state = \'not-recorded\'))',
              r.id, r.project, r.item, r.kind, r.choice, r.text, r.rev, r.builtFrom, r.day, r.session, r.signature, r.at,
              r.id, r.project, r.item, r.day, r.builtFrom, r.at,
              r.session, r.project,
              r.project, r.item, r.session, r.project,
            ),
          ],
          q(
            'SELECT 1 AS ok FROM answers a JOIN issued i ON i.answer = a.id WHERE a.id IS ? AND a.project IS ? AND a.item IS ? AND a.kind IS ? AND a.choice IS ? AND a.text IS ? AND a.rev IS ? AND a.built_from IS ? AND a.day IS ? AND a.session IS ? AND a.signature IS ? AND a.at IS ? AND i.used_at IS ?',
            r.id, r.project, r.item, r.kind, r.choice, r.text, r.rev, r.builtFrom, r.day, r.session, r.signature, r.at, r.at,
          ),
        );
        if (written !== 'read-back') return written;
        // A withdraw that landed after the checks wins over every other reason the insert stored nothing.
        const after = await issuedRead(r.project, r.id);
        if (after !== null && (after.withdrawnAt ?? null) !== null) return 'withdrawn';
        // Another call may have stored the item's answer between the check and the batch: the insert refused, so say live.
        if ((await first(q('SELECT 1 AS x FROM answers WHERE id = ?', r.id))) === null && (await liveAnswerRead(r.project, r.item)) !== null) return 'live';
        return written;
      }),

    /**
     * Withdraws a try that was cancelled: one batch stamps the id used and withdrawn, only where it was unused, so it
     * cannot win against `keep`'s own stamp. A stored answer still inside the project's wait (D1's clock) with no receipt is
     * deleted and the id stamped withdrawn (held-at-site), also when it was stored only just ahead of the first stamp.
     * `held` when the answer stays stored, `withdrawn` when the id can no longer store one (withdrawn now, before, burned,
     * or never issued).
     */
    withdraw: (project, id, now) =>
      guarded<'held' | 'withdrawn' | Write>('guard', async (releases) => {
        if (!isStr(project, ID_RE) || !isStr(id, ANSWER_ID_RE) || !isStr(now, ISO_RE)) return 'guard';
        const stored = async () => (await first(q('SELECT 1 AS x FROM answers WHERE project = ? AND id = ?', project, id))) !== null;
        // Issued ids are forgotten after some days, a stored answer is not.
        if ((await issuedRead(project, id)) === null) return (await stored()) ? 'held' : 'withdrawn';
        if (!(await stored())) {
          const done = await guardedBatch(
            db,
            [q('UPDATE issued SET used_at = ?, withdrawn_at = ? WHERE answer = ? AND project = ? AND used_at IS NULL', now, now, id, project)],
            q('SELECT 1 AS ok FROM issued WHERE answer IS ? AND project IS ? AND used_at IS NOT NULL', id, project),
          );
          if (done === 'guard') return 'guard';
          // From here on nothing can store it. An answer stored just ahead of the stamp is taken back as any stored one is.
          if (!(await stored())) {
            const after = await issuedRead(project, id);
            return after !== null && after.usedAt !== null ? 'withdrawn' : 'read-back';
          }
        }
        // A kept answer is deleted only while it is still held at the site: inside the project's wait, on D1's clock as
        // the batch runs, with no receipt and not let go. The id is then stamped withdrawn, so a repost is refused.
        const pulled = await guardedBatch(
          db,
          [
            q(`DELETE FROM answers WHERE id = ? AND project = ? AND at > ${holdEdge('answers.project')} AND NOT EXISTS (SELECT 1 FROM answer_receipts r WHERE r.answer = answers.id)${notLetGo(releases, 'answers.id')}`, id, project),
            q(`UPDATE issued SET withdrawn_at = ? WHERE answer = ? AND project = ? AND used_at IS NOT NULL AND withdrawn_at IS NULL AND NOT EXISTS (SELECT 1 FROM answers WHERE id = ? AND project = ?)${notLetGo(releases, 'issued.answer')}`, now, id, project, id, project),
          ],
          q('SELECT 1 AS ok FROM issued WHERE answer IS ? AND project IS ? AND withdrawn_at IS NOT NULL', id, project),
        );
        if (pulled === 'guard') return 'guard';
        if (await stored()) return 'held';
        const gone = await issuedRead(project, id);
        if (gone !== null && (gone.withdrawnAt ?? null) !== null) return 'withdrawn';
        return 'read-back';
      }),

    /**
     * Lets one stored answer go. The row is written by one statement whose own WHERE says when: the answer is stored, of
     * this project and without a receipt. Its wait is not asked, so what was said `released` stays let go where the
     * store's clock steps back. The reply is what is stored after it, in the same batch: an Undo deletes only an answer
     * with no such row, so D1 lets exactly one of the two win. Where the batch finds no answer, `releaseAfter` reads once
     * more.
     */
    release: (project, id) =>
      guarded<'released' | 'withdrawn' | 'not-stored' | Write>('guard', async (releases) => {
        if (!releases) return 'guard';
        if (!isStr(project, ID_RE) || !isStr(id, ANSWER_ID_RE)) return 'withdrawn';
        const done = await guardedBatch(
          db,
          [
            q(
              `INSERT INTO releases (answer, project, at) SELECT a.id, a.project, ${NOW_SQL} FROM answers a WHERE a.id = ? AND a.project = ? AND NOT EXISTS (SELECT 1 FROM answer_receipts r WHERE r.answer = a.id) ON CONFLICT (answer) DO NOTHING`,
              id,
              project,
            ),
          ],
          q('SELECT 1 AS ok FROM answers WHERE id IS ? AND project IS ?', id, project),
        );
        if (done === 'guard') return 'guard';
        return done === 'ok' ? 'released' : releaseAfter(project, id);
      }),

    releasedOf: async (project, ids) =>
      seen === false ? new Set<string>() : guarded(new Set<string>(), async (releases) => {
        if (!releases || !isStr(project, ID_RE)) return new Set<string>();
        // By key, one search for each id asked for: the table is never read whole.
        const rows = await all(q('SELECT l.answer FROM releases l WHERE l.project = ? AND l.answer IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM answer_receipts r WHERE r.answer = l.answer)', project, JSON.stringify(ids)));
        const found = rows.map((r) => (typeof r === 'object' && r !== null ? (r as { answer?: unknown }).answer : undefined));
        return new Set(found.filter((id): id is string => isStr(id, ANSWER_ID_RE)));
      }),

    canRelease: async (project) =>
      seen === null ? guarded(false, async (releases) => releases && isStr(project, ID_RE)) : seen && isStr(project, ID_RE),

    liveAnswer: (project, item) => guarded<AnswerRow | null>(null, () => liveAnswerRead(project, item)),

    held: (project, ids) => {
      // Failed until this call answers: a schema check or read that fails (caught by `guarded`) leaves it set, and
      // the route says busy. `held` says "not held" only for an id it has read and verified as absent.
      heldFailed = true;
      return guarded<string[]>([], async () => {
        if (!isStr(project, ID_RE) || !Array.isArray(ids)) {
          heldFailed = false;
          return [];
        }
        const want: string[] = [];
        for (const raw of ids as unknown[]) {
          if (want.length >= IDS_MAX) break;
          if (isStr(raw, ANSWER_ID_RE) && !want.includes(raw)) want.push(raw);
        }
        if (want.length === 0) {
          heldFailed = false;
          return [];
        }
        const rows = await all(q('SELECT * FROM answers WHERE project = ? AND id IN (SELECT value FROM json_each(?))', project, JSON.stringify(want)));
        const byId = new Map<string, AnswerRow>();
        for (const raw of rows) {
          const a = answerRowOfColumns(raw);
          if (a !== null) byId.set(a.id, a);
        }
        const asked = want.map((id) => byId.get(id)).filter((a): a is AnswerRow => a !== undefined);
        const pastBefore = LOADED.get(verify)?.past ?? 0;
        const out: string[] = [];
        for (let i = 0; i < asked.length; i++) if (await verifyAt(project, asked, i)) out.push(asked[i].id);
        // A failed batch leaves the rows' chains unread: the answer is unknown, and the route says busy.
        if (LOADED.get(verify)?.closed === true) {
          heldFailed = true;
          return [];
        }
        // A chain left unchecked only because the budget was spent is unknown, not "not held": busy, never a partial list.
        // The chains checked so far stay in the cache, so the next ask goes further.
        if ((LOADED.get(verify)?.past ?? 0) > pastBefore) {
          heldFailed = true;
          return [];
        }
        heldFailed = false;
        return out;
      });
    },

    ready: (project, limit) =>
      guarded<{ answers: AnswerRow[]; sessions: SessionRow[] }>({ answers: [], sessions: [] }, async (releases) => {
        const none: { answers: AnswerRow[]; sessions: SessionRow[] } = { answers: [], sessions: [] };
        const n = rowsWanted(limit, MAC_ANSWERS_PER_CALL);
        const key = trustedKey();
        if (n === null || key === null || !isStr(project, ID_RE)) return none;
        // Only rows whose session holds the trusted key: rows under a retired key never fill the window.
        const rows = await all(
          q(
            `SELECT a.* FROM answers a JOIN sessions s ON s.id = a.session AND s.project = a.project WHERE a.project = ? AND s.key = ? AND ${waitOver(releases)} AND NOT EXISTS (SELECT 1 FROM answer_receipts r WHERE r.answer = a.id) ORDER BY a.at, a.id LIMIT ?`,
            project,
            key,
            REVERIFY_PER_CALL,
          ),
        );
        const good: AnswerRow[] = [];
        const parsed = rows.map(answerRowOfColumns).filter((a): a is AnswerRow => a !== null);
        // The run is contiguous: a row left out only because the budget was spent ends it, as in `yours`, so no row newer
        // than a cut one is given and the oldest rows always go first. A row found false is skipped, not a cut.
        const st = LOADED.get(verify);
        for (let i = 0; i < parsed.length; i++) {
          const a = parsed[i];
          if (good.length >= n) break;
          const before = st?.past ?? 0;
          if (await verifyAt(project, parsed, i)) good.push(a);
          else if ((st?.past ?? 0) > before) break;
        }
        // Each session is read once, the reverifier's own read reused, and the very row object the verifier passed is the one handed over.
        for (const a of good) served.add(loadedKey('session', project, a.session));
        const passed = new Map<string, SessionRow | null>();
        for (const a of good) {
          if (passed.has(a.session)) continue;
          const kept = await reused(loadedKey('session', project, a.session));
          const s = kept === undefined ? await sessionRead(project, a.session) : kept === null ? null : sessionRowOf(kept);
          const ok = s !== null && s.id === a.session && (await holds(s));
          passed.set(a.session, ok ? s : null);
          if (ok && s.switch !== null) served.add(loadedKey('switch', project, s.switch));
        }
        const answers = good.filter((a) => passed.get(a.session) != null);
        const sessions: SessionRow[] = [];
        for (const s of passed.values()) if (s !== null && answers.some((a) => a.session === s.id)) sessions.push(s);
        return { answers, sessions };
      }),

    countReady: async (project) => (await readyState(project)).n,

    readyState,

    putReceipts: (project, rs, now) =>
      guarded(0, async () => {
        if (!isStr(project, ID_RE) || !isStr(now, ISO_RE) || !Array.isArray(rs) || rs.length > RECEIPT_MAX) return 0;
        const writes: Stmt[] = [];
        for (const item of rs as unknown[]) {
          if (typeof item !== 'object' || item === null) continue;
          const o = item as Record<string, unknown>;
          const id = o.id;
          const state = o.state;
          const commit = o.commit;
          const reason = o.reason;
          if (!isStr(id, ANSWER_ID_RE)) continue;
          const ok = receiptRowOf({ answer: id, state, commit, reason, at: now });
          if (ok === null) continue;
          writes.push(
            q(
              "INSERT INTO answer_receipts (answer, project, state, landed_commit, reason, at) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM answers WHERE id = ? AND project = ?) ON CONFLICT (answer) DO UPDATE SET state = excluded.state, landed_commit = excluded.landed_commit, reason = excluded.reason, at = excluded.at WHERE answer_receipts.state = 'picked-up' AND excluded.state <> 'picked-up'",
              ok.answer, project, ok.state, ok.commit, ok.reason, ok.at, ok.answer, project,
            ),
          );
        }
        if (writes.length === 0) return 0;
        const out: unknown = await db.batch(writes);
        // One result for each write, each a change of exactly 0 or 1: anything else is refused, and nothing is counted.
        if (!Array.isArray(out) || out.length !== writes.length) return 0;
        let sum = 0;
        for (const r of out as unknown[]) {
          const meta = typeof r === 'object' && r !== null ? (r as { meta?: unknown }).meta : undefined;
          const c = typeof meta === 'object' && meta !== null ? (meta as { changes?: unknown }).changes : undefined;
          if (c !== 0 && c !== 1) return 0;
          sum += c;
        }
        return sum <= writes.length ? sum : 0;
      }),

    async yours(project, limit) {
      const key = typeof project === 'string' && typeof limit === 'number' ? JSON.stringify([project, limit]) : null;
      let read = key === null ? undefined : yoursOnce.get(key);
      if (read === undefined) {
        read = yoursRead(project, limit);
        if (key !== null) yoursOnce.set(key, read);
      }
      return (await read).rows.map((r) => ({ ...r }));
    },
  };

  /**
   * The rows `yours` gives, and whether any row it read was left out only because the budget was spent (cut). A read
   * that fails gives no rows and says cut: it never claims the list is complete.
   */
  type YoursRead = { rows: (AnswerRow & { receipt: ReceiptRow | null })[]; cut: boolean; past: PastRow[] };
  const yoursRead = (project: string, limit: number): Promise<YoursRead> =>
      guarded<YoursRead>({ rows: [], cut: true, past: [] }, async () => {
        const n = rowsWanted(limit, YOURS_MAX);
        const key = trustedKey();
        if (n === null || key === null || !isStr(project, ID_RE)) return { rows: [], cut: false, past: [] };
        const rows = await all(
          q('SELECT a.* FROM answers a JOIN sessions s ON s.id = a.session AND s.project = a.project WHERE a.project = ? AND s.key = ? ORDER BY a.at DESC, a.id DESC LIMIT ?', project, key, n),
        );
        const parsed = rows.map(answerRowOfColumns).filter((a): a is AnswerRow => a !== null);
        const st = LOADED.get(verify);
        const good: AnswerRow[] = [];
        // Rows left out only because the budget was spent: unknown, never found false. Once one is, every older row is
        // left out with it, unverified, so the list given is always the newest rows with nothing missing between them.
        const cutRows: AnswerRow[] = [];
        for (let i = 0; i < parsed.length; i++) {
          const a = parsed[i];
          if (cutRows.length > 0) {
            cutRows.push(a);
            continue;
          }
          const before = st?.past ?? 0;
          if (await verifyAt(project, parsed, i)) good.push(a);
          else if ((st?.past ?? 0) > before) cutRows.push(a);
        }
        const cut = cutRows.length > 0;
        if (good.length === 0 && !cut) return { rows: [], cut, past: [] };
        for (const a of good) served.add(loadedKey('session', project, a.session));
        // One read for the receipts of both, so a cut row costs no query of its own.
        const receipts = new Map<string, ReceiptRow>();
        const found = await all(
          q(
            'SELECT answer, state, landed_commit, reason, at FROM answer_receipts WHERE project = ? AND answer IN (SELECT value FROM json_each(?))',
            project,
            JSON.stringify([...good, ...cutRows].map((a) => a.id)),
          ),
        );
        for (const raw of found) {
          const r = receiptRowOfColumns(raw);
          if (r !== null) receipts.set(r.answer, r);
        }
        return {
          rows: good.map((a) => ({ ...a, receipt: receipts.get(a.id) ?? null })),
          cut,
          past: cutRows.map((a) => ({ item: a.item, at: a.at, notRecorded: receipts.get(a.id)?.state === 'not-recorded' })),
        };
      });
  const readOnce = (project: string, limit: number): Promise<YoursRead> => {
    const key = JSON.stringify([project, limit]);
    let read = yoursOnce.get(key);
    if (read === undefined) {
      read = yoursRead(project, limit);
      yoursOnce.set(key, read);
    }
    return read;
  };
  const cutOf = async (project: string, limit: number): Promise<boolean> => (await readOnce(project, limit)).cut;
  const pastOf = async (project: string, limit: number): Promise<PastRow[]> => (await readOnce(project, limit)).past;

  /** Base64url of exactly 32 bytes in its one canonical form: 43 characters, no padding. */
  const challengeOk = (c: unknown): c is string => {
    if (typeof c !== 'string' || c.length !== CHALLENGE_LEN) return false;
    const bytes = base64urlDecode(c);
    return bytes !== null && bytes.length === CHALLENGE_BYTES;
  };
  /** A key text of exactly 122 characters: one canonical base64url of a 91-byte uncompressed P-256 key. */
  const spkiOk = (k: unknown): k is string => {
    if (typeof k !== 'string' || k.length !== SPKI_LEN) return false;
    const bytes = base64urlDecode(k);
    return bytes !== null && isP256Spki(bytes);
  };

  const extra: Pick<AnswerStore, 'setChallenge' | 'takeChallenge' | 'putPendingKey' | 'pendingKey' | 'forgetIssued' | 'pendingSince' | 'forgetBegun'> = {
    async setChallenge(project, challenge, now) {
      await guarded(undefined, async () => {
        if (!isStr(project, ID_RE) || !challengeOk(challenge) || !isStr(now, ISO_RE)) return;
        await guardedBatch(
          db,
          [
            q(
              'INSERT INTO pending_key (project, challenge, challenge_at) VALUES (?, ?, ?) ON CONFLICT (project) DO UPDATE SET challenge = excluded.challenge, challenge_at = excluded.challenge_at',
              project, challenge, now,
            ),
          ],
          q('SELECT 1 AS ok FROM pending_key WHERE project IS ? AND challenge IS ? AND challenge_at IS ?', project, challenge, now),
        );
      });
    },

    takeChallenge: (project, now) =>
      guarded<string | null>(null, async () => {
        if (!isStr(project, ID_RE)) return null;
        const r = await first(q('SELECT challenge, challenge_at FROM pending_key WHERE project = ?', project));
        if (typeof r !== 'object' || r === null) return null;
        const o = r as Record<string, unknown>;
        const challenge = o.challenge;
        const at = o.challenge_at;
        if (typeof challenge !== 'string') return null;
        // Cleared first, in every case, by the one statement that also says whether this call was the one that cleared it:
        // in the same batch `changes()` is that statement's count, so a second take of the same challenge reads 0 and gets nothing.
        const cleared = await guardedBatch(
          db,
          [q('UPDATE pending_key SET challenge = NULL, challenge_at = NULL WHERE project = ? AND challenge = ?', project, challenge)],
          q('SELECT 1 AS ok FROM pending_key WHERE project IS ? AND challenge IS NULL AND challenge_at IS NULL AND changes() IS 1', project),
        );
        if (cleared !== 'ok') return null;
        if (!challengeOk(challenge) || !isStr(at, ISO_RE) || !isStr(now, ISO_RE)) return null;
        return waitFresh(at, now, CHALLENGE_MAX_MS) ? challenge : null;
      }),

    async putPendingKey(project, spki, fingerprint, now) {
      await guarded(undefined, async () => {
        if (!isStr(project, ID_RE) || !spkiOk(spki) || !isStr(fingerprint, FINGERPRINT_RE) || !isStr(now, ISO_RE)) return;
        await guardedBatch(
          db,
          [
            q(
              'INSERT INTO pending_key (project, spki, fingerprint, at) VALUES (?, ?, ?, ?) ON CONFLICT (project) DO UPDATE SET spki = excluded.spki, fingerprint = excluded.fingerprint, at = excluded.at',
              project, spki, fingerprint, now,
            ),
          ],
          q('SELECT 1 AS ok FROM pending_key WHERE project IS ? AND spki IS ? AND fingerprint IS ? AND at IS ?', project, spki, fingerprint, now),
        );
      });
    },

    pendingKey: (project) =>
      guarded<{ spki: string; fingerprint: string; at: string } | null>(null, async () => {
        if (!isStr(project, ID_RE)) return null;
        const r = await first(q('SELECT spki, fingerprint, at FROM pending_key WHERE project = ?', project));
        if (typeof r !== 'object' || r === null) return null;
        const o = r as Record<string, unknown>;
        const spki = o.spki;
        const fingerprint = o.fingerprint;
        const at = o.at;
        if (!spkiOk(spki) || !isStr(fingerprint, FINGERPRINT_RE) || !isStr(at, ISO_RE)) return null;
        return { spki, fingerprint, at };
      }),

    forgetIssued: (before) =>
      guarded(0, async () => {
        if (!isStr(before, ISO_RE)) return 0;
        const r = await first(q('SELECT COUNT(*) AS n FROM issued WHERE issued_at < ?', before));
        const n = typeof r === 'object' && r !== null ? (r as { n?: unknown }).n : undefined;
        if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return 0;
        // The delete, then a read-back that the delete changed exactly the rows counted: the count given is the delete's own.
        const done = await guardedBatch(
          db,
          [q('DELETE FROM issued WHERE issued_at < ?', before)],
          q('SELECT 1 AS ok WHERE changes() IS ?', n),
        );
        return done === 'ok' ? n : 0;
      }),

    pendingSince: (kind, project, since) =>
      guarded(0, async () => {
        if (!isStr(project, ID_RE)) return 0;
        let r: unknown;
        if (kind === 'session') {
          if (!isStr(since, ISO_RE)) return 0;
          r = await first(q('SELECT COUNT(*) AS n FROM sessions WHERE project = ? AND started_at IS NULL AND begun_at >= ?', project, since));
        } else if (kind === 'switch') {
          if (!isStr(since, CERT_TIME_RE)) return 0;
          // A pending wait row (the undo page's own) is not a begun switch.
          r = await first(q(`SELECT COUNT(*) AS n FROM switches WHERE project = ? AND used_at IS NULL AND from_at >= ? AND to_mode NOT IN ${WAIT_MODES_SQL}`, project, since));
        } else {
          return 0;
        }
        const n = typeof r === 'object' && r !== null ? (r as { n?: unknown }).n : undefined;
        return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0;
      }),

    forgetBegun: (now) =>
      guarded(0, async () => {
        if (!isStr(now, ISO_RE)) return 0;
        const at = Date.parse(now);
        if (!Number.isFinite(at)) return 0;
        // A margin past the window: a request that read its row fresh at the window's edge may still be using it.
        const sessionCut = new Date(at - SESSION_PENDING_MS - FORGET_MARGIN_MS).toISOString();
        const switchCut = new Date(at - SWITCH_PENDING_MS - FORGET_MARGIN_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
        const count = async (sql: string, cut: string): Promise<number | null> => {
          const r = await first(q(sql, cut));
          const n = typeof r === 'object' && r !== null ? (r as { n?: unknown }).n : undefined;
          return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
        };
        const sessions = await count('SELECT COUNT(*) AS n FROM sessions WHERE started_at IS NULL AND begun_at < ?', sessionCut);
        const switches = await count(`SELECT COUNT(*) AS n FROM switches WHERE used_at IS NULL AND from_at < ? AND to_mode NOT IN ${WAIT_MODES_SQL}`, switchCut);
        if (sessions === null || switches === null) return 0;
        // Each delete, then a read-back that it changed exactly the rows counted: the count given is the deletes' own.
        let deleted = 0;
        if (sessions > 0) {
          const done = await guardedBatch(
            db,
            [q('DELETE FROM sessions WHERE started_at IS NULL AND begun_at < ?', sessionCut)],
            q('SELECT 1 AS ok WHERE changes() IS ?', sessions),
          );
          if (done === 'ok') deleted += sessions;
        }
        if (switches > 0) {
          const done = await guardedBatch(
            db,
            [q(`DELETE FROM switches WHERE used_at IS NULL AND from_at < ? AND to_mode NOT IN ${WAIT_MODES_SQL}`, switchCut)],
            q('SELECT 1 AS ok WHERE changes() IS ?', switches),
          );
          if (done === 'ok') deleted += switches;
        }
        return deleted;
      }),
  };
  const store: AnswerStore = { ...core, ...extra };
  CUT.set(store, { cut: cutOf, past: pastOf });
  BUSY.set(store, () => heldFailed);
  return store;
}
