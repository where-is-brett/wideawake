// @ts-check
// The lock's screens: drawn from fixed words and the one line given, never from the dashboard's data.
import { h } from './h.js';

export const LOCK_TITLE = 'Dashboard';
export const LOCK_STATE = 'Locked';
export const LOCK_OPEN = 'Open with Face ID';
export const LOCK_EXPIRED = 'Locked after 12 hours.';
export const LOCK_PLAIN = 'Locked.';
export const LOCK_SWITCHED = 'Locked: the Face ID check was switched.';
export const LOCK_OWNER_ONLY = 'This dashboard is for its owner only.';
export const LOCK_NO_PASSKEY = 'Face ID did not open it: no passkey for this dashboard on this device, or the check was cancelled.';
export const LOCK_CANNOT_OPEN = "This dashboard can't open: answering is off at the site.";
export const LOCK_PREVIEW = 'Preview: nothing can be answered here. Answer in your sessions.';
export const LOCK_REGISTER = 'Register this phone';
export const LOCK_BUTTON = 'Lock';

/**
 * One lock screen. 'locked' carries the open button and 'register' the register button, each enabled only when `onOpen`
 * is given; 'owner-only' and 'cannot-open' carry none. `line`, when not null, is drawn under them as text.
 * @param {'locked' | 'owner-only' | 'cannot-open' | 'register'} kind
 * @param {string | null} line
 * @param {() => void} [onOpen]
 * @returns {HTMLElement}
 */
export function lockScreen(kind, line, onOpen) {
  /** @type {Node[]} */
  // Drawn in the page's existing look: the card screen, the list title, the screen's lines and the primary button.
  const parts = [h('h1', { class: 'list-title' }, LOCK_TITLE)];
  if (kind === 'locked' || kind === 'register') {
    parts.push(h('p', { class: 'screen-line' }, LOCK_STATE));
    const label = kind === 'locked' ? LOCK_OPEN : LOCK_REGISTER;
    // With nothing to call yet, the button is drawn disabled, so the screen does not move when it comes.
    const button = h('button', { type: 'button', class: 'button role-primary lock-open', disabled: onOpen === undefined }, label);
    if (onOpen !== undefined) button.addEventListener('click', () => onOpen());
    parts.push(button);
  }
  if (line !== null) parts.push(h('p', { class: 'screen-line lock-line' + (kind === 'locked' ? '' : ' tone-trouble') }, line));
  return h('section', { class: 'card screen lock', 'data-screen': 'lock' }, ...parts);
}
