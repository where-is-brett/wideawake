// @ts-check
// The one word the phone remembers about the look. localStorage is named here and nowhere else in the page.
import { CHOICES } from './themes.js';

const KEY = 'look';

/**
 * The stored word if it is one of `choices`, else null.
 * @param {readonly string[]} [choices]
 * @returns {string | null}
 */
export function readChoice(choices = CHOICES) {
  try {
    const word = localStorage.getItem(KEY);
    return word !== null && choices.includes(word) ? word : null;
  } catch {
    return null;
  }
}

/**
 * False, with nothing stored, when `id` is not one of `choices` or the phone refuses.
 * @param {string} id @param {readonly string[]} [choices]
 * @returns {boolean}
 */
export function writeChoice(id, choices = CHOICES) {
  if (!choices.includes(id)) return false;
  try {
    localStorage.setItem(KEY, id);
    return true;
  } catch {
    return false;
  }
}
