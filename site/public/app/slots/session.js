// @ts-check
// The session page slot: drops the session key before any view draws on a state that no longer fits it,
// and draws the header line (open, closed) and the line on the error card (reloading ends answering).
import { CERT_TIME_RE, checkFieldsV2 } from '../contract.js';
import { h } from '../h.js';
import { shortTime } from '../model.js';
import { VisitKey, closedMode, keyAtStart, modeNow, noteState, preparedRefused, refusalLifted, useDropCheck, watchSession } from '../visit-key.js';
import { answeringChanged, holdPrepared, takePrepared, useDrawn } from '../view-confirm.js';
import { onAnsweringScreen } from '../answering-screen.js';
import { aboveMoved } from '../view-held.js';
import { route, slotRoute } from '../router.js';

export const W10_ON = 'Answering closed. Your next Confirm asks for a Face ID check.';
export const W10_OFF = 'Answering closed.';
export const W20_ON = 'Reloading ends answering. Your next Confirm asks for a Face ID check.';
export const W20_OFF = 'Reloading ends answering.';

/** The shape of the Worker's `used_at`, milliseconds kept (the store's `ISO_RE`). */
const ISO_MS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** @typedef {{ session: string, mode: 'on' | 'off', from: string, until: string }} Current */

/** @param {unknown} v @returns {v is Record<string, any>} */
function isPlain(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** W8. @param {string} until @param {Date} now @returns {string} */
export function w8Text(until, now) {
  return `Answering open until ${shortTime(until, now)}`;
}

/** W9, W8's twin for an off session. */
export const W9 = 'Face ID check off';

/** W10, in the form of the mode. @param {'on' | 'off'} mode @returns {string} */
export function w10(mode) {
  return mode === 'off' ? W10_OFF : W10_ON;
}

/** W20, in the form of the mode. @param {'on' | 'off'} mode @returns {string} */
export function w20(mode) {
  return mode === 'off' ? W20_OFF : W20_ON;
}

/** The display the Worker would take: version 2, and every item with an id and fields that pass. @param {unknown} display */
function displayOk(display) {
  try {
    return (
      isPlain(display) &&
      display.format === 2 &&
      isPlain(display.built) &&
      Array.isArray(display.items) &&
      display.items.every((/** @type {unknown} */ item) => isPlain(item) && typeof item.id === 'string' && checkFieldsV2(item.fields) === null)
    );
  } catch {
    return false;
  }
}

/**
 * Whether the state's switch ends the session: its `switchFrom` is malformed or later than the session's own start, or its `switchAt`
 * (the switch's use) is a string that is malformed or later than the session's own start; a null or missing `switchAt` is no use.
 * The session's own `from` is used, in both modes. The prepare probe (`current.session === ''`, whose `from` is the phone's clock)
 * skips only the time comparisons: a malformed time still ends it.
 * @param {Record<string, any>} answering @param {Current} current
 */
function switchEnds(answering, current) {
  const probe = current.session === '';
  const { switchFrom, switchAt } = answering;
  if (switchFrom !== null) {
    if (typeof switchFrom !== 'string' || !CERT_TIME_RE.test(switchFrom)) return true;
    if (!probe && Date.parse(switchFrom) > Date.parse(current.from)) return true;
  }
  if (switchAt === null || switchAt === undefined) return false;
  if (typeof switchAt !== 'string' || !ISO_MS_RE.test(switchAt)) return true;
  return !probe && Date.parse(switchAt) > Date.parse(current.from);
}

/**
 * Why the held session must be dropped on this state, or null. The first match wins, and no part of the display is read but its `format`, `items` and `built`.
 * @param {unknown} state @param {Current} current @param {string | null} keyAt the fingerprint noted before this session's `prepare`
 * @returns {string | null}
 */
export function dropReason(state, current, keyAt) {
  if (!isPlain(state)) return 'state';
  if (!isPlain(state.me) || state.me.owner !== true) return 'reader';
  const answering = state.answering;
  if (!isPlain(answering)) return 'off';
  const fingerprint = isPlain(answering.trustedKey) ? answering.trustedKey.fingerprint : undefined;
  if (typeof fingerprint !== 'string' || fingerprint !== keyAt) return 'key';
  if (answering.mode !== current.mode) return 'mode';
  if (switchEnds(answering, current)) return 'switch';
  if (!displayOk(state.display)) return 'display';
  return null;
}

/** The last state `beforeDraw` saw, so a session held after it can be checked against it. It is never forgotten. @type {{ state: unknown } | null} */
let lastSeen = null;

/** @param {import('../model.js').State | null} state */
function beforeDraw(state) {
  noteState(state);
  lastSeen = { state };
  if (preparedRefused()) {
    takePrepared();
    holdPrepared('open');
  }
  // A prepare the check refused, on a state that now passes it: the card asks again, once, so Confirm is not left off with no line.
  if (refusalLifted()) setTimeout(answeringChanged, 0);
  // The key the session was prepared under, as the page had noted it before the prepare, not the first state after the start.
  // Read before `current()`, which may end a session at its until and so clear the key.
  const keyAt = keyAtStart();
  const current = VisitKey.current();
  if (current === null) return;
  const reason = dropReason(state, current, keyAt);
  if (reason === null) return;
  VisitKey.drop(reason);
  setTimeout(answeringChanged, 0);
}

// ---- the head ----

const head = h('div', { class: 'notice session-head' });

/** Home's one line when the check is off, a row to Settings. */
export const OFF_ROW = 'Face ID check off';

/** Whether the page is on Home: the screen `route` gives for the hash is home, and no slot owns it. */
function onHome() {
  return route(location.hash).screen === 'home' && slotRoute(location.hash) === null;
}

/**
 * Draws what the head shows now, in place. A known state whose mode is off, on Home, draws the off row alone;
 * with no state seen yet, or elsewhere, the head is today's W8, W9 or W10.
 * @param {unknown} state the state last seen, or null
 */
function fill(state) {
  if (isPlain(state) && isPlain(state.answering) && isPlain(state.me) && state.me.owner === true && state.answering.mode === 'off' && onHome()) {
    head.replaceChildren(
      h(
        'a',
        { class: 'role-row off-row', href: '#/settings' },
        h('span', { class: 'row-label' }, OFF_ROW),
        h('span', { class: 'row-chev', 'aria-hidden': 'true' }, '›'),
      ),
    );
    return;
  }
  const current = VisitKey.current();
  /** @type {(Node | string)[]} */
  let parts = [];
  if (current !== null) {
    if (current.mode === 'on') {
      parts = [w8Text(current.until, new Date())];
    } else if (current.mode === 'off') {
      parts = [W9];
    }
  } else if (closedMode() !== null && !(onHome() && isPlain(state) && isPlain(state.answering) && state.answering.mode === 'on')) {
    // With the check on, Home says nothing about it, a just-ended session included (P46).
    parts = [h('p', null, w10(modeNow()))];
  }
  head.replaceChildren(...parts);
}

/** The text `fillUntil` last wrote. */
let lastUntil = '';

/**
 * Writes every `.session-until` in the document: "Open until <time>" while an on session is current and the page is on an answering screen, else empty (so the end screen's slot stays empty beside its head).
 * A text that differs from the last one written, into a slot in the page, moves the run card's head under the principal's finger:
 * the guard starts again (A118). The fill after a draw, of a fresh empty slot with the same text, does not.
 */
export function fillUntil() {
  const current = VisitKey.current();
  const text = onAnsweringScreen() && current !== null && current.mode === 'on' ? `Open until ${shortTime(current.until, new Date())}` : '';
  const changed = text !== lastUntil;
  lastUntil = text;
  const slots = document.querySelectorAll('.session-until');
  for (const el of slots) el.textContent = text;
  if (changed && slots.length > 0) aboveMoved();
}

/**
 * The watcher: redraws the kept head in place. A head that is not on the page and has something to show is put first in the page's root,
 * so a start or an ending shows at once; the next draw puts it in its place among the headers.
 */
function redrawHead() {
  fill(lastSeen === null ? null : lastSeen.state);
  fillUntil();
  // A head with nothing to show leaves the page, so no empty box is left behind; the piece sets no style.
  // On an answering screen the head is not drawn: what it said is on the card instead.
  if (head.childNodes.length === 0 || onAnsweringScreen()) {
    head.remove();
    return;
  }
  if (head.isConnected) return;
  document.getElementById('app')?.prepend(head);
}

/**
 * The watcher, run on every start and drop. A session that was held after the last state was seen (a state can arrive while the start is in flight)
 * is checked against that state now, and dropped with the reason when the state calls for it; the router skips the draw on an unchanged state.
 */
function watched() {
  if (lastSeen !== null) {
    const keyAt = keyAtStart();
    const current = VisitKey.current();
    if (current !== null) {
      const reason = dropReason(lastSeen.state, current, keyAt);
      if (reason !== null) {
        VisitKey.drop(reason);
        setTimeout(answeringChanged, 0);
      }
    }
  }
  redrawHead();
}

watchSession(watched);
// A prepare or a start asks this first, so a state that would drop the session at once asks for no Face ID. Before any state is seen it refuses nothing.
useDropCheck((cur, keyAt) => (lastSeen === null ? null : dropReason(lastSeen.state, cur, keyAt)));

/** @param {import('../model.js').State} state */
function header(state) {
  // A reset of the key forgets the watcher; the head being drawn is when it is wanted again.
  watchSession(watched);
  // The slot is filled after each draw of a run card or an item sheet, which builds a fresh empty one.
  useDrawn(fillUntil);
  if (!isPlain(state) || !isPlain(state.answering) || !isPlain(state.me) || state.me.owner !== true) return null;
  if (onAnsweringScreen()) return null;
  fill(state);
  // An empty head is no head: the plain draw has nothing put before it.
  return head.childNodes.length === 0 ? null : head;
}

function errorLine() {
  try {
    const current = VisitKey.current();
    return current === null ? null : h('p', null, w20(current.mode));
  } catch {
    return null;
  }
}

export const slot = /** @satisfies {import('./types.js').PageSlot} */ (Object.freeze({ beforeDraw, header, errorLine }));
