// @ts-check
import { beginDraw, keyRow, renderConfirm } from '../view-confirm.js';

/** @param {import('../model.js').State} state @param {string[]} arg @param {import('./types.js').Actions} actions */
const confirm = (state, arg, actions) => renderConfirm(state, arg[0], arg.length === 2 ? arg[1] : null, actions);

/** @type {import('./types.js').PageSlot} */
export const slot = { screens: { confirm }, beforeDraw: beginDraw, settings: keyRow };
