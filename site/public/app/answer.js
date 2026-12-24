// @ts-check
// Prepares each answer: fresh ids every time, and each offered answer's hash with its kind,
// after every shape check. Nothing here is cached or reused between calls.

import { ANSWER_ID_RE, ANSWER_KINDS, COMMIT40_RE, HEX64_RE, answerHash, answerable, checkFieldsV2, kindOf, rev } from './contract.js';
import { offers } from './model.js';
import { pageFetch } from './page-fetch.js';
import { PREPARED_MAX_MS, VisitKey, makePost, modeNow, pageSha256 } from './visit-key.js';
import { useAnswering } from './view-confirm.js';

/** @typedef {import('./visit-key.js').Post} Post */
/** @typedef {{ hash: string, choice: 'proposed' | 'option', text: string }} Offer */
/** @typedef {{ id: string, project: string, item: string, kind: 'tap' | 'confirmed' | 'tap-off' | 'confirmed-off', day: string, rev: string, builtFrom: string, offers: Record<string, Offer> }} PreparedAnswer */

const WORD_RE = /^[a-z-]{1,32}$/;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isPlain(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Whether the day is a real calendar day in the years 2000 to 2999: the store's `dayOk`, in plain JavaScript.
 * @param {unknown} day
 * @returns {boolean}
 */
export function dayShape(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  const d = Number(day.slice(8, 10));
  if (y < 2000 || y > 2999 || m < 1 || m > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const last = m === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31;
  return d <= last;
}

/**
 * The answer of a route that did not give an id: its error word, or 'site'.
 * @param {{ status: number, body: unknown }} res
 * @returns {{ error: string }}
 */
function refusalOf(res) {
  if (res.status === 404) return { error: 'gone' };
  if (res.status === 409 || res.status === 422) {
    const word = isPlain(res.body) ? res.body.error : undefined;
    if (typeof word === 'string' && WORD_RE.test(word)) return { error: word };
  }
  return { error: 'site' };
}

/**
 * Asks for fresh ids and gives each offered answer's hash, the kind included.
 * A rejected `post` rejects. A rejected `sha256` rejects.
 * @param {string} item
 * @param {import('../../../format/display.ts').Display} display
 * @param {Post} post
 * @param {import('./contract.js').Sha256} sha256
 * @returns {Promise<PreparedAnswer | { error: string }>}
 */
export async function prepareAnswer(item, display, post, sha256) {
  // Every shape is checked before any ask and before any hash.
  if (!isPlain(display) || display.format !== 2 || !Array.isArray(display.items)) return { error: 'session' };
  const project = isPlain(display.project) ? display.project.id : undefined;
  if (typeof project !== 'string') return { error: 'session' };
  const found = display.items.find((i) => isPlain(i) && typeof item === 'string' && i.id === item);
  if (!isPlain(found) || !Array.isArray(found.fields)) return { error: 'session' };
  const fields = found.fields;
  if (checkFieldsV2(fields) !== null) return { error: 'session' };
  if (!answerable(fields)) return { error: 'barred' };
  const card = kindOf(fields);
  if (card !== 'tap' && card !== 'confirm') return { error: 'session' };

  const res = await post('/api/answers/ids', { item });
  if (res.status !== 201) return refusalOf(res);
  const body = res.body;
  if (!isPlain(body)) return { error: 'site' };
  const { answer, day, builtFrom, rpId } = body;
  if (typeof answer !== 'string' || !ANSWER_ID_RE.test(answer)) return { error: 'site' };
  // The typeof test only narrows the type for the checker; dayShape has already refused a non-string.
  if (!dayShape(day) || typeof day !== 'string') return { error: 'site' };
  if (typeof builtFrom !== 'string' || !COMMIT40_RE.test(builtFrom)) return { error: 'site' };
  if (typeof rpId !== 'string') return { error: 'site' };

  const off = modeNow() === 'off';
  const kind = /** @type {'tap' | 'confirmed' | 'tap-off' | 'confirmed-off'} */ (`${card === 'tap' ? 'tap' : 'confirmed'}${off ? '-off' : ''}`);
  if (!ANSWER_KINDS.includes(kind)) return { error: 'session' };

  const itemRev = await rev(project, item, fields, sha256);
  if (!HEX64_RE.test(itemRev)) return { error: 'site' };

  /** @type {Record<string, Offer>} */
  const made = {};
  for (const o of offers(/** @type {any} */ (found))) {
    const hash = await answerHash({ id: answer, project, item, kind, choice: o.choice, text: o.text, day, rev: itemRev, builtFrom }, sha256);
    if (!HEX64_RE.test(hash)) return { error: 'site' };
    made[o.key] = Object.freeze({ hash, choice: o.choice, text: o.text });
  }
  return Object.freeze({ id: answer, project, item, kind, day, rev: itemRev, builtFrom, offers: Object.freeze(made) });
}

/** @typedef {import('./view-confirm.js').CardLine} CardLine */
/** @typedef {{ lineFor?: (item: string) => CardLine | null, lineForRefusal?: (item: string, error: string) => CardLine | null }} CardLines */

/** The sources of card lines added after the plug, in the order added. @type {CardLines[]} */
let sources = [];

/**
 * Adds a source of card lines. Each is asked in the order added, after the hand's own, and the first line wins.
 * A gate source (`gate: true`) is kept apart: the chain never asks it, and the card reads it on its own through
 * `gateLineOf`, so its line withholds Confirm whatever the chain gives.
 * @param {CardLines & { gate?: boolean }} src
 * @returns {void}
 */
export function addCardLines(src) {
  if (src.gate === true) {
    addGateLine(src.lineFor);
    return;
  }
  sources.push(src);
}

/** Tests only: forgets every added source, the gate sources too. @returns {void} */
export function resetCardLines() {
  sources = [];
  resetGateLines();
}

/**
 * Plugs the answering calls into the card, or unplugs it with null.
 * @param {{ give: (signed: import('./view-confirm.js').Signed) => Promise<{ ok: true } | { error: string } | { busy: true }>, lineFor?: (item: string) => CardLine | null, lineForRefusal?: (item: string, error: string) => CardLine | null } | null} hand
 * @returns {void}
 */
export function plugAnswering(hand) {
  if (hand === null) {
    useAnswering(null);
    return;
  }
  const own = hand;
  useAnswering({
    // The card holds `post` and `sha256` as `unknown`; they are the page's own `Post` and `Sha256`, given below.
    prepareAnswer: /** @type {any} */ (prepareAnswer),
    visitKey: VisitKey,
    preparedMaxMs: PREPARED_MAX_MS,
    post: makePost(pageFetch),
    sha256: pageSha256,
    credentials: navigator.credentials,
    give: own.give,
    // Both are read when called, so a source added after the plug counts.
    lineFor: (item) => {
      const first = typeof own.lineFor === 'function' ? own.lineFor(item) : null;
      if (first !== null && first !== undefined) return first;
      for (const s of sources) {
        const line = typeof s.lineFor === 'function' ? s.lineFor(item) : null;
        if (line !== null && line !== undefined) return line;
      }
      return null;
    },
    lineForRefusal: (item, error) => {
      const first = typeof own.lineForRefusal === 'function' ? own.lineForRefusal(item, error) : null;
      if (first !== null && first !== undefined) return first;
      for (const s of sources) {
        const line = typeof s.lineForRefusal === 'function' ? s.lineForRefusal(item, error) : null;
        if (line !== null && line !== undefined) return line;
      }
      return null;
    },
  });
}

// ---- Held answers (the hold, the outbox send, the card's lines) ----

import { CHOICES, RAW_SIGNATURE_RE, WAIT_SECONDS } from './contract.js';
import { TAP_GUARD_MS, answersOn, cardKind, fetchedAtOf, hashParts, holdsOf, liveAt, runOrder, sendNowOn } from './model.js';
import { W11, addGateLine, answeringChanged, gateLineOf, refreshCount, resetGateLines, restartGuardOnly } from './view-confirm.js';
import { WRITE_TIMEOUT_MS } from './write.js';
import { ONCE_HELD, heldDelete, heldList, outboxAtSite, outboxAtSiteDone, outboxCancel, outboxCancelDone, outboxClaim, outboxDismiss, outboxHold, outboxNow, outboxRead, outboxReleased, outboxSettle, outboxTakeBack, outboxUndo, outboxUnstored } from './device-key.js';
import { NOW, W13, W37, heldLine, onScreenChat, onScreenItem, placeStrip, textLine, w12First, w31 } from './view-held.js';
import { h } from './h.js';
import { announce } from './announce.js';
import { realMotion, useMotion } from './motion.js';

// UNDO_MS is the longest Undo wait and the default: an answer counts its own wait (HoldEntry.wait, the record's `wait`),
// which is this when the record or the site's reply says none.
export const UNDO_MS = 60_000, HELD_GRACE_MS = 120_000;
export const KEEPALIVE_MAX_BYTES = 65_536; // MDN: 64 KiB, shared by every keepalive request in flight together
/** Retry k of a waiting answer comes RETRY_GAPS_MS[k] after the try before it settled; after the three, every RETRY_EVERY_MS. */
export const RETRY_GAPS_MS = Object.freeze([3_000, 10_000, 30_000]);
export const RETRY_EVERY_MS = 60_000;
/** No longer read: nothing is sent early in the last minute. Kept so what imports it still loads. */
export const UNTIL_NEAR_MS = 60_000;
/** A claim another page left is taken again once it is older than this: the write timeout plus 5 s, and 1 ms more. */
const STALE_WAKE_MS = WRITE_TIMEOUT_MS + 5_001;

/** The words the outbox adds to the card. */
export const WORDS = Object.freeze({
  waiting: 'Waiting to send',
  cancel: 'Cancel',
  cancelling: 'Cancelling…',
  // An Undo of an answer the site holds: being asked, and not yet answered.
  undoing: 'Undoing…',
  undoNotReached: 'Undo has not reached the site yet.',
  // Added to the line above on the strip and in Your answers, and on the card for a kept Undo or once the wait is over.
  stillTrying: 'Still trying.',
  keepOpen: 'Keep this page open until it has.',
  late: 'Sent: the Undo reached the site too late.',
  tryAgain: 'Try again',
  dismiss: 'Dismiss',
  arrived: 'Sent: it arrived before you cancelled',
  // Said only when the store, read again, has the answer being sent.
  undoFailed: 'Undo did not work: it is already being sent.',
  cancelFailed: 'Cancel did not work: it is already being sent.',
  // Said when the write failed or hung and the answer is still held or waiting.
  undoRetry: 'Undo did not work. Try again.',
  cancelRetry: 'Cancel did not work. Try again.',
  // After a second tap that could not be asked, or that the site said a clear no to.
  notSooner: 'Could not send it sooner. It goes by itself.',
  unstored: 'Not delivered: the site could not store it. Answer again.',
  live: 'Not delivered: this was already answered on another device',
  changed: 'Not delivered: the question changed. Answer it again.',
  lose: 'Closing this page will lose this answer.',
});

/** @typedef {'timer' | 'hidden' | 'pagehide' | 'switch' | 'until' | 'show' | 'online' | 'load'} SendReason */
/** @typedef {{ id: string, item: string, outcome: 'sent' | 'refused' | 'failed', error: string | null }} SendOutcome */
/** @typedef {import('./router.js').Fetcher} Fetcher */
/** @typedef {{ fetcher: Fetcher, visitKey: { current(): unknown, drop(reason: string): void }, answeringChanged: () => void }} HoldDeps */
/** @typedef {{ node: HTMLElement, setSeconds(n: number): void, setNear(near: boolean): void, setNames(names: { option: string, question: string | null } | null): void }} HeldHandle */
/**
 * One answer of this page's mirror of the outbox. The store is the truth; the entry is what the page draws.
 * @typedef {{
 *   id: string, item: string, key: string | null, text: string, choice: 'proposed' | 'option',
 *   body: string | null, session: string | null, heldAt: number,
 *   undoBy: 'strip' | 'line' | null, notReached: boolean, finishing?: boolean, claimRun?: Promise<SendOutcome | null> | null,
 *   atSiteToken?: string | null,
 *   state: 'init' | 'writing' | 'held' | 'waiting' | 'sending' | 'atSite' | 'cancelling' | 'sent' | 'refused' | 'undone' | 'dropped' | 'gone',
 *   error: string | null, memoryOnly: boolean, committedSeq: number | null,
 *   timer: ReturnType<typeof setTimeout> | null, retryTimer: ReturnType<typeof setTimeout> | null,
 *   handle: HeldHandle | null, strip: HeldHandle | null,
 *   line: HTMLElement | null, lineAt: number, notice: string | null, sentNote: HTMLElement | null,
 *   told: { at: number, rank: number, node: HTMLElement | null } | null, asked?: HTMLElement | null,
 *   sentAt: number | null, sentStrip: HTMLElement | null, stripShownAt: number | null,
 *   dead: boolean, gen: number, ops: number, undoing: Promise<unknown> | null, claiming: boolean,
 *   token: string | null, claimAt: number | null, foreign: boolean, tries: number,
 *   trying: Promise<SendOutcome | null> | null, withdrawing: boolean, withdrawTries: number,
 *   base: number, perf0: number, ready: Promise<void>, wait: number,
 *   limit: { expire: () => void } | null, askLimit: { expire: () => void } | null,
 *   seenLive?: boolean, unplugged?: boolean, rowFive: 'armed' | 'decided' | null, sentBy?: 'send' | 'withdraw',
 *   undoneUnder?: unknown, verdictAt?: number,
 *   kept?: boolean, tapped?: boolean, tooLate?: boolean, wentOut?: boolean, saidUnreached?: boolean,
 *   now: null | 'wanted' | 'asked', doubt: boolean, shut: number, nowTries: number,
 *   nowTimer: ReturnType<typeof setTimeout> | null, nowLimit: { expire: () => void } | null,
 *   hurried?: boolean, asking?: boolean, marked?: boolean, markStale?: boolean, unsure?: boolean, backAt?: number,
 * }} HoldEntry
 *
 * `now`: a second tap remembered until the site has the answer (`wanted`), or one that may have gone (`asked`).
 * `doubt`: a call went out and nothing clear came. `unsure`: the site said it does not hold the answer, and has not yet
 * said that it does. `shut`: the Undos and Cancels under way. `hurried`: this answer's end is spoken, newest or not.
 */

/** @type {HoldDeps | null} */
let deps = null;
/** Every entry made or read since the last reset, by answer id. @type {Map<string, HoldEntry>} */
let byId = new Map();
/** The latest entry for each item. @type {Map<string, HoldEntry>} */
let latest = new Map();
/** @type {ReturnType<typeof setTimeout> | null} */
let ticker = null;
/** Counts the store writes that committed, so a read begun before one never reports a record of it missing. */
let commitSeq = 0;
let tokenSeq = 0;

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObj = (v) => typeof v === 'object' && v !== null;
/** @param {unknown} v @returns {v is Function} */
const isFn = (v) => typeof v === 'function';

/**
 * Keeps the calls the hold needs, or unplugs it with null (or anything that is not them).
 * @param {unknown} next
 * @returns {void}
 */
export function useHold(next) {
  const d = /** @type {any} */ (next);
  const ok = isObj(d) && isFn(d.fetcher) && isObj(d.visitKey) && isFn(d.visitKey.current) && isFn(d.visitKey.drop) && isFn(d.answeringChanged);
  const wasUnplugged = deps === null;
  deps = ok ? /** @type {HoldDeps} */ (d) : null;
  if (deps === null) removeLeaveListeners();
  else {
    addLeaveListeners();
    // Plugged again: an answer that fell due while unplugged is sent now (claimed first, as every send is).
    for (const e of byId.values()) {
      if (e.unplugged && !e.dead && e.state === 'waiting') {
        e.unplugged = false;
        setState(e, 'held');
        scheduleDue(e);
      }
    }
    // A retry or a withdraw that fell while unplugged did nothing and was not set again: the outbox is read and every
    // waiting and cancelling answer is woken now.
    if (wasUnplugged && byId.size > 0) void flush();
  }
}

/**
 * Whether the card or sheet of the item draws that item's held line: not while the gate's line is drawn over it (an
 * empty gate line is not drawn, so the held line shows). True on a throw. Never throws.
 * @param {string} itemId @returns {boolean}
 */
export function cardDrawsHeldLine(itemId) {
  try {
    const gate = gateLineOf(itemId);
    return gate === null || (gate.line.textContent ?? '').trim() === '';
  } catch {
    return true;
  }
}

let listening = false;

// Ids per held-ids ask: tied to the store's SIGNATURES_PER_CALL (site/src/answers-store.ts), the 16 signature checks one
// call may make, the lock's own included. In the worst case an old-shape row is a chain of 3 (its answer, its session, its
// switch) and the lock spends 3: 3 + 4 x 3 = 15 fits, 5 rows do not. A longer ask is answered 503 busy, never a part of
// the list; site/test/held-ask-tie.test.ts pins the pair, so a change to either number stops there. Change both together.
export const HELD_ASK_MAX = 4;

/** `display.vocab.coordinator` of the latest state drawn: a non-empty string, or null. @type {string | null} */
let coordinator = null;
/** Ids of old-shape records answered by a reply this page load: never asked again. @type {Set<string>} */
let answered = new Set();
/** The ids the principal has dismissed (the store's dismissed list, and this load's Dismiss): a Mac refusal with one is not drawn on the card. @type {Set<string>} */
let dismissedIds = new Set();
/** For each item, its newest old-shape record the Worker said it does not hold, with W31's node. @type {Map<string, { id: string, at: number, node: HTMLElement | null }>} */
let missing = new Map();
/** Ids of old-shape records asked while inside their hold and grace and not named, with the time of the first ask: asked again, and concluded once WRITE_TIMEOUT_MS have passed since it. @type {Map<string, number>} */
let askedYoung = new Map();
/** The one timer of that second ask, or null. @type {ReturnType<typeof setTimeout> | null} */
let recheckTimer = null;
/** The timer of the next read of the outbox after a read that failed, and how many in a row failed. @type {ReturnType<typeof setTimeout> | null} */
let readTimer = null;
let readFails = 0;
/** The due time the timer is armed for. */
let recheckAt = Infinity;
/** True while an old-shape ask runs. */
let asking = false;
/** Moves on at each reset, so an ask from before it changes nothing after it. */
let generation = 0;

/** True while the page is visible. Never throws. @returns {boolean} */
function pageVisibleNow() {
  try {
    return document.visibilityState === 'visible';
  } catch {
    return false;
  }
}

/** W31's node for the coordinator now known, or null with none. @returns {HTMLElement | null} */
function w31Node() {
  return coordinator === null ? null : lineOrNull(w31(coordinator), 'tone-trouble');
}

/**
 * Keeps the coordinator's name for W31; anything but a non-empty string counts as none. Builds W31's nodes again.
 * @param {unknown} name
 * @returns {void}
 */
function setCoordinator(name) {
  const next = typeof name === 'string' && name !== '' ? name : null;
  if (next === coordinator) return;
  coordinator = next;
  for (const w of missing.values()) w.node = w31Node();
}

export const STRIP_UNDONE_MS = 3_000; // W13 on the strip, then it goes

/** True once answering has been on in a state drawn on this page load. */
let started = false;
/** Whether answering is on in the latest state drawn. */
let drawnOn = false;
/** The latest state drawn, as the hold's beforeDraw saw it: an answer taken back keeps its own line until a newer one. @type {unknown} */
let drawnState = null;

/** Whether the latest state drawn offers the second tap. */
let drawnSendNow = false;
/** The state under which the site said the route is not there: no offer until another state is drawn. @type {unknown} */
let refusedUnder;

/** The page's own fetch, as the hold calls it. @type {Fetcher} */
const pageFetcher = (url, init) => pageFetch(url, /** @type {RequestInit | undefined} */ (init));

/**
 * The slot's beforeDraw. Keeps the coordinator's name for W31, and decides row 5 for a refusal that waits for a draw.
 * The first time answering is on in a state drawn on this page load, plugs the hold with the page's own calls (unless
 * calls are already set) and the card view with `holdAnswer` and `lineFor`, then reads the outbox and sends what is
 * due. While answering has never been on, it opens nothing, asks nothing and adds no listener. Never throws.
 * @param {import('./model.js').State | null} state
 * @returns {void}
 */
export function startHold(state) {
  try {
    drawnState = state;
    for (const [item, e] of latest) if (liveAt(/** @type {any} */ (state), item) !== null) e.seenLive = true;
    const s = /** @type {any} */ (state);
    const vocab = isObj(s) && isObj(s.display) && isObj(s.display.vocab) ? s.display.vocab : null;
    if (vocab !== null && typeof vocab.coordinator === 'string' && vocab.coordinator !== '') setCoordinator(vocab.coordinator);
    const wasOn = drawnOn;
    const wasSendOnly = sendOnly;
    drawnOn = answersOn(/** @type {any} */ (state));
    drawnSendNow = sendNowOn(/** @type {any} */ (state));
    // The page is drawn, with a state or with none, so the lock is off it: what its resend brought may show, and the
    // outbox's locked calls may go out again. Not where the lock has fallen and taken the page: its root has no id then.
    if (!shows) {
      shows = true;
      restripLater();
    }
    if (document.getElementById('app') !== null) sendOnly = false;
    for (const e of byId.values()) {
      if (e.state !== 'cancelling') continue;
      if (!drawnOn) keepUndo(e);
      // An Undo is asked first, before anything else this draw leads to.
      if ((drawnOn && !wasOn) || (wasSendOnly && !sendOnly)) void withdraw(e);
    }
    // Then what waits to be sent at once, unless the first send of this load, below, is about to ask it.
    if ((started || !drawnOn) && ((drawnOn && !wasOn) || (wasSendOnly && !sendOnly))) for (const e of byId.values()) void askNow(e);
    if (wasOn !== drawnOn) {
      // The answer buttons under the strip go or come with this draw, and the strip moves: its Undo is guarded afresh.
      const had = document.querySelector('#app .answer-rows') !== null;
      queueMicrotask(() => {
        if (shownHeld !== null && had !== (document.querySelector('#app .answer-rows') !== null)) shownHeld.stripShownAt = Date.now();
      });
    }
    decideRowFive(s);
    if (drawnOn) announceNeedsRise();
    // With no state the error card takes the whole page: the strip is put back at once.
    if (state === null) queueMicrotask(restrip);
    if (!drawnOn || started) return;
    started = true;
    // Calls already set (a test's own) are kept, and so is the card's plug that goes with them.
    if (deps === null) {
      useHold({ fetcher: pageFetcher, visitKey: VisitKey, answeringChanged });
      plugAnswering({ give: holdAnswer, lineFor });
      useMotion(realMotion);
    }
    void flush();
    checkHeld().catch(() => {});
  } catch {
    // never throws
  }
}

/**
 * True from the lock's resend until the page is drawn: only POST /api/answers goes out, so nothing the lock refuses (the
 * held check, a withdraw) is called before it opens.
 */
let sendOnly = false;
/** True from the page's first draw: never while the lock fills it on an opening. */
let shows = false;

/** Whether the page is drawn with answering not on, or with no state: no card says how an answer stands, so the strip does. */
const offNow = () => shows && !drawnOn;

/** Whether the page is another person's. */
const notOwners = () => isObj(drawnState) && /** @type {any} */ (drawnState).me?.owner !== true;

/**
 * Whether the strip and its count are drawn: while answering is on, and otherwise while an answer of this load can still
 * be undone, is being undone, or has just ended. Another person's page draws nothing of them.
 * @returns {boolean}
 */
export function followsAnswers() {
  if (drawnOn) return true;
  if (!shows || notOwners()) return false;
  for (const e of byId.values()) if (!e.dead && (drawsPill(e) || e.state === 'cancelling' || toldNow(e) !== null)) return true;
  return false;
}

/**
 * Keeps an Undo that the site cannot take now (answering off, the lock just opened, the page closed meanwhile): it says
 * so until the site has answered, and its outcome goes on the strip.
 * @param {HoldEntry} e
 */
function keepUndo(e) {
  e.kept = true;
  e.undoBy = 'strip';
  e.notReached = true;
}

/** Whether an Undo has not reached the site and still waits for its answer. @param {HoldEntry} e @returns {boolean} */
function unreached(e) {
  return !e.dead && e.state === 'cancelling' && e.notReached;
}

/** What the strip, Your answers and, once the wait is over, the card say of an Undo that has not reached the site. @param {HoldEntry} e @returns {string} */
function unreachedWords(e) {
  return `${WORDS.undoNotReached} ${e.memoryOnly ? `${WORDS.stillTrying} ${WORDS.keepOpen}` : WORDS.stillTrying}`;
}

/** The words for an Undo that came too late. @returns {string} */
const lateWords = () => (coordinator === null ? WORDS.late : `${WORDS.late} To change it, tell ${coordinator}.`);

/** The words for an answer of this load whose Undo came too late, or null. @param {string} id @returns {string | null} */
export function lateWordsOf(id) {
  const e = byId.get(id);
  return e !== undefined && cameLate(e) ? lateWords() : null;
}

/** Whether an answer was sent though its Undo was tapped in time (`markSent`). @param {HoldEntry} e @returns {boolean} */
const cameLate = (e) => e.state === 'sent' && e.tooLate === true;

/**
 * Speaks, unless the lock fills the page, on an opening or once it has fallen (its root is then without the page's id),
 * or the page is another person's.
 * @param {string} words
 */
function speak(words) {
  if (!sendOnly && !notOwners() && document.getElementById('app') !== null) announce(words);
}

/**
 * Called once a card's new line stands. When it is the first to say, the wait over, that the Undo has not reached the
 * site, it is spoken if that card is the one on the screen. Marked either way, so there is one moment for an answer.
 * @param {HoldEntry} e
 */
function sayUnreached(e) {
  if (e.saidUnreached === true || e.kept === true || e.state !== 'cancelling' || !e.notReached || entryLeft(e) > 0) return;
  e.saidUnreached = true;
  if (itemWithLine(hashParts(location.hash)) === e.item && cardDrawsHeldLine(e.item)) speak(unreachedWords(e));
}

/** Puts how an answer ended on the strip for STRIP_UNDONE_MS, latest hold or not. The greater `rank` is said first. @param {HoldEntry} e @param {string} words @param {number} [rank] */
function tell(e, words, rank = 0) {
  e.told = { at: Date.now(), rank, node: wordStripOrNull(words) };
  restripLater();
}

/** What the strip still says of how an answer ended, or null. @param {HoldEntry} e */
const toldNow = (e) => (e.told !== null && Date.now() - e.told.at < STRIP_UNDONE_MS ? e.told : null);

/** Reads the strip again once a word on it has had its time. */
function restripLater() {
  if (!shows) return;
  const t = setTimeout(() => {
    sentTimers.delete(t);
    restrip();
  }, STRIP_UNDONE_MS);
  sentTimers.add(t);
}

/**
 * The lock's resend: while the lock shows, the records already in the outbox are sent, unchanged, on the one open route
 * (POST /api/answers). It plugs the hold with the page's own calls, as the first drawn state would, and asks no held
 * check and no withdraw; those wait for the lock to open. Does nothing once a state has started the hold. Never rejects.
 * @returns {Promise<void>}
 */
export async function resendHeld() {
  try {
    if (started) return;
    sendOnly = true;
    if (deps === null) {
      useHold({ fetcher: pageFetcher, visitKey: VisitKey, answeringChanged });
      plugAnswering({ give: holdAnswer, lineFor });
      useMotion(realMotion);
    }
    await flush();
  } catch {
    // never rejects
  }
}

/**
 * Row 5: a 422 `rev` refusal is "answered elsewhere" when the first state drawn after the reply no longer lists its
 * item: the record goes and nothing is drawn. A state that still lists it leaves the refusal as it is.
 * @param {any} s
 * @returns {void}
 */
function decideRowFive(s) {
  for (const e of [...byId.values()]) {
    if (e.rowFive !== 'armed' || e.state !== 'refused' || e.dead || e.ops > 0) continue;
    const items = isObj(s) && isObj(s.display) && Array.isArray(s.display.items) ? s.display.items : null;
    if (items === null) continue;
    e.rowFive = 'decided';
    if (items.some((/** @type {any} */ i) => isObj(i) && i.id === e.item)) continue;
    setState(e, 'gone');
    changed();
    void withOp(e, async () => {
      if (!e.memoryOnly) await outboxDismiss(e.id, Date.now());
    });
  }
}

/** The entry whose held strip, or whose Undo that did not reach the site, stripNode gave last, or null: a strip's Undo guard starts when it shows. @type {HoldEntry | null} */
let shownHeld = null;
/** Takes the timers of the strip's words out of the page on a reset. @type {Set<ReturnType<typeof setTimeout>>} */
const sentTimers = new Set();

/**
 * The strip, the first that applies: (0) when the item on screen is held and its card does not draw that item's held
 * line, that item's own held entry, whatever else is held, undone or sent; (1) else how an answer ended, as `tell` put it
 * there for STRIP_UNDONE_MS, latest or not: an Undo too late first, else the most recent; while answering is not on it
 * stands over (0) too; (2) else the latest entry's (the greatest `heldAt`) "Sent" for STRIP_UNDONE_MS after a known good
 * send; (3) else an Undo that has not reached the site; (4) else the latest entry still held, its first W12 sentence;
 * (5) else nothing. (1) to (4) give nothing for the item on screen while its card draws its lines (that card
 * speaks); they are shown for it when its card hides that line, and while answering is not on. A read, but for one memo:
 * when it gives an entry's held strip and the memo names another entry or none, that entry's `stripShownAt` is now; when
 * it gives neither that nor (3) the memo is cleared.
 * @returns {Node | null}
 */
export function stripNode() {
  /** @type {HoldEntry | null} */
  let last = null;
  /** @type {HoldEntry | null} */
  let lastHeld = null;
  for (const e of byId.values()) {
    if (last === null || e.heldAt >= last.heldAt) last = e;
    if (drawsPill(e) && (lastHeld === null || e.heldAt >= lastHeld.heldAt)) lastHeld = e;
  }
  /** @type {HoldEntry['told']} */
  let told = null;
  /** @type {HoldEntry | null} */
  let chosen = null;
  for (const e of byId.values()) {
    const t = toldNow(e);
    if (t === null || (told !== null && (t.rank < told.rank || (t.rank === told.rank && t.at < told.at)))) continue;
    told = t;
    chosen = e;
  }
  let word = told === null ? null : told.node;
  if (chosen === null && last !== null) {
    if (last.state === 'sent' && last.sentAt !== null && Date.now() - last.sentAt < STRIP_UNDONE_MS) {
      word = last.sentStrip;
      chosen = last;
    }
  }
  // When the item on screen is held and its card does not draw that held line (the gate's line is over it), the strip
  // shows that item's own entry: over another entry's W13 or Sent, and over a newer hold elsewhere (A15, A23).
  const here = onScreenItem();
  // With answering off no card draws a held line.
  const speaks = here !== null && !offNow() && cardDrawsHeldLine(here);
  const hidden = here !== null && !speaks;
  const mine = hidden ? latest.get(/** @type {string} */ (here)) : undefined;
  const own = mine !== undefined && drawsPill(mine) && mine.strip !== null ? mine : null;
  if (chosen !== null && (own === null || offNow())) {
    shownHeld = null;
    // A word for the item on screen is the card's to speak, unless its card hides that line too.
    return word !== null && (chosen.item !== here || hidden) ? word : null;
  }
  if (own === null) {
    for (const e of byId.values()) {
      if (!unreached(e) || (speaks && e.item === here)) continue;
      shownHeld = e;
      // One node an answer, so the strip does not move at each try.
      return (e.asked ??= wordStripOrNull(unreachedWords(e)));
    }
  }
  const pick = own ?? lastHeld;
  if (pick === null || pick.strip === null || (speaks && pick.item === here)) {
    shownHeld = null;
    return null;
  }
  if (shownHeld !== pick) {
    pick.stripShownAt = Date.now();
    shownHeld = pick;
  }
  pick.strip.setNames(stripNames(pick, here));
  return pick.strip.node;
}

/**
 * What the held strip names: the option held, and the question unless the strip is on that answer's own card (its item
 * or its chat sheet, whose heading shows it). Null when the option's text is not known, which keeps today's words.
 * @param {HoldEntry} e @param {string | null} here the item of the card on screen
 * @returns {{ option: string, question: string | null } | null}
 */
function stripNames(e, here) {
  try {
    if (typeof e.text !== 'string' || e.text === '') return null;
    if (e.item === here || e.item === onScreenChat()) return { option: e.text, question: null };
    const s = /** @type {any} */ (drawnState);
    const items = isObj(s) && isObj(s.display) && Array.isArray(s.display.items) ? s.display.items : [];
    const item = items.find((/** @type {any} */ i) => isObj(i) && i.id === e.item);
    const fields = isObj(item) && Array.isArray(item.fields) ? item.fields : [];
    const q = fields.find((/** @type {any} */ f) => isObj(f) && f.name === 'question');
    return { option: e.text, question: isObj(q) && typeof q.text === 'string' && q.text !== '' ? q.text : null };
  } catch {
    return null;
  }
}

/**
 * The item whose held line the screen draws: the card or sheet that has answer rows, or the confirming screen's. A card
 * or sheet without rows (an item that cannot be answered here) shows no Undo. It asks only for what a redraw of the
 * line leaves standing, since the count is taken before the card draws its lines again.
 * @param {string[]} parts the hash's
 * @returns {string | null}
 */
function itemWithLine(parts) {
  const app = document.getElementById('app');
  if (app === null) return null;
  if (app.querySelector('.answer-rows') !== null) return onScreenItem();
  if (parts[0] !== 'confirm' || app.querySelector('section[data-screen="confirm"] [data-role="cancel"]') === null) return null;
  return decodeURIComponent(parts[1] ?? '');
}

/**
 * How many answers can still be undone, or have an Undo that has not reached the site, and do not show it: neither on the
 * strip nor on the screen under it. 0 on "Your answers", where each has its row. It reads what `stripNode` last chose, so
 * it is called after it. Never throws.
 * @returns {number}
 */
export function moreToUndo() {
  try {
    const parts = hashParts(location.hash);
    if (!followsAnswers() || (parts.length === 1 && parts[0] === 'answers')) return 0;
    const here = itemWithLine(parts);
    const onCard = here !== null && cardDrawsHeldLine(here) ? latest.get(here) : undefined;
    let n = 0;
    for (const e of byId.values()) if ((drawsPill(e) || unreached(e)) && e !== shownHeld && e !== onCard) n++;
    return n;
  } catch {
    return 0;
  }
}

/** Puts the strip in its place, or takes it away, once this load has had answers to show. Never throws. @returns {void} */
export function restrip() {
  if (!shows) return;
  try {
    const follows = followsAnswers();
    // A strip that goes without stripNode being read loses its memo too, so it is guarded afresh.
    if (!follows) shownHeld = null;
    placeStrip(follows ? stripNode() : null, moreToUndo());
  } catch {
    // never throws
  }
}

/** A word as the strip (no role: the announcer speaks), or null if building it throws. @param {string} text @returns {HTMLElement | null} */
function wordStripOrNull(text) {
  try {
    return h('div', { class: 'hold-strip' }, h('p', null, text));
  } catch {
    return null;
  }
}

/** Tests only, until the slot records it: sets the coordinator's name for W31. @param {unknown} name @returns {void} */
export function setCoordinatorForTests(name) {
  setCoordinator(name);
}

/**
 * The settings of every request the hold makes: the send's and the held-ids ask's. Only the send gives `keepalive`;
 * left undefined, the init carries none.
 * @param {string} body
 * @param {boolean} [keepalive]
 * @returns {Record<string, unknown>}
 */
function requestInit(body, keepalive) {
  return {
    method: 'POST',
    credentials: 'same-origin',
    mode: 'same-origin',
    redirect: 'manual',
    // WebKit gives a non-GET the origin "null" under the site's no-referrer policy; same-origin keeps the real one.
    referrerPolicy: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...(keepalive === undefined ? {} : { keepalive }),
    body,
  };
}

/**
 * Calls `fetch` at once, awaiting nothing first. A throw, building the init included, becomes a rejection, and no
 * rejection goes unhandled.
 * @param {Fetcher} fetcher
 * @param {string} url
 * @param {() => Record<string, unknown>} init
 * @returns {Promise<any>}
 */
function startFetch(fetcher, url, init) {
  /** @type {Promise<any>} */
  let call;
  try {
    call = Promise.resolve(fetcher(url, init()));
  } catch (err) {
    call = Promise.reject(err);
  }
  call.catch(() => {});
  return call;
}

/**
 * One WRITE_TIMEOUT_MS limit, from now, shared by every wait raced against it; each gives null once it has passed.
 * `expire` ends it now: its timer cleared, and every wait raced against it given null.
 * @returns {{ race: <T>(p: Promise<T>) => Promise<T | null>, clear: () => void, expire: () => void }}
 */
function deadline() {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {(v: null) => void} */
  let end = () => {};
  /** @type {Promise<null>} */
  const expired = new Promise((resolve) => {
    end = resolve;
    timer = setTimeout(() => resolve(null), WRITE_TIMEOUT_MS);
  });
  return {
    race: (p) => Promise.race([p, expired]),
    clear: () => clearTimeout(timer),
    expire: () => {
      clearTimeout(timer);
      end(null);
    },
  };
}

/**
 * Waits for a store call at most WRITE_TIMEOUT_MS: null once that has passed, so what a person waits on never hangs.
 * @template T
 * @param {Promise<T>} p
 * @returns {Promise<T | null>}
 */
async function within(p) {
  const limit = deadline();
  try {
    return await limit.race(p);
  } finally {
    limit.clear();
  }
}

/** A reply's body, or null when reading it fails; a missing `json` throws, as a call of it would. @param {any} res @returns {Promise<unknown>} */
function jsonOf(res) {
  return Promise.resolve(res.json()).catch(() => null);
}

/**
 * Asks the Worker, once, which of the ids it holds. The ids it names, or null for any other reply, a rejection or a timeout.
 * @param {HoldDeps} d
 * @param {string[]} ids
 * @param {{ limit?: { expire: () => void } | null, askLimit?: { expire: () => void } | null, nowLimit?: { expire: () => void } | null }} [owner] the entry an ask of
 *   its own is for: its limit is kept there, so a reset ends it at once
 * @param {'limit' | 'askLimit' | 'nowLimit'} [slot] the owner's field the limit is kept in
 * @returns {Promise<Set<string> | null>}
 */
async function askHeld(d, ids, owner, slot = 'limit') {
  const limit = deadline();
  if (owner !== undefined) owner[slot] = limit;
  try {
    const res = await limit.race(startFetch(d.fetcher, '/api/answers/held', () => requestInit(JSON.stringify({ ids }))));
    if (!isObj(res) || res.status !== 200 || !isFn(res.json)) return null;
    const body = await limit.race(jsonOf(res));
    if (!isObj(body) || !Object.hasOwn(body, 'held')) return null;
    const held = body.held;
    if (!Array.isArray(held) || !held.every((x) => typeof x === 'string')) return null;
    return new Set(held);
  } catch {
    return null;
  } finally {
    limit.clear();
    if (owner !== undefined && owner[slot] === limit) owner[slot] = null;
  }
}

/**
 * Asks the Worker which of the old-shape records (the ones with no stored body, from before the outbox) it holds,
 * newest first, HELD_ASK_MAX ids an ask, never twice a load for an id it answered. An id asked and not named gives W31
 * for its record's item, unless a record for the item with a later `at` was named: then it is deleted. An old-shape
 * record that was `sending` is deleted only when the Worker named it (it is settled, and it would hold its item busy);
 * one that was asked about and not named is kept, so W31 survives a reload.
 * One ask at a time: a call while one runs does nothing. Never rejects.
 * @returns {Promise<void>}
 */
export async function checkHeld() {
  const d = deps;
  if (d === null || asking || sendOnly) return;
  const gen = generation;
  asking = true;
  try {
    // A store read that never finishes ends the check by WRITE_TIMEOUT_MS, resolving nothing: the next load or show asks.
    const limit = deadline();
    /** @type {import('./device-key.js').HeldRecord[] | null} */
    let records;
    try {
      records = await limit.race(heldList());
    } finally {
      limit.clear();
    }
    if (gen !== generation || records === null) return;
    // The records here are `heldList`'s old six-field ones, written by a page that always counted 60 s and cannot carry a
    // wait: the window stays at the longest, UNDO_MS.
    const before = Date.now() - (UNDO_MS + HELD_GRACE_MS);
    const ask = records.filter((r) => !answered.has(r.id));
    ask.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    /** @type {Set<string>} */
    const touched = new Set();
    /** @type {Map<string, CardLine | null>} */
    const was = new Map();
    /** For each item, the `at` of its newest record named in this check's replies. @type {Map<string, number>} */
    const heldAt = new Map();
    let deferred = false;
    let dueMin = Infinity;
    for (let i = 0; i < ask.length; i += HELD_ASK_MAX) {
      const chunk = ask.slice(i, i + HELD_ASK_MAX);
      const held = await askHeld(d, chunk.map((r) => r.id));
      if (gen !== generation) return;
      // A failed ask resolves nothing; the next load or show asks again.
      if (held === null) break;
      for (const r of chunk) {
        const k = heldAt.get(r.item);
        if (held.has(r.id) && (k === undefined || r.at > k)) heldAt.set(r.item, r.at);
      }
      for (const r of chunk) {
        // A record of an earlier load still inside its hold and grace that this ask does not name: the old page's own
        // pagehide send may still be landing, so no W31 yet and not answered; it is asked once more WRITE_TIMEOUT_MS
        // later. A check of any kind concludes such an id only once WRITE_TIMEOUT_MS have passed since its first ask.
        const later0 = heldAt.get(r.item);
        if (!held.has(r.id) && r.at > before && !(later0 !== undefined && r.at < later0)) {
          const at = Date.now();
          const first = askedYoung.get(r.id);
          if (first === undefined) askedYoung.set(r.id, at);
          const due = (first ?? at) + WRITE_TIMEOUT_MS;
          if (at < due) {
            dueMin = Math.min(dueMin, due);
            deferred = true;
            continue;
          }
        }
        answered.add(r.id);
        if (held.has(r.id)) {
          // Delivered: the record would hold its item busy, so it goes.
          if (r.state === 'sending') void heldDelete(r.id);
          continue;
        }
        // The Worker holds a later answer to the item: this older record is done with, whichever window or load put it.
        const later = heldAt.get(r.item);
        if (later !== undefined && r.at < later) {
          void heldDelete(r.id);
          continue;
        }
        const w = missing.get(r.item);
        if (w !== undefined && w.at > r.at) continue;
        // Not named: its record is kept, so W31 stands across a reload; their next Confirm frees the item.
        if (!was.has(r.item)) was.set(r.item, lineFor(r.item));
        missing.set(r.item, { id: r.id, at: r.at, node: w31Node() });
        touched.add(r.item);
      }
    }
    // One timer for every record held back, armed for the earliest due time: the re-ask is one more check.
    if (deferred && (recheckTimer === null || recheckAt > dueMin)) {
      if (recheckTimer !== null) clearTimeout(recheckTimer);
      recheckAt = dueMin;
      recheckTimer = setTimeout(() => {
        recheckTimer = null;
        recheckAt = Infinity;
        if (gen === generation) checkHeld().catch(() => {});
      }, Math.max(0, dueMin - Date.now()));
    }
    let any = false;
    for (const item of touched) {
      const now = lineFor(item);
      const old = was.get(item) ?? null;
      if (now?.line !== old?.line || now?.confirm !== old?.confirm) any = true;
    }
    if (any) changed();
  } catch {
    // never rejects
  } finally {
    if (gen === generation) asking = false;
  }
}

/**
 * Kept for what imports it: no answer is ever "checking" now. A send that has no known outcome waits to send.
 * @param {string} _id
 * @returns {boolean}
 */
export function checking(_id) {
  return false;
}

/** Shown again, online again, or pageshow: the outbox is read and sent. Never throws. @returns {void} */
function visibilityChanged() {
  try {
    if (document.visibilityState === 'visible') {
      void flush();
      checkHeld().catch(() => {});
    }
  } catch {
    // never throws
  }
}

/** @returns {void} */
function backOnline() {
  try {
    void flush();
  } catch {
    // never throws
  }
}

/** Adds the listeners, once however often it is called. Nothing is sent when the page is hidden or left. @returns {void} */
function addLeaveListeners() {
  if (listening) return;
  listening = true;
  document.addEventListener('visibilitychange', visibilityChanged);
  window.addEventListener('online', backOnline);
  window.addEventListener('pageshow', backOnline);
}

/** @returns {void} */
function removeLeaveListeners() {
  if (!listening) return;
  listening = false;
  document.removeEventListener('visibilitychange', visibilityChanged);
  window.removeEventListener('online', backOnline);
  window.removeEventListener('pageshow', backOnline);
}

/** Tests only: forgets every entry and stops every timer. @returns {void} */
export function resetHoldState() {
  for (const e of byId.values()) {
    e.dead = true;
    if (e.timer !== null) clearTimeout(e.timer);
    e.timer = null;
    if (e.retryTimer !== null) clearTimeout(e.retryTimer);
    e.retryTimer = null;
    e.body = null;
    // A send in flight: its wait ends now, so no timer of its survives the reset.
    if (e.limit !== null) e.limit.expire();
    e.limit = null;
    if (e.askLimit !== null) e.askLimit.expire();
    e.askLimit = null;
    stopNowTimer(e);
    if (e.nowLimit !== null) e.nowLimit.expire();
    e.nowLimit = null;
  }
  byId = new Map();
  latest = new Map();
  if (ticker !== null) clearTimeout(ticker);
  ticker = null;
  removeLeaveListeners();
  coordinator = null;
  answered = new Set();
  dismissedIds = new Set();
  missing = new Map();
  askedYoung = new Map();
  if (recheckTimer !== null) clearTimeout(recheckTimer);
  recheckTimer = null;
  recheckAt = Infinity;
  if (readTimer !== null) clearTimeout(readTimer);
  readTimer = null;
  readFails = 0;
  for (const p of purging.values()) if (p.timer !== null) clearTimeout(p.timer);
  purging = new Map();
  asking = false;
  generation++;
  started = false;
  sendOnly = false;
  shows = false;
  drawnOn = false;
  drawnState = null;
  drawnSendNow = false;
  refusedUnder = undefined;
  for (const t of sentTimers) clearTimeout(t);
  sentTimers.clear();
  shownHeld = null;
  kept = null;
  lastNeedsCount = 0;
}

/** Tests only: copies of the memory entries, body included. @returns {{ id: string, item: string, body: string | null, heldAt: number, state: string }[]} */
export function heldEntriesForTests() {
  return [...byId.values()].map((e) => ({ id: e.id, item: e.item, body: e.body, heldAt: e.heldAt, state: e.state }));
}

/** How many answers needed the principal again when the announcer last looked; a rise is spoken, a fall is not. */
let lastNeedsCount = 0;

/**
 * Home's count: the `needsYou` items in the full run of the kept state, not live there; 0 while answering is off in
 * it, or with no state kept.
 * @returns {number}
 */
function homeNeedsCount() {
  const s = /** @type {any} */ (kept);
  if (!answersOn(s)) return 0;
  const need = new Set(needsYou().map((x) => x.item));
  return runOrder(s.display, null, holdsOf(s)).filter((x) => need.has(x) && liveAt(s, x) === null).length;
}

/** Announces "k not delivered" when Home's count is higher than at the last look, and remembers the count. Never throws. @returns {void} */
function announceNeedsRise() {
  try {
    const k = homeNeedsCount();
    const rose = k > lastNeedsCount;
    lastNeedsCount = k;
    if (rose) speak(`${k} not delivered`);
  } catch {
    // never throws
  }
}

/** What Your answers does when the hold changes, or null. Kept across a reset. @type {(() => void) | null} */
let answersChanged = null;

/**
 * Sets what is called after each hold change, for Your answers to redraw; null (or anything that is not a function)
 * unplugs it. It is given nothing.
 * @param {(() => void) | null} fn
 * @returns {void}
 */
export function useAnswersChanged(fn) {
  answersChanged = typeof fn === 'function' ? fn : null;
}

/** What the switch screen does when the count of answers in their Undo minute may have changed, or null. Kept across a reset. @type {(() => void) | null} */
let heldCountChanged = null;

/**
 * Sets what is called when `heldInMinute` may have changed (after each hold change, and each second while one is held),
 * for the switch screen to keep its line right; null (or anything that is not a function) unplugs it.
 * @param {(() => void) | null} fn
 * @returns {void}
 */
export function useHeldCountChanged(fn) {
  heldCountChanged = typeof fn === 'function' ? fn : null;
}

/** Calls the switch screen's watcher, if any. Never throws. @returns {void} */
function heldCountMayChange() {
  try {
    if (heldCountChanged !== null) heldCountChanged();
  } catch {
    // never throws
  }
}

/** Tells the card view a line changed, and puts the strip in step. Never throws. @returns {void} */
function changed() {
  restrip();
  heldCountMayChange();
  announceNeedsRise();
  try {
    if (answersChanged !== null) answersChanged();
  } catch {
    // never throws
  }
  try {
    if (deps !== null) deps.answeringChanged();
  } catch {
    // never throws
  }
}

/**
 * The send body, after every shape is checked, or null.
 * @param {unknown} signed
 * @returns {{ id: string, item: string, choice: 'proposed' | 'option', text: string, body: string, session: string } | null}
 */
function bodyOf(signed) {
  if (!isObj(signed)) return null;
  const answer = signed.answer;
  if (typeof signed.item !== 'string' || signed.item === '') return null;
  if (!isObj(answer) || !isObj(answer.offers) || typeof signed.key !== 'string') return null;
  if (!Object.hasOwn(answer.offers, signed.key)) return null;
  const offer = answer.offers[signed.key];
  if (!isObj(offer)) return null;
  if (typeof signed.session !== 'string' || !ANSWER_ID_RE.test(signed.session)) return null;
  if (typeof signed.signature !== 'string' || !RAW_SIGNATURE_RE.test(signed.signature)) return null;
  const id = ownOf(answer, 'id');
  const rev = ownOf(answer, 'rev');
  const kind = ownOf(answer, 'kind');
  const choice = ownOf(offer, 'choice');
  const text = ownOf(offer, 'text');
  if (typeof id !== 'string' || !ANSWER_ID_RE.test(id)) return null;
  if (typeof rev !== 'string' || !HEX64_RE.test(rev)) return null;
  if (typeof kind !== 'string' || !ANSWER_KINDS.includes(/** @type {any} */ (kind))) return null;
  if (typeof choice !== 'string' || !CHOICES.includes(/** @type {any} */ (choice))) return null;
  if (typeof text !== 'string') return null;
  const body = JSON.stringify({
    answer: { id, item: signed.item, kind, choice, text, rev, session: signed.session, signature: signed.signature },
  });
  return { id, item: signed.item, choice: /** @type {'proposed' | 'option'} */ (choice), text, body, session: signed.session };
}

/** An own property's value, or undefined. @param {Record<string, any>} o @param {string} k @returns {unknown} */
function ownOf(o, k) {
  return Object.hasOwn(o, k) ? o[k] : undefined;
}

/** The session a stored body was signed under, or null. @param {string | null} body @returns {string | null} */
function sessionOf(body) {
  try {
    if (body === null) return null;
    const parsed = JSON.parse(body);
    const s = isObj(parsed) && isObj(parsed.answer) ? parsed.answer.session : null;
    return typeof s === 'string' ? s : null;
  } catch {
    return null;
  }
}

// ---- The clock: the minute of Undo ----

/** @returns {number} */
function perfNow() {
  try {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  } catch {
    return Date.now();
  }
}

/**
 * The one place the minute is counted. Within a page it runs on the monotonic clock from when the page took the
 * record; across loads it runs from the stored `at`. The time spent is the larger of the two, so a clock set forward
 * can only end the minute sooner and one set back never holds an answer longer than a minute. Clamped to 0-60 s.
 * The wait is the entry's own when the page holds it, else the record's `wait`, else UNDO_MS. Clamped to 0 to that wait.
 * @param {{ id: string, at: number, wait?: number }} rec
 * @returns {number}
 */
export function undoLeftMs(rec) {
  const e = byId.get(rec.id);
  const wait = e !== undefined ? e.wait : typeof rec.wait === 'number' ? rec.wait : UNDO_MS;
  let spent = Math.max(0, Date.now() - rec.at);
  if (e !== undefined) spent = Math.max(spent, e.base + (perfNow() - e.perf0));
  return Math.min(wait, Math.max(0, wait - spent));
}

/** A held answer is sent at once, so it is always due. @param {{ id: string, at: number }} _rec @returns {boolean} */
const dueNow = (_rec) => true;

/**
 * Whether the entry draws the pill (W12 and its strip): held, held at the site, and sending or waiting while the
 * minute lasts. `undoLeftMs` is the one clock.
 * @param {HoldEntry} e @returns {boolean}
 */
function drawsPill(e) {
  if (e.handle === null) return false;
  // Once asked to go at once it may have gone: nothing is offered to take it back.
  if (e.now === 'asked') return false;
  // Under Off nothing is drawn to undo, in any state.
  if (e.wait === 0) return false;
  if (e.state === 'held' || e.state === 'atSite') return true;
  return (e.state === 'sending' || e.state === 'waiting') && entryLeft(e) > 0;
}

/** @param {HoldEntry} e @returns {number} */
function entryLeft(e) {
  return undoLeftMs({ id: e.id, at: e.heldAt });
}

/** @param {HoldEntry} e @returns {number} */
function secondsLeft(e) {
  return Math.max(1, Math.ceil(entryLeft(e) / 1000));
}

/** Changes the seconds on every held line and strip in place, each second while any entry is held. @returns {void} */
function tick() {
  ticker = null;
  try {
    let any = false;
    for (const e of byId.values()) {
      if (!drawsPill(e)) continue;
      any = true;
      const n = secondsLeft(e);
      if (e.handle !== null) e.handle.setSeconds(n);
      if (e.strip !== null) e.strip.setSeconds(n);
    }
    // The held rows of Your answers read the same clock.
    refreshHeldRows();
    restrip();
    // A minute that ran out while nothing was sent (the page hidden) takes the answer out of the switch screen's count.
    heldCountMayChange();
    if (any) ticker = setTimeout(tick, 1000);
  } catch {
    // never throws
  }
}

/** @returns {void} */
function startTicker() {
  if (ticker === null) ticker = setTimeout(tick, 1000);
}

/** Gives a line its tone class, where the line is built: trouble is red, neutral is muted. Returns the node. @template {Node} T @param {T} node @param {'tone-trouble' | 'tone-neutral'} tone @returns {T} */
function toned(node, tone) {
  try {
    /** @type {any} */ (node).classList.add(tone);
  } catch {
    // a node with no class list stays plain
  }
  return node;
}

/** A text line with its tone, or null if building it throws. @param {string} text @param {'tone-trouble' | 'tone-neutral'} tone @returns {HTMLElement | null} */
function lineOrNull(text, tone) {
  try {
    return toned(textLine(text), tone);
  } catch {
    return null;
  }
}

// ---- The entries, and what each state draws ----

/** The entry's state as it is now, not as the checker narrowed it before an await. @param {HoldEntry} e @returns {HoldEntry['state']} */
function stateOf(e) {
  return e.state;
}

/** @param {HoldEntry} e @returns {boolean} */
function stateEnds(e) {
  return e.state === 'sent' || e.state === 'undone' || e.state === 'dropped' || e.state === 'gone';
}

/**
 * A new entry, in no state yet.
 * @param {{ id: string, item: string, choice: 'proposed' | 'option', text: string, body: string | null, session: string | null, heldAt: number, key: string | null, base: number, wait?: number }} o
 * @returns {HoldEntry}
 */
function newEntry(o) {
  /** @type {() => void} */
  let ready = () => {};
  /** @type {Promise<void>} */
  const promise = new Promise((resolve) => {
    ready = resolve;
  });
  /** @type {HoldEntry} */
  const e = {
    id: o.id, item: o.item, key: o.key, text: o.text, choice: o.choice, body: o.body, session: o.session, heldAt: o.heldAt,
    state: 'init', error: null, memoryOnly: false, committedSeq: null, timer: null, retryTimer: null, handle: null, strip: null,
    line: null, lineAt: 0, notice: null, sentNote: null, told: null, sentAt: null, sentStrip: null,
    stripShownAt: null, dead: false, gen: generation, ops: 0, undoing: null, claiming: false,
    token: null, claimAt: null, foreign: false, tries: 0, trying: null, withdrawing: false, withdrawTries: 0,
    base: o.base, perf0: perfNow(), ready: promise, wait: o.wait ?? UNDO_MS, limit: null, askLimit: null, rowFive: null, undoBy: null, notReached: false,
    now: null, doubt: false, shut: 0, nowTries: 0, nowTimer: null, nowLimit: null,
  };
  /** @type {any} */ (e).resolveReady = ready;
  return e;
}

/** @param {HoldEntry} e @returns {void} */
function resolveReady(e) {
  try {
    /** @type {any} */ (e).resolveReady();
  } catch {
    // never throws
  }
}

/** Puts the entry in the page's maps; it is its item's latest unless a newer one is. @param {HoldEntry} e @returns {void} */
function register(e) {
  byId.set(e.id, e);
  const was = latest.get(e.item);
  if (was === undefined || was.heldAt <= e.heldAt) latest.set(e.item, e);
}

/**
 * Whether an entry in state `to` is given the pill: held while its wait is above 0, and held at the site, sending or
 * waiting only while time is left.
 * @param {HoldEntry} e @param {HoldEntry['state']} to @returns {boolean}
 */
function armsPill(e, to) {
  if (to === 'held') return e.wait > 0;
  return (to === 'atSite' || to === 'sending' || to === 'waiting') && entryLeft(e) > 0;
}

/**
 * Moves an entry to a state and draws its line. Timers the old state kept go; a line with Cancel that is replaced
 * starts the card's tap guard again, so Confirm never appears under a finger.
 * @param {HoldEntry} e
 * @param {HoldEntry['state']} to
 * @returns {void}
 */
function setState(e, to) {
  const from = e.state;
  if (from !== to) {
    e.state = to;
    e.notice = null;
    nowFollows(e, to);
    if (to === 'cancelling' && offNow()) keepUndo(e);
    // The minute's timer stays while the entry may still draw the pill, and through an Undo that is being asked.
    if (to !== 'held' && to !== 'atSite' && to !== 'sending' && to !== 'waiting' && to !== 'cancelling' && e.timer !== null) {
      clearTimeout(e.timer);
      e.timer = null;
    }
    if (e.retryTimer !== null) {
      clearTimeout(e.retryTimer);
      e.retryTimer = null;
    }
    if ((from === 'waiting' || from === 'cancelling') && to !== 'waiting' && to !== 'cancelling') {
      try {
        restartGuardOnly();
      } catch {
        // the guard is the card's
      }
    }
    if (e.handle === null && armsPill(e, to)) armHeld(e);
  }
  // A line is built where the state changes; a read of the store that finds the same state leaves the node alone.
  if (from !== to || e.line === null) {
    e.line = buildLine(e);
    e.lineAt = Date.now();
  }
}

/** Sets or clears the one-line notice of an entry and draws its line again. @param {HoldEntry} e @param {string | null} text @returns {void} */
function setNotice(e, text) {
  e.notice = text;
  // The page says that the Undo did not work: what comes later is not said to be too late for it.
  e.tapped = false;
  if (drawsPill(e) && e.handle !== null) {
    // The held line is one node with a ticking clock: the notice sits in it, in a span of its own.
    e.handle.node.querySelector('.held-notice')?.remove();
    if (text !== null) e.handle.node.appendChild(h('span', { class: 'held-notice' }, ' ' + text));
  }
  // The strip says it too: the card the answer belongs to may not be the one on screen.
  if (drawsPill(e) && e.strip !== null) {
    const p = e.strip.node.querySelector('p');
    if (p !== null) {
      p.querySelector('.held-notice')?.remove();
      if (text !== null) p.appendChild(h('span', { class: 'held-notice' }, ' ' + text));
    }
  }
  e.line = buildLine(e);
  e.lineAt = Date.now();
}

/** @param {HoldEntry} e @returns {string | null} the key of the offer the principal chose */
function keyOfEntry(e) {
  if (typeof e.key === 'string') return e.key;
  try {
    const s = /** @type {any} */ (kept);
    const items = isObj(s) && isObj(s.display) && Array.isArray(s.display.items) ? s.display.items : [];
    const item = items.find((/** @type {any} */ i) => isObj(i) && i.id === e.item);
    if (item === undefined) return null;
    for (const o of offers(/** @type {any} */ (item))) if (o.choice === e.choice && o.text === e.text) return o.key;
  } catch {
    // no key: the card ticks nothing
  }
  return null;
}

/** The line of a waiting or sending answer: the principal's choice, and Cancel while no try is under way. @param {HoldEntry} e @param {boolean} withCancel @returns {HTMLElement | null} */
function waitingLine(e, withCancel) {
  try {
    const p = h('p', { class: 'held-line' }, WORDS.waiting, ' ', h('span', { class: 'held-choice' }, e.text));
    if (e.notice !== null) p.appendChild(document.createTextNode(' ' + e.notice));
    if (withCancel) {
      const button = h('button', { type: 'button', class: 'held-cancel' }, WORDS.cancel);
      const built = Date.now();
      button.addEventListener('click', () => {
        try {
          // A node drawn again after a try counts from that redraw: the guard starts afresh with the line.
          if (Date.now() - Math.max(built, e.lineAt ?? 0) < TAP_GUARD_MS || inAdvanceGuard()) return;
          void cancel(e.id);
        } catch {
          // never throws
        }
      });
      p.appendChild(document.createTextNode(' '));
      p.appendChild(button);
    }
    // Held in this page's memory alone: closing the page loses it, and the line says so.
    if (e.memoryOnly) p.appendChild(h('span', { class: 'held-lose' }, ' ' + WORDS.lose));
    return toned(p, 'tone-neutral');
  } catch {
    return null;
  }
}

/**
 * The card's line for an Undo that has not reached the site: the words and Try again, which asks the site at once.
 * Only the card line has the button; the strip and Your answers say it without.
 * @param {HoldEntry} e @returns {HTMLElement | null}
 */
function undoNotReachedLine(e) {
  try {
    const p = h('p', { class: 'held-line' }, e.kept === true ? unreachedWords(e) : WORDS.undoNotReached, ' ');
    const button = h('button', { type: 'button', class: 'held-retry' }, WORDS.tryAgain);
    const built = Date.now();
    button.addEventListener('click', () => {
      try {
        if (Date.now() - Math.max(built, e.lineAt ?? 0) < TAP_GUARD_MS || inAdvanceGuard()) return;
        void withdraw(e);
      } catch {
        // never throws
      }
    });
    p.appendChild(button);
    return toned(p, 'tone-neutral');
  } catch {
    return null;
  }
}

/** The card's line for a refusal, by the reason kept with it. @param {HoldEntry} e @returns {HTMLElement | null} */
function refusalLine(e) {
  const line = refusalBase(e);
  if (line === null) return null;
  // The words alone (Your answers draws the same), then Dismiss after them.
  refusalWords.set(e, line.textContent ?? '');
  try {
    const button = h('button', { type: 'button', class: 'held-dismiss' }, WORDS.dismiss);
    const built = Date.now();
    button.addEventListener('click', () => {
      try {
        if (Date.now() - built < TAP_GUARD_MS || inAdvanceGuard()) return;
        void dismiss(e.id);
      } catch {
        // never throws
      }
    });
    line.appendChild(document.createTextNode(' '));
    line.appendChild(button);
  } catch {
    // the words stand without the button
  }
  return line;
}

/** The words of each refused entry's card line, without the Dismiss button. @type {WeakMap<HoldEntry, string>} */
const refusalWords = new WeakMap();

/** The card's line for a refusal, before Dismiss. @param {HoldEntry} e @returns {HTMLElement | null} */
function refusalBase(e) {
  const error = e.error;
  withheld.delete(e);
  if (error === 'unstored') return lineOrNull(WORDS.unstored, 'tone-trouble');
  if (error === 'live') return lineOrNull(WORDS.live, 'tone-trouble');
  if (error === 'ended') return lineOrNull(W11, 'tone-trouble');
  // A refusal other than ended and live: the added sources are asked first, in the order added; the first line wins.
  if (error !== null) {
    for (const s of sources) {
      try {
        const got = typeof s.lineForRefusal === 'function' ? s.lineForRefusal(e.item, error) : null;
        if (!isObj(got) || !isObj(got.line) || typeof got.confirm !== 'boolean') continue;
        if (!got.confirm) withheld.add(e);
        return /** @type {HTMLElement} */ (got.line);
      } catch {
        // a source that throws gives no line
      }
    }
  }
  if (error === 'rev') return lineOrNull(WORDS.changed, 'tone-trouble');
  const why = error !== null && Object.hasOwn(REFUSED_WHY, error) ? REFUSED_WHY[error] : 'no reason given';
  return lineOrNull(`Not delivered: the site refused it (${why})`, 'tone-trouble');
}

/** The reason drawn in a refusal's line, by the word kept with it; a word not here is drawn "no reason given". @type {Readonly<Record<string, string>>} */
const REFUSED_WHY = Object.freeze({
  barred: 'this item does not take answers from here',
  kind: 'the wrong kind of answer',
  text: 'the text is too long',
  'too-large': 'the answer is too large',
  'answer-signature': "this phone's key did not check",
  version: 'this page is out of date: reload it',
  'not-issued': 'this page was out of step: reload it',
  mode: 'the Face ID setting did not match',
  session: 'your sign-in had ended',
  guard: 'the site could not check it',
  'bad-request': 'the site could not read it',
  refused: 'answering is switched off',
});

/** The waiting line last drawn for each entry, with the words it was drawn from. @type {WeakMap<HoldEntry, {key: string, node: HTMLElement}>} */
const waitingNodes = new WeakMap();

/** The line an entry draws in its state, built once where the state changes. @param {HoldEntry} e @returns {HTMLElement | null} */
function buildLine(e) {
  // The pill (W12 with Undo) is drawn while the minute lasts, whether the answer is held, being sent, waiting or at the site.
  if (drawsPill(e)) return /** @type {HeldHandle} */ (e.handle).node;
  if (e.now === 'asked') return nowLine(e);
  switch (e.state) {
    case 'held':
    case 'atSite':
      // Under Off an answer that has not left the phone waits with Cancel, which only deletes it from the phone.
      if (e.state === 'held' && e.wait === 0) return waitingLine(e, true);
      return e.handle === null ? null : e.handle.node;
    case 'waiting': {
      // The same words as the waiting line already drawn for this entry: the same node stays, so a failed try that
      // draws the waiting line again does not rebuild it.
      const key = `${e.text}\u0000${e.notice ?? ''}`;
      const had = waitingNodes.get(e);
      if (had !== undefined && had.key === key) return had.node;
      const node = waitingLine(e, true);
      if (node !== null) waitingNodes.set(e, { key, node });
      return node;
    }
    case 'sending':
      return waitingLine(e, false);
    case 'cancelling':
      // An Undo of an answer the site holds says so, and that it has not reached the site until it has: with Try again
      // while the minute lasts (a kept one however long it takes). A Cancel keeps its own word.
      if (e.notReached && (e.kept === true || entryLeft(e) > 0)) return undoNotReachedLine(e);
      if (e.notReached) return lineOrNull(unreachedWords(e), 'tone-neutral');
      return lineOrNull(e.undoBy !== null ? WORDS.undoing : WORDS.cancelling, 'tone-neutral');
    case 'refused':
      return refusalLine(e);
    case 'undone':
      return e.line;
    case 'sent':
      return e.sentNote;
    default:
      return null;
  }
}

/**
 * Builds the held line and strip of an entry and sets the timer that wakes the page when its minute ends.
 * @param {HoldEntry} e
 * @returns {void}
 */
function armHeld(e) {
  /** @returns {void} */
  const onLineUndo = () => {
    if (Date.now() - Math.max(e.heldAt, e.backAt ?? 0) < TAP_GUARD_MS || inAdvanceGuard()) return;
    void undo(e.id, 'line');
  };
  const onStripUndo = async () => {
    if (Date.now() - (e.stripShownAt ?? e.heldAt) < TAP_GUARD_MS) return;
    const took = await undo(e.id, 'strip');
    // An answer the site holds is being withdrawn: the principal moves at the tap, as they do when a record is deleted, and the
    // withdraw's verdict is then drawn as the card line's Undo.
    const withdrawing = e.state === 'cancelling' && e.undoBy === 'strip';
    // From a run card or the end the principal goes back to that card, where the card's line speaks; anywhere else the strip
    // keeps W13 for its 3 s. So too on their own card with its held line hidden: the strip was that card's Undo, they
    // stay, and the strip keeps W13 for its 3 s. With answering not on no card speaks, so they stay too.
    if (took && !offNow() && (e.state === 'undone' || withdrawing) && /^#\/run\//.test(location.hash) && e.item !== onScreenItem() && moveForStripUndo(e.item)) {
      if (withdrawing) e.undoBy = 'line';
      else e.told = null;
      restrip();
    }
  };
  // An answer held in this page's memory alone has no W12 tail: no later load can say anything of it.
  e.handle = heldLine(secondsLeft(e), onLineUndo, false, false, !e.memoryOnly);
  // The held line is a calm status: its tone is set here, where its node is built.
  toned(e.handle.node, 'tone-neutral');
  // An answer the store would not keep is held in this page's memory only: the principal is told once, in the line itself.
  if (e.memoryOnly) e.handle.node.appendChild(h('span', { class: 'held-lose' }, ' ' + WORDS.lose));
  e.strip = heldLine(secondsLeft(e), onStripUndo, true);
  // The strip says it too, after Undo: the card the answer belongs to may not be the one on screen.
  if (e.memoryOnly) e.strip.node.querySelector('p')?.appendChild(h('span', { class: 'held-lose' }, ' ' + WORDS.lose));
  scheduleDue(e);
  startTicker();
}

/** Sets the timer that sends a held answer when its minute ends (or `atLeast` ms from now, if later), if the page is shown then. @param {HoldEntry} e @param {number} [atLeast] @returns {void} */
function scheduleDue(e, atLeast = 0) {
  if (e.timer !== null) clearTimeout(e.timer);
  e.timer = setTimeout(() => {
    e.timer = null;
    try {
      if (e.dead) return;
      // The minute is over: an answer held at the site is Sent, and a line that drew the pill is drawn again.
      if (e.state === 'atSite') {
        if (entryLeft(e) > 0) scheduleDue(e);
        else void finishAtSite(e);
        return;
      }
      if (e.state === 'sending' || e.state === 'waiting' || e.state === 'cancelling') {
        if (entryLeft(e) > 0) {
          scheduleDue(e);
          return;
        }
        // From here on it is drawn with no Undo, and takes none.
        if (e.state !== 'cancelling') e.handle = null;
        if (e.state !== 'cancelling' || e.undoBy !== null) {
          e.line = buildLine(e);
          e.lineAt = Date.now();
          sayUnreached(e);
          changed();
        }
        return;
      }
      if (e.state !== 'held') return;
      // With the hold unplugged nothing can be sent: it waits in memory (its record is still held) until it is plugged.
      if (deps === null) {
        e.unplugged = true;
        setState(e, 'waiting');
        changed();
        return;
      }
      // Nothing is sent while the page is hidden: the next show sends it.
      if (!pageVisibleNow()) return;
      void claimAndSend(e, dueNow);
    } catch {
      // never throws
    }
  }, Math.max(atLeast, Math.ceil(entryLeft(e))));
}

/**
 * Sets the timer of the next try of a waiting answer, of a claim another page left that may go stale, or of a
 * withdraw, as its state needs. Never throws.
 * @param {HoldEntry} e
 * @param {number} [atLeast] the timer is set no sooner than this many ms from now
 * @returns {void}
 */
function armWake(e, atLeast = 0) {
  try {
    if (e.retryTimer !== null) clearTimeout(e.retryTimer);
    e.retryTimer = null;
    if (e.dead || deps === null) return;
    /** @type {number | null} */
    let wait = null;
    if (e.state === 'waiting') wait = e.tries <= 0 ? 0 : (RETRY_GAPS_MS[e.tries - 1] ?? RETRY_EVERY_MS);
    else if (e.state === 'sending' && e.foreign && typeof e.claimAt === 'number') wait = Math.max(0, e.claimAt + STALE_WAKE_MS - Date.now());
    else if (e.state === 'cancelling') wait = e.withdrawTries <= 0 ? 0 : (RETRY_GAPS_MS[e.withdrawTries - 1] ?? RETRY_EVERY_MS);
    else if (e.state === 'held') wait = 0;
    if (wait === null) return;
    wait = Math.max(wait, atLeast);
    e.retryTimer = setTimeout(() => {
      e.retryTimer = null;
      try {
        if (e.dead || !pageVisibleNow()) return;
        if (e.state === 'cancelling') void withdraw(e);
        else void claimAndSend(e, dueNow);
      } catch {
        // never throws
      }
    }, wait);
  } catch {
    // never throws
  }
}

/**
 * Runs one store operation for an entry, so a read of the store meanwhile leaves the entry as it is.
 * @template T
 * @param {HoldEntry} e
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withOp(e, fn) {
  e.ops++;
  try {
    return await fn();
  } finally {
    e.ops--;
  }
}

// ---- Reading the outbox ----

/**
 * Makes the page's entries agree with the store. An entry with a store operation under way, a settled one, and a
 * record with no body (old shape) are left alone. A record that is gone from the store, read after the entry's own
 * write had committed, is gone. A read that fails (outboxRead gives null) changes nothing: it is never taken for an
 * empty store, and the read is tried again later. Never throws.
 * @param {boolean} [force] a 'sent' entry whose settle did not take is put back to what the store says
 * @returns {Promise<boolean | null>} whether anything changed; null when the store could not be read
 */
async function loadOutbox(force = false) {
  try {
    const gen = generation;
    const startSeq = commitSeq;
    const all = await outboxRead();
    if (gen !== generation) return false;
    if (all === null) return null;
    readFails = 0;
    let any = false;
    /** @type {Set<string>} */
    const seen = new Set();
    // The Mac refusals the principal has dismissed: their card lines are not drawn again.
    const dismissedBefore = dismissedIds.size;
    for (const r of all) if (r.state === 'dismissed') dismissedIds.add(r.id);
    if (dismissedIds.size !== dismissedBefore) any = true;
    // The answers another tab's Undo withdrew from the site.
    /** @type {Set<string>} */
    const withdrawnIds = new Set();
    for (const r of all) if (r.state === 'withdrawn') withdrawnIds.add(r.id);
    // The answers the site let go before their wait ended, as another tab saw it, and those whose end was dismissed there.
    const releasedIds = new Set(all.filter((r) => r.state === 'released').map((r) => r.id));
    const goneIds = new Set(all.filter((r) => r.state === 'dismissed').map((r) => r.id));
    for (const r of all) {
      if (r.state === 'dismissed' || r.state === 'withdrawn' || r.state === 'released') continue;
      // An old-shape record (no stored body) is the held check's. A record held at the site has no body either, but it
      // is no old shape: it is not skipped.
      if (r.state !== 'atSite' && r.body === null && (r.state === 'held' || r.state === 'sending')) continue;
      seen.add(r.id);
      let e = byId.get(r.id);
      if (e === undefined) {
        // A record without `wait` is an older one: it counts 60 s.
        const wait = r.wait ?? UNDO_MS;
        e = newEntry({ id: r.id, item: r.item, choice: r.choice, text: r.text, body: r.body, session: sessionOf(r.body), heldAt: r.at, key: null, base: Math.min(wait, Math.max(0, Date.now() - r.at)), wait });
        e.committedSeq = 0;
        // An Undo from before this load; with no wait there was only Cancel.
        if (r.state === 'cancelling') {
          keepUndo(e);
          e.tapped = wait > 0;
        }
        register(e);
        resolveReady(e);
      }
      if (syncEntry(e, r, force, commitSeq === startSeq)) any = true;
    }
    for (const e of byId.values()) {
      if (seen.has(e.id) || e.dead || e.ops > 0 || e.memoryOnly || e.trying !== null) continue;
      if (e.committedSeq === null || e.committedSeq > startSeq) continue;
      if (releasedIds.has(e.id) && (e.state === 'held' || e.state === 'waiting' || e.state === 'sending' || e.state === 'atSite')) {
        e.sentBy = 'send';
        markSent(e);
        any = true;
      } else if (drawnSendNow && goneIds.has(e.id) && e.state === 'atSite') {
        // It may have been "Not delivered" there, and its end was seen: it goes quietly, never Sent.
        setState(e, 'gone');
        any = true;
      } else if ((e.state === 'atSite' || e.state === 'cancelling') && withdrawnIds.has(e.id)) {
        // Another tab's withdraw took it back from the site (this tab held it, or was withdrawing it too and lost the
        // record's delete): undone here too, inside the minute or after it, never Sent and never just gone.
        drawUndone(e, e.state === 'cancelling' && e.undoBy === 'strip' ? 'strip' : 'line');
        any = true;
      } else if (e.unsure === true) {
        // What the site may not hold is never taken for sent: it is asked on.
        continue;
      } else if (e.state === 'atSite' && entryLeft(e) <= 0) {
        // Another tab finished it at the minute's end, leaving no withdrawn marker: it is Sent here too.
        e.sentBy = 'send';
        markSent(e);
        any = true;
      } else if (e.state === 'held' || e.state === 'waiting' || e.state === 'sending' || e.state === 'atSite' || e.state === 'cancelling' || e.state === 'refused') {
        setState(e, 'gone');
        any = true;
      }
    }
    if (any) changed();
    return any;
  } catch {
    return false;
  }
}

/**
 * A read of the outbox did not work: it is tried again later, at the retry gaps a waiting answer has, while the page
 * is shown. Nothing is changed meanwhile. Never throws.
 * @returns {void}
 */
function readFailed() {
  try {
    readFails += 1;
    if (readTimer !== null) clearTimeout(readTimer);
    const gen = generation;
    readTimer = setTimeout(() => {
      readTimer = null;
      if (gen !== generation || !pageVisibleNow()) return;
      void flush();
    }, RETRY_GAPS_MS[readFails - 1] ?? RETRY_EVERY_MS);
  } catch {
    // never throws
  }
}

/**
 * Brings one entry to what its stored record says. True when something it draws changed. An entry drawn gone is
 * brought back when a later read finds its record again: a wrong gone is never final.
 * @param {HoldEntry} e
 * @param {import('./device-key.js').OutboxRecord} r
 * @param {boolean} force
 * @param {boolean} [revive] a gone entry may come back (no commit happened since the read began)
 * @returns {boolean}
 */
function syncEntry(e, r, force, revive = false) {
  // An answer held in memory alone is never drawn from the store: a record of it there is a late write, being purged.
  if (e.dead || e.ops > 0 || e.state === 'writing' || e.memoryOnly) return false;
  if (stateEnds(e) && !(force && e.state === 'sent') && !(revive && e.state === 'gone')) return false;
  const before = e.state + '|' + e.claimAt + '|' + e.tries + '|' + e.foreign + '|' + e.wait + '|' + e.now;
  e.tries = r.tries;
  e.claimAt = r.claimAt;
  // Still sending in the store under the claim whose send got the 201: its atSite write has not landed, and it is read
  // as held at the site, never as another page's send.
  const atSiteUnwritten = r.state === 'sending' && typeof e.atSiteToken === 'string' && r.claim === e.atSiteToken;
  if (atSiteUnwritten) e.claimAt = null;
  // The entry's wait always follows its record's (absent means 60 s), except for this page's own 201, whose write is
  // still to land and which is the newer word.
  if (!atSiteUnwritten) followWait(e, r.wait ?? UNDO_MS);
  switch (atSiteUnwritten ? 'atSite' : r.state) {
    case 'held':
      e.body = r.body;
      setState(e, 'held');
      if (e.timer === null) scheduleDue(e);
      break;
    case 'waiting':
      e.body = r.body;
      e.token = null;
      e.foreign = false;
      setState(e, 'waiting');
      armWake(e);
      break;
    case 'sending': {
      e.body = r.body;
      e.foreign = !(e.token !== null && r.claim === e.token);
      setState(e, 'sending');
      if (e.foreign) armWake(e);
      break;
    }
    case 'atSite':
      e.body = null;
      e.token = null;
      e.foreign = false;
      setState(e, 'atSite');
      if (entryLeft(e) <= 0) void finishAtSite(e);
      else if (e.timer === null) scheduleDue(e);
      break;
    case 'cancelling':
      e.body = null;
      e.token = null;
      e.foreign = false;
      // Another tab took it back while it offered Undo.
      if (drawsPill(e)) e.tapped = true;
      setState(e, 'cancelling');
      armWake(e);
      break;
    case 'refused':
      e.body = null;
      e.token = null;
      e.error = r.reason === ONCE_HELD ? 'unstored' : r.reason;
      setState(e, 'refused');
      if (r.reason === 'rev' && e.rowFive === null) e.rowFive = 'armed';
      break;
    default:
      break;
  }
  if (r.state === 'atSite' || r.state === 'sending' || r.state === 'waiting') followMark(e, r.now === true);
  return before !== e.state + '|' + e.claimAt + '|' + e.tries + '|' + e.foreign + '|' + e.wait + '|' + e.now;
}

/**
 * Takes the wait its record says, and draws the line again if that changed what it offers: the pill goes, or is made.
 * @param {HoldEntry} e @param {number} wait @returns {void}
 */
function followWait(e, wait) {
  if (e.wait === wait) return;
  e.wait = wait;
  if (e.handle === null && armsPill(e, e.state)) armHeld(e);
  // The minute's timer was set for the old wait: a changed wait ends the pill at its own time.
  if (e.timer !== null) scheduleDue(e);
  e.line = buildLine(e);
  e.lineAt = Date.now();
}

/** Reads the outbox again and draws it. @param {boolean} [force] @returns {Promise<boolean>} whether the store could be read */
async function resync(force = false) {
  // A read the store never answers counts as a failed one, as a read that gave null does.
  if ((await within(loadOutbox(force))) !== null) return true;
  readFailed();
  return false;
}

/**
 * The outbox is read, then each due held answer and each waiting one is taken and sent, and each cancelling one's
 * withdraw is asked, while the page is shown. Run on load, on show, on online and by the entries' own timers' wake.
 * Never rejects.
 * @returns {Promise<void>}
 */
async function flush() {
  try {
    const d = deps;
    if (d === null) return;
    const gen = generation;
    // A read that failed or hung changes nothing, and is tried again later; only an answer held in memory alone, which
    // the store never speaks for, goes on.
    let readOk = true;
    if ((await within(loadOutbox())) === null) {
      readOk = false;
      if (gen === generation) readFailed();
    }
    if (gen !== generation || !pageVisibleNow()) return;
    // An Undo is asked in this same step, and a send only after its claim is stored: every Undo goes out first.
    for (const e of [...byId.values()]) {
      if (e.dead || (!readOk && !e.memoryOnly)) continue;
      if (e.state === 'held') {
        // Sent at once (claimed once, by token); a hidden page never gets here.
        void claimAndSend(e, dueNow);
        if (e.timer === null) scheduleDue(e);
      } else if (e.state === 'atSite') {
        if (entryLeft(e) <= 0) void finishAtSite(e);
        else if (e.timer === null) scheduleDue(e);
      } else if (e.state === 'waiting') {
        void claimAndSend(e, dueNow);
      } else if (e.state === 'sending' && e.foreign) {
        if (typeof e.claimAt === 'number' && Date.now() - e.claimAt >= STALE_WAKE_MS) void claimAndSend(e, dueNow);
        else armWake(e);
      } else if (e.state === 'cancelling') {
        void withdraw(e);
      }
    }
    for (const e of byId.values()) if (readOk || e.memoryOnly) void askNow(e);
  } catch {
    // never rejects
  }
}

// ---- Sending ----

/** @returns {string} */
function newToken() {
  tokenSeq += 1;
  return 'p' + generation + '-' + tokenSeq.toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

/** @param {HoldEntry} e @param {string} token @param {(rec: { id: string, at: number }) => boolean} isDue @returns {Promise<{ body: string, tries: number, claimAt: number, left: boolean, marked: boolean } | null>} `left`: a send another page left under way was taken over; `marked`: the record has the second tap's mark */
async function claimStore(e, token, isDue) {
  if (e.memoryOnly) {
    const ok = e.body !== null && ((e.state === 'held' && isDue({ id: e.id, at: e.heldAt })) || e.state === 'waiting');
    return ok ? { body: /** @type {string} */ (e.body), tries: e.tries, claimAt: Date.now(), left: false, marked: false } : null;
  }
  let left = false;
  // A claim the store does not answer in WRITE_TIMEOUT_MS counts as failed (a claim that lands later goes stale).
  const rec = await within(outboxClaim(e.id, token, Date.now(), isDue, (was) => (left = was === 'sending')));
  if (rec === null || rec.body === null) return null;
  commitSeq += 1;
  return { body: rec.body, tries: rec.tries, claimAt: rec.claimAt ?? Date.now(), left, marked: rec.now === true };
}

/**
 * Whether the answer has ended or been taken back; an Undo that is being stored is waited for first. A send, and the
 * end of the wait, then change nothing more of it. @param {HoldEntry} e @returns {Promise<boolean>}
 */
async function takenBack(e) {
  if (e.undoing !== null) await e.undoing;
  return e.state === 'cancelling' || stateEnds(e);
}

/** @param {HoldEntry} e @param {string} token @param {'waiting' | 'sent' | 'refused' | 'gone'} to @param {string} [reason] @param {boolean} [noTry] @returns {Promise<boolean>} */
async function settleStore(e, token, to, reason, noTry = false) {
  if (e.memoryOnly) return true;
  // A settle the store does not answer in WRITE_TIMEOUT_MS counts as failed.
  const ok = (await within(outboxSettle(e.id, token, to, reason, noTry))) === true;
  if (ok) commitSeq += 1;
  return ok;
}

/**
 * Takes the entry's record in one transaction (the claim) and, only once that has committed, sends its stored body.
 * A failed claim reads the store again and draws what it has. Never rejects.
 * @param {HoldEntry} e
 * @param {(rec: { id: string, at: number }) => boolean} isDue
 * @returns {Promise<SendOutcome | null>}
 */
async function claimAndSend(e, isDue) {
  // A caller that meets a claim in progress gets that claim's own send: never a second claim, never a second fetch.
  if (e.claiming && e.claimRun !== undefined && e.claimRun !== null) return e.claimRun;
  const run = claimAndSendOnce(e, isDue);
  e.claimRun = run;
  try {
    return await run;
  } finally {
    if (e.claimRun === run) e.claimRun = null;
  }
}

/** One claim and its send; see `claimAndSend`. @param {HoldEntry} e @param {(rec: { id: string, at: number }) => boolean} isDue @returns {Promise<SendOutcome | null>} */
async function claimAndSendOnce(e, isDue) {
  try {
    const d = deps;
    if (d === null || e.dead || e.gen !== generation) return null;
    if (e.trying !== null) return e.trying;
    if (e.claiming || e.undoing !== null) return null;
    if (e.state !== 'held' && e.state !== 'waiting' && !(e.state === 'sending' && e.foreign)) return null;
    const token = newToken();
    e.claiming = true;
    /** @type {Awaited<ReturnType<typeof claimStore>>} */
    let got = null;
    let taken = false;
    try {
      got = await withOp(e, () => claimStore(e, token, isDue));
      // An Undo tapped while the claim was being stored has taken the answer: nothing is fetched.
      taken = await takenBack(e);
    } finally {
      e.claiming = false;
    }
    if (taken || e.dead || e.gen !== generation) return null;
    if (got === null) {
      await resync();
      // Not yet due (the timer can fire a hair early), or a memory-only hold the store never speaks for: set again. A
      // due one whose claim the store refused waits at least the first retry gap, so a failing store is not hammered.
      if (!e.dead && stateOf(e) === 'held') armWake(e, RETRY_GAPS_MS[0]);
      else if (!e.dead && stateOf(e) === 'waiting') armWake(e, RETRY_GAPS_MS[0]);
      return null;
    }
    if (got.marked) followMark(e, true);
    if (!pageVisibleNow()) {
      // The page was hidden while the claim was committing: nothing is fetched. The claim is given back, and the next show
      // sends it. No try is counted, but for a send another page left under way: that one may have reached the site.
      const { left } = got;
      const back = await withOp(e, () => settleStore(e, token, 'waiting', undefined, !left));
      if (e.dead || e.gen !== generation) return null;
      if (!back) {
        await resync();
        return null;
      }
      e.token = null;
      e.foreign = false;
      e.claimAt = null;
      e.tries = left ? got.tries + 1 : got.tries;
      e.body = got.body;
      setState(e, 'waiting');
      changed();
      return null;
    }
    e.token = token;
    e.foreign = false;
    e.claimAt = got.claimAt;
    e.tries = got.tries;
    e.body = got.body;
    e.session = sessionOf(got.body) ?? e.session;
    setState(e, 'sending');
    changed();
    const body = got.body;
    e.wentOut = true;
    const call = startFetch(d.fetcher, '/api/answers', () => requestInit(body, keepaliveFor(body)));
    const trying = settleSend(e, d, token, call);
    e.trying = trying;
    return trying;
  } catch {
    return null;
  }
}

/** Whether a send of this body goes with `keepalive`. @param {string} body @returns {boolean} */
function keepaliveFor(body) {
  return new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BYTES;
}

/**
 * Marks an entry sent, as after a 201 or a held answer to the ask: its body goes, Sent is shown on the strip for
 * STRIP_UNDONE_MS when it is the latest entry, and spoken. An Undo the page took in time is never followed by Sent alone:
 * the strip says in its place, latest or not, that it came too late, and so does the card when no withdraw was answered
 * or the Undo was kept. A Cancel, or an Undo with answering on, that a withdraw found too late has the arrived line there.
 * @param {HoldEntry} e
 * @returns {void}
 */
function markSent(e) {
  const asked = e.sentBy === 'withdraw';
  const tapped = e.tapped === true;
  e.body = null;
  e.token = null;
  e.sentAt = Date.now();
  e.sentStrip = wordStripOrNull(W14.sent);
  // A site that ended the wait before the page did keeps the arrived line everywhere but on the strip.
  e.tooLate = tapped && (e.notReached || entryLeft(e) <= 0);
  if (asked || tapped) e.sentNote = lineOrNull(tapped && (!asked || e.kept === true) ? lateWords() : WORDS.arrived, 'tone-neutral');
  setState(e, 'sent');
  try {
    let newest = true;
    for (const o of byId.values()) if (o !== e && o.heldAt > e.heldAt) newest = false;
    // A kept Cancel was said not to have reached the site, so its end is said too.
    const late = tapped ? lateWords() : asked && e.notReached ? WORDS.arrived : null;
    if (late !== null) {
      tell(e, late, 1);
      speak(late);
      return;
    }
    if (newest || e.hurried === true) speak(W14.sent);
    if (offNow()) tell(e, W14.sent);
    else restripLater();
  } catch {
    // never throws
  }
}

/**
 * Waits for the reply (at most WRITE_TIMEOUT_MS) of a send this page claimed and settles the record, only under its
 * own claim token: a write after the claim was lost does nothing. A page that was reset writes nothing at all.
 * Never rejects.
 * @param {HoldEntry} e @param {HoldDeps} d @param {string} token @param {Promise<any>} call
 * @returns {Promise<SendOutcome | null>}
 */
async function settleSend(e, d, token, call) {
  try {
    const limit = deadline();
    // Kept on the entry while the send is in flight, so a reset can end its wait and timer at once.
    e.limit = limit;
    /** @type {'sent' | 'waiting' | 'refused' | 'gone' | 'ask'} */
    let to = 'waiting';
    /** @type {string | null} */
    let word = null;
    try {
      const res = await limit.race(call);
      const status = isObj(res) && typeof res.status === 'number' ? res.status : null;
      if (status === 201) {
        to = 'sent';
        // The site's own wait for this answer: a body `wait` in WAIT_SECONDS replaces the entry's, a body without one
        // means 60 s, and anything else (or a body that cannot be read) is ignored. A body that stalls holds this read
        // for at most WRITE_TIMEOUT_MS and then leaves the wait the page captured in place.
        try {
          const said = await limit.race(jsonOf(res));
          if (isObj(said)) {
            const w = said.wait;
            // The same path as a record's wait, so a changed wait re-arms the minute's timer here too.
            if (w === undefined) followWait(e, UNDO_MS);
            else if (typeof w === 'number' && /** @type {readonly number[]} */ (WAIT_SECONDS).includes(w)) followWait(e, w * 1000);
          }
        } catch {
          // an unreadable body leaves the wait as it is
        }
      } else if (isObj(res) && (status === 401 || status === 403 || res.type === 'opaqueredirect')) {
        to = 'waiting';
      } else if (status !== null && status >= 400 && status < 500) {
        const parsed = await limit.race(jsonOf(res));
        const said = isObj(parsed) ? parsed.error : undefined;
        // No word the page can read: a 404 is answering switched off at the site; any other 4xx, a body it could not read.
        word = typeof said === 'string' && /^[a-z-]{1,32}$/.test(said) ? said : status === 404 ? 'refused' : 'bad-request';
        if (word === 'withdrawn' || (status === 409 && word === 'gone')) to = 'gone';
        else if (word === 'used' || word === 'read-back') to = 'ask';
        else to = 'refused';
      }
    } catch {
      to = 'waiting';
    } finally {
      limit.clear();
      if (e.limit === limit) e.limit = null;
    }
    // A page that was reset, or an older generation's, never writes to the store.
    if (e.dead || e.gen !== generation) return null;
    // While the lock shows, the held ask is a locked call: the answer waits, and is asked about once it opens.
    if (to === 'ask' && sendOnly) to = 'waiting';
    if (to === 'ask') {
      const held = await askHeld(d, [e.id], e, 'askLimit');
      if (held === null) to = 'waiting';
      else if (held.has(e.id)) to = 'sent';
      else {
        to = 'refused';
        word = 'unstored';
      }
    }
    // An answer taken back meanwhile is the site's to say.
    if ((await takenBack(e)) || e.dead || e.gen !== generation) return null;
    /** @param {'sent' | 'refused' | 'failed'} outcome @param {string | null} error @returns {SendOutcome} */
    const result = (outcome, error) => ({ id: e.id, item: e.item, outcome, error });
    if (to === 'sent' && entryLeft(e) > 0) {
      // The site has it, held for its minute: the record goes to atSite under this page's claim, and the pill goes on.
      const ok = await withOp(e, () => (e.memoryOnly ? Promise.resolve(true) : within(outboxAtSite(e.id, token, e.wait)).then((v) => v === true)));
      if (e.dead || e.gen !== generation) return result('sent', null);
      if (ok) commitSeq += 1;
      e.body = null;
      e.token = null;
      // Until the atSite write lands, the stored record is still sending under this claim: the claim is kept, so a read
      // takes that record as held at the site, and Undo and the minute's end act on it.
      e.atSiteToken = ok ? null : token;
      e.claimAt = null;
      e.foreign = false;
      setState(e, 'atSite');
      if (entryLeft(e) <= 0) void finishAtSite(e);
      changed();
      // The site has it either way; the store write is tried again under this page's own claim.
      if (!ok) settleSentLater(e, token, 0, true);
      return result('sent', null);
    }
    if (to === 'sent') {
      // The site took it: it is Sent now, and the count drops; the store write follows, under the claim.
      const wanted = e.now !== null;
      e.sentBy = 'send';
      markSent(e);
      changed();
      const ok = await withOp(e, () => settleStore(e, token, 'sent'));
      if (e.dead || e.gen !== generation) return result('sent', null);
      // The record went under this page's own claim, so no other window had taken the answer back.
      if (ok && wanted) lastAsk(e, d);
      // The site has it: Sent stays. The store write is tried again under this page's own claim at the retry gaps.
      if (!ok) settleSentLater(e, token, 0);
      return result('sent', null);
    }
    if (to === 'gone') {
      const ok = await withOp(e, () => settleStore(e, token, 'gone'));
      if (e.dead || e.gen !== generation) return null;
      if (!ok) {
        // Not stuck under its own claim: with no token it reads as another page's, and the stale wake takes it again.
        e.token = null;
        await resync();
        return result('failed', null);
      }
      e.body = null;
      e.token = null;
      setState(e, 'gone');
      changed();
      return result('failed', null);
    }
    if (to === 'refused') {
      const reason = word ?? 'refused';
      if (reason === 'ended' || reason === 'mode') {
        try {
          // Only the session this body was signed under is dropped: never a newer one, and with none held no drop is
          // made, so a start waiting on Face ID is not cancelled. A `mode` refusal is no proof of a switch, so both
          // reasons drop as 'ended'.
          const cur = d.visitKey.current();
          if (isObj(cur) && e.session !== null && cur.session === e.session) d.visitKey.drop('ended');
        } catch {
          // never throws
        }
      }
      const ok = await withOp(e, () => settleStore(e, token, 'refused', reason));
      if (e.dead || e.gen !== generation) return null;
      if (!ok) {
        e.token = null;
        await resync();
        return result('failed', null);
      }
      e.body = null;
      e.token = null;
      e.error = reason;
      setState(e, 'refused');
      if (offNow()) tell(e, refusalWords.get(e) ?? W14.notRecorded);
      if (reason === 'rev') e.rowFive = 'armed';
      changed();
      return result('refused', reason);
    }
    // 401, 403, a redirect, 5xx, no reply or a timeout: back to waiting, the body kept, retried.
    const ok = await withOp(e, () => settleStore(e, token, 'waiting'));
    if (e.dead || e.gen !== generation) return null;
    if (!ok) {
      e.token = null;
      await resync();
      return result('failed', null);
    }
    e.tries += 1;
    e.token = null;
    e.claimAt = null;
    e.foreign = false;
    setState(e, 'waiting');
    armWake(e);
    changed();
    return result('failed', null);
  } catch {
    return null;
  } finally {
    e.trying = null;
  }
}

/**
 * The minute of an answer held at the site is over: its record is deleted and it is Sent. Another tab that cancelled it
 * first wins the one transaction; this page then reads the store again. Never throws.
 * @param {HoldEntry} e
 * @returns {Promise<void>}
 */
async function finishAtSite(e) {
  try {
    if (e.dead || e.gen !== generation || e.state !== 'atSite' || e.ops > 0 || e.finishing === true) return;
    if (e.unsure === true) {
      redrawIfNew(e);
      return;
    }
    e.finishing = true;
    try {
      const ok = await withOp(e, async () => (e.memoryOnly ? true : (await within(outboxAtSiteDone(e.id, e.atSiteToken ?? undefined))) === true));
      if ((await takenBack(e)) || e.dead || e.gen !== generation || stateOf(e) !== 'atSite') return;
      if (!ok) {
        await resync();
        if (!e.dead && stateOf(e) === 'atSite') scheduleDue(e, RETRY_GAPS_MS[0]);
        return;
      }
      commitSeq += 1;
      e.atSiteToken = null;
      // The site said during the write that it may not hold it: its record is gone, and it is asked on from memory.
      if (toAsk(e)) {
        e.memoryOnly = true;
        redraw(e);
        return;
      }
      e.sentBy = 'send';
      markSent(e);
      changed();
    } finally {
      e.finishing = false;
    }
  } catch {
    // never throws
  }
}

/**
 * After a 201 whose store write failed: the answer stays Sent, and its record's settle is tried again under this page's
 * own claim at the retry gaps (RETRY_GAPS_MS[k], then every RETRY_EVERY_MS). It stops once the settle takes, the record
 * is gone, or another page holds it; a record found cancelling is drawn as the store has it. Stopped by a reset.
 * Never throws.
 * @param {HoldEntry} e @param {string} token @param {number} k
 * @returns {void}
 */
function settleSentLater(e, token, k, atSite = false) {
  try {
    const gen = generation;
    const t = setTimeout(() => {
      sentTimers.delete(t);
      void (async () => {
        try {
          if (e.dead || gen !== generation) return;
          // Held at the site: the same write as the first, under the same claim token.
          if (atSite) {
            if ((await within(outboxAtSite(e.id, token, e.wait))) === true) {
              commitSeq += 1;
              if (e.atSiteToken === token) e.atSiteToken = null;
              return;
            }
          } else if (await settleStore(e, token, 'sent')) return;
          if (e.dead || gen !== generation) return;
          const all = await within(outboxRead());
          if (e.dead || gen !== generation) return;
          if (all === null) {
            settleSentLater(e, token, k + 1, atSite);
            return;
          }
          const r = all.find((x) => x.id === e.id);
          if (r === undefined) return;
          if (r.state === 'cancelling') {
            if (syncEntry(e, r, true)) changed();
            return;
          }
          if (r.state === 'sending' && r.claim === token) settleSentLater(e, token, k + 1, atSite);
        } catch {
          // never throws
        }
      })();
    }, RETRY_GAPS_MS[k] ?? RETRY_EVERY_MS);
    sentTimers.add(t);
  } catch {
    // never throws
  }
}

/** The purge under way for each id: its own number, so a newer purge of the same id ends the older one's retries. @type {Map<string, { seq: number, timer: ReturnType<typeof setTimeout> | null }>} */
let purging = new Map();
let purgeSeq = 0;

/**
 * Deletes a record this page must never leave behind (the late write of an answer held in memory alone), now and again
 * at the retry gaps until a delete commits, while the page lives. One purge per id: a new one starts over at once.
 * Stopped by a reset. Never throws.
 * @param {string} id
 * @returns {void}
 */
function purge(id) {
  try {
    const had = purging.get(id);
    if (had !== undefined && had.timer !== null) clearTimeout(had.timer);
    purgeSeq += 1;
    const mine = { seq: purgeSeq, timer: /** @type {ReturnType<typeof setTimeout> | null} */ (null) };
    purging.set(id, mine);
    const gen = generation;
    /** @param {number} k @returns {Promise<void>} */
    const attempt = async (k) => {
      let ok = false;
      try {
        ok = (await within(heldDelete(id))) === true;
      } catch {
        ok = false;
      }
      if (gen !== generation || purging.get(id) !== mine) return;
      if (ok) {
        purging.delete(id);
        return;
      }
      mine.timer = setTimeout(() => {
        mine.timer = null;
        if (gen === generation && purging.get(id) === mine) void attempt(k + 1);
      }, RETRY_GAPS_MS[k] ?? RETRY_EVERY_MS);
    };
    void attempt(0);
  } catch {
    // never throws
  }
}

// ---- Hold, Undo, Cancel, withdraw ----

/**
 * Hands an answer on: held for UNDO_MS with its record written first, then sent from the outbox.
 * @param {import('./view-confirm.js').Signed} signed
 * @param {number} [waitMs] the Undo wait the Confirm screen captured: 0, 10000, 30000 or 60000; left out (or anything
 *   else) it is 60000
 * @returns {Promise<{ ok: true } | { error: string } | { busy: true }>}
 */
export async function holdAnswer(signed, waitMs) {
  /** @type {HoldEntry | null} */
  let registered = null;
  try {
    if (deps === null) return { error: 'unavailable' };
    const made = bodyOf(signed);
    if (made === null) return { error: 'shape' };
    // An answer id already in memory is refused; the first entry is left as it is.
    if (byId.has(made.id)) return { error: 'shape' };
    const heldAt = Date.now();
    const before = latest.get(made.item);
    const wait = waitMs === 0 || waitMs === 10_000 || waitMs === 30_000 ? waitMs : UNDO_MS;
    const entry = newEntry({ id: made.id, item: made.item, choice: made.choice, text: made.text, body: made.body, session: made.session, heldAt, key: signed.key, base: 0, wait });
    entry.state = 'writing';
    byId.set(entry.id, entry);
    latest.set(entry.item, entry);
    registered = entry;
    // The latest hold is now this one, being written: the strip shows nothing until it is held, and the run's count
    // (which counts a written answer) is refreshed in place. Only the count: no line is drawn, so the card view is not told.
    restrip();
    refreshCount();
    heldCountMayChange();
    // A write that does not finish within WRITE_TIMEOUT_MS counts as storage refused, so a switch always settles.
    let timedOut = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let writeTimer;
    /** @type {Promise<'failed'>} */
    const late = new Promise((resolve) => {
      writeTimer = setTimeout(() => {
        timedOut = true;
        resolve('failed');
      }, WRITE_TIMEOUT_MS);
    });
    const writing = (async () => {
      // An old-shape record of the item (from before the outbox) would read as busy: a new Confirm frees the item.
      try {
        const olds = (await heldList()).filter((r) => r.item === made.item);
        // One an older page is sending right now (young) keeps the item busy: it is not deleted, and nothing is held.
        // `olds` are `heldList`'s old six-field records, from a page that always counted 60 s and cannot carry a wait:
        // the window stays at the longest, UNDO_MS, whatever this answer waits.
        if (olds.some((r) => r.state === 'sending' && Date.now() - r.at < UNDO_MS + HELD_GRACE_MS)) return /** @type {'busy'} */ ('busy');
        for (const r of olds) await heldDelete(r.id);
      } catch {
        // the hold below says what the store will take
      }
      // The wait goes on the record only when it is not 60 s: absent means 60.
      return outboxHold({ id: made.id, item: made.item, choice: made.choice, text: made.text, at: heldAt, state: 'held', body: made.body, tries: 0, claim: null, claimAt: null, reason: null, ...(wait === UNDO_MS ? {} : { wait }) });
    })();
    const result = await Promise.race([writing, late]);
    clearTimeout(writeTimer);
    // The write may commit after its timeout: the delete waits for the write itself to finish (the old-shape steps
    // before the put are transactions too), so it removes a put that lands late.
    if (timedOut) {
      // Tried again at the retry gaps until it commits, so the next load never sends an answer held in memory alone.
      const remove = () => {
        purge(entry.id);
      };
      writing.then(remove, remove);
    }
    if (entry.dead) {
      resolveReady(entry);
      return { ok: true };
    }
    if (result === 'busy') {
      // An earlier answer to the item is still being sent: nothing is held, and the page reads the store again.
      byId.delete(entry.id);
      if (latest.get(entry.item) === entry) {
        if (before !== undefined && byId.get(before.id) === before) latest.set(entry.item, before);
        else latest.delete(entry.item);
      }
      entry.dead = true;
      resolveReady(entry);
      changed();
      void resync();
      return { busy: true };
    }
    if (stateOf(entry) === 'dropped') {
      // Superseded while its record was being written: the record, if it landed, goes too.
      if (result === 'ok') void heldDelete(entry.id);
      resolveReady(entry);
      return { ok: true };
    }
    if (result === 'ok') {
      commitSeq += 1;
      entry.committedSeq = commitSeq;
    } else {
      // The store would not keep it: it is held in this page's memory only, with Undo, for the full minute.
      entry.memoryOnly = true;
    }
    // The store's own transaction has taken the item's other held and untried records; the page drops the same.
    for (const old of byId.values()) {
      if (old === entry || old.item !== entry.item) continue;
      if (old.state === 'held' || old.state === 'writing' || (old.state === 'waiting' && old.tries === 0 && old.now !== 'asked')) {
        old.body = null;
        setState(old, 'dropped');
        // The store's transaction took the earlier record only when the new hold was stored; otherwise it goes now, so
        // the next load never sends an answer that was superseded.
        if (result !== 'ok' && !old.memoryOnly) void heldDelete(old.id);
      }
    }
    setState(entry, 'held');
    // Under Off there is no Undo to announce: only the warning of an answer held in memory alone is said.
    if (entry.wait === 0) {
      if (entry.memoryOnly) speak(WORDS.lose);
    } else speak(entry.memoryOnly ? `${w12First(secondsLeft(entry))} ${WORDS.lose}` : w12First(secondsLeft(entry)));
    resolveReady(entry);
    changed();
    // Confirm sends at once, claimed first like every send; a hidden page sends nothing, and the next show does.
    if (pageVisibleNow()) void claimAndSend(entry, dueNow);
    return { ok: true };
  } catch {
    // A throw after the entry was registered must not leave it behind, or a waiter hanging.
    const gone = registered;
    if (gone !== null) {
      gone.dead = true;
      if (gone.timer !== null) clearTimeout(gone.timer);
      gone.timer = null;
      gone.body = null;
      resolveReady(gone);
      byId.delete(gone.id);
      if (latest.get(gone.item) === gone) latest.delete(gone.item);
      void heldDelete(gone.id);
      restrip();
    }
    return { error: 'shape' };
  }
}

/** The move a view makes for an Undo on the strip, set through `useStripUndoMove`; none by default. @type {((item: string) => boolean) | null} */
let stripMove = null;

/** One source of the strip Undo's move (the run view's), set by the hold slot; anything not a function clears it. @param {((item: string) => boolean) | null} fn */
export function useStripUndoMove(fn) {
  stripMove = typeof fn === 'function' ? fn : null;
}

/** The ms left of the run view's guard after a move, set through `useAdvanceGuard`; none by default. @type {(() => number) | null} */
let advanceLeft = null;

/** One source of the guard after a move (the card view's), set by the hold slot; anything not a function clears it. @param {(() => number) | null} fn */
export function useAdvanceGuard(fn) {
  advanceLeft = typeof fn === 'function' ? fn : null;
}

/** Whether the registered guard after a move still runs at the hash the principal is on; false with none, and on a throw. Never throws. @returns {boolean} */
function inAdvanceGuard() {
  try {
    if (advanceLeft === null) return false;
    const left = advanceLeft();
    return typeof left === 'number' && left > 0;
  } catch {
    return false;
  }
}

/** Makes the registered move for an item; false with none registered, and on a throw. Never throws. @param {string} item @returns {boolean} */
function moveForStripUndo(item) {
  try {
    return stripMove !== null && stripMove(item) === true;
  } catch {
    return false;
  }
}

/** Whether an entry is one an Undo can take back. @param {HoldEntry} e @returns {boolean} */
const undoable = (e) => ['held', 'waiting', 'sending', 'atSite'].includes(stateOf(e));

/**
 * Takes an answer back, whatever a send of it is doing: `outboxTakeBack`'s one transaction, after which no page sends
 * it. One that never went out is deleted, and W13 is drawn; of any other the site is asked at once, with "Undoing…"
 * drawn until it has answered. The site takes no send that comes behind the Undo. False, with a line that says so, when
 * the store did not take it.
 * @param {string} id
 * @param {'strip' | 'line'} [by] where the Undo was pressed: only an Undo on the strip puts W13 on it
 * @returns {Promise<boolean>}
 */
export function undo(id, by = 'strip') {
  return instead(id, (e) => takeBack(e, by));
}

/**
 * One of the two: an Undo or a Cancel refuses an asked answer, changing nothing; else it forgets a remembered second
 * tap, and none is taken until it has ended. The card is told where that shuts or opens the offer. False when refused,
 * and on a throw.
 * @param {string} id
 * @param {(e: HoldEntry) => Promise<boolean>} act
 * @returns {Promise<boolean>}
 */
async function instead(id, act) {
  try {
    const e = byId.get(id);
    if (e === undefined || e.dead || e.now === 'asked') return false;
    const before = nowPhase(e.item);
    e.now = null;
    e.hurried = false;
    e.shut += 1;
    if (nowPhase(e.item) !== before) changed();
    try {
      return await act(e);
    } finally {
      const shut = nowPhase(e.item);
      e.shut -= 1;
      if (nowPhase(e.item) !== shut) changed();
    }
  } catch {
    return false;
  }
}

/** `undo`, once it may act. @param {HoldEntry} e @param {'strip' | 'line'} by @returns {Promise<boolean>} */
async function takeBack(e, by) {
  const id = e.id;
  // In time is what the page let the principal tap, whatever the clock says: a phone that slept past the wait still
  // shows the Undo as it wakes.
  if (e.undoing !== null || !undoable(e) || e.handle === null) return false;
  e.tapped = true;
  // Kept if the store does not answer: one it takes after all is found, and ends, as an Undo.
  e.undoBy = by;
  const taking = withOp(e, async () => {
    if (e.memoryOnly) {
      // A late write of it may have landed: deleted now, and again at the retry gaps until it goes.
      purge(id);
      return e.wentOut === true ? 'cancelling' : 'deleted';
    }
    // A store that does not answer in WRITE_TIMEOUT_MS counts as an Undo that did not work.
    return within(outboxTakeBack({
      id, item: e.item, choice: e.choice, text: e.text, at: e.heldAt, state: 'cancelling', body: null, tries: e.tries,
      claim: null, claimAt: null, reason: null, ...(e.wait === UNDO_MS ? {} : { wait: /** @type {10000 | 30000} */ (e.wait) }),
    }));
  });
  e.undoing = taking;
  const took = await taking;
  e.undoing = null;
  if (e.dead) return false;
  if (took === 'deleted' || took === 'cancelling') {
    commitSeq += 1;
    if (took === 'deleted') {
      drawUndone(e, by);
      return true;
    }
    e.body = null;
    e.withdrawTries = 0;
    e.notReached = false;
    setState(e, 'cancelling');
    changed();
    void withdraw(e);
    return true;
  }
  if (took === 'released') {
    // Another tab was told that it has gone: said as when the site itself says so to the Undo.
    e.sentBy = 'withdraw';
    markSent(e);
    changed();
    return false;
  }
  // Nothing was asked, so nothing comes too late. A store that did not answer at all is not read either: the answer
  // stays as it is drawn (its Undo may still land).
  e.tapped = false;
  if (took === false) await resync();
  // One that another tab has asked to go at once has no Undo to try again.
  if (!e.dead && undoable(e) && e.now !== 'asked') {
    setNotice(e, WORDS.undoRetry);
    // Past the wait the strip draws the answer no more: the words are put on it.
    if (!drawsPill(e)) tell(e, WORDS.undoRetry, 1);
    scheduleDue(e, RETRY_GAPS_MS[0]);
    armWake(e, RETRY_GAPS_MS[0]);
  }
  changed();
  return false;
}

/**
 * Draws W13 for an answer taken back, where it is taken back (a deleted record, or a withdraw answered `withdrawn`).
 * @param {HoldEntry} e @param {'strip' | 'line'} by @returns {void}
 */
function drawUndone(e, by) {
  e.body = null;
  // An Undo on the strip puts W13 on it for STRIP_UNDONE_MS, whether or not this is the latest hold. An Undo on the
  // card's line puts nothing on the strip, unless no card is there to say it.
  if (by === 'strip' || offNow()) tell(e, W13);
  // W13 wins over W30 only while the state drawn was fetched before this verdict, and only for an answer that may have
  // reached the site (at the site, being withdrawn, or tried). Any other, or a state with no fetch time, keeps W13
  // only while the state drawn is the one drawn then.
  e.undoneUnder = drawnState;
  e.verdictAt = e.state === 'atSite' || e.state === 'cancelling' || e.tries > 0 ? perfNow() : undefined;
  setState(e, 'undone');
  e.line = toned(textLine(W13), 'tone-neutral');
  // W13 is spoken once per answer taken back, here where it is taken back, whichever Undo was pressed: the strip's
  // and the card line's W13 for the same Undo are one announcement.
  speak(W13);
  restrip();
  changed();
}

/**
 * Cancels a waiting answer. One that never had a try is deleted and the card offers Answer again. One that had a try
 * becomes cancelling, its body gone, and the site is asked to withdraw it, again and again until it answers.
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export function cancel(id) {
  return instead(id, drop);
}

/** `cancel`, once it may act. @param {HoldEntry} e @returns {Promise<boolean>} */
async function drop(e) {
  const id = e.id;
  // A held answer under Off (wait 0) has not been sent and is cancelled here too: it waits with Cancel, not Undo.
  const heldOff = e.state === 'held' && e.wait === 0;
  if (e.state !== 'waiting' && !heldOff) return false;
  const res = await withOp(e, async () => {
    if (e.memoryOnly) {
      // A late write of it may have landed: deleted now, and again at the retry gaps until it goes.
      purge(id);
      return e.wentOut === true ? 'cancelling' : 'deleted';
    }
    // Waiting only in memory (never claimed): its record is still held, so Cancel takes it back as Undo does.
    if (e.unplugged || heldOff) return (await within(outboxUndo(id))) === true ? 'deleted' : 'failed';
    // A store that does not answer in WRITE_TIMEOUT_MS counts as a Cancel that did not work.
    const done = await within(outboxCancel(id));
    return done === null ? false : done;
  });
  if (e.dead) return false;
  if (res === 'deleted') {
    commitSeq += 1;
    e.body = null;
    setState(e, 'gone');
    changed();
    return true;
  }
  if (res === 'cancelling') {
    commitSeq += 1;
    e.body = null;
    e.withdrawTries = 0;
    setState(e, 'cancelling');
    changed();
    void withdraw(e);
    return true;
  }
  await resync();
  // A re-read that finds the record cancelling means the cancel took (here or in another tab): no notice then.
  if (!e.dead && stateOf(e) === 'sending') setNotice(e, WORDS.cancelFailed);
  else if (!e.dead && (stateOf(e) === 'waiting' || (heldOff && stateOf(e) === 'held'))) setNotice(e, WORDS.cancelRetry);
  changed();
  return false;
}

/**
 * Asks the site to withdraw a cancelling answer. `held` means it arrived before the principal cancelled; `withdrawn` means it
 * never will. Anything else (offline, 503, the guard, a read-back) leaves it cancelling and tries again later: it never
 * goes back to waiting. Never rejects.
 * @param {HoldEntry} e
 * @returns {Promise<void>}
 */
async function withdraw(e) {
  try {
    const d = deps;
    if (d === null || e.dead || e.gen !== generation || e.withdrawing || e.state !== 'cancelling') return;
    // Nothing may be asked yet: it was kept as it was read or pressed, and the first state drawn asks.
    if (sendOnly) return;
    // A hidden page withdraws nothing: the next show asks.
    if (!pageVisibleNow()) return;
    e.withdrawing = true;
    /** @type {'held' | 'withdrawn' | null} */
    let verdict = null;
    try {
      const limit = deadline();
      e.limit = limit;
      try {
        const call = startFetch(d.fetcher, '/api/answers/withdraw', () => requestInit(JSON.stringify({ id: e.id })));
        const res = await limit.race(call);
        // Answering is switched off at the site, whatever the page has read: the Undo is kept.
        if (isObj(res) && res.status === 404) keepUndo(e);
        if (isObj(res) && res.status === 200) {
          const body = await limit.race(jsonOf(res));
          const said = isObj(body) ? body.state : undefined;
          if (said === 'held' || said === 'withdrawn') verdict = said;
        }
      } catch {
        verdict = null;
      } finally {
        limit.clear();
        if (e.limit === limit) e.limit = null;
      }
    } finally {
      e.withdrawing = false;
    }
    if (e.dead || e.gen !== generation) return;
    if (verdict === null) {
      e.withdrawTries += 1;
      // An Undo that has not reached the site says so, on the strip wherever its card is not on the screen.
      const said = e.notReached;
      e.notReached = e.undoBy !== null;
      const line = buildLine(e);
      if (line?.textContent !== e.line?.textContent || said !== e.notReached) {
        e.line = line;
        e.lineAt = Date.now();
        sayUnreached(e);
        changed();
      }
      armWake(e);
      return;
    }
    // Withdrawn: a marker takes the record's place, so another tab that still holds it at the site never reads Sent.
    const ok = await withOp(e, async () => (e.memoryOnly ? true : (await within(outboxCancelDone(e.id, verdict === 'withdrawn' ? Date.now() : undefined))) === true));
    if (e.dead || e.gen !== generation) return;
    if (!ok) {
      // Another page settled it first: this one reads the store again. A record that is gone does not say how the answer
      // ended, but the site has told this page too: it is said as below.
      await resync();
      if (stateOf(e) !== 'gone') return;
    }
    commitSeq += 1;
    if (verdict === 'held') {
      e.sentBy = 'withdraw';
      markSent(e);
    } else if (e.undoBy !== null) {
      // Withdrawn after an Undo: W13, drawn as that Undo was (strip or card line), not "gone". One the strip said had
      // not reached the site ends there too, wherever it was pressed.
      drawUndone(e, e.notReached ? 'strip' : e.undoBy);
    } else {
      setState(e, 'gone');
    }
    changed();
  } catch {
    // never rejects
  }
}

// ---- The second tap: the answer goes at once ----

/** Whether this is the owner's page with the lock off it: only then is a second tap offered, asked or shown. */
const ownPage = () => !sendOnly && !notOwners() && document.getElementById('app') !== null;

/** Whether the site may be asked now. */
const mayAsk = () => deps !== null && ownPage() && pageVisibleNow();

/** Whether a reply about an asked answer still has something to say: not once it has ended. @param {HoldEntry} e */
const isAsked = (e) => !e.dead && e.gen === generation && e.now === 'asked' && e.state === 'atSite';

/** Whether there is a call to make: the wait runs, or the site may not hold the answer. @param {HoldEntry} e */
const toAsk = (e) => isAsked(e) && (e.unsure === true || entryLeft(e) > 0);

/** What an asked answer says: past its wait, one the site may not hold, or is not known to hold, has no reply yet. @param {HoldEntry} e @returns {string} */
const nowWords = (e) => ((e.unsure === true || e.state !== 'atSite') && entryLeft(e) <= 0 ? W37 : NOW);

/** The line of an asked answer: no seconds and no button. @param {HoldEntry} e @returns {HTMLElement | null} */
function nowLine(e) {
  const node = lineOrNull(nowWords(e), 'tone-neutral');
  if (node !== null && e.memoryOnly) node.appendChild(h('span', { class: 'held-lose' }, ' ' + WORDS.lose));
  return node;
}

/**
 * What the chosen answer of an item says: null where nothing is offered, 'again' where a second tap sends it at once,
 * 'going' once it has been tapped. A pure read; never throws.
 * @param {string} item
 * @returns {null | 'again' | 'going'}
 */
export function nowPhase(item) {
  try {
    const e = latest.get(item);
    if (e === undefined || e.dead || !ownPage()) return null;
    if (e.now === 'asked') return e.state === 'atSite' ? 'going' : null;
    if (e.now === 'wanted') return entryLeft(e) > 0 ? 'going' : null;
    if (!drawnSendNow || drawnState === refusedUnder || e.shut > 0) return null;
    return drawsPill(e) && entryLeft(e) > 0 ? 'again' : null;
  } catch {
    return null;
  }
}

/**
 * The second tap. Remembered until the site has the answer, else asked at once. False when nothing was offered. The
 * clock that tells a second tap from a double one is the caller's. Never throws.
 * @param {string} item
 * @returns {boolean}
 */
export function sendNow(item) {
  try {
    if (nowPhase(item) !== 'again') return false;
    const e = /** @type {HoldEntry} */ (latest.get(item));
    if (e.notice !== null) setNotice(e, null);
    e.now = e.state === 'atSite' ? 'asked' : 'wanted';
    // With it the person has given Undo up: no "Sent" is too late for one.
    e.tapped = false;
    e.hurried = true;
    e.marked = false;
    e.markStale = false;
    e.nowTries = 0;
    speak(NOW);
    redraw(e);
    void askNow(e);
    return true;
  } catch {
    return false;
  }
}

/** Builds the entry's line again and tells every place that draws it. @param {HoldEntry} e */
function redraw(e) {
  e.line = buildLine(e);
  e.lineAt = Date.now();
  changed();
}

/** As `redraw`, only when the line's words change. @param {HoldEntry} e */
function redrawIfNew(e) {
  if (buildLine(e)?.textContent !== e.line?.textContent) redraw(e);
}

/** @param {HoldEntry} e */
function stopNowTimer(e) {
  if (e.nowTimer !== null) clearTimeout(e.nowTimer);
  e.nowTimer = null;
}

/** Forgets the second tap. @param {HoldEntry} e */
function endNow(e) {
  e.now = null;
  e.doubt = false;
  e.unsure = false;
  stopNowTimer(e);
}

/**
 * What a new state does to the second tap: once the site has the answer a remembered one is asked, and so is one asked
 * before a reload; an answer that ended or is being taken back has none.
 * @param {HoldEntry} e @param {HoldEntry['state']} to
 */
function nowFollows(e, to) {
  // Taken back in another tab after a second tap here: its end is said, as an Undo's is.
  if (to === 'cancelling' && e.now !== null) e.undoBy = 'strip';
  if (to === 'atSite' && e.now !== null) {
    e.now = 'asked';
    queueMicrotask(() => void askNow(e));
  } else if (to !== 'writing' && to !== 'held' && to !== 'waiting' && to !== 'sending' && to !== 'atSite') endNow(e);
}

/**
 * Takes over what a record's mark says. Another tab's mark is an asked answer, in doubt. A mark that has gone gives
 * Undo back only where this page has no call of its own out or in doubt.
 * @param {HoldEntry} e @param {boolean} marked
 */
function followMark(e, marked) {
  if (!marked) {
    if (e.now === 'asked' && e.marked === true && e.asking !== true && !e.doubt) undoReturns(e, null);
    return;
  }
  // A mark this page could not take off again: its Undo stays.
  if (e.markStale === true) return;
  if (e.now !== 'asked') {
    e.now = 'asked';
    e.doubt = true;
    e.hurried = true;
    e.nowTries = 0;
    redraw(e);
  } else if (e.marked !== true && e.asking !== true) e.doubt = true;
  e.marked = true;
}

/** The request that asks for one answer to go at once. @param {string} id */
const nowInit = (id) => requestInit(JSON.stringify({ id }), true);

/**
 * The 201 came when the page's own wait was over, and the site's began only with the arrival: one call, its reply not
 * looked at.
 * @param {HoldEntry} e @param {HoldDeps} d
 */
function lastAsk(e, d) {
  if (ownPage() && pageVisibleNow()) void startFetch(d.fetcher, '/api/answers/now', () => nowInit(e.id));
}

/**
 * Asks the site to send an asked answer at once, one call at a time, the phone's record marked first. Never rejects.
 * @param {HoldEntry} e
 * @returns {Promise<void>}
 */
async function askNow(e) {
  try {
    if (e.asking === true || !toAsk(e) || !mayAsk()) return;
    e.asking = true;
    stopNowTimer(e);
    try {
      if (!(await markNow(e)) || !toAsk(e) || !mayAsk()) return;
      await takeReply(e, await callNow(e, /** @type {HoldDeps} */ (deps)));
    } finally {
      e.asking = false;
      // The wait may have ended while the store was being written, when nothing could finish it.
      resumeWait(e);
    }
  } catch {
    // never rejects
  }
}

/** Sees that an answer held at the site still ends. @param {HoldEntry} e */
function resumeWait(e) {
  if (e.dead || e.gen !== generation || e.state !== 'atSite') return;
  if (entryLeft(e) <= 0) void finishAtSite(e);
  else if (e.timer === null) scheduleDue(e);
}

/**
 * Before every call: writes the mark, once, and reads the record again before each call after that, as another window may
 * have taken the answer back since: the call follows at once on the store's word, with no timer between. A mark that
 * stood there is another tab's, whose call may be out: in doubt. When the store does not take the mark nothing is asked:
 * the store is read again and drawn, and an answer still held gets its Undo back. When it cannot be read no call is
 * made: the wait ends by itself, and past it the site is asked what it holds, which sends nothing.
 * @param {HoldEntry} e
 * @returns {Promise<boolean>}
 */
async function markNow(e) {
  if (e.memoryOnly) return true;
  if (e.marked === true) {
    if (await resync()) return true;
    if (toAsk(e) && entryLeft(e) <= 0) await notStored(e);
    else if (isAsked(e)) askLater(e);
    return false;
  }
  const got = await withOp(e, () => within(outboxNow(e.id, true, e.atSiteToken ?? undefined)));
  if (e.dead || e.gen !== generation) return false;
  if (got === true || got === 'already') {
    commitSeq += 1;
    e.marked = true;
    if (got === 'already') e.doubt = true;
    return true;
  }
  await resync();
  if (toAsk(e)) {
    // A write that hung may still land.
    e.markStale = true;
    undoReturns(e, WORDS.notSooner);
  }
  return false;
}

/**
 * One call: what the site says, 'off' (404) or 'no' for a clear no, or null for nothing clear.
 * @param {HoldEntry} e @param {HoldDeps} d
 * @returns {Promise<'released' | 'withdrawn' | 'not-stored' | 'off' | 'no' | null>}
 */
async function callNow(e, d) {
  const limit = deadline();
  e.nowLimit = limit;
  try {
    const res = await limit.race(startFetch(d.fetcher, '/api/answers/now', () => nowInit(e.id)));
    if (!isObj(res)) return null;
    if (res.type === 'opaqueredirect') return 'no';
    if (res.status >= 400 && res.status < 500) return res.status === 404 ? 'off' : 'no';
    if (res.status !== 200) return null;
    const body = await limit.race(jsonOf(res));
    const said = isObj(body) ? body.state : null;
    return said === 'released' || said === 'withdrawn' || said === 'not-stored' ? said : null;
  } catch {
    return null;
  } finally {
    limit.clear();
    if (e.nowLimit === limit) e.nowLimit = null;
  }
}

/** Draws what a call brought. @param {HoldEntry} e @param {Awaited<ReturnType<typeof callNow>>} said */
async function takeReply(e, said) {
  // The wait may have made it "Sent" meanwhile: a late reply changes nothing.
  if (!isAsked(e)) return;
  if (said === 'released') return letGo(e);
  if (said === 'withdrawn') return undoneElsewhere(e);
  if (said === 'not-stored') return notStored(e);
  if (said !== null && !e.doubt && e.unsure !== true) return clearNo(e, said);
  if (said === null) e.doubt = true;
  // Past the gaps the calls bring no word any more: what the site holds is asked again.
  if (e.unsure === true && e.nowTries >= RETRY_GAPS_MS.length) return notStored(e);
  askLater(e);
}

/** The next call: after the retry gaps, and past them every minute only while the site may not hold the answer. @param {HoldEntry} e */
function askLater(e) {
  const gap = RETRY_GAPS_MS[e.nowTries] ?? (e.unsure === true ? RETRY_EVERY_MS : null);
  if (gap === null) return;
  e.nowTries += 1;
  stopNowTimer(e);
  e.nowTimer = setTimeout(() => {
    e.nowTimer = null;
    void askNow(e);
  }, gap);
}

/**
 * An end the store did not take is written again at the retry gaps, until it takes or there is no record at the site to
 * take it. Stopped by a reset. Never throws.
 * @param {HoldEntry} e @param {() => Promise<boolean>} write @param {() => void} [done] @param {number} [k]
 */
function endLater(e, write, done, k = 0) {
  const gen = generation;
  const t = setTimeout(() => {
    sentTimers.delete(t);
    void (async () => {
      try {
        const ok = (await within(write())) === true;
        if (gen !== generation) return;
        if (ok) {
          commitSeq += 1;
          done?.();
          return;
        }
        const all = await within(outboxRead());
        if (gen !== generation) return;
        if (all === null || all.some((r) => r.id === e.id && (r.state === 'atSite' || r.state === 'sending'))) endLater(e, write, done, k + 1);
      } catch {
        // never throws
      }
    })();
  }, RETRY_GAPS_MS[k] ?? RETRY_EVERY_MS);
  sentTimers.add(t);
}

/** The site let it go: a marker takes the record's place and it is Sent. @param {HoldEntry} e */
async function letGo(e) {
  const token = e.atSiteToken ?? undefined;
  const write = () => outboxReleased(e.id, Date.now(), token);
  const ok = await withOp(e, async () => e.memoryOnly || (await within(write())) === true);
  if (ok) commitSeq += 1;
  if ((await takenBack(e)) || !isAsked(e)) return;
  // Until the marker stands the record keeps the item busy.
  if (!ok) endLater(e, write);
  e.atSiteToken = null;
  e.sentBy = 'send';
  markSent(e);
  changed();
}

/**
 * Taken back elsewhere: the record goes as after a withdraw, and nothing was sent. With no record of it left the site's
 * word stands all the same; a store that failed is tried again, and until then the end of the wait is not "Sent".
 * @param {HoldEntry} e
 */
async function undoneElsewhere(e) {
  e.unsure = true;
  const ok = await withOp(e, async () => {
    if (e.memoryOnly) {
      purge(e.id);
      return true;
    }
    if ((await within(outboxCancel(e.id, e.atSiteToken ?? undefined))) === 'cancelling' && (await within(outboxCancelDone(e.id, Date.now()))) === true) return true;
    const all = await within(outboxRead());
    return all !== null && !all.some((r) => r.id === e.id && r.state !== 'released' && r.state !== 'withdrawn' && r.state !== 'dismissed');
  });
  if ((await takenBack(e)) || !isAsked(e)) return;
  if (!ok) {
    // A record left cancelling is ended by its withdraw.
    await resync();
    if (isAsked(e)) askLater(e);
    return;
  }
  commitSeq += 1;
  e.atSiteToken = null;
  drawUndone(e, 'strip');
}

/**
 * The site has not stored the answer. It is asked whether it holds it: held, the call is made again; not held, the
 * answer is refused. Until it says that it holds it, the end of the wait is not "Sent". A hidden page asks when shown.
 * @param {HoldEntry} e
 */
async function notStored(e) {
  e.unsure = true;
  const held = deps !== null && mayAsk() ? await askHeld(deps, [e.id], e, 'nowLimit') : null;
  if (!isAsked(e)) return;
  if (held === null) return askLater(e);
  if (held.has(e.id)) {
    e.unsure = false;
    return askLater(e);
  }
  const token = e.atSiteToken ?? undefined;
  const write = () => outboxUnstored(e.id, token);
  const ok = await withOp(e, async () => e.memoryOnly || (await within(write())) === true);
  if (ok) commitSeq += 1;
  else await resync();
  if ((await takenBack(e)) || !isAsked(e)) return;
  if (!ok) {
    // The record still says that the site holds it: it is not read until it says otherwise.
    e.memoryOnly = true;
    endLater(e, write, () => (e.memoryOnly = false));
  }
  e.atSiteToken = null;
  e.error = 'unstored';
  setState(e, 'refused');
  if (offNow()) tell(e, refusalWords.get(e) ?? W14.notRecorded);
  changed();
}

/**
 * A clear no to the only kind of call that was out: the mark is taken off, then Undo comes back.
 * @param {HoldEntry} e @param {'off' | 'no'} said
 */
async function clearNo(e, said) {
  if (!e.memoryOnly) {
    const off = (await withOp(e, () => within(outboxNow(e.id, false, e.atSiteToken ?? undefined)))) === true;
    if (off) commitSeq += 1;
    e.markStale = !off;
  }
  if (!isAsked(e) || entryLeft(e) <= 0) return;
  if (said === 'off') refusedUnder = drawnState;
  undoReturns(e, WORDS.notSooner);
}

/**
 * The answer was not asked for after all: the seconds go on, with the line and the strip built anew, and both Undos are
 * dead for their first TAP_GUARD_MS from now. With the wait over there is no Undo to give back.
 * @param {HoldEntry} e @param {string | null} words
 */
function undoReturns(e, words) {
  endNow(e);
  e.hurried = false;
  e.marked = false;
  e.backAt = Date.now();
  e.handle = null;
  if (armsPill(e, e.state)) armHeld(e);
  if (words !== null) setNotice(e, words);
  redraw(e);
}

/**
 * Dismisses a refused answer, or a Mac refusal's receipt row: the record goes and the card line with it.
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export async function dismiss(id) {
  try {
    const e = byId.get(id);
    // A store that does not answer in WRITE_TIMEOUT_MS counts as a dismiss that did not work.
    const ok = (await within(outboxDismiss(id, Date.now()))) === true;
    if (ok) commitSeq += 1;
    if (ok) dismissedIds.add(id);
    if (ok && e !== undefined && !e.dead && e.state === 'refused') {
      setState(e, 'gone');
    }
    if (ok) changed();
    return ok;
  } catch {
    return false;
  }
}

/**
 * The switch is the principal's own act and ends the session: every held and waiting answer is taken (held ones at once, whatever
 * their minute) and sent, and those in flight are waited for; an answer already at the site is left alone, with its
 * Undo. Nothing else ever sends on a leave, a lock or a hide.
 * Each send is claimed first, as every send is. Never rejects.
 * @param {SendReason} reason
 * @returns {Promise<SendOutcome[]>}
 */
export async function sendHeld(reason) {
  try {
    if (reason !== 'switch' || deps === null) return [];
    await within(loadOutbox());
    /** Each wait is bounded: a store or a send that does not answer in WRITE_TIMEOUT_MS counts as failed. @param {HoldEntry} e @param {Promise<SendOutcome | null>} p @returns {Promise<SendOutcome | null>} */
    // 'failed' only on a timeout: a hold with nothing to send (superseded, taken by another page) gives null and is left out.
    const bounded = async (e, p) => {
      const got = await within(p.then((v) => ({ v })));
      return got === null ? { id: e.id, item: e.item, outcome: 'failed', error: null } : got.v;
    };
    /** @type {Promise<SendOutcome | null>[]} */
    const waits = [];
    for (const e of [...byId.values()]) {
      if (e.dead) continue;
      if (e.state === 'writing') {
        waits.push(bounded(e, e.ready.then(() => (e.state === 'held' ? claimAndSend(e, () => true) : null))));
      } else if (e.state === 'held' || e.state === 'waiting') {
        waits.push(bounded(e, claimAndSend(e, () => true)));
      } else if (e.trying !== null) {
        waits.push(bounded(e, e.trying));
      }
    }
    const all = await Promise.all(waits);
    return /** @type {SendOutcome[]} */ (all.filter((o) => o !== null));
  } catch {
    return [];
  }
}

/**
 * The W31 that stands for an item: its `missing` entry while no answer to the item is in memory. The one test
 * `lineFor`, `needsYou` and `notHeldOfLoad` share. A pure read.
 * @param {string} item
 * @returns {{ id: string, at: number, node: HTMLElement | null } | null}
 */
function w31Stands(item) {
  const e = latest.get(item);
  const w = missing.get(item);
  if (w !== undefined && e === undefined) return w;
  return null;
}

/**
 * The card's line for an item, from its latest entry. A pure read.
 * @param {string} item
 * @returns {CardLine | null}
 */
export function lineFor(item) {
  const e = latest.get(item);
  // W31, keeping Confirm, while no answer to the item is in memory.
  const w = w31Stands(item);
  if (w !== null) {
    return w.node === null ? null : { line: w.node, confirm: true };
  }
  if (e === undefined) return null;
  /** @param {HTMLElement} line @param {boolean} confirm @returns {CardLine} */
  const carry = (line, confirm) => {
    const key = keyOfEntry(e);
    /** @type {CardLine} */
    const out = key === null ? { line, confirm } : { line, confirm, key };
    if (ownWins(e)) out.own = true;
    return out;
  };
  switch (e.state) {
    // Each line carries the entry's key, so a card can tick the answer the principal gave while the line withholds Confirm.
    case 'held':
    case 'atSite':
    case 'waiting':
    case 'sending':
    case 'cancelling':
      return e.line === null ? null : carry(e.line, false);
    case 'refused':
      // A `live` refusal: "Not delivered", Confirm withheld, until a drawn state lists the item live (then W30 stands alone).
      if (e.error === 'live') return e.seenLive === true || e.line === null ? null : carry(e.line, false);
      return e.line === null ? null : carry(e.line, !withheld.has(e));
    case 'undone':
      return e.line === null ? null : carry(e.line, !withheld.has(e));
    case 'sent':
      // "Too late" gives way to a receipt that says this answer was not delivered.
      if (cameLate(e) && yourAnswersOfState(/** @type {any} */ (kept)).some((a) => a.id === e.id && a.receipt?.state === 'not-recorded')) return null;
      return e.sentNote === null ? null : carry(e.sentNote, false);
    default:
      return null;
  }
}

// ---- Read-only views of the hold for "Your answers", and the answers slot's beforeDraw ----

/**
 * The ids of this page load's answers taken back by Undo. A new Set each call; changing it changes nothing here.
 * @returns {Set<string>}
 */
export function undoneIds() {
  /** @type {Set<string>} */
  const out = new Set();
  for (const e of byId.values()) if (e.state === 'undone') out.add(e.id);
  return out;
}

/**
 * The ids of this page load's answers held, waiting, sending, cancelling or sent. A new Set each call; changing it
 * changes nothing here.
 * @returns {Set<string>}
 */
export function liveIds() {
  /** @type {Set<string>} */
  const out = new Set();
  for (const e of byId.values()) {
    if (e.state === 'held' || e.state === 'atSite' || e.state === 'waiting' || e.state === 'sending' || e.state === 'cancelling' || e.state === 'sent') out.add(e.id);
  }
  return out;
}

/**
 * The ids of every entry this page load made or read, whatever its state. A new Set each call; changing it changes
 * nothing here.
 * @returns {Set<string>}
 */
export function loadIds() {
  return new Set(byId.keys());
}

/**
 * This page load's answers the Worker refused, a `live` refusal too: each a fresh plain
 * object, in a new array, with no reference to the hold. Never throws.
 * @returns {{ id: string, item: string, text: string, at: number }[]}
 */
export function refusedOfLoad() {
  /** @type {{ id: string, item: string, text: string, at: number }[]} */
  const out = [];
  try {
    for (const e of byId.values()) {
      if (e.state === 'refused') out.push({ id: String(e.id), item: String(e.item), text: String(e.text), at: Number(e.heldAt) });
    }
  } catch {
    return [];
  }
  return out;
}

/**
 * This page load's records the hold shows as not held (W31), exactly the ids `needsYou`'s W31 branch pushes (its gates
 * too: not live in the kept state, not a session card, a drawn node): each id with its item and the record's time. A
 * new Map each call; changing it changes nothing here. Never throws.
 * @returns {Map<string, { item: string, at: number }>}
 */
export function notHeldOfLoad() {
  try {
    return needsWalk().w31;
  } catch {
    return new Map();
  }
}

/**
 * This page load's answers the Worker took: each sent id with `sentAt`, the time this load learned it (the send's 201,
 * or the held ask that named it), or null when the hold kept no time for it. A new Map each call; changing it changes
 * nothing here. Never throws.
 * @returns {Map<string, number | null>}
 */
export function sentOfLoad() {
  /** @type {Map<string, number | null>} */
  const out = new Map();
  try {
    for (const e of byId.values()) if (e.state === 'sent') out.set(String(e.id), typeof e.sentAt === 'number' && Number.isFinite(e.sentAt) ? e.sentAt : null);
  } catch {
    return new Map();
  }
  return out;
}

/**
 * This page load's answers still in the outbox, for Your answers to draw with the card's own words: each a fresh plain
 * object (state held, waiting, sending, cancelling or refused; for a refused one, its words; `lose` when it is held,
 * held at the site, waiting or sending in this page's memory alone). An answer this load knows the site took, from the site's own verdict
 * (its 201, a held answer to the ask, or a withdraw answered `held`), comes as sent, with `sentAt`, and for the lost
 * race the arrived line as its words: Your answers draws it Sent in its one row for the rest of the load, unless a
 * Worker's row stands for it. A pure read; never throws.
 * @returns {{ id: string, item: string, text: string, at: number, state: 'held' | 'waiting' | 'sending' | 'cancelling' | 'refused' | 'sent', words: string | null, notice: string | null, lose: boolean, sentAt: number | null, asked?: boolean }[]}
 */
export function outboxRowsOfLoad() {
  /** @type {ReturnType<typeof outboxRowsOfLoad>} */
  const out = [];
  try {
    for (const e of byId.values()) {
      if (e.dead) continue;
      const s = e.state;
      if (s === 'sent') {
        if (e.sentBy === undefined) continue;
        out.push({
          id: String(e.id), item: String(e.item), text: String(e.text), at: Number(e.heldAt), state: 'sent',
          words: lateWordsOf(e.id) ?? (e.sentBy === 'withdraw' ? WORDS.arrived : null), notice: null, lose: false,
          sentAt: typeof e.sentAt === 'number' && Number.isFinite(e.sentAt) ? e.sentAt : null,
        });
        continue;
      }
      if (s !== 'held' && s !== 'atSite' && s !== 'waiting' && s !== 'sending' && s !== 'cancelling' && s !== 'refused') continue;
      // Held at the site, and sending or waiting while the pill is drawn, read as held: the same W12 row with Undo.
      // One asked to go at once reads as being sent, with its words and no button.
      const asked = e.now === 'asked';
      /** @type {'held' | 'waiting' | 'sending' | 'cancelling' | 'refused'} */
      // An Off answer that has not been sent (wait 0) reads as the waiting row with Cancel, never as Undo.
      const shown = asked ? 'sending' : s === 'held' && e.wait === 0 ? 'waiting' : s === 'atSite' || drawsPill(e) ? 'held' : s;
      // An Undo being asked says so in the row too; the row has the words and no Try again (the card line has it).
      const undoing = unreached(e) ? unreachedWords(e) : s === 'cancelling' && e.undoBy !== null ? WORDS.undoing : null;
      out.push({
        id: String(e.id), item: String(e.item), text: String(e.text), at: Number(e.heldAt), state: shown,
        words: s === 'refused' ? (refusalWords.get(e) ?? null) : asked ? nowWords(e) : undoing, notice: e.notice,
        ...(asked ? { asked: true } : {}),
        // Held at the site in this page's memory alone draws the card's own lose line, so its row does too.
        lose: e.memoryOnly === true && (s === 'held' || s === 'atSite' || s === 'waiting' || s === 'sending'),
        sentAt: null,
      });
    }
  } catch {
    return [];
  }
  return out;
}

/** The ids the principal has dismissed. A new Set each call. @returns {Set<string>} */
export function dismissedOfLoad() {
  return new Set(dismissedIds);
}

/**
 * How many of this page load's answers are held on the phone, or still being written, and inside their Undo minute:
 * the switch sends each of them now. An answer already at the site is not counted: the switch leaves it alone. A pure
 * read; never throws.
 * @returns {number}
 */
export function heldInMinute() {
  try {
    let k = 0;
    for (const e of byId.values()) if (!e.dead && (e.state === 'held' || e.state === 'writing') && entryLeft(e) > 0) k++;
    return k;
  } catch {
    return 0;
  }
}

/**
 * Whether the entry's own line wins over W30 on its card: only while the site may already hold this answer (at the
 * site, being withdrawn, or sent, tried or asked inside its minute), or when it was taken back and the state drawn was
 * fetched before the verdict: a state fetched after it cannot list the answer taken back, so a live mark in it is
 * another answer's. A state with no fetch time (never one the page fetched) counts as before the verdict only if it is
 * the state drawn then. An answer that has not reached the site (held, being written, waiting with no try) leaves W30
 * to stand: the live mark is then another answer's.
 * @param {HoldEntry} e @returns {boolean}
 */
function ownWins(e) {
  if (e.dead) return false;
  if (e.state === 'cancelling') return true;
  // An Undo that came too late stays said on the card.
  if (e.state === 'sent') return cameLate(e);
  if (e.state === 'atSite' || e.state === 'sending' || (e.state === 'waiting' && (e.tries > 0 || e.now === 'asked'))) return entryLeft(e) > 0;
  if (e.state !== 'undone') return false;
  const fetched = fetchedAtOf(drawnState);
  if (fetched !== null && typeof e.verdictAt === 'number') return fetched <= e.verdictAt;
  return e.undoneUnder === drawnState;
}

/** Whether an entry's answer is on its way: held, being written, waiting, sending or cancelling. @param {HoldEntry} e @returns {boolean} */
function onItsWay(e) {
  return e.state === 'held' || e.state === 'atSite' || e.state === 'writing' || e.state === 'waiting' || e.state === 'sending' || e.state === 'cancelling';
}

/**
 * Whether this page load's latest answer to the item counts as answered now, before a state lists it. A pure read;
 * never throws.
 * @param {string} item
 * @returns {boolean}
 */
export function answeredNow(item) {
  try {
    const e = latest.get(item);
    // Once a state drawn on this load has listed the item, the state speaks for it.
    if (e === undefined || e.seenLive === true) return false;
    if (onItsWay(e) || e.state === 'sent') return true;
    // The Worker holds an answer to the item.
    if (e.state === 'refused') return e.error === 'live';
    return false;
  } catch {
    return false;
  }
}

/**
 * Where an answered-now item stands: 'sending' while it is on its way (held, waiting, sending or cancelling),
 * 'answered' once the Worker has it or refused it `live`; null unless `answeredNow` counts it. Never 'checking'.
 * A pure read; never throws.
 * @param {string} item
 * @returns {'sending' | 'checking' | 'answered' | null}
 */
export function answerPhase(item) {
  try {
    if (!answeredNow(item)) return null;
    const e = latest.get(item);
    return e !== undefined && onItsWay(e) ? 'sending' : 'answered';
  } catch {
    return null;
  }
}

/**
 * How many of this page load's latest answers, for items not in `ids`, are on their way and not yet listed by a drawn
 * state. A pure read; never throws.
 * @param {Iterable<string>} ids
 * @returns {number}
 */
export function unsettledAway(ids) {
  try {
    const here = new Set(ids);
    let k = 0;
    for (const [item, e] of latest) {
      if (e.seenLive === true || here.has(item)) continue;
      if (onItsWay(e)) k++;
    }
    return k;
  } catch {
    return 0;
  }
}

/**
 * The items whose answer needs the principal again, oldest first: each has Confirm on its card, by the card's own reading.
 * From the item's latest entry, by `lineFor`'s rule: a refusal other than `live` and `read-back`; W31. Failing a line
 * from the latest entry, the kept state's newest receipt for it being "Not delivered". Never an item the kept state's
 * `liveAnswers` holds. A pure read; never throws. `at` is the entry's `heldAt`, W31's record `at`, or the receipt's
 * answer time.
 * @returns {{ item: string, at: number }[]}
 */
export function needsYou() {
  try {
    return needsWalk().out.sort((x, y) => x.at - y.at);
  } catch {
    return [];
  }
}

/**
 * The one walk `needsYou` and `notHeldOfLoad` share: the items that need the principal again, and, of those, the W31 branch's
 * record ids with their item and time, so the two cannot drift. May throw; both callers catch.
 * @returns {{ out: { item: string, at: number }[], w31: Map<string, { item: string, at: number }> }}
 */
function needsWalk() {
  {
    const s = /** @type {any} */ (kept);
    /** @type {Map<string, { item: string, at: number }>} */
    const w31 = new Map();
    /** @type {Set<string>} */
    const items = new Set([...latest.keys(), ...missing.keys()]);
    if (s !== null) for (const a of yourAnswersOfState(s)) items.add(a.item);
    /** @type {{ item: string, at: number }[]} */
    const out = [];
    // The kept display's items while answering is on in it: there a card would be drawn, so its kind decides.
    const shown = answersOn(s) && Array.isArray(s.display.items) ? s.display.items : [];
    for (const item of items) {
      if (s !== null && liveAt(s, item) !== null) continue;
      // Only what can be answered: a card whose kind is 'session' opens no view and draws no Confirm (`openView`'s own
      // reading, `cardKind`). An item not in the display is in no run, so no counter reads it.
      const shownItem = shown.find((/** @type {any} */ i) => isObj(i) && i.id === item);
      if (shownItem !== undefined && cardKind(shownItem, s) === 'session') continue;
      const e = latest.get(item);
      const w = w31Stands(item);
      const card = lineFor(item);
      if (card !== null) {
        if (!card.confirm) continue;
        if (w !== null && w.node !== null) {
          out.push({ item, at: w.at });
          w31.set(String(w.id), { item: String(item), at: Number(w.at) });
        } else if (e !== undefined && e.state === 'refused' && e.error !== 'live' && e.error !== 'read-back') {
          out.push({ item, at: e.heldAt });
        }
        continue;
      }
      // A `live` refusal says the Worker holds an answer already: no receipt speaks over it.
      if (e !== undefined && e.state === 'refused' && e.error === 'live') continue;
      // No line from the latest entry: the receipt speaks, and only "Not delivered" keeps Confirm.
      const r = receiptLineFor(item);
      if (r === null || r.confirm !== true) continue;
      let at = -Infinity;
      for (const a of yourAnswersOfState(s)) if (a.item === item) at = Math.max(at, Date.parse(a.at));
      if (Number.isFinite(at)) out.push({ item, at });
    }
    return { out, w31 };
  }
}

// ---- The card's lines from the kept state ----

import { useReceiptLines } from './view-confirm.js';
import { W14, receiptText, refreshHeldRows, yourAnswersOfState } from './view-answers.js';

/** The blocked item's line. @param {string} answerPlace @returns {string} */
export function blockedLine(answerPlace) {
  return `Not delivered: the site cannot take an answer to this item. Answer in ${answerPlace}.`;
}

/** The state the answers slot last saw, or null. @type {import('./model.js').State | null} */
let kept = null;
/** This module's source of card lines, added once through addCardLines. @type {CardLines} */
const ownLines = Object.freeze({ lineFor: receiptLineFor, lineForRefusal });
/** The refused entries whose line, from an added source, withholds Confirm. @type {WeakSet<HoldEntry>} */
const withheld = new WeakSet();

/**
 * The answers slot's beforeDraw: keeps the state for the card's lines. On its first call it adds this module's card
 * lines through `addCardLines`. On every call it sets the receipt's own
 * line for under W30 through view-confirm's `useReceiptLines`. Never throws.
 * @param {import('./model.js').State | null} state
 * @returns {void}
 */
export function keepState(state) {
  try {
    kept = state;
    if (!sources.includes(ownLines)) {
      addCardLines(ownLines);
    }
    useReceiptLines(receiptLineFor);
    // The hold slot's beforeDraw ran before this one, on the state kept before; the count is read again on this one.
    announceNeedsRise();
  } catch {
    // never throws
  }
}

/**
 * The receipt's line for an item, from the newest entry for it in the kept state's `yourAnswers`: "Sent", "Picked up"
 * or "Done" (with its commit as text) withhold Confirm; "Not delivered" keeps it. This load's answer sent to the item and not yet in the kept
 * state is "Sent", withholding Confirm, until the state holds it. Null for no entry, or with answering off. A pure read.
 * @param {string} item
 * @returns {CardLine | null}
 */
export function receiptLineFor(item) {
  try {
    const s = /** @type {any} */ (kept);
    if (!answersOn(s)) return null;
    const e = latest.get(item);
    let mine = e !== undefined && e.state === 'sent' ? e.id : null;
    /** @type {import('./view-answers.js').YourAnswer | null} */
    let newest = null;
    for (const a of yourAnswersOfState(s)) {
      if (a.item !== item) continue;
      if (a.id === mine) mine = null;
      if (newest === null || Date.parse(a.at) > Date.parse(newest.at)) newest = a;
    }
    // This load's own answer carries its key, so the card ticks what was sent (A112). The kept state's entries hold no
    // offer key (`YourAnswer` has a choice and a text, never the key), so the lines below carry none.
    if (mine !== null && e !== undefined) {
      const key = keyOfEntry(e);
      const line = h('p', { class: 'tone-neutral' }, W14.sent);
      return key === null ? { line, confirm: false } : { line, confirm: false, key };
    }
    if (newest === null) return null;
    // A Mac refusal the principal has dismissed is not drawn on the card again (Your answers keeps the Worker's row).
    if (newest.receipt !== null && newest.receipt.state === 'not-recorded' && dismissedIds.has(newest.id)) return null;
    const text = receiptText(newest.receipt, s.display.vocab);
    const notRecorded = newest.receipt !== null && newest.receipt.state === 'not-recorded';
    // "Done" with its commit as text beside it, the node shape "Your answers" draws (without W19).
    const commit = newest.receipt !== null && newest.receipt.state === 'landed' ? newest.receipt.commit : null;
    if (text !== null && commit !== null) return { line: h('p', { class: 'tone-neutral' }, h('span', null, text), ' ', h('span', null, commit)), confirm: false };
    const line = h('p', { class: notRecorded ? 'tone-trouble' : 'tone-neutral' }, text ?? W14.sent);
    if (notRecorded) {
      const button = h('button', { type: 'button', class: 'held-dismiss' }, WORDS.dismiss);
      const built = Date.now();
      const id = newest.id;
      button.addEventListener('click', () => {
        try {
          if (Date.now() - built < TAP_GUARD_MS || inAdvanceGuard()) return;
          void dismiss(id);
        } catch {
          // never throws
        }
      });
      line.appendChild(document.createTextNode(' '));
      line.appendChild(button);
    }
    return { line, confirm: notRecorded };
  } catch {
    return null;
  }
}

/**
 * The card's line for a refusal: the blocked line, withholding Confirm, for `read-back`; null for every other word
 * (the hold's refusal table draws it) and with no vocabulary. Never throws.
 * @param {string} item
 * @param {string} error
 * @returns {CardLine | null}
 */
export function lineForRefusal(item, error) {
  try {
    // T4: read-back always asks held now; this branch goes with the screens.
    if (error !== 'read-back') return null;
    const s = /** @type {any} */ (kept);
    const place = isObj(s) && isObj(s.display) && isObj(s.display.vocab) ? s.display.vocab.answerPlace : null;
    if (typeof place !== 'string' || place === '') return null;
    return { line: h('p', { class: 'tone-trouble' }, blockedLine(place)), confirm: false };
  } catch {
    return null;
  }
}
