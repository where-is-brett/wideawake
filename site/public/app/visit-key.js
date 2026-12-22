// @ts-check
// The visit key: the session key is made here, held in this module's own scope, and never leaves it.
// It is non-extractable, never stored and never sent; only its public half goes to the site.

import { ANSWER_ID_RE, CERT_TIME_RE, HEX64_RE, PUBLIC_KEY_RE, RAW_SIGNATURE_RE, answerMessage, base64urlEncode, certJson, certTimesOk, challengeOfJson, requestMessage } from './contract.js';
import { answeringChanged } from './view-confirm.js';
import { WRITE_TIMEOUT_MS } from './write.js';

/** @typedef {import('./router.js').Fetcher} Fetcher */
/** @typedef {(path: string, body: object) => Promise<{ status: number, body: unknown }>} Post */
/** @typedef {{ session: string, mode: 'on' | 'off', from: string, until: string }} Prepared */

export const FROM_SKEW_MS = 300_000;
export const PREPARED_MAX_MS = 600_000;
export const GET_TIMEOUT_MS = 60_000;

/**
 * @param {Uint8Array} bytes
 * @returns {Promise<Uint8Array>}
 */
export async function pageSha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', /** @type {BufferSource} */ (bytes)));
}

/**
 * A POST of JSON to the site, with the same init as the page's writes.
 * It rejects on a network failure or a timeout; a body that is not JSON is `null`.
 * @param {Fetcher} fetcher
 * @returns {Post}
 */
export function makePost(fetcher) {
  return async (path, body) => {
    const controller = new AbortController();
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('timeout'));
      }, WRITE_TIMEOUT_MS);
    });
    try {
      const res = await Promise.race([
        fetcher(path, {
          method: 'POST',
          credentials: 'same-origin',
          mode: 'same-origin',
          redirect: 'manual',
          // WebKit gives a non-GET the origin "null" under the site's no-referrer policy; same-origin keeps the real one.
          referrerPolicy: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        }),
        timeout,
      ]);
      const parsed = await Promise.race([res.json().catch(() => null), timeout]);
      return { status: res.status, body: parsed };
    } finally {
      clearTimeout(timer);
    }
  };
}

/** @type {'on' | 'off' | null} */
let notedMode = null;
/** @type {string | null} */
let notedProject = null;
/** The trusted key's fingerprint the last well-formed state carried, or null when it carried none. @type {string | null} */
let notedKey = null;
/** @typedef {{ pair: CryptoKeyPair, publicKey: string, challenge: Uint8Array | null, rpId: string, mode: 'on' | 'off', at: number, post: Post, project: string, session: string, from: string, until: string, keyAt: string | null }} Pending */
/** @type {WeakMap<object, Pending>} */
let pending = new WeakMap();
/** The latest token `prepare` gave that is still in `pending`; cleared wherever a token leaves it. @type {object | null} */
let latest = null;

/** Takes a token out of `pending`, and forgets it as the latest. @param {object} token */
function forget(token) {
  pending.delete(token);
  if (latest === token) latest = null;
}
/** The one held session: its key is the non-extractable private half, and it is never exported. `keyAt` is the answer key's fingerprint the page had noted when the session was prepared. @type {{ session: string, mode: 'on' | 'off', from: string, until: string, key: CryptoKey, keyAt: string | null } | null} */
let held = null;
/** The one timer of an on session, set at its start for the time left to its until. @type {ReturnType<typeof setTimeout> | null} */
let untilTimer = null;
/** Raised by each drop: an await that spans a drop is thrown away. */
let epoch = 0;
/** @type {{ mode: 'on' | 'off', reason: string } | null} */
let dropped = null;
/** @type {(() => void) | null} */
let watcher = null;
/** @type {((cert: string) => Promise<{ deviceKey: string, deviceSignature: string } | null>) | null} */
let offStarter = null;
/** @typedef {(current: { session: string, mode: 'on' | 'off', from: string, until: string }, keyAt: string | null) => string | null} DropCheck */
/** Asked before a prepare begins a row and before a start asks for Face ID: a reason means the seen state calls for a drop. @type {DropCheck | null} */
let dropCheck = null;
/** Whether the last prepare that asked the checker was refused by it. */
let refusedByCheck = false;

/** The session a prepare would ask the checker about now. */
function nextCurrent() {
  return { session: '', mode: notedMode ?? 'on', from: new Date().toISOString(), until: '' };
}

/**
 * Records the mode and the project from a well-formed state; anything else changes nothing.
 * @param {unknown} state
 */
export function noteState(state) {
  if (!isPlain(state)) return;
  const answering = state.answering;
  if (isPlain(answering) && (answering.mode === 'on' || answering.mode === 'off')) notedMode = answering.mode;
  if (isPlain(answering)) {
    const fingerprint = isPlain(answering.trustedKey) ? answering.trustedKey.fingerprint : undefined;
    notedKey = typeof fingerprint === 'string' ? fingerprint : null;
  }
  const display = state.display;
  const project = isPlain(display) && isPlain(display.project) ? display.project.id : undefined;
  if (typeof project === 'string') notedProject = project;
}

/** @returns {'on' | 'off'} */
export function modeNow() {
  return current()?.mode ?? notedMode ?? 'on';
}

/** For tests only. */
export function resetVisitKey() {
  notedMode = null;
  notedProject = null;
  notedKey = null;
  pending = new WeakMap();
  latest = null;
  epoch++;
  held = null;
  clearUntilTimer();
  dropped = null;
  watcher = null;
  offStarter = null;
  dropCheck = null;
  refusedByCheck = false;
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isPlain(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * @param {Post} post
 * @returns {Promise<Prepared | { error: string }>}
 */
async function prepare(post) {
  const project = notedProject;
  const keyAt = notedKey;
  if (project === null) return { error: 'site' };
  // A state that calls for a drop begins no row: the session would only be dropped once held.
  if (dropCheck !== null) {
    refusedByCheck = dropCheck(nextCurrent(), keyAt) !== null;
    if (refusedByCheck) return { error: 'dismissed' };
  }
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  if (raw.length !== 65) return { error: 'key' };
  const publicKey = base64urlEncode(raw);
  if (!PUBLIC_KEY_RE.test(publicKey)) return { error: 'key' };

  const res = await post('/api/answering/begin', {});
  const body = res.body;
  if (res.status === 422) {
    const word = isPlain(body) ? body.error : null;
    return { error: word === 'guard' || word === 'mode' ? word : 'site' };
  }
  if (res.status !== 201 || !isPlain(body)) return { error: 'site' };
  const { session, from, until, mode, rpId } = body;
  if (typeof session !== 'string' || !ANSWER_ID_RE.test(session)) return { error: 'site' };
  if (typeof from !== 'string' || !CERT_TIME_RE.test(from)) return { error: 'site' };
  if (typeof until !== 'string') return { error: 'site' };
  if (mode !== 'on' && mode !== 'off') return { error: 'site' };
  if (mode === 'off' ? until !== '-' : !CERT_TIME_RE.test(until)) return { error: 'site' };
  if (!certTimesOk({ mode, from, until })) return { error: 'site' };
  // S3: a begin whose mode is not the noted mode prepares nothing; the row it began is never started and lapses.
  if (mode !== modeNow()) {
    refusedByCheck = true;
    return { error: 'dismissed' };
  }
  if (rpId !== location.hostname) return { error: 'site' };
  if (Math.abs(Date.parse(from) - Date.now()) > FROM_SKEW_MS) return { error: 'clock' };

  const challenge = mode === 'on' ? await challengeOfJson(certJson({ session, project, mode: 'on', publicKey, from, until }), pageSha256) : null;
  const token = Object.freeze({ session, mode, from, until });
  pending.set(token, { pair, publicKey, challenge, rpId, mode, at: Date.now(), post, project, session, from, until, keyAt });
  latest = token;
  return token;
}

/** The word of a 409 or 422 answer, when it has the shape of one. @param {unknown} body */
function wordOf(body) {
  const word = isPlain(body) ? body.error : null;
  return typeof word === 'string' && /^[a-z-]{1,32}$/.test(word) ? word : 'site';
}

/** @param {unknown} buf @returns {string | null} */
function b64Of(buf) {
  if (ArrayBuffer.isView(buf)) return base64urlEncode(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  if (Object.prototype.toString.call(buf) === '[object ArrayBuffer]') return base64urlEncode(new Uint8Array(/** @type {ArrayBuffer} */ (buf)));
  return null;
}

/**
 * Holds the session a 204 started, unless a drop came while the answer was awaited.
 * @param {Pending} entry
 * @param {number} at the epoch when start was called
 * @returns {{ error?: string }}
 */
function hold(entry, at) {
  if (epoch !== at) return { error: 'dismissed' };
  if (held !== null) drop('replaced');
  held = { session: entry.session, mode: entry.mode, from: entry.from, until: entry.until, key: entry.pair.privateKey, keyAt: entry.keyAt };
  dropped = null;
  // An off session has no until, so it sets no timer.
  if (entry.mode === 'on') {
    const held0 = held;
    untilTimer = setTimeout(() => {
      untilTimer = null;
      if (held !== held0) return;
      drop('until');
      answeringChanged();
    }, Date.parse(entry.until) - Date.now());
  }
  runWatcher();
  if (held === null) return { error: 'dismissed' };
  return {};
}

function clearUntilTimer() {
  if (untilTimer !== null) clearTimeout(untilTimer);
  untilTimer = null;
}

// A page that goes away, or comes back from the back-forward cache, is a new visit: the session is dropped.
window.addEventListener('pagehide', () => {
  drop('pagehide');
});
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  drop('pageshow');
  setTimeout(answeringChanged, 0);
});

function runWatcher() {
  try {
    if (watcher !== null) watcher();
  } catch {
    // a watcher never breaks the key
  }
}

/** The post-assertion half of an on start. @param {Pending} entry @param {Promise<any>} got @param {number} at */
async function finishOn(entry, got, at) {
  let cred;
  try {
    cred = await got;
  } catch (e) {
    const name = isPlain(e) || e instanceof Error ? /** @type {{ name?: unknown }} */ (e).name : '';
    return { error: name === 'NotAllowedError' || name === 'AbortError' ? 'dismissed' : 'passkey' };
  }
  if (epoch !== at) return { error: 'dismissed' };
  const r = isPlain(cred) && isPlain(cred.response) ? cred.response : null;
  const authenticatorData = r === null ? null : b64Of(r.authenticatorData);
  const clientDataJSON = r === null ? null : b64Of(r.clientDataJSON);
  const signature = r === null ? null : b64Of(r.signature);
  if (authenticatorData === null || clientDataJSON === null || signature === null) return { error: 'passkey' };
  const res = await entry.post('/api/answering/start', { session: entry.session, publicKey: entry.publicKey, authenticatorData, clientDataJSON, signature });
  if (epoch !== at) return { error: 'dismissed' };
  if (res.status === 204) return hold(entry, at);
  return { error: res.status === 409 || res.status === 422 ? wordOf(res.body) : 'site' };
}

/** An off start: no prompt; the registered starter signs, and this module posts and holds. @param {Pending} entry @param {number} at */
async function finishOff(entry, at) {
  const starter = offStarter;
  if (starter === null) return { error: 'dismissed' };
  const { session, project, publicKey, from } = entry;
  if (!ANSWER_ID_RE.test(session) || typeof project !== 'string' || !PUBLIC_KEY_RE.test(publicKey) || !CERT_TIME_RE.test(from)) return { error: 'site' };
  let result;
  try {
    result = await starter(certJson({ session, project, mode: 'off', publicKey, from, until: '-' }));
  } catch {
    return { error: 'dismissed' };
  }
  if (epoch !== at) return { error: 'dismissed' };
  if (!isPlain(result) || typeof result.deviceKey !== 'string' || typeof result.deviceSignature !== 'string') return { error: 'dismissed' };
  const { deviceKey, deviceSignature } = result;
  if (!PUBLIC_KEY_RE.test(deviceKey) || !RAW_SIGNATURE_RE.test(deviceSignature)) return { error: 'dismissed' };
  const res = await entry.post('/api/answering/start', { session, publicKey, deviceKey, deviceSignature });
  if (epoch !== at) return { error: 'dismissed' };
  if (res.status === 204) return hold(entry, at);
  if (res.status === 403) return { error: 'device-key' };
  return { error: res.status === 409 || res.status === 422 ? wordOf(res.body) : 'site' };
}

/**
 * Starts the prepared session. Not async: for an on token the prompt is asked in the caller's own tap.
 * @param {object} prepared
 * @param {any} credentials
 * @returns {Promise<{ error?: string }>}
 */
function start(prepared, credentials) {
  const entry = typeof prepared === 'object' && prepared !== null ? pending.get(prepared) : undefined;
  if (entry === undefined) return Promise.resolve({ error: 'used' });
  const aged = Date.now() - entry.at > PREPARED_MAX_MS;
  if (aged) {
    forget(prepared);
    return Promise.resolve({ error: 'stale' });
  }
  // A state seen since the prepare that calls for a drop asks for no Face ID; the begun row is ended, and nothing awaits that.
  if (dropCheck !== null && dropCheck({ session: entry.session, mode: entry.mode, from: entry.from, until: entry.until }, entry.keyAt) !== null) {
    forget(prepared);
    entry.post('/api/answering/stop', { session: entry.session }).catch(() => {});
    return Promise.resolve({ error: 'dismissed' });
  }
  const at = epoch;
  if (entry.mode === 'off') {
    forget(prepared);
    return finishOff(entry, at);
  }
  /** @type {Promise<any>} */
  let got;
  try {
    got = credentials.get({ publicKey: { challenge: entry.challenge, rpId: entry.rpId, userVerification: 'required', timeout: GET_TIMEOUT_MS } });
  } catch {
    got = Promise.reject(new Error('passkey'));
  }
  forget(prepared);
  return finishOn(entry, got, at);
}

/**
 * @param {string} hash
 * @returns {Promise<string>}
 */
async function sign(hash) {
  const h = held;
  if (h === null) throw new Error('no session');
  if (typeof hash !== 'string' || !HEX64_RE.test(hash)) throw new Error('bad hash');
  if (!ANSWER_ID_RE.test(h.session)) throw new Error('bad session');
  if (expired(h)) {
    expire();
    throw new Error('session ended');
  }
  const at = epoch;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, h.key, new TextEncoder().encode(answerMessage(h.session, hash)));
  if (epoch !== at || held !== h) throw new Error('session dropped');
  const text = base64urlEncode(new Uint8Array(sig));
  if (!RAW_SIGNATURE_RE.test(text)) throw new Error('bad signature');
  return text;
}

/**
 * The `Wideawake-Session` header value for a request, or null with no held session or when a drop came during the sign.
 * @param {string} method
 * @param {string} pathAndQuery
 * @param {Uint8Array} body
 * @returns {Promise<string | null>}
 */
async function signRequest(method, pathAndQuery, body) {
  const h = held;
  if (h === null) return null;
  if (expired(h)) {
    expire();
    return null;
  }
  const at = epoch;
  const bodyHash = body.length === 0 ? '-' : base64urlEncode(await pageSha256(body));
  const t = String(Date.now());
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, h.key, new TextEncoder().encode(requestMessage(h.session, t, method, pathAndQuery, bodyHash)));
  if (epoch !== at || held !== h) return null;
  const text = base64urlEncode(new Uint8Array(sig));
  if (!RAW_SIGNATURE_RE.test(text)) return null;
  return `${h.session}.${t}.${text}`;
}

/** @type {Set<(reason: string) => void>} */
const dropListeners = new Set();

/**
 * Called synchronously when a held session is dropped, after the key is cleared. A drop with nothing held calls no one.
 * @param {(reason: string) => void} listener
 * @returns {() => void}
 */
function onDrop(listener) {
  dropListeners.add(listener);
  return () => {
    dropListeners.delete(listener);
  };
}

/** @param {{ mode: 'on' | 'off', until: string }} h */
function expired(h) {
  return h.mode === 'on' && Date.now() >= Date.parse(h.until);
}

/** A session at its until: dropped, and the redraw queued so it never runs inside the caller. */
function expire() {
  drop('until');
  setTimeout(answeringChanged, 0);
}

/** @param {string} reason */
function drop(reason) {
  epoch++;
  clearUntilTimer();
  if (held === null) return;
  dropped = { mode: held.mode, reason };
  held = null;
  runWatcher();
  for (const listener of [...dropListeners]) {
    try {
      listener(reason);
    } catch {
      // a listener never breaks a drop
    }
  }
}

/** @returns {{ session: string, mode: 'on' | 'off', from: string, until: string } | null} */
function current() {
  if (held !== null && expired(held)) expire();
  if (held === null) return null;
  return Object.freeze({ session: held.session, mode: held.mode, from: held.from, until: held.until });
}

/** The answer key's fingerprint the page had noted when the held session was prepared; null when none is held or none was noted. @returns {string | null} */
export function keyAtStart() {
  if (held !== null && expired(held)) expire();
  return held === null ? null : held.keyAt;
}

/** @returns {'on' | 'off' | null} */
export function closedMode() {
  return dropped === null || dropped.reason === 'switch' ? null : dropped.mode;
}

/** @param {(() => void) | null} fn */
export function watchSession(fn) {
  watcher = fn;
}

/** One checker; a later call replaces it, and null takes it away. @param {DropCheck | null} fn */
export function useDropCheck(fn) {
  dropCheck = fn;
}

/**
 * True once when the last prepare was refused by the checker and the checker now allows one: the flip from refuse to allow.
 * It clears the mark, so a later call gives false until a prepare is refused again.
 * @returns {boolean}
 */
export function refusalLifted() {
  if (!refusedByCheck || dropCheck === null) return false;
  if (dropCheck(nextCurrent(), notedKey) !== null) return false;
  refusedByCheck = false;
  return true;
}

/**
 * Whether the registered drop check refuses a prepared token now, asked as `start` asks it (P4). With no token, the latest one `prepare` gave
 * that is still pending. False for no check, no entry or no reason. Writes nothing, posts nothing, never throws.
 * @param {object} [token]
 * @returns {boolean}
 */
export function preparedRefused(token) {
  try {
    const key = token === undefined ? latest : token;
    const entry = typeof key === 'object' && key !== null ? pending.get(key) : undefined;
    if (entry === undefined || dropCheck === null) return false;
    return dropCheck({ session: entry.session, mode: entry.mode, from: entry.from, until: entry.until }, entry.keyAt) !== null;
  } catch {
    return false;
  }
}

/** @param {((cert: string) => Promise<{ deviceKey: string, deviceSignature: string } | null>) | null} fn */
export function useOffStart(fn) {
  offStarter = fn;
}

export const VisitKey = Object.freeze({ prepare, start, sign, signRequest, onDrop, drop, current });
