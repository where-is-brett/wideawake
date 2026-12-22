// @ts-check
// The answers page slot: #/answers, the entry on Home, and the beforeDraw that keeps the last state.
import { h, nothingHere } from '../h.js';
import { answersOn } from '../model.js';
import { keepState, useAnswersChanged } from '../answer.js';
import { YOUR_ANSWERS, openYourAnswers, redrawYourAnswers, renderYourAnswers, yourAnswersOfState } from '../view-answers.js';

/** The section last drawn for #/answers: still in the document on a redraw, gone once another screen was drawn. @type {Node | null} */
let shown = null;

/**
 * Your answers while answering is on, else h.js's "Nothing here." card. The window's list is opened when
 * the previous draw was not this screen, never on a redraw.
 * @param {import('../model.js').State} state
 * @param {string[]} arg
 * @param {import('./types.js').Actions} _actions
 * @returns {Node}
 */
function answers(state, arg, _actions) {
  if (arg.length !== 0 || !answersOn(state)) {
    shown = null;
    return nothingHere();
  }
  if (shown === null || !shown.isConnected) openYourAnswers();
  shown = renderYourAnswers(state);
  return shown;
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
export const slot = { screens: { answers }, homeEntry: answersEntry, beforeDraw: keepState };
