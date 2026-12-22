// @ts-check
// The Undo send screen at #/undo: the four waits, the current one ticked. A longer choice is one call. A shorter one
// needs their Face ID: while the screen is shown the page holds one pending row for each shorter choice (begun when the
// screen opens, renewed on the switch's cadence, none begun on a hidden page), so the prompt is asked straight from the
// tap and Safari keeps the gesture. Nothing here holds a key.

import {
  ANSWER_ID_RE, ASSERTION_FAILS, CERT_TIME_RE, SWITCH_PENDING_MS, WAIT_SECONDS, base64urlEncode, challengeOfJson, waitJson,
} from './contract.js';
import { heldInMinute } from './answer.js';
import { h, nothingHere } from './h.js';
import { undoWaitOf } from './model.js';
import { showFace, tapOk } from './view-confirm.js';
import { SWITCH_MARGIN_MS, WHY } from './view-switch.js';
import { GET_TIMEOUT_MS } from './visit-key.js';

/** @typedef {import('./model.js').State} State */
/** @typedef {0 | 10 | 30 | 60} Wait */
/** @typedef {'check' | 'used' | 'unavailable' | 'refused'} Why */
/**
 * @typedef {{
 *   post: (path: string, body: object) => Promise<{ status: number, body: unknown }>,
 *   sha256: (bytes: Uint8Array) => Promise<Uint8Array>,
 *   credentials: { get(o: object): Promise<any> },
 * }} UndoDeps
 */
/** @typedef {{ at: number, id: string, from: string, seconds: Wait, challenge: Uint8Array, rpId: string }} Row */

export const UNDO_ROW = 'Undo send';
export const UNDO_TITLE = 'Undo send';
export const BACK_TO_SETTINGS = 'Settings';
export const UNDO_BUSY = 'An answer is still in its Undo wait. Try again in a minute.';
export const UNDO_STALE = 'The setting changed elsewhere. Look again.';
export const UNDO_LABEL = Object.freeze({ 0: 'Off', 10: '10 seconds', 30: '30 seconds', 60: '60 seconds' });

const BEGIN_PATH = '/api/answering/wait/begin';
const USE_PATH = '/api/answering/wait';
const RENEW_MS = SWITCH_PENDING_MS - 2 * SWITCH_MARGIN_MS;
const USABLE_MS = SWITCH_PENDING_MS - SWITCH_MARGIN_MS;

/** @type {UndoDeps | null} */
let deps = null;
/** @type {{ state: State, page: HTMLElement, list: HTMLElement, lines: HTMLElement, actions: any } | null} */
let current = null;
/** The pending rows, by the seconds each would set. @type {Map<number, Row>} */
const rows = new Map();
/** The begins in flight, each as the shown wait and the choice, `from/seconds`. @type {Set<string>} */
const asking = new Set();
/** Why the last begin for each choice gave no row, for a tap that finds none. @type {Map<number, Why>} */
const refusals = new Map();
/** When each choice's begin was last asked, answered or not, so a failure is asked again on the same cadence as a success. @type {Map<number, number>} */
const tried = new Map();
let epoch = 0;
let busy = false;
let listening = false;
/**
 * The shown wait a begin found stale, or null. While the wait drawn is this one, no begin is made, through any number of
 * draws (a state read that failed draws the old state again). It lifts when a wait that differs is drawn, or when the
 * screen is opened again.
 * @type {Wait | null}
 */
let staleFrom = null;
/**
 * The state drawn when a begin answered 422 guard (the site could not read its wait), or null. While that state is the
 * one drawn, no begin, pre-begin or renewal is made, however often it is drawn again or the screen reopened with it. The
 * guard asks one state read; any read that succeeds lifts it (`undoStateRead`), redrawn or not.
 * @type {State | null}
 */
let guardedOn = null;
/** @type {string | null} */
let line = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let renewTimer = null;

/** @param {unknown} v @returns {v is Record<string, any>} */
const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/** @param {unknown} v @returns {v is Function} */
const isFn = (v) => typeof v === 'function';

/** @param {unknown} d @returns {d is UndoDeps} */
function plugOk(d) {
  return isPlain(d) && isFn(d.post) && isFn(d.sha256) && isPlain(d.credentials) && isFn(d.credentials.get);
}

/** Keeps the plug when it is whole; anything else, and null, unplugs. @param {UndoDeps | null} next */
export function plugUndo(next) {
  if (plugOk(next)) {
    // Rows begun through other calls belong to another site: they are forgotten.
    if (deps !== next) {
      clearAll();
      guardedOn = null;
    }
    deps = next;
    if (!listening) {
      document.addEventListener('visibilitychange', visibilityChanged);
      listening = true;
    }
    return;
  }
  deps = null;
  clearAll();
  guardedOn = null;
  if (listening) {
    document.removeEventListener('visibilitychange', visibilityChanged);
    listening = false;
  }
}

function clearTimer() {
  if (renewTimer !== null) clearTimeout(renewTimer);
  renewTimer = null;
}

function clearAll() {
  epoch += 1;
  clearTimer();
  rows.clear();
  asking.clear();
  refusals.clear();
  tried.clear();
  staleFrom = null;
  current = null;
  busy = false;
  line = null;
}

/** Tests only: forgets the screen, the rows, the line and the timer; the plug stays. */
export function resetUndoState() {
  clearAll();
  guardedOn = null;
}

/** Whether a failed wait read halts the begins on the state drawn now. @returns {boolean} */
function guarded() {
  return guardedOn !== null && current !== null && current.state === guardedOn;
}

/**
 * A begin answered 422 guard: nothing more is begun on the state it was made under, and the state is asked for once.
 * A guard for a begin made under a state no longer drawn halts nothing.
 * @param {{ status: number, body: unknown }} res @param {State} state the state the begin was made under
 */
function noteGuard(res, state) {
  if (res.status !== 422 || !isPlain(res.body) || res.body.error !== 'guard') return;
  if (current === null || current.state !== state || guardedOn === state) return;
  guardedOn = state;
  clearTimer();
  refresh();
}

/**
 * The router that drew this screen read the state: a halt for a failed wait read lifts, even when nothing is redrawn.
 * Nothing is begun here. A read by another router, known by its actions, lifts nothing.
 * @param {unknown} actions the reading router's actions
 */
export function undoStateRead(actions) {
  if (guardedOn === null || current === null || current.actions !== actions) return;
  guardedOn = null;
  arm();
}

function visibilityChanged() {
  if (document.visibilityState === 'visible') prepare();
}

/** Whether the screen is the one drawn now. @returns {boolean} */
function shown() {
  return current !== null && current.page.isConnected;
}

// ---- the pending rows ----

/**
 * Begins the rows the screen lacks or that are old enough to renew, one for each shorter choice. Nothing on a hidden
 * page. Never throws. The first call, as the screen is drawn, comes before the router has put it in the page.
 * @param {boolean} [first]
 */
function prepare(first = false) {
  try {
    const d = deps;
    const c = current;
    if (d === null || c === null || (!first && !shown())) return;
    if (document.visibilityState !== 'visible') return;
    const wait = undoWaitOf(c.state);
    // A wait the site found stale is not asked on again, however often the screen is drawn with it.
    if (staleFrom !== null && staleFrom === wait) return;
    // Nor after a failed wait read, until the wait has been read again.
    if (guarded()) return;
    for (const s of [...rows.keys()]) if (s >= wait) rows.delete(s);
    for (const s of [...tried.keys()]) if (s >= wait) tried.delete(s);
    for (const s of WAIT_SECONDS) {
      if (s >= wait || asking.has(wait + '/' + s)) continue;
      const row = rows.get(s);
      if (row !== undefined && Date.now() - row.at < RENEW_MS) continue;
      void ask(d, c.state, /** @type {Wait} */ (s));
    }
    arm();
  } catch {
    // never throws
  }
}

/** Arms the next renewal at the cadence from the oldest ask, whether it gave a row or not. */
function arm() {
  clearTimer();
  if (tried.size === 0 || guarded()) return;
  let oldest = Date.now();
  for (const at of tried.values()) oldest = Math.min(oldest, at);
  renewTimer = setTimeout(() => {
    renewTimer = null;
    prepare();
  }, Math.max(0, RENEW_MS - (Date.now() - oldest)));
}

/** @param {UndoDeps} d @param {State} state @param {Wait} seconds */
async function ask(d, state, seconds) {
  // Opening the screen never changes the wait: a begin made here is only ever for a choice shorter than the wait this
  // screen shows, and it carries that wait, so the site refuses it as stale when its own wait is another.
  const from = undoWaitOf(state);
  if (!(seconds < from)) return;
  const mine = epoch;
  const at = Date.now();
  const key = from + '/' + seconds;
  asking.add(key);
  tried.set(seconds, at);
  /** Why no row came, kept for a tap that finds none. @type {Why} */
  let why = 'refused';
  try {
    const project = state.display?.project?.id;
    const site = state.rpId;
    if (typeof project !== 'string' || typeof site !== 'string') return;
    const res = await d.post(BEGIN_PATH, { seconds, from });
    if (mine !== epoch) return;
    if (res.status === 404) {
      why = 'unavailable';
      return;
    }
    if (res.status === 409 && isPlain(res.body) && res.body.error === 'stale') {
      stale(from);
      return;
    }
    noteGuard(res, state);
    if (res.status !== 200 || !isPlain(res.body)) return;
    const { wait, from: rowFrom, rpId } = res.body;
    if (typeof wait !== 'string' || !ANSWER_ID_RE.test(wait) || typeof rowFrom !== 'string' || !CERT_TIME_RE.test(rowFrom) || rpId !== site) return;
    const challenge = await challengeOfJson(waitJson({ wait, project, seconds, from: rowFrom }), d.sha256);
    // A row begun for a wait no longer drawn is not this screen's.
    if (mine !== epoch || current === null || undoWaitOf(current.state) !== from) return;
    rows.set(seconds, { at, id: wait, from: rowFrom, seconds, challenge, rpId: site });
    refusals.delete(seconds);
    return;
  } catch {
    // a row not begun is asked again at the next renewal
  } finally {
    if (mine === epoch) {
      asking.delete(key);
      // What a begin made for a wait no longer drawn answers is not this screen's: it leaves the rows alone.
      if (current !== null && undoWaitOf(current.state) === from) {
        // A renewal that failed drops the aged row it would have replaced, and is recorded as a first failure is.
        if (rows.get(seconds)?.at !== at) {
          rows.delete(seconds);
          refusals.set(seconds, why);
        }
      }
      arm();
    }
  }
}

/**
 * A begin found the shown wait stale: the line is drawn, the state is asked for again, and nothing is begun on this wait
 * again (see `staleFrom`). It counts only for the wait drawn now, and once for it, however many begins answer stale.
 * @param {Wait} from the wait the begin carried
 */
function stale(from) {
  if (current === null || undoWaitOf(current.state) !== from || staleFrom === from) return;
  staleFrom = from;
  clearTimer();
  line = UNDO_STALE;
  draw();
  refresh();
}

// ---- the screen ----

/** The line for a check that did not complete, in the form of the switch's: what the value still is, then why. @param {Wait} wait @param {Why} why @returns {string} */
export function undoRefused(wait, why) {
  return `Undo send is still ${UNDO_LABEL[wait]}. ${WHY[why]}`;
}

/** Draws the choices and the line into the screen's own nodes. */
function draw() {
  const c = current;
  if (c === null) return;
  const wait = undoWaitOf(c.state);
  c.list.replaceChildren(
    ...WAIT_SECONDS.map((s) => {
      const on = s === wait;
      const row = h(
        'a',
        { class: 'role-row', role: 'button', href: '#/undo', 'data-wait': s, 'aria-pressed': on ? 'true' : 'false' },
        h('span', { class: 'row-label' }, UNDO_LABEL[s]),
        on ? h('span', { class: 'selected-mark', 'aria-hidden': 'true' }, '✓') : null,
      );
      row.addEventListener('click', (e) => {
        e.preventDefault();
        void choose(/** @type {Wait} */ (s));
      });
      // Enter follows the link's click; Space does not, so it is handled here.
      row.addEventListener('keydown', (e) => {
        if (e.key !== ' ') return;
        e.preventDefault();
        void choose(/** @type {Wait} */ (s));
      });
      return row;
    }),
  );
  c.lines.replaceChildren(...(line === null ? [] : [h('p', { class: 'screen-line' }, line)]));
  // The line comes or goes and the choices move under the principal's finger: the tap guard starts again.
  showFace(['undo', wait, busy ? 'busy' : 'ready', line ?? ''].join('|'));
}

/**
 * The Undo send screen. Nothing unless the plug is set and the state offers answering. `actions.refresh` is kept for
 * the change that went through, or the one the site says is stale.
 * @param {State} state @param {any} actions @returns {Node}
 */
export function renderUndo(state, actions) {
  if (deps === null || !isPlain(/** @type {any} */ (state)?.answering)) {
    current = null;
    return nothingHere();
  }
  const reopened = current === null || !current.page.isConnected;
  if (reopened) {
    clearAll();
  }
  const list = h('div', { class: 'card rows' });
  const lines = h('div', null);
  const page = h(
    'div',
    { class: 'list', 'data-screen': 'undo' },
    h(
      'header',
      { class: 'list-head' },
      h('a', { class: 'back role-text', href: '#/settings' }, BACK_TO_SETTINGS),
      h('h1', { class: 'list-title' }, UNDO_TITLE),
    ),
    list,
    lines,
  );
  current = { state, page, list, lines, actions };
  // A wait that differs from the one found stale lifts the halt; the same wait, drawn again, does not.
  if (staleFrom !== null && undoWaitOf(state) !== staleFrom) staleFrom = null;
  // A new state read lifts the halt of a failed wait read; the same state drawn again does not.
  if (guardedOn !== null && state !== guardedOn) guardedOn = null;
  draw();
  prepare(true);
  return page;
}

// ---- the tap ----

/** @param {unknown} buf @returns {string | null} */
function b64Of(buf) {
  if (ArrayBuffer.isView(buf)) return base64urlEncode(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  if (Object.prototype.toString.call(buf) === '[object ArrayBuffer]') return base64urlEncode(new Uint8Array(/** @type {ArrayBuffer} */ (buf)));
  return null;
}

/** The reason from a use's answer. @param {{ status: number, body: unknown }} res @returns {Why} */
function whyOf(res) {
  const word = isPlain(res.body) ? res.body.error : null;
  if (res.status === 422 && typeof word === 'string' && /** @type {readonly string[]} */ (ASSERTION_FAILS).includes(word)) return 'check';
  if (res.status === 409 && (word === 'used' || word === 'stale')) return 'used';
  if (res.status === 404) return 'unavailable';
  return 'refused';
}

/** The tap is over without a change: the screen is drawn again and the rows are looked at. @param {string | null} text */
function over(text) {
  busy = false;
  line = text;
  draw();
  prepare();
}

/** The change went through: the screen asks the page to refresh, and the new state ticks the choice. */
function done() {
  busy = false;
  line = null;
  draw();
  refresh();
}

function refresh() {
  try {
    const a = current?.actions;
    if (isPlain(a) && isFn(a.refresh)) void Promise.resolve(a.refresh()).catch(() => {});
  } catch {
    // a refresh that throws leaves the router's own line to say why
  }
}

/**
 * A tap on a choice. Its synchronous part first: with the checks passed and a row in hand for a shorter choice, the
 * Face ID prompt is asked before anything is awaited.
 * @param {Wait} to
 * @returns {Promise<void>}
 */
function choose(to) {
  const d = deps;
  const c = current;
  if (d === null || c === null || busy || !tapOk()) return Promise.resolve();
  const wait = undoWaitOf(c.state);
  if (to === wait) return Promise.resolve();
  // This page holds an answer of its own in its wait: no change is begun.
  if (heldInMinute() > 0) {
    over(UNDO_BUSY);
    return Promise.resolve();
  }
  const mine = epoch;
  if (to > wait) {
    // The site could not read its wait: nothing is begun until it has been read again.
    if (guarded()) {
      over(undoRefused(wait, 'refused'));
      return Promise.resolve();
    }
    busy = true;
    draw();
    return longer(d, c.state, to, wait, mine);
  }
  // A wait found stale is still the one drawn: nothing is begun on it, so no row can come. Say so, and look again.
  if (staleFrom !== null && staleFrom === wait) {
    over(UNDO_STALE);
    refresh();
    return Promise.resolve();
  }
  const row = rows.get(to);
  if (row === undefined || Date.now() - row.at >= USABLE_MS) {
    // A begin still in flight, or a row due for renewal, is asked again without a word; a begin that gave nothing says why.
    const why = refusals.get(to);
    if (guarded()) {
      over(undoRefused(wait, why ?? 'refused'));
      return Promise.resolve();
    }
    if (row === undefined && !asking.has(wait + '/' + to) && why !== undefined) over(undoRefused(wait, why));
    else prepare();
    return Promise.resolve();
  }
  rows.delete(to);
  /** @type {Promise<any>} */
  let pending;
  try {
    pending = Promise.resolve(d.credentials.get({ publicKey: { challenge: row.challenge, rpId: row.rpId, userVerification: 'required', timeout: GET_TIMEOUT_MS } }));
  } catch (e) {
    pending = Promise.reject(e);
  }
  busy = true;
  draw();
  return shorter(d, row, wait, pending, mine);
}

/** A longer choice: one call, no prompt. @param {UndoDeps} d @param {State} state @param {Wait} to @param {Wait} wait @param {number} mine */
async function longer(d, state, to, wait, mine) {
  /** @type {{ status: number, body: unknown }} */
  let res;
  try {
    res = await d.post(BEGIN_PATH, { seconds: to, from: wait });
  } catch {
    if (mine === epoch) over(undoRefused(wait, 'refused'));
    return;
  }
  if (mine !== epoch) return;
  noteGuard(res, state);
  settle(res, wait, 204);
}

/** The answer of a change: done, or the line it earns. @param {{ status: number, body: unknown }} res @param {Wait} wait @param {number} good */
function settle(res, wait, good) {
  if (res.status === good) {
    done();
    return;
  }
  const word = isPlain(res.body) ? res.body.error : null;
  if (res.status === 409 && word === 'busy') {
    over(UNDO_BUSY);
    return;
  }
  // A 409 stale is the site's wait not being the one shown. A 200 for a longer choice is the same disagreement: it gave a
  // pending row, so the site holds a longer wait than this page showed. Nothing is begun on this wait again, and the
  // state is read once.
  if ((res.status === 409 && word === 'stale') || res.status === 200) {
    staleFrom = wait;
    over(UNDO_STALE);
    refresh();
    return;
  }
  over(undoRefused(wait, whyOf(res)));
}

/** A shorter choice: the prompt's answer, then the use. @param {UndoDeps} d @param {Row} row @param {Wait} wait @param {Promise<any>} pending @param {number} mine */
async function shorter(d, row, wait, pending, mine) {
  /** @type {any} */
  let cred;
  try {
    cred = await pending;
  } catch {
    if (mine === epoch) over(undoRefused(wait, 'check'));
    return;
  }
  if (mine !== epoch) return;
  const r = isPlain(cred) && isPlain(cred.response) ? cred.response : null;
  const authenticatorData = r === null ? null : b64Of(r.authenticatorData);
  const clientDataJSON = r === null ? null : b64Of(r.clientDataJSON);
  const signature = r === null ? null : b64Of(r.signature);
  if (authenticatorData === null || clientDataJSON === null || signature === null) {
    over(undoRefused(wait, 'refused'));
    return;
  }
  /** @type {{ status: number, body: unknown }} */
  let res;
  try {
    res = await d.post(USE_PATH, { wait: row.id, authenticatorData, clientDataJSON, signature });
  } catch {
    if (mine === epoch) over(undoRefused(wait, 'refused'));
    return;
  }
  if (mine !== epoch) return;
  settle(res, wait, 204);
}

// ---- Settings ----

/**
 * The Undo send row of Settings: its value is the state's wait. Null unless the state offers answering.
 * @param {unknown} state @returns {Node | null}
 */
export function undoSettingsRow(state) {
  if (!isPlain(state) || !isPlain(state.answering)) return null;
  return h(
    'a',
    { class: 'role-row', 'data-setting': 'undo', href: '#/undo' },
    h('span', { class: 'row-label' }, UNDO_ROW),
    h('span', { class: 'row-value' }, UNDO_LABEL[undoWaitOf(/** @type {State} */ (state))]),
    h('span', { class: 'row-chev', 'aria-hidden': 'true' }, '›'),
  );
}
