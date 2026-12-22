// @ts-check
import { nothingHere } from '../h.js';
import { renderRegister } from '../view-register.js';

/** @param {import('../model.js').State} state @param {string[]} arg @param {import('./types.js').Actions} actions */
const register = (state, arg, actions) =>
  arg.length === 0 ? renderRegister(state, actions) : nothingHere();

/** @type {import('./types.js').PageSlot} */
export const slot = { screens: { register } };
