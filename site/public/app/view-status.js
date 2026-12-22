// @ts-check
// The build line. Home, the item sheet and the run draw `staleEl`: the stale words alone, no build hash, and nothing
// when the display is fresh. Settings draws the full line itself, from `statusLine` in model.js.
import { h } from './h.js';
import { aboveMoved } from './view-held.js';
import { staleLine } from './model.js';

/** @param {import('./model.js').State} state @param {Date} now @returns {HTMLElement | null} */
export function staleEl(state, now) {
  const line = staleLine(state, now);
  return line === null ? null : h('p', { class: 'status stale' }, line);
}

/** Whether the last `staleAbove` draw put the line in, and for which card. @type {{ place: string, shown: boolean } | null} */
let lastAbove = null;

/**
 * `staleEl` for a screen with answer buttons below it. The line coming or going between two draws of the same card moves
 * the buttons under the principal's finger, which the card's own face does not see: the guard starts again (P42, A118).
 * @param {string} place the card this draw is of @param {import('./model.js').State} state @param {Date} now
 * @returns {HTMLElement | null}
 */
export function staleAbove(place, state, now) {
  const el = staleEl(state, now);
  const shown = el !== null;
  const moved = lastAbove !== null && lastAbove.place === place && lastAbove.shown !== shown;
  lastAbove = { place, shown };
  if (moved) aboveMoved();
  return el;
}
