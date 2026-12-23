// @ts-check
// The pictures of a look: 24 by 24, lines only. base.css paints them (.plain-icon), in the colour of the text around them.
import { draw } from './draw.js';

/** @param {string} d */
const path = (d) => draw('path', { d });
/** @param {number} cx @param {number} cy @param {number} r */
const circle = (cx, cy, r) => draw('circle', { cx, cy, r });

/** @type {Record<string, () => SVGElement[]>} */
const PARTS = {
  chat: () => [path('M7 4h10a4 4 0 0 1 4 4v5a4 4 0 0 1-4 4h-5l-5 4v-4a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4z')],
  plan: () => [circle(5.5, 19, 2.5), circle(18.5, 5, 2.5), path('M8 19h7.5a3.5 3.5 0 0 0 0-7h-7a3.5 3.5 0 0 1 0-7H16')],
  settings: () => [path('M4 8h8M18 8h2M4 16h2M12 16h8'), circle(15, 8, 2.5), circle(9, 16, 2.5)],
  decided: () => [path('M4 7l2 2 3.5-4M4 17l2 2 3.5-4M13.5 7H20M13.5 17H20')],
  list: () => [path('M4 6h16M4 12h16M4 18h9')],
  back: () => [path('M15 5l-7 7 7 7')],
  next: () => [path('M9 5l7 7-7 7')],
  check: () => [path('M5 12.5l4.5 4.5L19 7.5')],
};

/** The names there are pictures for. */
export const ICONS = Object.freeze(Object.keys(PARTS));

/** @param {string} name one of ICONS @returns {SVGElement} a new element each time */
export function icon(name) {
  if (!ICONS.includes(name)) throw new Error('no such icon: ' + name);
  return draw('svg', { viewBox: '0 0 24 24', width: 24, height: 24, class: 'icon plain-icon' }, ...PARTS[name]());
}
