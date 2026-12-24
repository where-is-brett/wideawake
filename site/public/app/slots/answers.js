// @ts-check
// The answers page slot: #/answers, the entry on Home, and the beforeDraw that keeps the last state.
import { h, nothingHere } from '../h.js';
import { answersOn } from '../model.js';
import { keepState, useAnswersChanged } from '../answer.js';
import { YOUR_ANSWERS, openYourAnswers, redrawYourAnswers, renderYourAnswers, yourAnswersOfState } from '../view-answers.js';

/** The section last drawn for #/answers with answering on: still in the document on a redraw, gone once another screen was drawn. @type {Node | null} */
let shown = null;

/**
 * Your answers; while answering is not on, only those that can still be taken back or were too late to, else h.js's
 * "Nothing here." card. The window's list is opened when the previous draw was not this screen with answering on, never
 * on a redraw.
 * @param {import('../model.js').State} state
 * @param {string[]} arg
 * @param {import('./types.js').Actions} _actions
 * @returns {Node}
 */
function answers(state, arg, _actions) {
  const on = answersOn(state);
  if (arg.length !== 0) {
    shown = null;
    return nothingHere();
  }
  if (on && (shown === null || !shown.isConnected)) openYourAnswers();
  const node = /** @type {Element} */ (renderYourAnswers(state));
  shown = on ? node : null;
  return on || hasRow(node) ? node : nothingHere();
}

/** @param {Element} node */
const hasRow = (node) => node.querySelector('.answer-entry') !== null;

/** What the list is drawn from with no state: the owner's own load, which the lock opened, and no display. */
const NO_STATE = /** @type {any} */ ({ me: { owner: true } });

/**
 * Keeps the state. With none, the router draws its error card alone: at #/answers this load's answers that can still be
 * taken back are put beside it, so the strip's line leads to them.
 * @param {import('../model.js').State | null} state
 */
function beforeDraw(state) {
  keepState(state);
  if (state !== null) return;
  queueMicrotask(() => {
    if (location.hash !== '#/answers') return;
    const node = /** @type {Element} */ (renderYourAnswers(NO_STATE));
    if (hasRow(node)) document.getElementById('app')?.append(node);
  });
}

/**
 * The entry to Your answers on Home, while answering is on: how many were given today, or "None today".
 * @param {import('../model.js').State} state
 * @returns {Node | null}
 */
function answersEntry(state) {
  if (!answersOn(state)) return null;
  const now = new Date();
  const day = (/** @type {Date} */ d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const today = day(now);
  const k = yourAnswersOfState(state).filter((a) => {
    const t = new Date(a.at);
    return !Number.isNaN(t.getTime()) && day(t) === today;
  }).length;
  return h(
    'a',
    { class: 'card entry', href: '#/answers' },
    h('span', { class: 'entry-label' }, YOUR_ANSWERS),
    k > 0 ? h('span', { class: 'entry-note' }, `${k} today`) : h('span', { class: 'entry-quiet' }, 'None today'),
  );
}

// A change in the hold redraws the list while it is on screen.
useAnswersChanged(redrawYourAnswers);

/** @type {import('./types.js').PageSlot} */
export const slot = { screens: { answers }, homeEntry: answersEntry, beforeDraw };
