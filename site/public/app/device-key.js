// @ts-check
// The held store: the one place the page keeps anything. A small IndexedDB database holds the answers held for
// sending. The database is shared by every window of the site, so it also holds other windows' records and those of
// earlier page loads; a window replaces only the records its own page load put. An outbox record keeps the signed
// body until it settles; the body is deleted at every final state.
// Every write is one strict-durability transaction, and a call resolves only when that transaction has completed.
// Nothing here rejects or throws: failure is `false` (a write) or `[]` (a read); the outbox functions say it as
// `'failed'` or `null`, as each one documents.

import { ANSWER_ID_RE, CHOICES } from './contract.js';
import { WRITE_TIMEOUT_MS } from './write.js';
import { pageProject } from './project-path.js';

/** @typedef {{ id: string, item: string, choice: 'proposed' | 'option', text: string, at: number, state: 'held' | 'sending' }} HeldRecord */
/** @typedef {{ id: string, item: string, choice: 'proposed' | 'option', text: string, at: number, state: 'held' | 'waiting' | 'sending' | 'atSite' | 'cancelling' | 'refused', body: string | null, tries: number, claim: string | null, claimAt: number | null, reason: string | null, wait?: 0 | 10000 | 30000, now?: true }} OutboxRecord */
/** @typedef {{ id: string, state: 'dismissed', at: number }} DismissedRecord */
/** @typedef {{ id: string, state: 'withdrawn', at: number }} WithdrawnRecord */
/** @typedef {{ id: string, state: 'released', at: number }} ReleasedRecord */
/** @typedef {{ open(name: string, version?: number): any }} IdbFactoryLike */

export const IDB_NAME = 'answering';
export const IDB_VERSION = 1;
export const HELD_STORE = 'held';
export const OWN_LIST_MAX = 50;

const FIELDS = ['id', 'item', 'choice', 'text', 'at', 'state'];
const ITEM_MAX = 200;

/**
 * The database name for the page's project: the base name with no project, `base:<id>` under one. Read at each open.
 * @param {string} base
 * @returns {string}
 */
export function dbName(base) {
  const project = typeof location === 'undefined' ? null : pageProject();
  return project === null ? base : `${base}:${project}`;
}

/** @type {IdbFactoryLike | null} */
let injected = null;
/** @type {Promise<any> | null} */
let connection = null;
/** The ids of the records this page load has put: the only records its new record for an item may replace. @type {Set<string>} */
let ownIds = new Set();

/**
 * Tests only: use this factory in place of the browser's; `null` restores the browser's. Also forgets the ids this
 * page load has put, so a second call on the same database stands for a second window.
 * @param {IdbFactoryLike | null} f
 */
export function useIdbFactory(f) {
  injected = f;
  ownIds = new Set();
  const old = connection;
  connection = null;
  if (old) {
    old.then((db) => {
      try {
        if (db) db.close();
      } catch {
        // a connection that will not close is left to the browser
      }
    }, () => {});
  }
}

/** @returns {IdbFactoryLike | null} */
function factory() {
  if (injected) return injected;
  const f = /** @type {any} */ (globalThis).indexedDB;
  return f && typeof f.open === 'function' ? f : null;
}

/**
 * @param {unknown} r
 * @returns {r is HeldRecord}
 */
function isHeld(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const o = /** @type {Record<string, unknown>} */ (r);
  const keys = Object.keys(o);
  if (keys.length !== FIELDS.length || !keys.every((k) => FIELDS.includes(k))) return false;
  return (
    typeof o.id === 'string' && ANSWER_ID_RE.test(o.id) &&
    typeof o.item === 'string' && o.item.length >= 1 && o.item.length <= ITEM_MAX &&
    typeof o.choice === 'string' && /** @type {readonly string[]} */ (CHOICES).includes(o.choice) &&
    typeof o.text === 'string' &&
    typeof o.at === 'number' && Number.isSafeInteger(o.at) &&
    (o.state === 'held' || o.state === 'sending')
  );
}

/** The one connection, opened on first use and kept; `null` when there is none to be had. @returns {Promise<any>} */
function database() {
  if (connection) return connection;
  /** @type {Promise<any>} */
  const mine = new Promise((resolve) => {
    try {
      const f = factory();
      if (!f) {
        resolve(null);
        return;
      }
      const req = f.open(dbName(IDB_NAME), IDB_VERSION);
      req.addEventListener('upgradeneeded', () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(HELD_STORE)) db.createObjectStore(HELD_STORE, { keyPath: 'id' });
        } catch {
          // the open then fails or the store is missing, and each call says false
        }
      });
      req.addEventListener('success', () => {
        const db = req.result;
        db.addEventListener('versionchange', () => {
          try {
            db.close();
          } catch {
            // already closed
          }
          if (connection === mine) connection = null;
        });
        // The browser may drop a connection (iOS does, after time in the background): the next call opens again.
        db.addEventListener('close', () => {
          if (connection === mine) connection = null;
        });
        resolve(db);
      });
      req.addEventListener('error', () => resolve(null));
    } catch {
      resolve(null);
    }
  });
  connection = mine;
  mine.then((db) => {
    if (!db && connection === mine) connection = null;
  });
  return mine;
}

/**
 * One transaction on the held store. `body` makes the requests; `result()` is read once the transaction completes.
 * @template T
 * @param {'readonly' | 'readwrite'} mode
 * @param {(store: any) => void} body
 * @param {() => T} result
 * @param {T} failed
 * @returns {Promise<T>}
 */
async function transact(mode, body, result, failed) {
  const db = await database();
  if (!db) return failed;
  return new Promise((resolve) => {
    /** @type {any} */
    let tx;
    try {
      try {
        tx = mode === 'readwrite' ? db.transaction(HELD_STORE, mode, { durability: 'strict' }) : db.transaction(HELD_STORE, mode);
      } catch (e) {
        // A connection that cannot make a transaction is dead: drop it so the next call opens again.
        connection = null;
        throw e;
      }
      tx.addEventListener('complete', () => {
        try {
          resolve(result());
        } catch {
          resolve(failed);
        }
      });
      tx.addEventListener('error', () => resolve(failed));
      tx.addEventListener('abort', () => resolve(failed));
      body(tx.objectStore(HELD_STORE));
    } catch {
      try {
        if (tx) tx.abort();
      } catch {
        // already finished
      }
      resolve(failed);
    }
  });
}

/**
 * Write one record. A new record for an item replaces the earlier ones for it that this page load put; another
 * window's records, and an earlier load's, stay. Then the oldest records beyond `OWN_LIST_MAX` go, all in the same
 * transaction. Resolves `true` once that has completed.
 * @param {HeldRecord} rec
 * @returns {Promise<boolean>}
 */
export async function heldPut(rec) {
  if (!isHeld(rec)) return false;
  const whole = { id: rec.id, item: rec.item, choice: rec.choice, text: rec.text, at: rec.at, state: rec.state };
  // Counted as this load's from the call, before the transaction: a put that commits late is still this load's record.
  ownIds.add(whole.id);
  return transact('readwrite', (store) => {
    store.getAll().addEventListener('success', (/** @type {any} */ e) => {
      const all = Array.isArray(e.target.result) ? e.target.result : [];
      /** @type {{ id: string, at: number }[]} */
      const keep = [];
      for (const r of all) {
        const id = r && typeof r.id === 'string' ? r.id : null;
        if (id === null || id === whole.id) continue;
        if (r.item === whole.item && ownIds.has(id)) store.delete(id);
        else keep.push({ id, at: typeof r.at === 'number' ? r.at : -Infinity });
      }
      store.put(whole);
      // The new record never trims itself: the oldest of the others go until all, with it, are at most OWN_LIST_MAX.
      if (keep.length + 1 > OWN_LIST_MAX) {
        keep.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
        for (const old of keep.slice(0, keep.length + 1 - OWN_LIST_MAX)) store.delete(old.id);
      }
    });
  }, () => true, false);
}

/**
 * Mark a held record as sending. `false` when there is none.
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export async function heldSending(id) {
  if (typeof id !== 'string' || !ANSWER_ID_RE.test(id)) return false;
  let found = false;
  return transact('readwrite', (store) => {
    store.get(id).addEventListener('success', (/** @type {any} */ e) => {
      const r = e.target.result;
      if (!isHeld(r)) return;
      found = true;
      store.put({ ...r, state: 'sending' });
    });
  }, () => found, false);
}

/**
 * Delete a record: `true` once the transaction has completed, whether or not it was there.
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export async function heldDelete(id) {
  if (typeof id !== 'string' || !ANSWER_ID_RE.test(id)) return false;
  return transact('readwrite', (store) => {
    store.delete(id);
  }, () => true, false);
}

/** @returns {Promise<HeldRecord[]>} */
async function readAll() {
  /** @type {unknown} */
  let all = [];
  return transact('readonly', (store) => {
    store.getAll().addEventListener('success', (/** @type {any} */ e) => {
      all = e.target.result;
    });
  }, () => (Array.isArray(all) ? all.filter(isHeld) : []), /** @type {HeldRecord[]} */ ([]));
}

/** Every stored record that is a `HeldRecord`, in key order. @returns {Promise<HeldRecord[]>} */
export function heldList() {
  return readAll();
}

/** The same, newest first. @returns {Promise<HeldRecord[]>} */
export async function ownList() {
  const all = await readAll();
  return all.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
}

// The outbox: every confirmed answer lives in the held store until it settles. Each function is one strict readwrite
// transaction (outboxAll reads only); none throws, and a failed transaction gives the stated failure value.

const OUTBOX_FIELDS = ['id', 'item', 'choice', 'text', 'at', 'state', 'body', 'tries', 'claim', 'claimAt', 'reason'];
const OUTBOX_STATES = ['held', 'waiting', 'sending', 'atSite', 'cancelling', 'refused'];
// The site's own cap on an answer body (ANSWER_BODY_MAX in site/src/answer-routes.ts): a body it would take is kept.
const BODY_MAX = 65_536;
const CLAIM_MAX = 64;
const REASON_MAX = 500;
const STALE_CLAIM_MS = WRITE_TIMEOUT_MS + 5000;

/** @param {unknown} s @param {number} max */
const textOf = (s, max) => typeof s === 'string' && s.length >= 1 && s.length <= max;

/**
 * @param {unknown} r
 * @returns {r is OutboxRecord}
 */
function isOutbox(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const o = /** @type {Record<string, unknown>} */ (r);
  const keys = Object.keys(o);
  // The 11 fields, plus `wait` (ms: 0, 10000 or 30000; 60000 is written as absent, so it is refused), plus `now`
  // (only true, only atSite, sending or waiting), either or both.
  const withWait = keys.includes('wait');
  const withNow = keys.includes('now');
  if (keys.length !== OUTBOX_FIELDS.length + Number(withWait) + Number(withNow)) return false;
  if (!keys.every((k) => OUTBOX_FIELDS.includes(k) || k === 'wait' || k === 'now')) return false;
  if (withWait && !(o.wait === 0 || o.wait === 10_000 || o.wait === 30_000)) return false;
  if (withNow && !(o.now === true && (o.state === 'atSite' || o.state === 'sending' || o.state === 'waiting'))) return false;
  if (
    !(typeof o.id === 'string' && ANSWER_ID_RE.test(o.id) &&
    typeof o.item === 'string' && o.item.length >= 1 && o.item.length <= ITEM_MAX &&
    typeof o.choice === 'string' && /** @type {readonly string[]} */ (CHOICES).includes(o.choice) &&
    typeof o.text === 'string' &&
    typeof o.at === 'number' && Number.isSafeInteger(o.at) &&
    typeof o.state === 'string' && OUTBOX_STATES.includes(o.state) &&
    typeof o.tries === 'number' && Number.isSafeInteger(o.tries) && o.tries >= 0)
  ) return false;
  if (o.body !== null && !textOf(o.body, BODY_MAX)) return false;
  if ((o.state === 'refused' || o.state === 'cancelling' || o.state === 'atSite') && o.body !== null) return false;
  const sendingNow = o.state === 'sending';
  if (sendingNow ? !textOf(o.claim, CLAIM_MAX) : o.claim !== null) return false;
  if (sendingNow ? !(typeof o.claimAt === 'number' && Number.isSafeInteger(o.claimAt)) : o.claimAt !== null) return false;
  if (o.state === 'refused' ? !textOf(o.reason, REASON_MAX) : o.reason !== null) return false;
  return true;
}

/**
 * @param {unknown} r
 * @returns {r is DismissedRecord}
 */
function isDismissed(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const o = /** @type {Record<string, unknown>} */ (r);
  const keys = Object.keys(o);
  if (keys.length !== 3 || !['id', 'state', 'at'].every((k) => keys.includes(k))) return false;
  return typeof o.id === 'string' && ANSWER_ID_RE.test(o.id) && o.state === 'dismissed' && typeof o.at === 'number' && Number.isSafeInteger(o.at);
}

/**
 * The marker a withdraw answered `withdrawn` leaves, so another tab never reads the answer as Sent.
 * @param {unknown} r
 * @returns {r is WithdrawnRecord}
 */
function isWithdrawn(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const o = /** @type {Record<string, unknown>} */ (r);
  const keys = Object.keys(o);
  if (keys.length !== 3 || !['id', 'state', 'at'].every((k) => keys.includes(k))) return false;
  return typeof o.id === 'string' && ANSWER_ID_RE.test(o.id) && o.state === 'withdrawn' && typeof o.at === 'number' && Number.isSafeInteger(o.at);
}

/**
 * The marker left when the site has let the answer go before its wait ended.
 * @param {unknown} r
 * @returns {r is ReleasedRecord}
 */
function isReleased(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const o = /** @type {Record<string, unknown>} */ (r);
  const keys = Object.keys(o);
  if (keys.length !== 3 || !['id', 'state', 'at'].every((k) => keys.includes(k))) return false;
  return typeof o.id === 'string' && ANSWER_ID_RE.test(o.id) && o.state === 'released' && typeof o.at === 'number' && Number.isSafeInteger(o.at);
}

/** A marker of any kind: the cap counts and prunes them together. @param {unknown} r @returns {r is DismissedRecord | WithdrawnRecord | ReleasedRecord} */
const isMarker = (r) => isDismissed(r) || isWithdrawn(r) || isReleased(r);

// A withdrawn or released marker is kept at least this long, the longest Undo wait (UNDO_MS, 60 s) and a minute more,
// whatever wait the answer had, so another tab that still holds the answer at the site reads it before it can go.
const MARKER_KEEP_MS = 120_000;

/** A marker the cap may prune now: any dismissed one, and another once it is older than MARKER_KEEP_MS. @param {unknown} r @returns {r is DismissedRecord | WithdrawnRecord | ReleasedRecord} */
const prunable = (r) => isDismissed(r) || ((isWithdrawn(r) || isReleased(r)) && Date.now() - r.at >= MARKER_KEEP_MS);

/** A stored record as an outbox record: an old-shape one is normalised; anything else is `null`. @param {unknown} r @returns {OutboxRecord | null} */
function asOutbox(r) {
  if (isOutbox(r)) return r;
  if (isHeld(r)) return { ...r, body: null, tries: 0, claim: null, claimAt: null, reason: null };
  return null;
}

/** @param {unknown} id */
const idOk = (id) => typeof id === 'string' && ANSWER_ID_RE.test(id);

/** The record without its `now`: the key itself goes. @param {OutboxRecord} r @returns {OutboxRecord} */
const withoutNow = (r) => {
  const next = { ...r };
  delete next.now;
  return next;
};

/** A waiting record the site may have: a try was counted, or it is marked. @param {OutboxRecord} r */
const mayHaveGone = (r) => r.tries > 0 || r.now === true;

/**
 * Put a new held record for its item, in one transaction.
 * @param {OutboxRecord} rec
 * @returns {Promise<'ok' | 'busy' | 'failed'>}
 */
export async function outboxHold(rec) {
  if (!isOutbox(rec) || rec.state !== 'held' || rec.body === null || rec.tries !== 0) return 'failed';
  const whole = { ...rec };
  /** @type {'ok' | 'busy' | 'failed'} */
  let out = 'failed';
  return transact('readwrite', (store) => {
    store.getAll().addEventListener('success', (/** @type {any} */ e) => {
      const all = Array.isArray(e.target.result) ? e.target.result : [];
      const drop = [];
      for (const r of all) {
        if (r && r.id === whole.id) {
          const same = asOutbox(r);
          // The id is in use: only a held record of the same item may be replaced by it.
          if (!same || same.state !== 'held' || same.item !== whole.item) {
            out = 'busy';
            return;
          }
          continue;
        }
        const v = asOutbox(r);
        if (!v || v.item !== whole.item) continue;
        if (v.state === 'sending' || v.state === 'atSite' || v.state === 'cancelling' || (v.state === 'waiting' && mayHaveGone(v))) {
          out = 'busy';
          return;
        }
        if (v.state === 'held' || v.state === 'waiting') drop.push(v.id);
      }
      for (const id of drop) store.delete(id);
      store.put(whole);
      /** @type {{ id: string, at: number }[]} */
      const markers = [];
      let count = 1;
      for (const r of all) {
        const id = r && typeof r.id === 'string' ? r.id : null;
        if (id === null || id === whole.id || drop.includes(id)) continue;
        count++;
        if (prunable(r)) markers.push({ id, at: r.at });
      }
      if (count > OWN_LIST_MAX) {
        markers.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
        for (const m of markers.slice(0, count - OWN_LIST_MAX)) store.delete(m.id);
      }
      out = 'ok';
    });
  }, () => out, 'failed');
}

/**
 * Take a record to send it: held and due, waiting, or sending with a stale claim. The record comes back only once the
 * transaction has completed.
 * @param {string} id
 * @param {string} token
 * @param {number} now
 * @param {(rec: OutboxRecord) => boolean} isDue
 * @param {(state: OutboxRecord['state']) => void} [was] told the state the record is read from
 * @returns {Promise<OutboxRecord | null>}
 */
export async function outboxClaim(id, token, now, isDue, was) {
  if (!idOk(id) || !textOf(token, CLAIM_MAX) || typeof now !== 'number' || !Number.isSafeInteger(now)) return null;
  /** @type {OutboxRecord | null} */
  let claimed = null;
  return transact('readwrite', (store) => {
    store.get(id).addEventListener('success', (/** @type {any} */ e) => {
      const r = e.target.result;
      if (!isOutbox(r) || r.body === null) return;
      let due = false;
      if (r.state === 'held') {
        try {
          due = isDue(r) === true;
        } catch {
          due = false;
        }
      }
      const take =
        (r.state === 'held' && due) ||
        r.state === 'waiting' ||
        (r.state === 'sending' && typeof r.claimAt === 'number' && now - r.claimAt > STALE_CLAIM_MS);
      if (!take) return;
      const next = { ...r, state: /** @type {'sending'} */ ('sending'), claim: token, claimAt: now };
      store.put(next);
      claimed = next;
      was?.(r.state);
    });
  }, () => claimed, null);
}

/**
 * Settle a record this page claimed: only if it is still sending with this token. Back to waiting it keeps its `now`:
 * the call may have been heard.
 * @param {string} id
 * @param {string} token
 * @param {'waiting' | 'sent' | 'refused' | 'gone'} to
 * @param {string} [reason]
 * @param {boolean} [noTry] with 'waiting': a claim given back before any send began, so no try is counted
 * @returns {Promise<boolean>}
 */
export async function outboxSettle(id, token, to, reason, noTry = false) {
  if (!idOk(id) || !textOf(token, CLAIM_MAX)) return false;
  if (to !== 'waiting' && to !== 'sent' && to !== 'refused' && to !== 'gone') return false;
  if (to === 'refused' && !textOf(reason, REASON_MAX)) return false;
  let acted = false;
  return transact('readwrite', (store) => {
    store.get(id).addEventListener('success', (/** @type {any} */ e) => {
      const r = e.target.result;
      if (!isOutbox(r) || r.state !== 'sending' || r.claim !== token) return;
      acted = true;
      if (to === 'waiting') store.put({ ...r, state: 'waiting', tries: noTry === true ? r.tries : r.tries + 1, claim: null, claimAt: null });
      else if (to === 'refused') store.put({ ...withoutNow(r), state: 'refused', body: null, claim: null, claimAt: null, reason });
      else store.delete(id);
    });
  }, () => acted, false);
}

/**
 * The site has the answer, held for its minute: a record this page claimed goes from sending to atSite, only if it is
 * still sending with this token. The body, claim and claimAt go.
 * @param {string} id
 * @param {string} token
 * @param {number} [wait] the wait the 201 settled, in ms: 60000 removes the record's `wait`, 0, 10000 and 30000 set it,
 *   and anything else (or none) leaves it as it is
 * @returns {Promise<boolean>}
 */
export async function outboxAtSite(id, token, wait) {
  if (!idOk(id) || !textOf(token, CLAIM_MAX)) return false;
  let acted = false;
  return transact('readwrite', (store) => {
    store.get(id).addEventListener('success', (/** @type {any} */ e) => {
      const r = e.target.result;
      if (!isOutbox(r) || r.state !== 'sending' || r.claim !== token) return;
      acted = true;
      /** @type {Record<string, unknown>} */
      const next = { ...r, state: 'atSite', body: null, claim: null, claimAt: null };
      if (wait === 60_000) delete next.wait;
      else if (wait === 0 || wait === 10_000 || wait === 30_000) next.wait = wait;
      store.put(next);
    });
  }, () => acted, false);
}

/**
 * Whether a stored record is held at the site: atSite, or still sending under `claim`, the claim whose send got the
 * 201 while its atSite write has not landed.
 * @param {unknown} r @param {string | undefined} claim @returns {boolean}
 */
const heldAtSite = (r, claim) => isOutbox(r) && (r.state === 'atSite' || (r.state === 'sending' && claim !== undefined && r.claim === claim));

/**
 * Delete an atSite record (or one still sending under `claim`, see heldAtSite). `true` only if there was one.
 * @param {string} id
 * @param {string} [claim]
 * @returns {Promise<boolean>}
 */
export async function outboxAtSiteDone(id, claim) {
  if (!idOk(id) || (claim !== undefined && !textOf(claim, CLAIM_MAX))) return false;
  let found = false;
  return transact('readwrite', (store) => {
    store.get(id).addEventListener('success', (/** @type {any} */ e) => {
      const r = e.target.result;
      if (!heldAtSite(r, claim)) return;
      found = true;
      store.delete(id);
    });
  }, () => found, false);
}

/**
 * One try of a change to one record, retried once when the transaction itself failed (never when it completed and found
 * the wrong state).
 * @template T
 * @param {() => Promise<T | 'failed'>} attempt
 * @returns {Promise<T | 'failed'>}
 */
async function twice(attempt) {
  const first = await attempt();
  return first === 'failed' ? attempt() : first;
}

/**
 * Delete a held record (old shape too). `true` only if it was found held and the delete committed.
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export async function outboxUndo(id) {
  if (!idOk(id)) return false;
  const res = await twice(() => {
    let found = false;
    return transact('readwrite', (store) => {
      store.get(id).addEventListener('success', (/** @type {any} */ e) => {
        const v = asOutbox(e.target.result);
        if (!v || v.state !== 'held') return;
        found = true;
        store.delete(id);
      });
    }, () => /** @type {'yes' | 'no' | 'failed'} */ (found ? 'yes' : 'no'), /** @type {'yes' | 'no' | 'failed'} */ ('failed'));
  });
  return res === 'yes';
}

/**
 * Cancel a waiting record: deleted if the site cannot have it, else cancelling with its body gone. An atSite record (or
 * one still sending under `claim`, see heldAtSite) goes to cancelling.
 * @param {string} id
 * @param {string} [claim]
 * @returns {Promise<'deleted' | 'cancelling' | false>}
 */
export async function outboxCancel(id, claim) {
  if (!idOk(id) || (claim !== undefined && !textOf(claim, CLAIM_MAX))) return false;
  const res = await twice(() => {
    /** @type {'deleted' | 'cancelling' | 'no'} */
    let did = 'no';
    return transact('readwrite', (store) => {
      store.get(id).addEventListener('success', (/** @type {any} */ e) => {
        const r = e.target.result;
        if (!isOutbox(r) || (r.state !== 'waiting' && !heldAtSite(r, claim))) return;
        if (r.state === 'waiting' && !mayHaveGone(r)) {
          store.delete(id);
          did = 'deleted';
        } else {
          store.put({ ...withoutNow(r), state: 'cancelling', body: null, claim: null, claimAt: null });
          did = 'cancelling';
        }
      });
    }, () => /** @type {'deleted' | 'cancelling' | 'no' | 'failed'} */ (did), /** @type {'deleted' | 'cancelling' | 'no' | 'failed'} */ ('failed'));
  });
  return res === 'deleted' || res === 'cancelling' ? res : false;
}

/**
 * One write over a record held at the site (see heldAtSite), a failed transaction tried once more. `true` only if
 * there was one and the write committed.
 * @param {string} id
 * @param {string | undefined} claim
 * @param {(store: any, r: OutboxRecord) => void} write
 * @returns {Promise<boolean>}
 */
async function changeAtSite(id, claim, write) {
  if (!idOk(id) || (claim !== undefined && !textOf(claim, CLAIM_MAX))) return false;
  const res = await twice(() => {
    let found = false;
    return transact('readwrite', (store) => {
      store.get(id).addEventListener('success', (/** @type {any} */ e) => {
        const r = e.target.result;
        if (!heldAtSite(r, claim)) return;
        found = true;
        write(store, r);
      });
    }, () => /** @type {'yes' | 'no' | 'failed'} */ (found ? 'yes' : 'no'), /** @type {'yes' | 'no' | 'failed'} */ ('failed'));
  });
  return res === 'yes';
}

/**
 * The record held at the site gets or loses `now: true`. `true` only if it was there, `'already'` where the mark to be
 * put stood there before: another tab's call may be out.
 * @param {string} id
 * @param {boolean} on
 * @param {string} [claim]
 * @returns {Promise<boolean | 'already'>}
 */
export async function outboxNow(id, on, claim) {
  if (on !== true && on !== false) return false;
  let stood = false;
  const ok = await changeAtSite(id, claim, (store, r) => {
    stood = on && r.now === true;
    store.put(on ? { ...r, now: true } : withoutNow(r));
  });
  return ok && stood ? 'already' : ok;
}

/**
 * The site let the answer go: a released marker takes the record's place, and the markers are capped as a dismiss
 * caps them.
 * @param {string} id
 * @param {number} at
 * @param {string} [claim]
 * @returns {Promise<boolean>}
 */
export async function outboxReleased(id, at, claim) {
  if (!(typeof at === 'number' && Number.isSafeInteger(at))) return false;
  return changeAtSite(id, claim, (store) => {
    store.put({ id, state: 'released', at });
    capMarkers(store, id);
  });
}

/** The reason of a refusal that came once the site had said it held the answer. No word of the site's own has a space. */
export const ONCE_HELD = 'unstored, once held';

/**
 * The site does not hold the answer after all: it is refused, with the reason ONCE_HELD.
 * @param {string} id
 * @param {string} [claim]
 * @returns {Promise<boolean>}
 */
export async function outboxUnstored(id, claim) {
  return changeAtSite(id, claim, (store, r) => store.put({ ...withoutNow(r), state: 'refused', body: null, claim: null, claimAt: null, reason: ONCE_HELD }));
}

/**
 * Takes an answer back, whatever its record says: one that no send has taken is deleted, and any other becomes
 * cancelling, its body and claim gone, so no page can send it again. With no record any more, the answer ended a moment
 * ago, here or in another tab: `whole` is put in its place, so the Undo outlives the page. One that a withdraw has
 * taken back already counts as deleted. One the site let go before its wait ended, or did not hold after all, has ended
 * by the site's own word: that stays.
 * @param {OutboxRecord} whole the answer as a cancelling record
 * @returns {Promise<'deleted' | 'cancelling' | 'released' | false>}
 */
export async function outboxTakeBack(whole) {
  if (!isOutbox(whole) || whole.state !== 'cancelling') return false;
  const res = await twice(() => {
    /** @type {'deleted' | 'cancelling' | 'released' | 'no'} */
    let did = 'no';
    return transact('readwrite', (store) => {
      store.get(whole.id).addEventListener('success', (/** @type {any} */ e) => {
        const found = e.target.result;
        const r = found === undefined ? whole : asOutbox(found);
        if (isWithdrawn(found)) did = 'deleted';
        else if (isReleased(found)) did = 'released';
        else if (r === null || r.reason === ONCE_HELD) return;
        else if (r.state === 'held' || (r.state === 'waiting' && !mayHaveGone(r))) {
          store.delete(whole.id);
          did = 'deleted';
        } else {
          store.put({ ...withoutNow(r), state: 'cancelling', body: null, claim: null, claimAt: null, reason: null });
          did = 'cancelling';
        }
      });
    }, () => /** @type {'deleted' | 'cancelling' | 'released' | 'no' | 'failed'} */ (did), /** @type {'deleted' | 'cancelling' | 'released' | 'no' | 'failed'} */ ('failed'));
  });
  return res === 'deleted' || res === 'cancelling' || res === 'released' ? res : false;
}

/**
 * The marker-only cap, inside the transaction that has just put the marker `id`: as a hold's, every record counts, and
 * only the oldest other markers the cap may prune (see `prunable`) go. The new marker never trims itself.
 * @param {any} store
 * @param {string} id
 * @returns {void}
 */
function capMarkers(store, id) {
  store.getAll().addEventListener('success', (/** @type {any} */ e2) => {
    /** @type {any[]} */
    const all = Array.isArray(e2.target.result) ? e2.target.result : [];
    /** @type {{ id: string, at: number }[]} */
    const markers = [];
    for (const x of all) if (prunable(x) && x.id !== id) markers.push({ id: x.id, at: x.at });
    const count = all.filter((/** @type {any} */ x) => x && typeof x.id === 'string' && x.id !== id).length + 1;
    if (count > OWN_LIST_MAX) {
      markers.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
      for (const m of markers.slice(0, count - OWN_LIST_MAX)) store.delete(m.id);
    }
  });
}

/**
 * Delete a cancelling record. `true` only if there was one. With `withdrawnAt` (the withdraw answered `withdrawn`), a
 * withdrawn marker takes its place in the same transaction, so neither lands without the other, and the markers are
 * capped as a dismiss caps them.
 * @param {string} id
 * @param {number} [withdrawnAt]
 * @returns {Promise<boolean>}
 */
export async function outboxCancelDone(id, withdrawnAt) {
  if (!idOk(id)) return false;
  if (withdrawnAt !== undefined && !(typeof withdrawnAt === 'number' && Number.isSafeInteger(withdrawnAt))) return false;
  let found = false;
  return transact('readwrite', (store) => {
    store.get(id).addEventListener('success', (/** @type {any} */ e) => {
      const r = e.target.result;
      if (!isOutbox(r) || r.state !== 'cancelling') return;
      found = true;
      store.delete(id);
      if (withdrawnAt !== undefined) {
        store.put({ id, state: 'withdrawn', at: withdrawnAt });
        capMarkers(store, id);
      }
    });
  }, () => found, false);
}

/**
 * Dismiss a refused record, or mark an unknown id (a Worker receipt) as dismissed; a released marker becomes a
 * dismissed one, so that a refusal by the Mac can still be dismissed. So does a refusal of an answer the site had held:
 * another tab may still hold it there, and must not read it as Sent. Anything else stays as it is.
 * @param {string} id
 * @param {number} now
 * @returns {Promise<boolean>}
 */
export async function outboxDismiss(id, now) {
  if (!idOk(id) || typeof now !== 'number' || !Number.isSafeInteger(now)) return false;
  let acted = false;
  return transact('readwrite', (store) => {
    store.get(id).addEventListener('success', (/** @type {any} */ e) => {
      const r = e.target.result;
      if (r === undefined || isReleased(r) || (isOutbox(r) && r.reason === ONCE_HELD)) {
        store.put({ id, state: 'dismissed', at: now });
        acted = true;
        capMarkers(store, id);
      } else if (isOutbox(r) && r.state === 'refused') {
        store.delete(id);
        acted = true;
      }
    });
  }, () => acted, false);
}

/** @typedef {OutboxRecord | DismissedRecord | WithdrawnRecord | ReleasedRecord} OutboxEntry */

/** The stored records as read: each marker (dismissed, withdrawn or released) as it is, each outbox record normalised, the rest skipped. @param {unknown} all @returns {OutboxEntry[]} */
function normalised(all) {
  /** @type {OutboxEntry[]} */
  const out = [];
  for (const r of Array.isArray(all) ? all : []) {
    if (isMarker(r)) out.push(r);
    else {
      const v = asOutbox(r);
      if (v) out.push(v);
    }
  }
  return out;
}

/** Every valid outbox record and marker; an old-shape record is normalised; the rest are skipped. @returns {Promise<OutboxEntry[]>} */
export async function outboxAll() {
  /** @type {unknown} */
  let all = [];
  return transact('readonly', (store) => {
    store.getAll().addEventListener('success', (/** @type {any} */ e) => {
      all = e.target.result;
    });
  }, () => normalised(all), /** @type {OutboxEntry[]} */ ([]));
}

/**
 * Every valid outbox record and marker, read like outboxAll, but a failed transaction is tried once more and then
 * gives `null`, so a failed read is never taken for an empty store.
 * @returns {Promise<OutboxEntry[] | null>}
 */
export async function outboxRead() {
  /** @type {OutboxEntry[] | null} */
  const none = null;
  const attempt = () => {
    /** @type {unknown} */
    let all = [];
    return transact('readonly', (store) => {
      store.getAll().addEventListener('success', (/** @type {any} */ e) => {
        all = e.target.result;
      });
    }, () => normalised(all), none);
  };
  const first = await attempt();
  return first === null ? attempt() : first;
}

// The device key: made in the window, not extractable, kept only in its own database once the switch has
// certified it. Callers get a `sign(text)` function, never the private key. The database is its own, opened on each
// call through `factory()` and closed when the call is done, so no connection outlives a test's factory swap.

import { CERT_TIME_RE, PUBLIC_KEY_RE, base64urlEncode } from './contract.js';

export const DEVICE_DB = 'answering-device';
const DEVICE_VERSION = 1;
const DEVICE_STORE = 'device';
const DEVICE_KEY = 'current';
const DEVICE_FIELDS = ['privateKey', 'publicKey', 'from'];
const ECDSA_P256 = { name: 'ECDSA', namedCurve: 'P-256' };
const ECDSA_SHA256 = { name: 'ECDSA', hash: 'SHA-256' };

/** This call's own connection to the device database; `null` when there is none to be had. @returns {Promise<any>} */
function openDevice() {
  return new Promise((resolve) => {
    try {
      const f = factory();
      if (!f) {
        resolve(null);
        return;
      }
      const req = f.open(dbName(DEVICE_DB), DEVICE_VERSION);
      req.addEventListener('upgradeneeded', () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(DEVICE_STORE)) db.createObjectStore(DEVICE_STORE);
        } catch {
          // the open then fails or the store is missing, and the call says failed
        }
      });
      req.addEventListener('success', () => resolve(req.result));
      req.addEventListener('error', () => resolve(null));
    } catch {
      resolve(null);
    }
  });
}

/**
 * One transaction on the device store, on a connection opened for this call and closed when it settles.
 * @template T
 * @param {'readonly' | 'readwrite'} mode
 * @param {(store: any) => void} body
 * @param {() => T} result
 * @param {T} failed
 * @returns {Promise<T>}
 */
async function deviceTransact(mode, body, result, failed) {
  const db = await openDevice();
  if (!db) return failed;
  /** @type {Promise<T>} */
  const done = new Promise((resolve) => {
    /** @type {any} */
    let tx;
    try {
      tx = mode === 'readwrite' ? db.transaction(DEVICE_STORE, mode, { durability: 'strict' }) : db.transaction(DEVICE_STORE, mode);
      tx.addEventListener('complete', () => {
        try {
          resolve(result());
        } catch {
          resolve(failed);
        }
      });
      tx.addEventListener('error', () => resolve(failed));
      tx.addEventListener('abort', () => resolve(failed));
      body(tx.objectStore(DEVICE_STORE));
    } catch {
      try {
        if (tx) tx.abort();
      } catch {
        // already finished
      }
      resolve(failed);
    }
  });
  try {
    return await done;
  } finally {
    try {
      db.close();
    } catch {
      // a connection that will not close is left to the browser
    }
  }
}

/**
 * The stored record's privateKey, as far as can be told from the outside: a non-extractable ECDSA private key.
 * @param {unknown} k
 * @returns {boolean}
 */
function isDevicePrivateKey(k) {
  if (!k || typeof k !== 'object') return false;
  const o = /** @type {any} */ (k);
  return o.type === 'private' && o.extractable === false && !!o.algorithm && o.algorithm.name === 'ECDSA' && Array.isArray(o.usages) && o.usages.includes('sign');
}

/**
 * Make the pair, `extractable` false. Nothing is stored until `keep` is called with the switch's `from`.
 * @returns {Promise<{ publicKey: string, keep(from: string): Promise<boolean> } | null>}
 */
export async function deviceKeyMake() {
  try {
    const pair = await crypto.subtle.generateKey(ECDSA_P256, false, ['sign']);
    const publicKey = base64urlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
    if (!PUBLIC_KEY_RE.test(publicKey)) return null;
    const privateKey = pair.privateKey;
    return {
      publicKey,
      keep: async (from) => {
        if (typeof from !== 'string' || !CERT_TIME_RE.test(from)) return false;
        return deviceTransact('readwrite', (store) => {
          store.put({ privateKey, publicKey, from }, DEVICE_KEY);
        }, () => true, false);
      },
    };
  } catch {
    return null;
  }
}

/**
 * The kept record, shape-checked, with a `sign` that gives the 64-byte signature over the text's UTF-8 as base64url.
 * `null` for no record, a misshapen one, or any failure.
 * @returns {Promise<{ publicKey: string, from: string, sign(text: string): Promise<string> } | null>}
 */
export async function deviceKeyGet() {
  try {
    /** @type {unknown} */
    let record;
    const read = await deviceTransact('readonly', (store) => {
      const req = store.get(DEVICE_KEY);
      req.addEventListener('success', () => {
        record = req.result;
      });
    }, () => true, false);
    if (!read || !record || typeof record !== 'object' || Array.isArray(record)) return null;
    const o = /** @type {Record<string, unknown>} */ (record);
    const keys = Object.keys(o);
    if (keys.length !== DEVICE_FIELDS.length || !keys.every((k) => DEVICE_FIELDS.includes(k))) return null;
    const { privateKey, publicKey, from } = o;
    if (typeof publicKey !== 'string' || !PUBLIC_KEY_RE.test(publicKey)) return null;
    if (typeof from !== 'string' || !CERT_TIME_RE.test(from)) return null;
    if (!isDevicePrivateKey(privateKey)) return null;
    const key = /** @type {CryptoKey} */ (privateKey);
    return {
      publicKey,
      from,
      sign: async (text) => base64urlEncode(new Uint8Array(await crypto.subtle.sign(ECDSA_SHA256, key, new TextEncoder().encode(String(text))))),
    };
  } catch {
    return null;
  }
}

/**
 * Delete the record: `true` once the transaction has completed, whether or not it was there. Given a `from`, the
 * record is deleted only when its own `from` is that one, read and deleted in one transaction: every window of the
 * site shares the one record, so a window ending its own key never deletes a newer one another window kept (R34).
 * @param {string} [from]
 * @returns {Promise<boolean>}
 */
export async function deviceKeyDelete(from) {
  try {
    return await deviceTransact('readwrite', (store) => {
      if (from === undefined) {
        store.delete(DEVICE_KEY);
        return;
      }
      const req = store.get(DEVICE_KEY);
      req.addEventListener('success', () => {
        const r = req.result;
        if (r && typeof r === 'object' && r.from === from) store.delete(DEVICE_KEY);
      });
    }, () => true, false);
  } catch {
    return false;
  }
}
