// @ts-check
// The quick run: one decision at a time, two more peeking behind.
// The place is in the hash (#/run/<item> or #/run/<group>/<item>), so a redraw keeps the card.
import { backLink, h } from './h.js';
import { answersOn, chatOn, holdsOf, itemModel, liveAt, LOOSE_ID, newVersionIds, runItemHash, runOrder } from './model.js';
import { answerBar, decisionBody, guardAfterAdvance, heldBack, heldLine, heldTag, lastHoldFor, moreFor, newVersionTag } from './view-item.js';
import { advanced, drawnNow, openRunItem, openView, runCardEngaged, useAdvanced, useCountRefresh } from './view-confirm.js';
import { staleAbove, staleEl } from './view-status.js';
import { move } from './motion.js';
import { swipeOn } from './swipe.js';
import { aboveMoved } from './view-held.js';

/** @typedef {import('./model.js').State} State */

/** Hash token for "past the last card"; real ids never start with '#'. */
const END = '#end';

/** The default source: no item answered by this page. @type {(item: string) => boolean} */
const NONE_ANSWERED = () => false;

/** Whether this page has just answered an item, set by another module through `useAnsweredNow`; none by default. @type {(item: string) => boolean} */
let answeredSource = NONE_ANSWERED;

/** The default away source: none. @type {(ids: string[]) => number} */
const NONE_AWAY = () => 0;
/** How many of this page's answers are unsettled for items outside a run; none by default. @type {(ids: string[]) => number} */
let awaySource = NONE_AWAY;

/**
 * The sources of this page's own answers: whether an item is answered now, and how many unsettled answers are for items
 * outside a given list. A later call replaces both, and anything not a function puts back its default.
 * @param {((item: string) => boolean) | null} fn
 * @param {((ids: string[]) => number) | null} [away]
 */
export function useAnsweredNow(fn, away) {
  answeredSource = typeof fn === 'function' ? fn : NONE_ANSWERED;
  awaySource = typeof away === 'function' ? away : NONE_AWAY;
}

/** The default phase: an answered-now item is being sent. @type {(item: string) => 'sending' | 'checking' | 'answered' | null} */
const SENDING = () => 'sending';
/** @type {(item: string) => 'sending' | 'checking' | 'answered' | null} */
let phaseSource = SENDING;

/** The source of an answered-now item's phase; a later call replaces it, and anything not a function puts back the default. @param {((item: string) => 'sending' | 'checking' | 'answered' | null) | null} fn */
export function useAnswerPhase(fn) {
  phaseSource = typeof fn === 'function' ? fn : SENDING;
}

/** The phase of an answered-now item: 'checking' or 'answered' only when the source says so, else 'sending'. Never throws. @param {string} item @returns {'sending' | 'checking' | 'answered'} */
function phaseOf(item) {
  try {
    const p = phaseSource(item);
    return p === 'checking' || p === 'answered' ? p : 'sending';
  } catch {
    return 'sending';
  }
}

/** The away count of the source on the ids: 0 when it throws or gives other than a non-negative integer. Never throws. @param {string[]} ids @returns {number} */
function awayOf(ids) {
  try {
    const k = awaySource(ids);
    return Number.isInteger(k) && k >= 0 ? k : 0;
  } catch {
    return 0;
  }
}

/** The words for k cards put off: the run's count, Home's and the list's all use them. @param {number} k @returns {string} */
export function heldWords(k) {
  return `${k} not now`;
}

/** What a group says when everything in it is answered and recorded. */
export const ALL_ANSWERED = 'All answered';

/** What the hero, the list and a group page call what waits on the principal. */
export const NEEDS_YOU = 'Needs you';

/** The title of Home's section of group cards. */
export const GROUPS_TITLE = 'Areas';

/**
 * Whether the run counts the item as answered: the state lists its live answer, or this page has just answered it.
 * @param {State} state
 * @param {string} item
 * @returns {boolean}
 */
export function isAnswered(state, item) {
  return liveAt(state, item) !== null || answeredNowOf(item);
}

/**
 * The one count of a run's cards. A card is answered once `isAnswered`; held counts held cards not answered; left is
 * the rest. Pending is answered by this page and not yet listed, split by phase into sending and checking (an item the
 * Worker refused `live` is answered, in neither); away is the
 * source's count for answers outside the order.
 * @param {State} state
 * @param {string[]} order
 * @returns {{ left: number, held: number, pending: number, sending: number, checking: number, away: number }}
 */
export function waitingOf(state, order) {
  const holds = holdsOf(state);
  let held = 0, answered = 0, sending = 0, checking = 0;
  for (const x of order) {
    const now = answeredNowOf(x);
    if (liveAt(state, x) !== null || now) {
      answered++;
      if (now && liveAt(state, x) === null) {
        const phase = phaseOf(x);
        if (phase === 'checking') checking++;
        else if (phase === 'sending') sending++;
      }
    } else if (holds.has(x)) held++;
  }
  return { left: order.length - held - answered, held, pending: sending + checking, sending, checking, away: awayOf(order) };
}

/** Whether the source set by `useAnsweredNow` counts an item as answered; false with no source, and on a throw. Never throws. @param {string} item @returns {boolean} */
function answeredNowOf(item) {
  try {
    return answeredSource(item);
  } catch {
    return false;
  }
}

/** @typedef {{ item: string, at: number }} NeedsYouEntry */

/** The default source: nothing needs the principal again. @type {() => NeedsYouEntry[]} */
const NONE_NEEDED = () => [];

/** The source of the answers that need the principal again, set by another module through `useNeedsYou`; none by default. @type {() => NeedsYouEntry[]} */
let needsSource = NONE_NEEDED;

/** One source of the answers that need the principal again; a later call replaces it, and anything not a function puts back the default. @param {(() => NeedsYouEntry[]) | null} fn */
export function useNeedsYou(fn) {
  needsSource = typeof fn === 'function' ? fn : NONE_NEEDED;
}

/** The items the source set by `useNeedsYou` says need the principal again, oldest first; a new array, [] with no source and on a throw. Never throws. @returns {NeedsYouEntry[]} */
export function needsYouOf() {
  try {
    const got = needsSource();
    return Array.isArray(got) ? got.filter((x) => !!x && typeof x.item === 'string' && typeof x.at === 'number').map((x) => ({ item: x.item, at: x.at })) : [];
  } catch {
    return [];
  }
}

/** The state of the last run draw on this page load, or null before any; set at the top of `renderRun`. @type {State | null} */
let drawn = null;

/** The one-shot focus mark: the card (null for the end) the next draw should focus, and the hash the move went to. @type {{ item: string | null, hash: string } | null} */
let focusMark = null;

/**
 * Called after every move to another run card or the end, with the card moved to (null for the end): sets the one-shot
 * focus mark. The next `renderRun` that draws that card (or the end) focuses it; a draw of anything else clears it.
 * @param {string | null} item
 */
export function markFocusNext(item) {
  focusMark = { item: typeof item === 'string' ? item : null, hash: location.hash };
}

// A draw of anything but the marked place clears the mark. This listener was added before the router's, so it runs first.
if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    if (focusMark !== null && focusMark.hash !== location.hash) focusMark = null;
  });
}

/** An id for a card's question that is safe whatever the item id holds. @param {string} item */
const questionId = (item) => 'run-q-' + Array.from(item, (c) => (c.codePointAt(0) ?? 0).toString(16)).join('-');

/** Focuses an element once the draw has put it in the page; no scroll, never throws. @param {HTMLElement} el */
function focusSoon(el) {
  queueMicrotask(() => {
    try {
      if (el.isConnected) el.focus({ preventScroll: true });
    } catch {
      // never throws
    }
  });
}

/** Rewrites the drawn run's count in place, or null when no count is on screen; set by the last `renderRun`. @type {(() => void) | null} */
let countRefresh = null;

/** Rewrites the drawn Home in place, or null when Home is not drawn; set by `renderHome`. @type {(() => void) | null} */
let homeRefresh = null;

/** Home's in-place refresh, called after the run's count follows a hold change. @param {(() => void) | null} fn */
export function setHomeRefresh(fn) {
  homeRefresh = typeof fn === 'function' ? fn : null;
}

useCountRefresh(() => {
  try {
    if (countRefresh !== null) countRefresh();
  } catch {
    // never throws
  }
  try {
    if (homeRefresh !== null) homeRefresh();
  } catch {
    // never throws
  }
});

useAdvanced((hash, item) => {
  guardAfterAdvance(hash);
  markFocusNext(item);
});

/**
 * The move for an Undo on the strip: to the item's own card in the run the principal is in, by the state of the last run draw.
 * False with no run drawn yet on this page load, and when the item is not in that run's order. Never throws.
 * @param {string} item
 * @returns {boolean} whether the principal moved
 */
export function stripUndoMove(item) {
  try {
    if (drawn === null) return false;
    // Confirm pending on this card: the Undo is in place and the face stays as it was.
    if (runCardEngaged()) return false;
    const hash = runItemHash(drawn, location.hash, item);
    if (hash === null) return false;
    // The card or end screen the principal is leaving goes back as the earlier card returns.
    const leaving = document.querySelector('#app article.run-card, #app .run-end');
    if (leaving !== null) move('back', leaving);
    location.hash = hash;
    advanced(hash, item);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {State} state
 * @param {string | null} arg a group id, or (alone) an item id or the end token
 * @param {string | null} [itemArg] the item, when the hash names a group too
 * @param {Date} [now]
 * @param {import('./write.js').Actions} [act] the writes; the holds
 */
export function renderRun(state, arg, itemArg = null, now = new Date(), act = undefined) {
  drawn = state;
  // The mark is used by this draw, or lost with it.
  const mark = focusMark;
  focusMark = null;
  const display = state.display;
  if (!display) return h('section', { class: 'card', 'data-screen': 'run' }, backLink('#/', 'Home'), h('p', null, 'Nothing here yet.'));
  let group = arg;
  let cur = itemArg;
  if (itemArg === null && arg !== null) {
    const isGroup = arg === LOOSE_ID || display.groups.some((g) => g.id === arg);
    // A lone token that is no group is an item: the end, a card, or one that has since gone.
    if (!isGroup) {
      group = null;
      cur = arg;
    }
  }
  const order = runOrder(display, group, holdsOf(state));
  // A hash that names no item keeps the card the principal has open, at its place in this order.
  if (cur === null) {
    const open = openRunItem();
    if (open !== null && order.includes(open)) cur = open;
  }
  const n = order.length;
  const at = cur === null ? 0 : cur === END ? n : order.indexOf(cur);
  const i = at < 0 ? 0 : at;
  const done = i >= n;
  /** @param {string | null} id */
  const href = (id) => '#/run/' + (group === null ? '' : encodeURIComponent(group) + '/') + encodeURIComponent(id ?? END);

  const root = h('div', { class: 'run', 'data-screen': 'run' });
  const holds = holdsOf(state);
  // A card is answered once the state lists its live answer, or at once from this page's own answer.
  const answered = (/** @type {string} */ x) => isAnswered(state, x);
  // Left, held and answered add up to the run's waiting total, by `waitingOf`. Read again by `countRefresh`.
  const counts = () => {
    // A card both held and answered counts once, as answered.
    const aside = order.filter((x) => holds.has(x) && !answered(x));
    return { left: waitingOf(state, order).left, aside, waiting: order.filter((x) => !holds.has(x) && !answered(x)) };
  };
  // The head's words for the cards put aside; the end screen's not-now title takes them from here.
  const asideText = heldWords;
  const countText = () => {
    const w = waitingOf(state, order);
    return `${w.left} left${w.held > 0 ? ` · ${heldWords(w.held)}` : ''}`;
  };
  // The answers that need the principal again: a subset of this run's cards not answered, the oldest first to lead to.
  /** @returns {{ k: number, to: string } | null} */
  const attention = () => {
    if (!answersOn(state)) return null;
    /** @type {Map<string, number>} */
    const need = new Map();
    for (const x of needsYouOf()) if (!need.has(x.item) || x.at < /** @type {number} */ (need.get(x.item))) need.set(x.item, x.at);
    const hit = order.filter((x) => need.has(x) && !answered(x));
    if (hit.length === 0) return null;
    let oldest = /** @type {string} */ (hit[0]);
    for (const x of hit) if (/** @type {number} */ (need.get(x)) < /** @type {number} */ (need.get(oldest))) oldest = x;
    return { k: hit.length, to: href(oldest) };
  };
  /** @param {{ k: number, to: string } | null} a */
  const controlOf = (a) => (a === null ? null : h('a', { class: 'run-attention', href: a.to }, `${a.k} not delivered`));
  const countEl = n > 0 ? h('span', { class: 'run-count' }, countText()) : null;
  /** The end screen's case: its title, tone, action words and href. With answering on only. */
  const endCase = () => {
    const a = attention();
    const c = counts();
    if (a !== null) {
      return { trouble: true, title: a.k === 1 ? '1 answer needs you' : `${a.k} answers need you`, action: a.k === 1 ? 'Open it' : 'Open the first', to: a.to };
    }
    if (c.waiting.length > 0) {
      return { trouble: false, title: `${c.left} left`, action: c.left === 1 ? 'Go back to it' : 'Go to the first', to: href(c.waiting[0]) };
    }
    if (c.aside.length > 0) {
      return { trouble: false, title: asideText(c.aside.length), action: c.aside.length === 1 ? 'Go to it' : 'Go to the first', to: href(c.aside[0]) };
    }
    return { trouble: false, title: 'All done', action: 'Home', to: '#/' };
  };
  /** The title and the one action of the end screen's case. @param {ReturnType<typeof endCase>} e */
  const endNodes = (e) => {
    const title = h('h2', { class: 'run-end-title' + (e.trouble ? ' tone-trouble' : '') }, e.title);
    title.setAttribute('tabindex', '-1');
    return [title, h('a', { class: 'role-primary', href: e.to }, e.action)];
  };
  const endKey = (/** @type {ReturnType<typeof endCase>} */ e) => JSON.stringify(e);
  /** @type {HTMLElement | null} */
  let headEl = null;
  /** The end screen's face, once drawn. @type {HTMLElement | null} */
  let faceEl = null;
  /** The case the face shows now. */
  let faceKey = '';
  /**
   * The open view's key on a run card. It carries whether the head holds the control, so the card's face changes, and
   * the guard starts again, when a draw adds or takes it away (A118). It still starts with `run:`.
   * @param {boolean} control
   */
  const runKey = (control) => 'run:' + String(order[i]) + (control ? ' with control' : '');
  /** The view this run card opened, once it is drawn. @type {import('./view-confirm.js').OpenView | null} */
  let opened = null;
  countRefresh = countEl === null ? null : () => {
    if (countEl.isConnected) countEl.textContent = countText();
    // On the end screen the face follows, while it is in the page: its section stays, its children are rebuilt on a change.
    if (done) {
      if (!answersOn(state) || faceEl === null || !faceEl.isConnected) return;
      const e = endCase();
      if (endKey(e) === faceKey) return;
      faceKey = endKey(e);
      // Whichever of the title and the action had focus, the new node of the same kind takes it.
      const at = document.activeElement;
      const hadTitle = at !== null && at === faceEl.firstElementChild;
      const hadAction = at !== null && at === faceEl.lastElementChild && at !== faceEl.firstElementChild;
      const next = endNodes(e);
      faceEl.replaceChildren(...next);
      if (hadTitle) focusSoon(/** @type {HTMLElement} */ (next[0]));
      else if (hadAction) focusSoon(/** @type {HTMLElement} */ (next[1]));
      return;
    }
    // On a run card the head's control follows: added, rewritten or taken away, as a draw would give it.
    if (headEl === null || !headEl.isConnected) return;
    const a = attention();
    const have = headEl.querySelector('a.run-attention');
    if (a === null) have?.remove();
    else if (have === null) headEl.append(/** @type {Node} */ (controlOf(a)));
    else {
      have.textContent = `${a.k} not delivered`;
      have.setAttribute('href', a.to);
    }
    // Added or taken away, it moves the card under the principal's finger: the card's face says so at its next draw, and the guard
    // starts again now (A118). A count rewritten in place moves nothing.
    if ((a === null) !== (have === null)) {
      if (opened !== null) opened.key = runKey(a !== null);
      aboveMoved();
    }
  };
  // The place in this order, held cards last (R2).
  const pos = done ? n : i + 1;
  const pct = Math.round((pos / Math.max(n, 1)) * 20) * 5;
  const last = !done ? lastHoldFor(state, /** @type {string} */ (order[i])) : null;
  const prior = last && order.includes(last.id) ? last : null;
  // On the card just held, Back goes to the card before the one it moved on to.
  const on = !done ? heldBack(state, /** @type {string} */ (order[i])) : null;
  const onAt = on === null ? -1 : order.indexOf(on);
  const free = on === END ? [...order].reverse().find((x) => !holds.has(x)) : undefined;
  // A chevron: the word is in the page for a screen reader, hidden from the eye (the glyph is drawn by the stylesheet).
  /** @param {string} word @param {string | null} to the href, or null for the disabled form */
  const chevron = (word, to) =>
    to === null
      ? h('span', { class: 'run-' + word.toLowerCase(), 'aria-disabled': 'true' }, h('span', { class: 'vh' }, word))
      : h('a', { class: 'run-' + word.toLowerCase(), href: to }, h('span', { class: 'vh' }, word));
  const back = chevron(
    'Back',
    prior
      ? prior.back
      : on !== null
      ? onAt > 0
        ? href(/** @type {string} */ (order[onAt - 1]))
        : free !== undefined
        ? href(free)
        : null
      : i > 0
      ? href(/** @type {string} */ (order[i - 1]))
      : null,
  );
  // On a run card the control ends the head, set apart; on the end screen it is the face's line instead.
  const control = done ? null : controlOf(attention());
  // The head is two lines: List, the count and the chevrons; then the bar, the session's slot and the control.
  const head = h(
    'header',
    { class: 'run-head' },
    h('a', { class: 'run-home', href: '#/' }, 'Home'),
    countEl,
    // On the end screen Back goes to the last card and Next is the disabled form, so the head keeps its shape.
    done ? (n > 0 ? chevron('Back', href(/** @type {string} */ (order[n - 1]))) : null) : back,
    done ? (n > 0 ? chevron('Next', null) : null) : chevron('Next', href(order[i + 1] ?? null)),
    n > 0
      ? h('div', { class: `run-bar bar-${pct}`, role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': n, 'aria-valuenow': pos }, h('span', { class: 'run-fill' }))
      : null,
    // The session's status slot: always here, empty until a session fills it, so the head keeps its height.
    h('span', { class: 'session-until' }),
    control,
  );
  headEl = head;

  if (done) {
    const vocab = display.vocab;
    const on = answersOn(state);
    const here = on ? endCase() : null;
    if (here !== null) faceKey = endKey(here);
    const face = here !== null
      ? endNodes(here)
      : [
          h('h2', { class: 'run-end-title' }, "That's the end of the run."),
          n > 0 ? h('p', null, `${n} still ${n === 1 ? 'waits' : 'wait'} for your answer. You answer in ${vocab.answerPlace}.`) : null,
          h('a', { class: 'role-secondary', href: '#/list' }, 'See the list'),
          h('a', { class: 'start-home role-text', href: '#/' }, 'Home'),
        ];
    faceEl = /** @type {HTMLElement} */ (h('section', { class: 'card run-end' }, ...face));
    if (mark !== null && mark.item === null) {
      // The title, always.
      const target = /** @type {HTMLElement | null} */ (faceEl.querySelector('.run-end-title'));
      if (target !== null) {
        target.setAttribute('tabindex', '-1');
        focusSoon(target);
      }
    }
    root.append(head, faceEl, staleEl(state, now) ?? '');
    return root;
  }
  const id = /** @type {string} */ (order[i]);
  const place = { key: runKey(control !== null), from: href(id) };
  const view = openView(state, id, place);
  opened = view;
  const m = itemModel(view ? view.display : display, id);
  if (!m) return root;
  const card = h('article', { class: 'run-card', 'data-item': m.id });
  swipeOn(card);
  const nextHref = href(order[i + 1] ?? null);
  /** The answer bar, drawn after the card's body: More's menu reads it when it opens. @type {HTMLElement | null} */
  let bar = null;
  card.append(h('div', { class: 'sheet-head' }, h('span', { class: 'capsule' }, m.groupName), newVersionIds(display).has(m.id) ? newVersionTag() : null, holdsOf(state).has(m.id) ? heldTag() : null, moreFor(state, m, act, nextHref, () => bar)));
  // With answering on the card draws as before: its hold stays in the bar, and no held line.
  const line = view ? null : heldLine(state, m, act, { run: true });
  if (line) card.append(line);
  card.append(decisionBody(m, card, view ?? undefined, chatOn(state)));
  if (mark !== null && mark.item === m.id) {
    // The principal is moved here: the card is a focus target, named by its question.
    card.setAttribute('tabindex', '-1');
    const question = card.querySelector('h2.question');
    if (question !== null) {
      question.id = questionId(m.id);
      card.setAttribute('aria-labelledby', question.id);
    }
    focusSoon(card);
  }
  const peeks = Math.min(2, n - i - 1);
  bar = answerBar(state, m, act, nextHref, place);
  root.append(
    head,
    h('div', { class: 'deck' }, ...Array.from({ length: peeks }, () => h('div', { class: 'peek', 'aria-hidden': 'true' })), card),
    staleAbove('run:' + m.id, state, now) ?? '',
    bar,
  );
  // The slot is a fresh empty one: the session slot fills it after this draw, when it has a hook.
  drawnNow();
  return root;
}
