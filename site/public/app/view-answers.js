// @ts-check
// Your answers: what was signed on this dashboard, from the Worker's own rows, with this Mac's receipts
// labelled as its report. Text goes in as text, through h() only.
import { ANSWER_KINDS, CHECK_OFF_COUNTS, CHOICES, RECEIPT_REASONS, RECEIPT_STATES } from './contract.js';
import { h, nothingHere } from './h.js';
import { TAP_GUARD_MS, answersOn, shortTime, upFirst } from './model.js';
import { heldDelete, ownList } from './device-key.js';
import { makePost } from './visit-key.js';
import { pageFetch } from './page-fetch.js';
import { heldLine, w31 } from './view-held.js';
import { plainLong } from './text.js';
import { heavyAnswersSection } from './view-heavy.js';
import {
  HELD_ASK_MAX, HELD_GRACE_MS, UNDO_MS, WORDS, cancel, checking, dismiss, dismissedOfLoad, lateWordsOf, liveIds, loadIds, needsYou, notHeldOfLoad, outboxRowsOfLoad, refusedOfLoad,
  sentOfLoad, undo, undoLeftMs, undoneIds,
} from './answer.js';

/** @typedef {import('./model.js').State} State */
/**
 * @typedef {{ id: string, item: string, kind: string, choice: string, text: string, day: string, at: string,
 *   sessionFrom: string | null, receipt: Receipt | null }} YourAnswer
 */
/** @typedef {{ state: string, commit: string | null, reason: string | null, at: string }} Receipt */
/** @typedef {{ coordinator: string, answerPlace: string }} Vocab */

export const W14 = Object.freeze({ sent: 'Sent', pickedUp: 'Picked up', done: 'Done', notRecorded: 'Not delivered' });
/** @param {string} time */
export const w16 = (time) => `Signed on this dashboard, in a session opened at ${time}`;
export const W17 = 'Given with the Face ID check off';
export const W18 = 'Given with the Face ID check off: does not count until you decide';
/** @param {boolean} counts */
export const offLine = (counts) => (counts ? W17 : W18);
export const W19 = 'Reported by this Mac, not independently checked';
/** @param {boolean} withReceipt @param {string} coordinator */
export const w32 = (withReceipt, coordinator) =>
  withReceipt
    ? `You answered this item twice. This Mac reports this one as recorded; ${coordinator} will tell you which was.`
    : `You answered this item twice. ${upFirst(coordinator)} will tell you which was recorded.`;
export const W33 = 'Question as the dashboard showed it, not part of what you signed';
export const YOUR_ANSWERS = 'Your answers';
/** Interim wording, listed for go-live. */
export const GONE_TITLE = 'A decision no longer on the dashboard';
export const EMPTY_TITLE = 'No answers yet.';
export const EMPTY_NOTE = 'Answers you give on this dashboard are listed here, with what happened to each.';
/** Interim wording, listed for go-live: the foot of a list the Worker cut. */
const OLDER_NOT_LISTED = 'Older answers are not listed here.';

/** The newest records the window asks the Worker about in one opening, in chunks of askMax (HELD_ASK_MAX). */
const HELD_WINDOW_MAX = 20;

/**
 * The calls this screen makes, each read when called: answer.js is to import this module for W14, so a read of its
 * constants at module evaluation would meet them uninitialised. Tests replace them; resetYourAnswers puts them back.
 */
const DEFAULT_DEPS = Object.freeze({
  /** @returns {Promise<import('./device-key.js').HeldRecord[]>} */
  ownList: () => ownList(),
  /** @param {string} id */
  heldDelete: (id) => heldDelete(id),
  /** @param {string} path @param {object} body */
  post: (path, body) => makePost(pageFetch)(path, body),
  // The longest wait: the records this window is asked about are old six-field ones, from a page that counted 60 s.
  undoMs: () => UNDO_MS,
  graceMs: () => HELD_GRACE_MS,
  askMax: () => HELD_ASK_MAX,
  /** @param {string} coordinator */
  w31: (coordinator) => w31(coordinator),
  undoneIds: () => undoneIds(),
  liveIds: () => liveIds(),
  loadIds: () => loadIds(),
  sentOfLoad: () => sentOfLoad(),
  /** @param {string} id */
  checking: (id) => checking(id),
  refusedOfLoad: () => refusedOfLoad(),
  notHeldOfLoad: () => notHeldOfLoad(),
  needsYou: () => needsYou(),
});
export const deps = { ...DEFAULT_DEPS };

/** @typedef {import('./device-key.js').HeldRecord} HeldRecord */
/**
 * This visit's reading of the window's list: its records once read, the ids asked about, and the ids the Worker
 * said it holds (null while the ask is out, when it failed, or when nothing was asked).
 * @typedef {{ records: HeldRecord[] | null, asked: Set<string>, held: Set<string> | null, readFailed: boolean }} Opening
 */

/** @type {Opening | null} */
let opening = null;
/** Moves on at each opening and reset, so a reading from before it changes nothing after it. */
let generation = 0;
/** The section last drawn and the state it was drawn from. @type {{ node: Element, state: State } | null} */
let drawn = null;
/**
 * The ids this page load has drawn "Sent", each with the time drawn beside it (null for none): each keeps both for the
 * load, when the Worker stops listing it. @type {Map<string, number | null>}
 */
let saidSent = new Map();
/** The ids this page load has drawn "Not delivered" from the Worker's rows: never drawn Sent again on the load. @type {Set<string>} */
let saidNotRecorded = new Set();

/** @param {unknown} r @returns {r is HeldRecord} */
function recordOk(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const o = /** @type {Record<string, unknown>} */ (r);
  return (
    typeof o.id === 'string' &&
    typeof o.item === 'string' &&
    typeof o.text === 'string' &&
    typeof o.at === 'number' &&
    Number.isFinite(o.at) &&
    (o.state === 'held' || o.state === 'sending')
  );
}

/** The ids of a 200 reply whose `held` is an array of strings, else null. @param {unknown} res @returns {Set<string> | null} */
function heldOf(res) {
  if (!res || typeof res !== 'object') return null;
  const r = /** @type {Record<string, unknown>} */ (res);
  if (r.status !== 200 || !r.body || typeof r.body !== 'object') return null;
  const held = /** @type {Record<string, unknown>} */ (r.body).held;
  if (!Array.isArray(held) || !held.every((x) => typeof x === 'string')) return null;
  return new Set(held);
}

/** This load's sent answers from the hold, each with its 201's time or null; none when the read fails. @returns {Map<string, number | null>} */
function sentTimes() {
  /** @type {Map<string, number | null>} */
  const out = new Map();
  try {
    const m = deps.sentOfLoad();
    if (!(m instanceof Map)) return out;
    for (const [id, at] of m) if (typeof id === 'string') out.set(id, typeof at === 'number' && Number.isFinite(at) ? at : null);
  } catch {
    return new Map();
  }
  return out;
}

/** A Set from one of the hold's views, or an empty one. @param {() => unknown} read @returns {Set<string>} */
function idsOf(read) {
  try {
    const s = read();
    return s instanceof Set ? /** @type {Set<string>} */ (s) : new Set();
  } catch {
    return new Set();
  }
}

/**
 * Opens the window's list for this visit to #/answers: reads it once, asks the Worker about the newest
 * HELD_WINDOW_MAX entries old enough and not in `yourAnswers`, newest first, in chunks of askMax one after another (the
 * first chunk that fails ends the asking), then draws again into the same section if it is
 * still in the document. It writes nothing: a Not delivered row goes only when the principal dismisses it. Never throws.
 * @returns {void}
 */
export function openYourAnswers() {
  const gen = ++generation;
  /** @type {Opening} */
  const o = { records: null, asked: new Set(), held: null, readFailed: false };
  opening = o;
  void (async () => {
    try {
      /** @type {unknown} */
      let list;
      try {
        list = await deps.ownList();
      } catch {
        list = [];
        o.readFailed = true;
      }
      if (gen !== generation) return;
      const records = Array.isArray(list) ? list.filter(recordOk) : [];
      o.records = records;
      const rows = yourAnswersOfState(/** @type {State} */ (drawn === null ? null : drawn.state));
      const rowIds = new Set(rows.map((a) => a.id));
      const before = Date.now() - (deps.undoMs() + deps.graceMs());
      // This load's own answers (held, sending or sent) and its undone ones are never asked about, before the cut to HELD_WINDOW_MAX.
      const own = deps.liveIds();
      const undone = deps.undoneIds();
      // A record this load made waits out its hold and grace; an earlier load's is asked about at once.
      const mine = idsOf(deps.loadIds);
      const ids = records
        .map((r, i) => ({ r, i }))
        .filter(({ r }) => !rowIds.has(r.id) && !own.has(r.id) && !undone.has(r.id) && (!mine.has(r.id) || r.at <= before) && !deps.checking(r.id))
        .sort((x, y) => y.r.at - x.r.at || x.i - y.i)
        .slice(0, HELD_WINDOW_MAX)
        .map(({ r }) => r.id);
      if (ids.length > 0) {
        // The newest HELD_WINDOW_MAX ids, asked in order in chunks of askMax; the first chunk that fails ends the asking,
        // and the ids of it and of every later chunk are neither asked nor marked.
        const size = Math.max(1, deps.askMax());
        /** @type {Set<string> | null} */
        let held = null;
        /** @type {string[]} */
        const asked = [];
        for (let i = 0; i < ids.length; i += size) {
          const chunk = ids.slice(i, i + size);
          /** @type {Set<string> | null} */
          let got = null;
          try {
            got = heldOf(await deps.post('/api/answers/held', { ids: chunk }));
          } catch {
            got = null;
          }
          if (gen !== generation) return;
          if (got === null) break;
          held = held === null ? got : new Set([...held, ...got]);
          asked.push(...chunk);
        }
        o.asked = new Set(asked);
        o.held = held;
      }
      if (drawn !== null && drawn.node.isConnected) drawn.node.replaceChildren(...content(drawn.state));
    } catch {
      // never throws
    }
  })();
}

/**
 * A button of the list: a tap inside the tap guard of its drawing does nothing. Never throws.
 * @param {string} label @param {string} cls @param {() => void} act @returns {HTMLElement}
 */
function guarded(label, cls, act) {
  const button = h('button', { type: 'button', class: cls }, label);
  const built = Date.now();
  button.addEventListener('click', () => {
    try {
      if (Date.now() - built < TAP_GUARD_MS) return;
      act();
    } catch {
      // never throws
    }
  });
  return button;
}

/**
 * Dismiss on a Worker's Not delivered row: the page's own old-shape copy of the answer goes, then the id is kept in the
 * store's dismissed list so no card line draws it again. The Worker's row stays. Never throws.
 * @param {string} id @returns {void}
 */
function dismissRow(id) {
  let gone;
  try {
    gone = Promise.resolve(deps.heldDelete(id)).catch(() => false);
  } catch {
    gone = Promise.resolve(false);
  }
  void gone.then(() => dismiss(id));
}

/** The seconds spans of the held rows last drawn, each kept in step by `refreshHeldRows`. @type {{ id: string, at: number, handle: { setSeconds(n: number): void }, node: HTMLElement }[]} */
let heldRows = [];

/** Puts the seconds of every held row of the list in step with the clock. Called each second by the hold. Never throws. @returns {void} */
export function refreshHeldRows() {
  try {
    heldRows = heldRows.filter((r) => r.node.isConnected);
    for (const r of heldRows) r.handle.setSeconds(Math.max(1, Math.ceil(undoLeftMs({ id: r.id, at: r.at }) / 1000)));
  } catch {
    // never throws
  }
}

/** Tests only: forgets the opening and the last draw, and puts the calls back. @returns {void} */
export function resetYourAnswers() {
  generation++;
  opening = null;
  drawn = null;
  saidSent = new Map();
  saidNotRecorded = new Set();
  Object.assign(deps, DEFAULT_DEPS);
}

/** @param {Vocab} v */
const again = (v) => ` ${upFirst(v.coordinator)} will tell you which answer was recorded.`;

/** @type {Readonly<Record<string, (v: Vocab) => string>>} */
export const REASON_WORDS = Object.freeze({
  'answer-signature': () => "the answer's signature did not check.",
  'outside-session': (v) => "it fell outside its session's times: please answer again." + again(v),
  'check-off': () => 'given with the Face ID check off, which does not count yet.',
  changed: () => 'the question changed since you saw it.',
  session: (v) => `this one is answered in ${v.answerPlace}.`,
  answered: () => 'already answered.',
  behind: (v) => 'the page was more than two days behind the record: please answer again.' + again(v),
  'too-old': (v) => 'too old: please answer again.' + again(v),
});

/** @param {unknown} v @returns {v is string | null} */
const textOrNull = (v) => v === null || typeof v === 'string';

/** @param {unknown} r @returns {r is Receipt} */
function receiptOk(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const o = /** @type {Record<string, unknown>} */ (r);
  return (
    typeof o.state === 'string' &&
    /** @type {readonly string[]} */ (RECEIPT_STATES).includes(o.state) &&
    textOrNull(o.commit) &&
    textOrNull(o.reason) &&
    typeof o.at === 'string'
  );
}

/** @param {unknown} vocab @returns {Vocab} */
function vocabOf(vocab) {
  const o = vocab && typeof vocab === 'object' ? /** @type {Record<string, unknown>} */ (vocab) : {};
  return {
    coordinator: typeof o.coordinator === 'string' ? o.coordinator : '',
    answerPlace: typeof o.answerPlace === 'string' ? o.answerPlace : '',
  };
}

/**
 * W14's line for a receipt: "Picked up", "Done", or "Not delivered" with the reason's words when it has some;
 * null for no receipt or a misshapen one.
 * @param {unknown} receipt @param {unknown} vocab @returns {string | null}
 */
export function receiptText(receipt, vocab) {
  if (!receiptOk(receipt)) return null;
  if (receipt.state === 'picked-up') return W14.pickedUp;
  if (receipt.state === 'landed') return W14.done;
  const reason = receipt.reason;
  if (reason === null || !(/** @type {readonly string[]} */ (RECEIPT_REASONS).includes(reason)) || !Object.hasOwn(REASON_WORDS, reason)) {
    return W14.notRecorded;
  }
  return `${W14.notRecorded}: ${REASON_WORDS[reason](vocabOf(vocab))}`;
}

/** @param {unknown} e @returns {e is YourAnswer} */
function answerOk(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
  const o = /** @type {Record<string, unknown>} */ (e);
  return (
    typeof o.id === 'string' &&
    typeof o.item === 'string' &&
    typeof o.kind === 'string' &&
    /** @type {readonly string[]} */ (ANSWER_KINDS).includes(o.kind) &&
    typeof o.choice === 'string' &&
    /** @type {readonly string[]} */ (CHOICES).includes(o.choice) &&
    typeof o.text === 'string' &&
    typeof o.day === 'string' &&
    typeof o.at === 'string' &&
    textOrNull(o.sessionFrom) &&
    (o.receipt === null || receiptOk(o.receipt))
  );
}

/**
 * state.yourAnswers read entry by entry, a misshapen entry left out.
 * @param {State} state @returns {YourAnswer[]}
 */
export function yourAnswersOfState(state) {
  const list = state && typeof state === 'object' ? /** @type {Record<string, unknown>} */ (state).yourAnswers : undefined;
  return Array.isArray(list) ? list.filter(answerOk) : [];
}

/** @param {string} iso */
const timeOf = (iso) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? -Infinity : t;
};

/**
 * The display's item for an id, and its question, when the display still holds it.
 * @param {State} state @param {string} id @returns {{ answerAt: string, question: string | null } | null}
 */
function shownItem(state, id) {
  const d = state.display;
  if (!d || !Array.isArray(d.items)) return null;
  const item = d.items.find((i) => !!i && typeof i === 'object' && i.id === id);
  if (!item || typeof item.answerAt !== 'string') return null;
  const q = Array.isArray(item.fields) ? item.fields.find((f) => !!f && f.name === 'question' && typeof f.text === 'string') : undefined;
  return { answerAt: item.answerAt, question: q ? q.text : null };
}

/**
 * One row, whichever kind: the question as title (its answerAt when it has none, the gone title when it is gone), W33 under it, the principal's answer in a capsule, one
 * status line in its tone or none, then the foot and the meta lines and W32.
 * @param {State} state
 * @param {{ item: string, text: string, status: { words: string, commit: string | null, time: string, tone: string, actions?: HTMLElement[] } | null,
 *   foot: string | null, meta: string[], notice: string | null, line?: HTMLElement | null }} p
 */
function rowCard(state, p) {
  const shown = shownItem(state, p.item);
  const question = shown && shown.question !== null ? shown.question : null;
  // The gone title only when the display no longer holds the item; an item still listed with no question field
  // keeps its answerAt as title, with no W33 (there is no question to describe). With no display at all, no title.
  const title = question !== null ? plainLong(question) : shown !== null ? shown.answerAt : state.display ? GONE_TITLE : null;
  const st = p.status;
  return h(
    'section',
    { class: 'card answer-entry' },
    title === null ? null : h('h2', { class: 'answer-q' }, title),
    question === null ? null : h('p', { class: 'answer-foot' }, W33),
    h('p', { class: 'answer-text' }, h('span', { class: 'capsule' }, p.text)),
    p.line === undefined ? null : p.line,
    st === null
      ? null
      : h(
          'p',
          { class: `answer-status ${st.tone}` },
          h('span', null, st.words),
          ...(st.actions ?? []).flatMap((a) => [' ', a]),
          st.commit === null ? null : ' ',
          st.commit === null ? null : h('span', { class: 'answer-commit' }, st.commit),
          st.time === '' ? null : ` · ${st.time}`,
        ),
    p.foot === null ? null : h('p', { class: 'answer-foot' }, p.foot),
    ...p.meta.map((m) => h('p', { class: 'answer-meta' }, m)),
    p.notice === null ? null : h('p', { class: 'notice' }, p.notice),
  );
}

/**
 * One of the Worker's rows.
 * @param {State} state @param {YourAnswer} a @param {Vocab} vocab @param {Date} now @param {boolean} twice
 */
function workerCard(state, a, vocab, now, twice) {
  const time = a.sessionFrom === null ? '' : shortTime(a.sessionFrom, now);
  const line = receiptText(a.receipt, vocab);
  const commit = a.receipt !== null && a.receipt.state === 'landed' && a.receipt.commit !== null ? a.receipt.commit : null;
  const trouble = a.receipt !== null && a.receipt.state === 'not-recorded';
  /** @type {string[]} */
  const meta = [];
  if (time !== '') meta.push(w16(time));
  if (a.kind.endsWith('-off')) meta.push(offLine(CHECK_OFF_COUNTS));
  const late = lateWordsOf(a.id);
  if (late !== null && !trouble) meta.push(late);
  return rowCard(state, {
    item: a.item,
    text: a.text,
    status: {
      words: line === null ? W14.sent : line,
      commit,
      time: shortTime(a.at, now),
      tone: trouble ? 'tone-trouble' : 'tone-neutral',
      actions: trouble && !dismissedOfLoad().has(a.id) ? [guarded(WORDS.dismiss, 'answer-dismiss', () => dismissRow(a.id))] : [],
    },
    foot: line === null ? null : W19,
    meta,
    notice: twice ? w32(a.receipt !== null && a.receipt.state === 'landed', vocab.coordinator) : null,
  });
}

/**
 * A record's time as shortTime gives it; empty for a number no Date can hold, as shortTime gives for a bad value (the row
 * stays, with no time beside its status).
 * @param {number} at @param {Date} now @returns {string}
 */
function clockOf(at, now) {
  const t = new Date(at);
  return Number.isNaN(t.getTime()) ? '' : shortTime(t.toISOString(), now);
}

/**
 * `at`: the time beside "Sent", when this load knows it (its 201, or the time it drew); absent, the record's own.
 * @typedef {{ r: HeldRecord, line: 'sent' | 'w31' | null, at?: number | null }} WindowEntry
 */

/**
 * One of the window's entries: its text and its line, "Sent" or W31, or none (then no status line at all). An entry the
 * outbox holds draws the outbox's line instead.
 * @param {State} state @param {WindowEntry} e @param {Vocab} vocab @param {Date} now @param {boolean} twice
 * @param {OutboxRow} [out]
 */
function windowCard(state, e, vocab, now, twice, out) {
  if (out !== undefined) return outboxCard(state, out, e.r.text, now);
  return rowCard(state, {
    item: e.r.item,
    text: e.r.text,
    status:
      e.line === null
        ? null
        : {
            words: e.line === 'sent' ? W14.sent : deps.w31(vocab.coordinator),
            commit: null,
            time: e.at === undefined ? clockOf(e.r.at, now) : e.at === null ? '' : clockOf(e.at, now),
            tone: e.line === 'sent' ? 'tone-neutral' : 'tone-trouble',
          },
    foot: null,
    meta: [],
    notice: twice ? w32(false, vocab.coordinator) : null,
  });
}

/** @typedef {ReturnType<typeof outboxRowsOfLoad>[number]} OutboxRow */

/**
 * An answer the outbox still holds, with the card's own line: held (seconds and Undo), waiting to send (Cancel),
 * sending, cancelling, or refused ("Not delivered: <reason>" and Dismiss). `text` is the answer's text as drawn.
 * @param {State} state @param {OutboxRow} o @param {string} text @param {Date} now
 */
function outboxCard(state, o, text, now) {
  const id = o.id;
  const time = clockOf(o.at, now);
  const note = o.notice === null ? '' : ' ' + o.notice;
  if (o.state === 'held') {
    const secs = () => Math.max(1, Math.ceil(undoLeftMs({ id, at: o.at }) / 1000));
    const built = Date.now();
    const handle = heldLine(secs(), () => {
      if (Date.now() - built < TAP_GUARD_MS) return;
      void undo(id, 'line');
    }, false, false, !o.lose);
    // Held in this page's memory alone: the card's own line, with no W12 tail and the warning in it.
    if (o.lose) handle.node.appendChild(h('span', { class: 'held-lose' }, ' ' + WORDS.lose));
    if (note !== '') handle.node.appendChild(h('span', { class: 'held-notice' }, note));
    heldRows.push({ id, at: o.at, handle, node: handle.node });
    return rowCard(state, { item: o.item, text, status: null, foot: null, meta: [], notice: null, line: handle.node });
  }
  // The site took it (its own verdict): Sent, or for a cancel that lost the race the arrived line; no button.
  if (o.state === 'sent') {
    const at = saidSent.get(id) ?? o.sentAt;
    return rowCard(state, {
      item: o.item, text, status: { words: o.words ?? W14.sent, commit: null, time: at === null || at === undefined ? '' : clockOf(at, now), tone: 'tone-neutral' },
      foot: null, meta: [], notice: null,
    });
  }
  /** @type {HTMLElement[]} */
  let actions = [];
  let words = WORDS.waiting + note;
  let tone = 'tone-neutral';
  if (o.state === 'waiting') actions = [guarded(WORDS.cancel, 'answer-cancel', () => void cancel(id))];
  // An answer asked to be sent at once says so, and has no button.
  else if (o.state === 'sending') words = o.words ?? words;
  // An Undo being asked draws its own words; the button Try again is on the card line only.
  else if (o.state === 'cancelling') words = o.words ?? WORDS.cancelling;
  else if (o.state === 'refused') {
    words = o.words ?? W14.notRecorded;
    tone = 'tone-trouble';
    actions = [guarded(WORDS.dismiss, 'answer-dismiss', () => void dismiss(id))];
  }
  // Waiting or sending in this page's memory alone: the warning is a line of its own under the status.
  return rowCard(state, { item: o.item, text, status: { words, commit: null, time, tone, actions }, foot: null, meta: [], notice: o.lose ? WORDS.lose : null });
}

/** @typedef {{ id: string, item: string, text: string, at: number }} Refused */

/**
 * An answer sent from this page load and refused: its row stays, "Not delivered".
 * @param {State} state @param {Refused} r @param {Date} now
 */
function refusedCard(state, r, now) {
  return rowCard(state, {
    item: r.item,
    text: r.text,
    status: { words: W14.notRecorded, commit: null, time: clockOf(r.at, now), tone: 'tone-trouble' },
    foot: null,
    meta: [],
    notice: null,
  });
}

/** This load's refused answers from the hold, each well shaped; none when the read fails. @returns {Refused[]} */
function refusedRows() {
  try {
    const list = deps.refusedOfLoad();
    if (!Array.isArray(list)) return [];
    return list.filter(
      (r) => !!r && typeof r.id === 'string' && typeof r.item === 'string' && typeof r.text === 'string' && typeof r.at === 'number' && Number.isFinite(r.at),
    );
  } catch {
    return [];
  }
}

/**
 * The window's entries drawn beside the Worker's rows. A record in `yourAnswers` is the Worker's row; an undone one
 * is left out; a `held` one only when the Worker holds it, this page load has it held, sending or sent, or the hold
 * shows it as not held (W31, `notHeldOfLoad`); and one the Worker does not hold, when a later record of its item is held.
 * @param {Set<string>} rowIds @param {Set<string>} refusedIds this load's refused answers, drawn as their own rows
 * @returns {WindowEntry[]}
 */
function windowEntries(rowIds, refusedIds) {
  const o = opening;
  if (o === null || o.records === null) return [];
  const held = o.held;
  const undone = idsOf(deps.undoneIds);
  const live = idsOf(deps.liveIds);
  // The records the hold shows as not held (W31): the card and Home count them, so they are drawn here too.
  const notHeld = (() => {
    try {
      const m = deps.notHeldOfLoad();
      return m instanceof Map ? m : new Map();
    } catch {
      return new Map();
    }
  })();
  // Sent: the Worker took this load's send with its 201 (or named it when asked), or this load has drawn it Sent.
  const sent = sentTimes();
  /** @param {string} id */
  const holds = (id) => rowIds.has(id) || (held !== null && held.has(id)) || ((sent.has(id) || saidSent.has(id)) && !saidNotRecorded.has(id));
  /** For each item, the `at` of its latest record the Worker holds. @type {Map<string, number>} */
  const heldAt = new Map();
  for (const r of o.records) {
    if (!holds(r.id)) continue;
    const k = heldAt.get(r.item);
    if (k === undefined || r.at > k) heldAt.set(r.item, r.at);
  }
  /** @type {WindowEntry[]} */
  const out = [];
  for (const r of o.records) {
    if (rowIds.has(r.id) || undone.has(r.id) || refusedIds.has(r.id)) continue;
    const isHeld = holds(r.id);
    if (r.state === 'held' && !isHeld && !live.has(r.id) && !notHeld.has(r.id)) continue;
    const later = heldAt.get(r.item);
    if (!isHeld && later !== undefined && later > r.at) continue;
    // No W31 for this load's own live answer: a send that failed and then landed is sent, whatever the opening read.
    const line = isHeld ? 'sent' : ((held !== null && o.asked.has(r.id)) || notHeld.has(r.id)) && !live.has(r.id) ? 'w31' : null;
    // Its time: what this load drew before, else the hold's (its 201, or the ask that named it), else the record's.
    const at = saidSent.has(r.id) ? saidSent.get(r.id) : sent.has(r.id) ? sent.get(r.id) : undefined;
    out.push(line === 'sent' && at !== undefined ? { r, line, at } : { r, line });
  }
  return out;
}

/** Whether an opening has begun and its read of the stored records is out or failed: an empty list is not then said. @returns {boolean} */
function readUnsure() {
  return opening !== null && (opening.records === null || opening.readFailed);
}

/** Whether the hold lists an answer that needs the principal again, the list Home counts from: a throw or a non-array counts as none. @returns {boolean} */
function needsOne() {
  try {
    const got = deps.needsYou();
    return Array.isArray(got) && got.length > 0;
  } catch {
    return false;
  }
}

/**
 * The cards, newest first: the Worker's rows and the window's entries, each with W32 when its item is answered twice.
 * @param {State} state @returns {Node[]}
 */
function content(state) {
  const ok = !!state && typeof state === 'object';
  const vocab = vocabOf(ok && state.display ? state.display.vocab : null);
  const now = new Date();
  const head = () => h('header', { class: 'list-head' }, h('a', { class: 'back role-text', href: '#/' }, 'Home'), h('h1', { class: 'list-title' }, YOUR_ANSWERS));
  // With answering not on: only what this load can still take back, is taking back, is sending at once or was too late to,
  // and nothing of it on another person's page.
  if (ok && !answersOn(state)) {
    heldRows = [];
    const mine = state.me?.owner !== true ? [] : outboxRowsOfLoad().filter((o) => o.state === 'held' || o.state === 'cancelling' || o.asked === true || lateWordsOf(o.id) !== null);
    if (mine.length === 0) return [nothingHere()];
    return [head(), ...mine.sort((x, y) => y.at - x.at).map((o) => outboxCard(state, o, o.text, now))];
  }
  const rows = ok ? yourAnswersOfState(state) : [];
  const rowIds = new Set(rows.map((a) => a.id));
  // A refused answer of this load that is not a Worker's row keeps a row of its own.
  const refusedAll = ok ? refusedRows().filter((r) => !rowIds.has(r.id)) : [];
  // The outbox's answers (held, waiting, sending, cancelling, refused) draw with the card's own lines; a Worker's row wins.
  heldRows = [];
  /** @type {Map<string, OutboxRow>} */
  const outRows = new Map();
  if (ok) {
    try {
      // A sent one the Worker's row has said Not delivered is not drawn Sent again on this load.
      for (const o of outboxRowsOfLoad()) if (!rowIds.has(o.id) && !(o.state === 'sent' && saidNotRecorded.has(o.id))) outRows.set(o.id, o);
    } catch {
      // none are drawn
    }
  }
  const refused = refusedAll.filter((r) => !outRows.has(r.id));
  const entries = ok ? windowEntries(rowIds, new Set(refusedAll.map((r) => r.id))) : [];
  const entryIds = new Set(entries.map((e) => e.r.id));
  const outOnly = [...outRows.values()].filter((o) => !entryIds.has(o.id));
  // An item is answered twice when two or more of its counted answers have different ids.
  /** @type {Map<string, Set<string>>} */
  const counted = new Map();
  /** @param {string} item @param {string} id */
  const count = (item, id) => counted.set(item, (counted.get(item) ?? new Set()).add(id));
  for (const a of rows) if (a.receipt === null || a.receipt.state !== 'not-recorded') count(a.item, a.id);
  for (const e of entries) if (e.line !== null) count(e.r.item, e.r.id);
  // A row the Worker reports Not delivered is never drawn Sent again on this load.
  for (const a of rows) {
    if (a.receipt !== null && a.receipt.state === 'not-recorded') {
      saidNotRecorded.add(a.id);
      saidSent.delete(a.id);
    }
  }
  // Each row drawn Sent keeps Sent, and the time beside it, for the load.
  for (const a of rows) if (a.receipt === null && !saidSent.has(a.id)) saidSent.set(a.id, Number.isFinite(timeOf(a.at)) ? timeOf(a.at) : null);
  for (const e of entries) if (e.line === 'sent' && !saidSent.has(e.r.id)) saidSent.set(e.r.id, e.at === undefined ? e.r.at : e.at);
  // So does each outbox answer the site took, from its own verdict.
  for (const o of outRows.values()) if (o.state === 'sent' && !saidSent.has(o.id)) saidSent.set(o.id, o.sentAt);
  /** @param {string} item @param {string} id */
  const twice = (item, id) => {
    const ids = counted.get(item);
    return ids !== undefined && ids.has(id) && ids.size >= 2;
  };
  const all = [
    ...rows.map((a) => ({ at: timeOf(a.at), make: () => workerCard(state, a, vocab, now, twice(a.item, a.id)) })),
    // An answer the site took that the opening's read already draws keeps that row, Sent, never twice; the lost race's
    // row draws its arrived line there.
    ...entries.map((e) => {
      const out = outRows.get(e.r.id);
      const use = out !== undefined && out.state === 'sent' && out.words === null ? undefined : out;
      return { at: e.r.at, make: () => windowCard(state, e, vocab, now, twice(e.r.item, e.r.id), use) };
    }),
    ...outOnly.map((o) => ({ at: o.at, make: () => outboxCard(state, o, o.text, now) })),
    ...refused.map((r) => ({ at: r.at, make: () => refusedCard(state, r, now) })),
  ];
  // The Worker says its list is cut when it left rows out on this call; they come on a later one.
  const cut = ok && /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (state)).yourAnswersCut === true;
  const heavy = ok ? heavyAnswersSection(state, now) : null;
  return [
    head(),
    // Nothing is said of an empty list while the opening's read of the stored records is still out.
    ...(all.length === 0 && !cut && !readUnsure() && !needsOne()
      ? [h('p', { class: 'answer-empty-title tone-neutral' }, EMPTY_TITLE), h('p', { class: 'answer-empty-note tone-neutral' }, EMPTY_NOTE)]
      : []),
    ...all
      .map((c, i) => ({ c, i }))
      .sort((x, y) => y.c.at - x.c.at || x.i - y.i)
      .map(({ c }) => c.make()),
    ...(cut ? [h('p', { class: 'list-foot' }, OLDER_NOT_LISTED)] : []),
    ...(heavy === null ? [] : [heavy]),
  ];
}

/**
 * Your answers: the heading, then one card per answer, newest first; the window's own list merged in once read.
 * @param {State} state @returns {Node}
 */
export function renderYourAnswers(state) {
  const node = h('div', { class: 'list', 'data-screen': 'answers' }, ...content(state));
  drawn = { node, state };
  return node;
}

/**
 * Draws the list again into the section last drawn, from the state it was drawn from, while that section is in the
 * document; otherwise does nothing. Fetches nothing. Never throws.
 * @returns {void}
 */
export function redrawYourAnswers() {
  try {
    if (drawn !== null && drawn.node.isConnected) drawn.node.replaceChildren(...content(drawn.state));
  } catch {
    // never throws
  }
}
