// @ts-check
// What a theme may take from the base: the drawing, the page's builder, the icons and the names of the spots. A theme
// imports nothing else.
export { h } from '../h.js';
export { draw } from './draw.js';
export { icon } from './icons.js';

/** The places a theme leaves for the base to fill. */
export const SPOTS = Object.freeze(/** @type {const} */ (['panel', 'goal', 'notices', 'strip']));
