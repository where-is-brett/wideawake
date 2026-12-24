// @ts-check
// The answer card's engine: the one plug for the answering calls, the prepared holder, the open view
// and its asks, the tap guard, who decides Confirm, and the confirming tap. The screen is drawn elsewhere.
// Nothing here holds a key or a signature beyond handing what `sign` gave to `give`.

import { TAP_GUARD_MS, answersOn, cardKind, chatOn, datedRows, itemModel, liveAt, offerOf, offers, runHashItem, runNextHash, shortTime, undoWaitOf } from './model.js';
import { h, nothingHere } from './h.js';
import { FINGERPRINT_RE } from './contract.js';
import { move } from './motion.js';
import { W37, useAboveMoved, useStripMoved, w31 } from './view-held.js';
import { againMoved } from './send-again.js';

/** @typedef {import('./model.js').State} State */
/** @typedef {import('../../../format/display.ts').Item} Item */
/** @typedef {import('../../../format/display.ts').Display} Display */
/** @typedef {{ session: string, mode: 'on' | 'off', until: string }} Current */
/** @typedef {{ prepare(post: unknown): Promise<object>, start(prepared: object, credentials: unknown): Promise<object>, sign(hash: string): Promise<string>, drop(reason: string): void, current(): Current | null }} VisitKeyLike */
/** @typedef {{ item: string, answer: object, key: string, session: string, signature: string }} Signed */
/** @typedef {{ line: Node, confirm: boolean, key?: string, own?: boolean }} CardLine */
/**
 * @typedef {{
 *   prepareAnswer: (item: string, display: Display, post: unknown, sha256: unknown) => Promise<object>,
 *   visitKey: VisitKeyLike, preparedMaxMs: number,
 *   post: unknown, sha256: unknown, credentials: unknown,
 *   give: (signed: Signed, waitMs?: number) => Promise<{ ok: true } | { error: string } | { busy: true }>,
 *   lineFor?: (item: string) => CardLine | null,
 *   lineForRefusal?: (item: string, error: string) => CardLine | null,
 * }} CardDeps
 */
/**
 * @typedef {{
 *   itemId: string, item: Item, display: Display,
 *   key: string, from: string | null,
 *   answer: 'pending' | object,
 *   selected: string | null, busy: boolean, given: boolean,
 *   line: string | null,
 *   lineFrom: 'tap' | 'open',                         // who set `line`: the principal's newest tap, or the card's opening
 *   refusal: CardLine | null,
 *   live: { at: string | null } | null,
 *   liveFromState?: boolean,                          // the mark follows liveAnswers; a live result's mark stays until the view closes
 *   wait?: 0 | 10 | 30 | 60,                          // the state's Undo wait in seconds, captured when drawn
 *   renew?: boolean,                                 // a newer state began a draw: the view asks again, once, as it is drawn
 *   drawn: boolean,
 *   redraw: (() => void) | null,
 * }} OpenView
 */

// The words on the screen. Tests pin them exactly.
export const W2 = 'You are answering as the owner.';
export const CANCEL = 'Cancel';
export const CONFIRM = 'Confirm';
export const CONFIRM_MORE = 'Confirm…';

/** The longest answer text Confirm shows whole, in code points. */
const CUT_WHOLE = 24;

/** @param {string} text the trimmed text @returns {string} the text as Confirm would show it before the uniqueness check */
function cutOne(text) {
  const points = Array.from(text);
  return points.length <= CUT_WHOLE ? text : points.slice(0, CUT_WHOLE - 1).join('').trimEnd() + '…';
}

/**
 * An answer's text as Confirm names it: whole up to 24 code points, else its first 23 trimmed, then "…". When another
 * option of the item cuts to the same text, no cut: the whole trimmed text, so two answers never look the same.
 * @param {string} text @param {string[]} others the item's other options' texts @returns {string}
 */
export function cutChoice(text, others) {
  const whole = String(text).trim();
  const cut = cutOne(whole);
  if (cut === whole) return whole;
  return others.some((o) => cutOne(String(o).trim()) === cut) ? whole : cut;
}

/**
 * Confirm's label: the selected answer named in quotes, with "…" after it on a confirm-kind card; with nothing selected, today's words.
 * @param {OpenView} view @param {boolean} more whether the card asks again on a screen of its own
 * @returns {string}
 */
export function confirmLabel(view, more) {
  const plain = more ? CONFIRM_MORE : CONFIRM;
  if (view.selected === null) return plain;
  const picked = offerOf(view.item, view.selected);
  if (picked === null || String(picked.text).trim() === '') return plain;
  const others = offers(view.item).filter((o) => o.key !== picked.key).map((o) => o.text);
  return `Confirm “${cutChoice(picked.text, others)}”${more ? '…' : ''}`;
}

export const CONFIRM_THIS = 'Confirm this answer';

/**
 * The offer drawn as the "None of these" control, or null. Only an open card with chat on, whose item offers it and whose
 * last offer is an option with exactly the vocab's text; any mismatch draws every option as ordinary.
 * @param {OpenView} view @param {boolean} chat
 * @returns {{ key: string, choice: 'proposed' | 'option', text: string } | null}
 */
export function noneOffer(view, chat) {
  if (!chat || view.item.offersNone !== true) return null;
  const word = view.display?.vocab?.noneOption;
  const last = offers(view.item).at(-1);
  if (typeof word !== 'string' || word === '' || !last || last.choice !== 'option' || last.text !== word) return null;
  return last;
}

/**
 * The chat opens on a given "None of these", where the card would otherwise move on. True when it did.
 * @param {OpenView} view @param {string | null} key @param {boolean} chat
 */
export function openChatAfterNone(view, key, chat) {
  const none = noneOffer(view, chat);
  if (none === null || none.key !== key) return false;
  location.hash = '#/chat/' + encodeURIComponent(view.itemId);
  return true;
}
export const W11 = 'Not delivered: answering had closed. Answer again to open it.';
export const W35 = 'Not delivered: the site refused it: try again later.';
export const W36 = 'Answering could not open: the site refused it: try again later.';
/** The item's earlier answer is still being sent (or cancelled): the new answer is not held. */
export const W_BUSY = 'An earlier answer to this item is still being sent.';
/** Shown before the tap while the wait the screen was drawn with is Off. */
export const UNDO_OFF_WARNING = 'Undo is off: this answer is sent at once. Once sent, it cannot be undone.';

/**
 * The wait this view was drawn with, taken once from the state and kept: the warning and `give` read this value, so
 * what is shown is what is held. @param {OpenView} v @param {State} state
 */
export function captureWait(v, state) {
  v.wait = undoWaitOf(state);
}

/** @param {'on' | 'off'} mode @param {string} time @returns {string} */
export function w4(mode, time) {
  return mode === 'on' ? `Answering is open until ${time}. No Face ID check is asked.` : 'The Face ID check is off: no Face ID check is asked.';
}

/** @param {'on' | 'off'} mode @param {string} at @param {string} coordinator @returns {string} */
export function w5(mode, at, coordinator) {
  return mode === 'on'
    ? `This is recorded as your decision on ${at}, the same as if you had typed it to ${coordinator}.`
    : `This is recorded as your decision on ${at}, marked "Face ID check off".`;
}

/**
 * W30, the coordinator's wording: with a time, or with none (a live result from the ids ask or from give).
 * @param {string | null} at @param {string} coordinator @param {Date} now @returns {string}
 */
export function w30(at, coordinator, now) {
  return typeof at === 'string'
    ? `This dashboard holds your answer to this item, given at ${shortTime(at, now)}. To change it, tell ${coordinator} in its session.`
    : `This dashboard holds your answer to this item. To change it, tell ${coordinator} in its session.`;
}

/** W34: the one key this dashboard trusts, each part as the state gives it. @param {string} fingerprint @param {string} day @returns {string} */
export function w34(fingerprint, day) {
  return `Key this dashboard trusts: ${fingerprint} (from ${day})`;
}

/** A held prepared result is taken only while under preparedMaxMs minus this, and renewed at minus twice this. */
export const PREPARED_MARGIN_MS = 60_000;

// ---- the page's one state ----

/** @type {CardDeps | null} */
let deps = null;
/** @type {OpenView | null} */
let view = null;
/** The state of the latest draw, kept by beginDraw: the move after a given answer reads it at give time. @type {State | null} */
let drawnState = null;
/** What the run view does after any move to another run card or the end, set through `useAdvanced`; none by default. @type {((hash: string, item: string | null) => void) | null} */
let advancedFn = null;

/** One function called after every move: the hash the principal is now at and the card it names (null for the end). Anything not a function clears it. @param {((hash: string, item: string | null) => void) | null} fn */
export function useAdvanced(fn) {
  advancedFn = typeof fn === 'function' ? fn : null;
}

/** What the run view does when an answer changes, so its count follows at once, set through `useCountRefresh`; none by default. @type {(() => void) | null} */
let countRefreshFn = null;

/** One function called on every change of the answers: the run view rewrites its count in place. Anything not a function clears it. @param {(() => void) | null} fn */
export function useCountRefresh(fn) {
  countRefreshFn = typeof fn === 'function' ? fn : null;
}

/** Rewrites the run view's count in place and nothing else: no line is checked and no ids are asked. Never throws. */
export function refreshCount() {
  try {
    countRefreshFn?.();
  } catch {
    // never throws
  }
}

/** Tells the run view the principal has moved, right after the hash is set. Never throws; a no-op when none is registered. @param {string} hash @param {string | null} item */
export function advanced(hash, item) {
  try {
    if (advancedFn !== null) advancedFn(hash, item);
  } catch {
    // never throws
  }
}

/** @type {{ prepared: object, at: number } | null} */
let held = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let timer = null;
let preparing = false;
let refused = false;
let listening = false;
let epoch = 0;
/** @type {{ face: string, at: number } | null} */
let guard = null;
/** One tap in flight per item: the item's id to the key its tap is recording. Set with `busy`, cleared on every path. @type {Map<string, string>} */
const inFlight = new Map();
/** When the latest tap's flight settled (its entry taken out of `inFlight`), or null before any (A114). @type {number | null} */
let flightSettledAt = null;

/** The key of the tap in flight for an item, or null with none. @param {string} itemId @returns {string | null} */
export function inFlightKey(itemId) {
  return inFlight.get(itemId) ?? null;
}

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObj = (v) => typeof v === 'object' && v !== null;
/** @param {unknown} v @param {string} k */
const own = (v, k) => isObj(v) && Object.hasOwn(v, k);
/** @param {unknown} v @returns {v is Function} */
const isFn = (v) => typeof v === 'function';

/** @param {unknown} d @returns {d is CardDeps} */
function plugOk(d) {
  if (!isObj(d)) return false;
  const vk = d.visitKey;
  return (
    isFn(d.prepareAnswer) &&
    isFn(d.give) &&
    isObj(vk) &&
    isFn(vk.prepare) &&
    isFn(vk.start) &&
    isFn(vk.sign) &&
    isFn(vk.drop) &&
    isFn(vk.current) &&
    (d.lineFor === undefined || isFn(d.lineFor)) &&
    (d.lineForRefusal === undefined || isFn(d.lineForRefusal))
  );
}

/** Keeps the plug when it is whole; anything else, and null, unplugs. @param {CardDeps | null} next */
export function useAnswering(next) {
  if (plugOk(next)) {
    deps = next;
    if (!listening) {
      document.addEventListener('visibilitychange', visibilityChanged);
      listening = true;
    }
    return;
  }
  unplug();
}

function unplug() {
  epoch += 1;
  deps = null;
  view = null;
  held = null;
  preparing = false;
  refused = false;
  undone = null;
  clearTimer();
  if (listening) {
    document.removeEventListener('visibilitychange', visibilityChanged);
    listening = false;
  }
}

/** Tests only: drops the plug, the open view, the holder and its timer, the guard's record and the listener. */
export function resetCardState() {
  unplug();
  guard = null;
  drawnState = null;
  receiptLines = null;
  inFlight.clear();
  flightSettledAt = null;
}

function clearTimer() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

function visibilityChanged() {
  if (document.visibilityState === 'visible') holdPrepared();
}

/** @param {OpenView} v */
function redrawOf(v) {
  if (isFn(v.redraw)) {
    try {
      v.redraw();
    } catch {
      // a redraw that throws must not break the engine
    }
  }
}

// ---- the prepared holder ----

/** Whether preparedMaxMs is a finite number above two margins. @param {CardDeps} d */
function maxOk(d) {
  return typeof d.preparedMaxMs === 'number' && Number.isFinite(d.preparedMaxMs) && d.preparedMaxMs > 2 * PREPARED_MARGIN_MS;
}

/** @param {CardDeps} d @returns {Current | null | undefined} undefined when the read threw */
function currentOf(d) {
  try {
    const c = d.visitKey.current();
    return c === undefined ? null : c;
  } catch {
    return undefined;
  }
}

/** Whether a held result is still young enough for start. */
function heldUsable() {
  return deps !== null && maxOk(deps) && held !== null && Date.now() - held.at < deps.preparedMaxMs - PREPARED_MARGIN_MS;
}

/** @param {number} ms */
function arm(ms) {
  clearTimer();
  timer = setTimeout(() => {
    timer = null;
    holdPrepared();
  }, ms);
}

/**
 * Asks for one prepared session result when a view is open and drawn, the page is visible, no session is
 * current, no ask is in flight, none was refused since the view opened, and what is held is old enough
 * to renew (or nothing is). Returns at once otherwise, asking nothing and setting no timer. Never throws.
 * `from` is who asked, for the line a refusal sets: 'tap' on a `confirmTap` path, 'renew' when the open view asks
 * again by a newer state (its good prepare takes a tap's W36 away), 'open' for everything else.
 * @param {'tap' | 'open' | 'renew'} [from]
 */
export function holdPrepared(from = 'open') {
  try {
    const d = deps;
    const v = view;
    if (d === null || v === null || v.drawn === false || v.live || !maxOk(d)) return;
    if (document.visibilityState !== 'visible') return;
    if (preparing || refused) return;
    if (currentOf(d) !== null) return;
    const age = d.preparedMaxMs - 2 * PREPARED_MARGIN_MS;
    if (held !== null) {
      const old = Date.now() - held.at;
      if (old < age) {
        if (timer === null) arm(age - old);
        return;
      }
    }
    void ask(d, v, from);
  } catch {
    // never throws
  }
}

/** @param {CardDeps} d @param {OpenView} v @param {'tap' | 'open' | 'renew'} from */
async function ask(d, v, from) {
  preparing = true;
  const mine = epoch;
  /** @type {unknown} */
  let result;
  let rejected = false;
  try {
    result = await d.visitKey.prepare(d.post);
  } catch {
    rejected = true;
  }
  if (mine !== epoch) return;
  preparing = false;
  if (!rejected && isObj(result) && !own(result, 'error')) {
    const before = from === 'tap' && view !== null ? confirmFace(view) : null;
    held = { prepared: result, at: Date.now() };
    arm(d.preparedMaxMs - 2 * PREPARED_MARGIN_MS);
    // A good prepare the view asked for itself (not one a tap asked for) takes away a W36 the opening set; a W36 a tap
    // set goes only when the newer state's re-ask made this prepare. Not while the view's ids are still
    // failed (their ask clears it).
    if (from !== 'tap' && view === v && v.line === W36 && (v.lineFrom === 'open' || from === 'renew') && !(isObj(v.answer) && own(v.answer, 'error'))) v.line = null;
    // A prepare a tap asked for that makes the open view's Confirm enabled moves it under the principal's finger. Inside TAP_GUARD_MS
    // of the flight settling, the guard the settle's own redraw started is still running, and nothing is added; past
    // it, or with no flight settled yet, the 600 ms run again from now (A112, A114, A115).
    const late = flightSettledAt === null || Date.now() - flightSettledAt >= TAP_GUARD_MS;
    if (late && before !== null && before !== 'enabled' && view !== null && confirmFace(view) === 'enabled') restartGuard();
  } else if (!rejected && isObj(result) && result.error === 'dismissed') {
    // The seen state calls for a drop: no line, no refusal and nothing held.
  } else {
    // A refusal counts only for the view that asked, and draws no line on a card whose tap is in flight or recorded.
    if (view === v) {
      refused = true;
      if (!v.given && !v.busy) setLine(v, from !== 'tap' || (!rejected && own(result, 'error')) ? W36 : W35, from === 'tap' ? 'tap' : 'open');
    }
  }
  if (view !== null) redrawOf(view);
  // A view opened while this ask was in flight was blocked by it: let it ask now.
  if (view !== v) holdPrepared();
}

/** Gives the held result and empties the holder when it is young enough; else null. @returns {object | null} */
export function takePrepared() {
  if (!heldUsable() || held === null) return null;
  const { prepared } = held;
  held = null;
  clearTimer();
  return prepared;
}

// ---- who decides Confirm ----

/** @param {unknown} r @returns {r is CardLine} */
function lineOk(r) {
  return isObj(r) && typeof r.confirm === 'boolean' && isObj(r.line) && typeof r.line.nodeType === 'number';
}

/** @param {string} itemId @returns {CardLine | null} */
function lineOf(itemId) {
  const d = deps;
  if (d === null || !isFn(d.lineFor)) return null;
  try {
    const r = d.lineFor(itemId);
    return lineOk(r) ? r : null;
  } catch {
    return null;
  }
}

/** The other module's line for an item, as `lineFor` gave it when it is a `CardLine`; null otherwise. Never throws. @param {string} itemId @returns {CardLine | null} */
export function cardLineOf(itemId) {
  try {
    return lineOf(itemId);
  } catch {
    return null;
  }
}

/** The gate sources: lines that withhold Confirm whatever the chain gives, in the order added. @type {((item: string) => unknown)[]} */
let gates = [];

/** Adds a gate source (`addCardLines` with `gate: true` passes it here). Anything not a function is ignored. @param {unknown} fn */
export function addGateLine(fn) {
  if (isFn(fn)) gates.push(/** @type {(item: string) => unknown} */ (fn));
}

/** Tests only: forgets every gate source. */
export function resetGateLines() {
  gates = [];
}

/** The first gate source's line for an item, or null. Read on its own, never through the chain. Never throws. @param {string} itemId @returns {CardLine | null} */
export function gateLineOf(itemId) {
  for (const f of gates) {
    try {
      const r = f(itemId);
      if (lineOk(r)) return /** @type {CardLine} */ (r);
    } catch {
      // a gate that throws gives no line
    }
  }
  return null;
}

/**
 * Sets the view's own line and who set it, in the one step.
 * @param {OpenView} v @param {string | null} text @param {'tap' | 'open'} from
 */
function setLine(v, text, from) {
  v.line = text;
  v.lineFrom = from;
}

/** @param {Node} n @returns {string} */
const textOf = (n) => (n.textContent ?? '').trim();

/**
 * The view's live mark, unless this page's own line for the item wins over W30 (`own`: its answer on its way inside
 * the minute, or just taken back): then null, and the own line is drawn. The mark itself is kept, so W30 is back the
 * moment the own line stops winning. Never throws.
 * @param {OpenView} view @returns {{ at: string | null } | null}
 */
export function liveShown(view) {
  if (!view.live) return null;
  return lineOf(view.itemId)?.own === true ? null : view.live;
}

/** Marks a drawn line as the status line, unless it is not an element (the empty fragment). @param {Node} n @returns {Node} */
function statusLine(n) {
  if (n.nodeType === 1) /** @type {Element} */ (n).classList.add('status-line');
  return n;
}

/**
 * The one status line of a bar: at most one line, the first of the seven steps of the order, or null.
 * 1 W30 (alone); 2 the gate's line; 3 a line that withholds Confirm (the later line, then the view's refusal);
 * 4 the result of the principal's newest tap; 5 a send in doubt (W37, then W31); 6 what the opening found (the refusal, the
 * opening's line); 7 the rest of the later line. A line with no text is skipped, and lines with the same text are
 * one line (only one is ever drawn).
 * @param {OpenView} view @param {CardLine | null} later @param {CardLine | null} gate
 * @returns {Node | null}
 */
export function oneLine(view, later, gate) {
  const live = liveShown(view);
  if (live) {
    return statusLine(h('p', { class: 'screen-line live-line tone-neutral' }, w30(live.at, view.display.vocab.coordinator, new Date())));
  }
  /** @type {(string | CardLine | null)[]} */
  const steps = [gate];
  const coordinator = view.display?.vocab?.coordinator;
  const doubt = (/** @type {string} */ t) => later !== null && textOf(later.line) === t;
  const tapLine = view.line !== null && view.lineFrom !== 'open' ? view.line : null;
  const openLine = view.line !== null && view.lineFrom === 'open' ? view.line : null;
  steps.push(
    later !== null && !later.confirm ? later : null,
    view.refusal && view.refusal.confirm === false ? view.refusal : null,
    tapLine,
    doubt(W37) ? later : null,
    typeof coordinator === 'string' && doubt(w31(coordinator)) ? later : null,
    view.refusal,
    openLine,
    later,
  );
  for (const s of steps) {
    if (s === null) continue;
    if (typeof s === 'string') {
      if (s.trim() !== '') return statusLine(h('p', { class: 'screen-line tone-trouble' }, s));
    } else if (textOf(s.line) !== '') {
      return statusLine(s.line);
    }
  }
  return null;
}

/** The receipt's own line for an item, set by another module through `useReceiptLines`, or null. @type {((item: string) => unknown) | null} */
let receiptLines = null;

/** One source of receipt lines; a later call replaces it, and null takes it away. @param {((item: string) => unknown) | null} fn */
export function useReceiptLines(fn) {
  receiptLines = typeof fn === 'function' ? fn : null;
}

/**
 * The receipt's own line for an item (Sent, Picked up or Done), as the source set by `useReceiptLines` gave it when
 * it is a `CardLine`; null otherwise, and with no source. Never throws.
 * @param {string} itemId @returns {CardLine | null}
 */
export function receiptLineOf(itemId) {
  try {
    const f = receiptLines;
    if (f === null) return null;
    const r = f(itemId);
    return lineOk(r) ? /** @type {CardLine} */ (r) : null;
  } catch {
    return null;
  }
}

/** @param {unknown} answer @returns {boolean} */
function idsOk(answer) {
  return isObj(answer) && own(answer, 'offers') && isObj(answer.offers) && !Array.isArray(answer.offers);
}

/** @param {unknown} answer @param {string} key @returns {boolean} */
function hasHash(answer, key) {
  if (!idsOk(answer)) return false;
  const offers = /** @type {Record<string, any>} */ (/** @type {any} */ (answer).offers);
  return own(offers, key) && isObj(offers[key]) && typeof offers[key].hash === 'string';
}

/** @param {OpenView} v */
export function ready(v) {
  if (!isObj(v) || !idsOk(v.answer) || deps === null) return false;
  const cur = currentOf(deps);
  return (cur !== null && cur !== undefined) || heldUsable();
}

/**
 * Why Confirm is hidden for a view: `{ line }`, the line that hides it (null when none does: a live view with no
 * withholding line, or a given view with no line); or null when Confirm is drawn. The one place `confirmFace` decides
 * 'hidden', so whatever source hides Confirm, the card's tick reads the same answer.
 * @param {OpenView} v @returns {{ line: CardLine | null } | null}
 */
function hiderOf(v) {
  if (!isObj(v)) return { line: null };
  if (v.live) {
    const line = lineOf(v.itemId);
    return { line: line !== null && !line.confirm ? line : null };
  }
  // The gate's line is read on its own: whatever the chain gives, Confirm is withheld while it gives a line.
  const gate = gateLineOf(v.itemId);
  if (gate !== null) return { line: gate };
  const line = lineOf(v.itemId);
  if (line !== null) return line.confirm ? null : { line };
  if (v.refusal && v.refusal.confirm === false) return { line: v.refusal };
  if (v.given) return { line: null };
  return null;
}

/** @param {OpenView} v @returns {'hidden' | 'disabled' | 'enabled'} */
export function confirmFace(v) {
  if (hiderOf(v) !== null) return 'hidden';
  // A tap in flight for the item, from this view or another, holds Confirm.
  const shown = () => (ready(v) && !v.busy && !inFlight.has(v.itemId) && v.selected !== null ? 'enabled' : 'disabled');
  return v.given ? 'disabled' : shown();
}

/**
 * The key a line carries when it is one of the item's offers, else null. @param {CardLine | null} line
 * @param {Item} item @returns {string | null}
 */
function keyOfLine(line, item) {
  const key = line === null ? undefined : /** @type {any} */ (line).key;
  return typeof key === 'string' && offerOf(item, key) !== null ? key : null;
}

/**
 * The tick of a card, and whether its options are locked (A112). In flight: the flight's key, locked. Confirm hidden
 * (`hiderOf`, whatever the source): the hiding line's key if it carries one of the item's offers, else none; locked.
 * Confirm drawn: the view's selection, locked only while the view is busy. Never throws.
 * @param {OpenView} v @returns {{ key: string | null, locked: boolean }}
 */
export function tickOf(v) {
  try {
    const flying = inFlight.get(v.itemId);
    if (flying !== undefined) return { key: offerOf(v.item, flying) !== null ? flying : null, locked: true };
    const hider = hiderOf(v);
    if (hider !== null) return { key: keyOfLine(hider.line, v.item), locked: true };
    return { key: v.selected, locked: v.busy === true };
  } catch {
    return { key: null, locked: true };
  }
}

// ---- the guard ----

/** Records the face now, unless it is the face already recorded. @param {string} face */
export function showFace(face) {
  if (guard === null || guard.face !== face) guard = { face, at: Date.now() };
}

/** Starts the guard's time again, keeping its face, and the second tap's: what stands under the principal's finger moved. With no face held only the second tap's has anything to restart. */
export function restartGuard() {
  restartGuardOnly();
  againMoved();
}

/** `restartGuard` without the second tap's time: for the strip, and for a send that settles. Neither moves the answers. */
export function restartGuardOnly() {
  if (guard !== null) guard = { face: guard.face, at: Date.now() };
}

/** The face the guard holds, or null with none. Read only by the menu (menu.js), to restore the face on close. @returns {string | null} */
export function heldFace() { return guard === null ? null : guard.face; }

/** Whether the guard holds a face. @returns {boolean} */
export function guardHeld() {
  return guard !== null;
}

/** The confirmation screen last drawn, which takes the strip's height as bottom padding on a phone. @type {HTMLElement | null} */
let screenNode = null;

/** Sets the screen's bottom padding to the placed strip's height on a phone (the strip is a fixed overlay there), else clears it. Never throws. */
function padForStrip() {
  try {
    const node = screenNode;
    if (node === null) return;
    const app = document.getElementById('app');
    const strip = app === null ? null : app.querySelector('.hold-strip');
    node.style.paddingBottom = strip !== null && window.innerWidth < 1024 ? strip.getBoundingClientRect().height + 'px' : '';
  } catch {
    // never throws
  }
}

// The strip's height can change with the window (a rotation, a resize): the padding is read again, only while a
// confirmation screen is in the page. Set once, here, never per draw.
if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => {
    if (screenNode !== null && screenNode.isConnected) padForStrip();
  });
}

// A strip added, removed or swapped restarts the guard, and the screen's padding follows once the strip is in place.
useStripMoved(() => {
  restartGuardOnly();
  queueMicrotask(padForStrip);
});

// Anything else put into or taken out of the flow above the buttons from outside the view's own draw restarts it too (A118).
useAboveMoved(restartGuard);

/** Whether TAP_GUARD_MS has passed since the face last changed; no record means no. */
export function tapOk() {
  return guard !== null && Date.now() - guard.at >= TAP_GUARD_MS;
}

// ---- the open view and its asks ----

/**
 * What came back from an ids ask, applied to the view: ids kept, a live mark, or a refusal line.
 * A good result clears a line the card's opening set, so the opening's W35 never outlives a good ask.
 * @param {OpenView} v @param {unknown} r @param {boolean} rejected @param {string | null} needKey the offer key that must hold a hash
 * @param {'tap' | 'open'} from who asked: the line a bad result sets carries it
 * @returns {'ok' | 'live' | 'bad'}
 */
function applyIds(v, r, rejected, needKey, from) {
  if (!rejected && own(r, 'error') && /** @type {any} */ (r).error === 'live') {
    v.answer = { error: 'live' };
    v.live = { at: null };
    v.liveFromState = false;
    v.line = null;
    return 'live';
  }
  if (!rejected && idsOk(r) && (needKey === null || hasHash(r, needKey))) {
    v.answer = /** @type {object} */ (r);
    v.given = false;
    if (v.lineFrom === 'open') v.line = null;
    return 'ok';
  }
  v.answer = { error: !rejected && own(r, 'error') ? String(/** @type {any} */ (r).error) : 'shape' };
  // A re-ask of the open view that fails again leaves the line a tap set: it is that answer's, not the opening's.
  if (from === 'open' && v.lineFrom === 'tap' && v.line !== null) return 'bad';
  // A line set as the card opens, with no tap, is W36: W35 is for the principal's own send that was refused.
  setLine(v, from === 'open' ? W36 : W35, from);
  return 'bad';
}

/**
 * Asks fresh ids for the view and applies the result; the view's own redraw is called when it comes.
 * @param {CardDeps} d @param {OpenView} v @param {string | null} needKey @param {'tap' | 'open'} from
 * @returns {Promise<'ok' | 'live' | 'bad'>}
 */
async function askIds(d, v, needKey, from) {
  /** @type {unknown} */
  let r;
  let rejected = false;
  try {
    r = await d.prepareAnswer(v.itemId, v.display, d.post, d.sha256);
  } catch {
    rejected = true;
  }
  const outcome = applyIds(v, r, rejected, needKey, from);
  redrawOf(v);
  return outcome;
}

/** The ids ask a view makes when it opens. @param {CardDeps} d @param {OpenView} v */
function askAtOpen(d, v) {
  asking = true;
  /** @type {Promise<unknown>} */
  let p;
  try {
    p = Promise.resolve(d.prepareAnswer(v.itemId, v.display, d.post, d.sha256));
  } catch (e) {
    p = Promise.reject(e);
  }
  void p.then(
    (r) => {
      if (view === v) asking = false;
      applyIds(v, r, false, null, 'open');
      redrawOf(v);
    },
    () => {
      if (view === v) asking = false;
      applyIds(v, undefined, true, null, 'open');
      redrawOf(v);
    },
  );
}

let asking = false;
/** The view whose Undo has already cleared the refusal mark; reset when a tap gives. @type {OpenView | null} */
let undone = null;

/** When lineFor gives a line with confirm true on a given view, asks fresh ids once. @param {OpenView} v */
function checkLine(v) {
  const d = deps;
  if (d === null || !v.given || asking) return;
  const line = lineOf(v.itemId);
  if (line === null || !line.confirm) return;
  // An Undo is an act: it clears a refusal from before it and asks fresh ids, once. Later passes for the
  // same view ask nothing more, until a tap gives again or a new view opens.
  if (undone === v) return;
  undone = v;
  refused = false;
  asking = true;
  v.answer = 'pending';
  void askIds(d, v, null, 'open').finally(() => {
    asking = false;
    holdPrepared();
  });
}

/**
 * A newer state is drawn and the open view is not busy, with no tap in flight for its item: a prepare refusal mark
 * clears and the view asks again once; ids that failed are asked again once, as the opening asks them.
 * @param {CardDeps} d @param {OpenView} v
 */
function renewAsks(d, v) {
  if (v.busy || v.given || v.live !== null || inFlight.has(v.itemId)) return;
  if (isObj(v.answer) && own(v.answer, 'error') && !asking) {
    v.answer = 'pending';
    askAtOpen(d, v);
  }
  if (refused) {
    refused = false;
    holdPrepared('renew');
  }
}

/** Called by another module when a card line, or the session, changes outside a tap. Never throws. */
export function answeringChanged() {
  try {
    countRefreshFn?.();
  } catch {
    // never throws
  }
  try {
    holdPrepared();
    if (view !== null) {
      checkLine(view);
      redrawOf(view);
    }
  } catch {
    // never throws
  }
}

/**
 * Opens the card for an item, or keeps the one already open for it. Null, with any open view dropped,
 * unless the plug is set, answering is on and the display holds the item.
 * @param {State} state @param {string} itemId @param {{ key: string, from: string | null }} place
 * @returns {OpenView | null}
 */
export function openView(state, itemId, place) {
  try {
    const d = deps;
    const items = d !== null && answersOn(state) && Array.isArray(state.display?.items) ? state.display.items : null;
    const stateItem = items === null ? null : items.find((/** @type {any} */ i) => isObj(i) && i.id === itemId);
    if (d === null || !stateItem) {
      view = null;
      return null;
    }
    if (view !== null && view.itemId === itemId) {
      if (isObj(place) && typeof place.key === 'string') view.key = place.key;
      if (isObj(place) && place.from !== null && place.from !== undefined) view.from = place.from;
      view.drawn = true;
      const at = liveAt(state, itemId);
      if (at !== null) {
        // A mark from a live result stays a result mark, whatever the state says later.
        const result = view.live !== null && view.liveFromState === false;
        view.live = { at };
        view.liveFromState = !result;
      } else if (view.live !== null && view.liveFromState === false) {
        // A result mark keeps no time taken from an entry the state no longer lists.
        view.live = { at: null };
      } else if (view.live !== null && view.liveFromState === true) {
        // The state no longer lists the item: Confirm comes back as a new face, with fresh ids.
        view.live = null;
        view.liveFromState = false;
        // An earlier refusal line is stale once the mark goes: a fresh ask draws W35 again if it fails.
        view.line = null;
        view.refusal = null;
        refused = false;
        // One ids ask serves the clear: none while one is in flight, and none more from checkLine.
        if (!asking) {
          view.answer = 'pending';
          undone = view;
          askAtOpen(d, view);
        }
        holdPrepared();
      }
      checkLine(view);
      if (view.renew === true) {
        view.renew = false;
        renewAsks(d, view);
      }
      return view;
    }
    if (cardKind(stateItem, state) === 'session') {
      view = null;
      return null;
    }
    const item = structuredClone(stateItem);
    // A view opened while the item's tap is in flight shows that tap's key.
    const flying = inFlight.get(itemId);
    /** @type {OpenView} */
    const next = {
      itemId,
      item,
      display: { .../** @type {Display} */ (state.display), items: [item] },
      key: isObj(place) && typeof place.key === 'string' ? place.key : '',
      from: isObj(place) && typeof place.from === 'string' ? place.from : null,
      answer: 'pending',
      selected: flying !== undefined && offerOf(item, flying) ? flying : offerOf(item, 'proposed') ? 'proposed' : null,
      busy: false,
      given: false,
      line: null,
      lineFrom: 'open',
      refusal: null,
      live: null,
      drawn: true,
      redraw: null,
    };
    const liveAtOpen = liveAt(state, itemId);
    if (liveAtOpen !== null) {
      next.live = { at: liveAtOpen };
      next.liveFromState = true;
    }
    view = next;
    refused = false;
    asking = false;
    if (next.live === null) askAtOpen(d, next);
    holdPrepared();
    return next;
  } catch {
    view = null;
    return null;
  }
}

// ---- the confirming tap ----

/**
 * Who may be asked, and what `give` returns. Its synchronous part, in order and with nothing awaited:
 * the checks, then `current()`, then the held result taken and `start` called with it.
 * @param {OpenView} v @param {string} key
 * @returns {Promise<'given' | 'refused' | 'ignored'>}
 */
export function confirmTap(v, key) {
  return tapInner(v, key)
    .catch(() => {
      try {
        // Only a busy view set the item's flight: no other view of the item can be busy while it is in flight.
        if (v.busy) {
          inFlight.delete(v.itemId);
          flightSettledAt = Date.now();
        }
        v.busy = false;
        setLine(v, W35, 'tap');
        redrawOf(v);
        settled(v);
      } catch {
        // a view that cannot be written is already past saving
      }
      return /** @type {'refused'} */ ('refused');
    })
    .then((r) => {
      if (r === 'refused') passLine(v);
      return r;
    });
}

/**
 * A refused flight's line (W35, W36 or W11) goes to the view of the same item opened meanwhile (another object), which
 * is drawn again with it; so does a live mark the flight ended with, keeping its source: a mark from the state still
 * follows the state, a live result's mark stays (A115, A118). Never another item's view. Never throws.
 * @param {OpenView} v
 */
function passLine(v) {
  try {
    const other = view;
    if (other === null || other === v || other.itemId !== v.itemId) return;
    if (v.live !== null && v.live !== undefined) {
      other.live = { at: v.live.at };
      other.liveFromState = v.liveFromState === true;
      redrawOf(other);
      return;
    }
    if (v.lineFrom !== 'tap' || (v.line !== W35 && v.line !== W36 && v.line !== W11)) return;
    setLine(other, v.line, 'tap');
    redrawOf(other);
  } catch {
    // never throws
  }
}

/**
 * @param {OpenView} v @param {string} key
 * @returns {Promise<'given' | 'refused' | 'ignored'>}
 */
async function tapInner(v, key) {
  const d = deps;
  // One tap in flight per item: a tap on any view of an item whose tap is in flight is refused, with no side effect.
  if (isObj(v) && inFlight.has(v.itemId)) return 'ignored';
  if (
    d === null ||
    !isObj(v) ||
    typeof key !== 'string' ||
    confirmFace(v) !== 'enabled' ||
    !tapOk() ||
    offerOf(v.item, key) === null ||
    !hasHash(v.answer, key)
  ) {
    if (d !== null && isObj(v) && v === view && !v.busy && !ready(v)) {
      holdPrepared('tap');
      redrawOf(v);
    }
    return 'ignored';
  }
  v.busy = true;
  inFlight.set(v.itemId, key);
  // The wait whose warning the principal saw when they tapped: a redraw while the tap is in flight does not change it.
  const wait = v.wait;
  // Whether the tap flew: it reached a `start` or a `sign` call. Only a flight that flew stamps its settle (A115).
  let flew = false;
  try {
    /** @type {Current | null | undefined} */
    let cur;
    try {
      cur = d.visitKey.current();
    } catch {
      setLine(v, W35, 'tap');
      return 'refused';
    }
    if (cur !== null && cur !== undefined && !(isObj(cur) && typeof cur.session === 'string')) {
      setLine(v, W35, 'tap');
      return 'refused';
    }
    /** @type {Promise<unknown> | null} */
    let started = null;
    if (cur === null || cur === undefined) {
      const p = takePrepared();
      if (p === null) {
        holdPrepared('tap');
        return 'ignored';
      }
      v.line = null;
      v.refusal = null;
      try {
        flew = true;
        started = Promise.resolve(d.visitKey.start(p, d.credentials));
      } catch {
        setLine(v, W36, 'tap');
        holdPrepared('tap');
        return 'refused';
      }
    } else {
      v.line = null;
      v.refusal = null;
    }

    // After an await the open view may be another item's: the refusal mark and the prepare ask are that view's, and the
    // stale tail of this tap leaves them alone (A112).
    const stillOpen = () => view !== null && view.itemId === v.itemId;
    if (started !== null) {
      /** @type {unknown} */
      let sr;
      try {
        sr = await started;
      } catch {
        setLine(v, W35, 'tap');
        if (stillOpen()) holdPrepared('tap');
        return 'refused';
      }
      if (!isObj(sr) || own(sr, 'error')) {
        setLine(v, isObj(sr) && sr.error === 'dismissed' ? null : isObj(sr) ? W36 : W35, 'tap');
        if (stillOpen()) {
          // The tap spent the held result: a refusal that landed meanwhile no longer blocks the next ask.
          if (isObj(sr) && sr.error === 'dismissed') refused = false;
          holdPrepared('tap');
        }
        return 'refused';
      }
      try {
        cur = d.visitKey.current();
      } catch {
        cur = null;
      }
      if (cur === null || cur === undefined || !isObj(cur) || typeof cur.session !== 'string') {
        setLine(v, W36, 'tap');
        if (stillOpen()) holdPrepared('tap');
        return 'refused';
      }
      const outcome = await askIds(d, v, key, 'tap');
      if (outcome === 'live') return 'refused';
      if (outcome === 'bad') return 'refused';
    }
    const session = /** @type {Current} */ (cur).session;

    // The answer is taken once: the hash signed and the answer handed on are the same object's.
    const answer = /** @type {any} */ (v.answer);
    /** @type {string} */
    let signature;
    // A sign that fails with no session current any more: answering had closed, drawn as the `ended` give is.
    const signFailed = () => {
      if (currentOf(d) === null) {
        setLine(v, W11, 'tap');
        if (stillOpen()) {
          refused = false;
          holdPrepared('tap');
        }
        return /** @type {'refused'} */ ('refused');
      }
      setLine(v, W35, 'tap');
      return /** @type {'refused'} */ ('refused');
    };
    try {
      flew = true;
      const sig = await d.visitKey.sign(answer.offers[key].hash);
      if (typeof sig !== 'string') return signFailed();
      signature = sig;
    } catch {
      return signFailed();
    }

    /** @type {unknown} */
    let result;
    try {
      const signed = { item: v.itemId, answer: /** @type {object} */ (answer), key, session, signature };
      result = await (wait === undefined ? d.give(signed) : d.give(signed, wait * 1000));
    } catch {
      setLine(v, W35, 'tap');
      await askIds(d, v, null, 'tap');
      return 'refused';
    }
    if (isObj(result) && own(result, 'ok') && result.ok === true) {
      v.given = true;
      undone = null;
      return 'given';
    }
    if (isObj(result) && own(result, 'busy') && result.busy === true) {
      // An earlier answer to this item is still being sent: nothing is held, and the principal sees why.
      setLine(v, W_BUSY, 'tap');
      v.answer = 'pending';
      await askIds(d, v, null, 'tap');
      return 'refused';
    }
    const error = isObj(result) && own(result, 'error') && typeof result.error === 'string' ? result.error : null;
    if (error === 'ended') {
      try {
        d.visitKey.drop('ended');
      } catch {
        // the key is the site's to refuse next
      }
      setLine(v, W11, 'tap');
      refused = false; // the tap ended in `ended`, so the next ask follows
      holdPrepared('tap');
      return 'refused';
    }
    if (error === 'live') {
      v.live = { at: null };
      v.liveFromState = false;
      v.line = null;
      return 'refused';
    }
    if (error !== null) {
      /** @type {unknown} */
      let line = null;
      if (isFn(d.lineForRefusal)) {
        try {
          line = d.lineForRefusal(v.itemId, error);
        } catch {
          line = null;
        }
      }
      if (lineOk(line)) {
        v.refusal = line;
      } else {
        setLine(v, W35, 'tap');
      }
    } else {
      setLine(v, W35, 'tap');
    }
    v.answer = 'pending';
    await askIds(d, v, null, 'tap');
    return 'refused';
  } finally {
    v.busy = false;
    inFlight.delete(v.itemId);
    if (flew) flightSettledAt = Date.now();
    redrawOf(v);
    settled(v);
  }
}

/**
 * The flight of `v`'s tap has settled: a view of the same item opened meanwhile (another object) is drawn again. Given,
 * it shows the held answer as a reopened card does; refused, its Confirm comes back and its options unlock.
 * @param {OpenView} v
 */
function settled(v) {
  const other = view;
  if (other !== null && other !== v && other.itemId === v.itemId) redrawOf(other);
}

// ---- the session line ----

/** @param {State} state @returns {'on' | 'off'} */
export function modeOf(state) {
  if (deps !== null) {
    const cur = currentOf(deps);
    if (isObj(cur)) return cur.mode === 'on' ? 'on' : 'off';
  }
  return isObj(state) && isObj(state.answering) && state.answering.mode === 'on' ? 'on' : 'off';
}

/** W4 for the confirmation screen's declaration; null when the mode is on and no session is current. @param {State} state @param {Date} now @returns {string | null} */
export function sessionLine(state, now) {
  if (modeOf(state) === 'off') return w4('off', '');
  const cur = deps === null ? null : currentOf(deps);
  return isObj(cur) ? w4('on', shortTime(cur.until, now)) : null;
}

/** What runs after each draw of a run card or an item sheet, set by the session slot; it outlives `resetCardState`. @type {(() => void) | null} */
let drawnHook = null;

/** One hook, run in a microtask after each draw of a run card or an item sheet; a later call replaces it, and null takes it away. @param {(() => void) | null} fn */
export function useDrawn(fn) {
  drawnHook = isFn(fn) ? fn : null;
}

/** Queues the hook, if any, for after this draw. Never throws. */
export function drawnNow() {
  const fn = drawnHook;
  if (fn === null) return;
  queueMicrotask(() => {
    try {
      fn();
    } catch {
      // a hook never breaks a draw
    }
  });
}

// ---- stubs for the screen's tasks ----

/**
 * Called before each draw. The open view is dropped when the last draw did not draw it, or when answering is
 * not on; dropping clears the holder's renewal timer (a fresh held result is kept for the next view) and the
 * guard's record, so the next view's face restarts the guard. Then the
 * view is marked not drawn, and whatever draws it this time marks it again through openView. Never throws.
 * @param {State | null} state
 */
export function beginDraw(state) {
  try {
    const newer = state !== drawnState;
    drawnState = state;
    if (view !== null && (view.drawn === false || !answersOn(/** @type {State} */ (state)))) {
      view = null;
      clearTimer();
      guard = null; // a view opened afresh starts the guard afresh
    }
    if (view !== null) {
      view.drawn = false;
      // A state other than the last drawn: the view asks again, once, as it is drawn (see openView).
      if (newer) view.renew = true;
    }
  } catch {
    // never throws
  }
}

/** Whether this is the view that is open now (read-only). @param {unknown} v @returns {boolean} */
export function isOpenView(v) {
  return v !== null && v === view;
}

/**
 * Whether the run card the principal is on is mid-answer: its Confirm is pending (its send not yet settled), or its item's tap is
 * in flight from an earlier view of it (A112). The strip's Undo
 * does not move them then. False with no run card open, and when the last draw did not draw it (the end screen draws
 * no card, and leaves the view open for one draw).
 * @returns {boolean}
 */
export function runCardEngaged() {
  return view !== null && typeof view.key === 'string' && view.key.startsWith('run:') && view.drawn === true && (view.busy === true || inFlight.has(view.itemId));
}

/** The item of the open view when it is a run's card, else null. @returns {string | null} */
export function openRunItem() {
  return view !== null && typeof view.key === 'string' && view.key.startsWith('run:') ? view.itemId : null;
}

/**
 * The key row, a row of the Settings screen: the state's one key, each part exactly as given and shape-checked
 * (R11: the page works out nothing). It serves the principal's check after every put, so it does not wait for the display's version.
 * Two lines whose joined text is W34: the words, then the fingerprint and its day.
 * @param {State} state @returns {Node | null}
 */
export function keyRow(state) {
  try {
    if (deps === null) return null;
    if (!isObj(state) || !isObj(state.me) || state.me.owner !== true) return null;
    const a = /** @type {any} */ (state).answering;
    if (!isObj(a) || Array.isArray(a) || !isObj(a.trustedKey)) return null;
    const { fingerprint, from } = a.trustedKey;
    if (typeof fingerprint !== 'string' || !FINGERPRINT_RE.test(fingerprint)) return null;
    if (typeof from !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return null;
    const line = w34(fingerprint, from);
    const at = line.indexOf(fingerprint);
    return h(
      'p',
      { class: 'role-row key-row', 'data-setting': 'key' },
      h('span', { class: 'row-label' }, line.slice(0, at)),
      h('span', { class: 'row-value' }, line.slice(at)),
    );
  } catch {
    return null;
  }
}

// ---- the screen ----

/** @returns {HTMLElement} */
function nothing() {
  return nothingHere();
}

/** @param {string} text @returns {HTMLElement} */
const line = (text) => h('p', { class: 'screen-line' }, text);
/** @param {string | null} text */
const lineOrNull = (text) => (text === null ? null : line(text));

/** @param {Item} item @param {string} name @returns {string} */
function fieldText(item, name) {
  const f = item.fields.find((x) => x.name === name);
  return f ? f.text : '';
}

/**
 * The confirmation screen for one answer. Every text comes from the open view's snapshot.
 * @param {State} state @param {string | undefined} itemId @param {string | null | undefined} choiceKey
 * @param {unknown} _actions
 * @returns {Node}
 */
export function renderConfirm(state, itemId, choiceKey, _actions) {
  // The router's beginDraw has kept this state already; a screen drawn straight (no router) keeps it here.
  drawnState = state;
  if (deps === null || !answersOn(state) || typeof itemId !== 'string' || typeof choiceKey !== 'string') return nothing();
  const items = Array.isArray(state.display?.items) ? state.display.items : [];
  const stateItem = items.find((/** @type {any} */ i) => isObj(i) && i.id === itemId);
  if (!stateItem) return nothing();
  // A view already open for this item that offers the key keeps its snapshot: the snapshot decides, not the refreshed item.
  const reopening = view !== null && view.itemId === itemId && offerOf(view.item, choiceKey) !== null;
  const vocab = state.display?.vocab;
  if (!reopening && (!isObj(vocab) || typeof vocab.coordinator !== 'string' || typeof vocab.answerPlace !== 'string')) return nothing();
  // A page that offers nothing opens nothing: no view, no ask, no renewal.
  if (!reopening && cardKind(stateItem, state) !== 'session' && offerOf(stateItem, choiceKey) === null) return nothing();
  const opened = openView(state, itemId, { key: 'confirm:' + itemId + '/' + choiceKey, from: null });
  if (opened === null) {
    if (cardKind(stateItem, state) !== 'session') return nothing();
    return h('section', { class: 'card screen', 'data-screen': 'confirm' }, line(`Answer in ${/** @type {Display} */ (state.display).vocab.answerPlace}`));
  }
  const v = opened;
  if (offerOf(v.item, choiceKey) === null) return nothing();
  captureWait(v, state);
  const key = choiceKey;
  const node = h('section', { class: 'card screen', 'data-screen': 'confirm' });
  screenNode = node;
  const back = () => {
    location.hash = v.from ?? '#/item/' + encodeURIComponent(itemId);
  };

  const build = () => {
    v.selected = key;
    // While the item's tap is in flight, the row shows the flight's key, as the card's tick does. While anything hides
    // Confirm (a line of any source, the gate, a refusal, a live answer), it shows the key the hiding line carries, or is
    // not drawn when it carries none (A112).
    const flying = inFlightKey(itemId);
    const hider = hiderOf(v);
    const rowKey = flying !== null ? (offerOf(v.item, flying) !== null ? flying : null) : hider === null ? key : keyOfLine(hider.line, v.item);
    const offer = rowKey === null ? null : offerOf(v.item, rowKey);
    const held = liveShown(v);
    const group = itemModel(v.display, itemId);
    /** @type {(Node | null)[]} */
    const parts = [
      h('span', { class: 'capsule' }, group ? group.groupName : ''),
      h('h2', { class: 'question' }, fieldText(v.item, 'question')),
      rowKey === null ? null : h('p', { class: 'options-title' }, 'Your answer'),
      rowKey === null
        ? null
        : h(
            'div',
            { class: 'option selected answer-chosen' },
            h('span', { class: 'selected-mark', 'aria-hidden': 'true' }, '✓'),
            h('span', { class: 'option-text' }, offer ? offer.text : ''),
          ),
    ];
    for (const row of datedRows(v.item)) {
      parts.push(h('p', { class: 'screen-row' }, h('span', { class: 'screen-label' }, row.label), h('span', { class: 'screen-text' }, row.text)));
    }
    // W30 stands alone: while it is drawn no declaration (W2 to W5) is.
    /** The declaration's changing lines as drawn (W4, W5), for the guard's face; null with none drawn. @type {(string | null)[] | null} */
    let declared = null;
    if (!held) {
      const session = sessionLine(state, new Date());
      const decision = w5(modeOf(state), v.item.answerAt, v.display.vocab.coordinator);
      declared = [session, decision];
      parts.push(
        h(
          'div',
          { class: 'declaration' },
          h('p', null, W2),
          session === null ? null : h('p', null, session),
          h('p', null, decision),
        ),
      );
    }
    if (!held && v.wait === 0) parts.push(h('p', { class: 'screen-line' }, UNDO_OFF_WARNING));
    const gate = held ? null : gateLineOf(itemId);
    const later = held ? null : lineOf(itemId);
    // The one status line is not the bar's: it keeps screen-line, and a node the bar marked loses status-line.
    const one = oneLine(v, later, gate);
    if (one !== null && one.nodeType === 1) {
      const el = /** @type {Element} */ (one);
      el.classList.remove('status-line');
      el.classList.add('screen-line');
    }
    if (one !== null) parts.push(one);
    const face = confirmFace(v);
    if (face !== 'hidden') {
      const confirm = h('button', { type: 'button', class: 'button confirm-this role-primary', disabled: face === 'disabled' }, CONFIRM_THIS);
      confirm.addEventListener('click', () => {
        // The move after a given answer holds only while the principal is still on this screen, redrawn or not.
        const at = location.hash;
        const result = confirmTap(v, key);
        // The tap's flight starting is drawn at once, as on the card: Confirm held, and the guard's face moved (A116).
        redrawOf(v);
        void result.then((r) => {
          if (r === 'given' && isOpenView(v) && location.hash === at && openChatAfterNone(v, key, chatOn(state))) return;
          if (r === 'given' && isOpenView(v) && location.hash === at) {
            // From a run card the principal goes to the card after it in the order as it is now (the latest drawn state, not this
            // draw's); a sheet, or a card the run no longer holds, goes back to where they came from.
            const next = v.from !== null && drawnState !== null ? runNextHash(drawnState, v.from, v.itemId) : null;
            if (next !== null) {
              // The confirmation screen's card leaves as the hash changes.
              move('forward', node);
              location.hash = next;
              advanced(next, runHashItem(next));
            } else back();
          }
        });
      });
      parts.push(confirm);
    }
    const cancel = h('button', { type: 'button', class: 'button role-text', 'data-role': 'cancel' }, CANCEL);
    cancel.addEventListener('click', () => {
      if (tapOk()) back();
    });
    parts.push(cancel);
    node.replaceChildren(.../** @type {Node[]} */ (parts.filter((p) => p !== null)));
    queueMicrotask(padForStrip);
    // The guard's face (change E): whatever moves the buttons under the principal's finger restarts the 600 ms.
    showFace(
      JSON.stringify([
        v.key, v.selected, v.live === null ? null : [v.live.at], v.line, v.given, face === 'hidden',
        gate ? textOf(gate.line) : null,
        v.refusal ? [v.refusal.line.textContent, v.refusal.confirm] : null,
        later ? [later.line.textContent, later.confirm] : null,
        // The declaration's lines move Confirm when a session opens or ends, or the mode changes.
        declared,
        // A tap's flight starting and settling moves Confirm under the principal's finger: the 600 ms run again from Confirm live.
        v.busy, inFlightKey(v.itemId) !== null,
      ]),
    );
  };

  build();
  v.redraw = () => {
    if (node.isConnected) build();
  };
  return node;
}
