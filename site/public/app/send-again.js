// @ts-check
// The second tap on a chosen answer: its words, the clock that tells it from a double tap, and the presses on a view's
// answers. The engine is handed in, so a page with answering off loads none of it.

import { TAP_GUARD_MS } from './model.js';
import { NOW } from './view-held.js';

/** What a chosen answer says in each face. */
export const AGAIN_WORDS = { again: 'Tap again to send', going: NOW };

/** How far the pointer may go between down and up, short of which the press is a tap. */
const MOVED_PX = 10;
/** How long after its pointerup a click is still that press's own. */
const OWN_CLICK_MS = 500;

/** @typedef {{ phase: (item: string) => unknown, send: (item: string) => unknown }} Hand */

/** @type {Hand | null} */
let hand = null;
/**
 * By item: since when "Tap again to send" has stood under its answer without a break, and the place it was drawn at.
 * @type {Map<string, { at: number, place: string }>}
 */
const since = new Map();

/** The engine's two functions, given by the hold slot; null takes them away, and then nothing is offered. @param {Hand | null} next */
export function useSendAgain(next) {
  hand = next !== null && typeof next === 'object' && typeof next.phase === 'function' && typeof next.send === 'function' ? next : null;
  since.clear();
}

/** @param {string} item @returns {null | 'again' | 'going'} */
function phaseOf(item) {
  try {
    const phase = hand === null ? null : hand.phase(item);
    return phase === 'again' || phase === 'going' ? phase : null;
  } catch {
    return null;
  }
}

/** Whether the More menu lies over the page. Read from the page: menu.js already leads here, through the engine. */
const underMenu = () => document.querySelector('.menu-layer') !== null;

/**
 * Called at each paint of an item's chosen answer. `place` is the view's key: another one than at the last paint starts
 * the time anew, and so does an open menu, which the page's draw takes out right after this paint. Null where the paint
 * has no chosen answer to say it under: the words no longer stand.
 * @param {string} item @param {string | null} place @returns {null | 'again' | 'going'}
 */
export function againFace(item, place) {
  const face = place === null ? null : phaseOf(item);
  if (place === null || face !== 'again') since.delete(item);
  else if (since.get(item)?.place !== place || underMenu()) since.set(item, { at: Date.now(), place });
  return face;
}

/** The 600 ms start again: the answer moved, the address changed, the page was shown, a menu closed. */
export function againMoved() {
  const now = Date.now();
  for (const stood of since.values()) stood.at = now;
}

/**
 * Whether the tap was the second one. `begun` is when its press began; for a click without a press, now.
 * @param {string} item @param {number} begun @returns {boolean}
 */
export function tapAgain(item, begun) {
  const stood = since.get(item);
  if (stood === undefined || begun - stood.at < TAP_GUARD_MS || phaseOf(item) !== 'again') return false;
  try {
    return hand?.send(item) === true;
  } catch {
    return false;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', againMoved);
  document.addEventListener('visibilitychange', againMoved);
}

/**
 * `downAt` on the clock's time, `ok` whether the guard let a tap through then, `up` once it has lifted, `farUp` when it
 * ended away from where it began. `typed` for a key's press: it goes nowhere, and the guard is not asked for it.
 * @typedef {{ key: string, x: number, y: number, downAt: number, ok: boolean, up: boolean, farUp: number | null, typed: boolean }} Press
 */

/**
 * The presses on a view's answers: held by view and answer, so that they outlive a redraw.
 * @param {() => boolean} ok the shared guard, asked as a press begins
 */
export function pressesOf(ok) {
  /** @type {WeakMap<object, Press>} */
  const presses = new WeakMap();
  /** @param {object} view @param {string} key */
  const pressed = (view, key) => {
    const press = presses.get(view);
    return press?.key === key ? press : null;
  };
  return {
    /** @param {Element} button @param {object} view @param {string} key */
    on(button, view, key) {
      /** Space's press while it is held. @type {Press | null} */
      let space = null;
      button.addEventListener('pointerdown', (e) => {
        const at = /** @type {MouseEvent} */ (e);
        presses.set(view, { key, x: at.clientX, y: at.clientY, downAt: Date.now(), ok: ok(), up: false, farUp: null, typed: false });
      });
      button.addEventListener('pointerup', (e) => {
        const at = /** @type {MouseEvent} */ (e);
        const press = pressed(view, key);
        if (press === null || press.typed) return;
        press.up = true;
        if (Math.hypot(at.clientX - press.x, at.clientY - press.y) >= MOVED_PX) press.farUp = at.timeStamp;
      });
      button.addEventListener('pointercancel', () => presses.delete(view));
      button.addEventListener('keydown', (e) => {
        const at = /** @type {KeyboardEvent} */ (e);
        if (at.key !== 'Enter' && at.key !== ' ') return;
        // A held key repeats its click: only the first is a touch, and Space clicks as it lifts.
        if (at.repeat) return e.preventDefault();
        const press = { key, x: 0, y: 0, downAt: Date.now(), ok: true, up: true, farUp: null, typed: true };
        presses.set(view, press);
        if (at.key === ' ') space = press;
      });
      // Another touch may have come and gone while Space was held: its click is still Space's own.
      button.addEventListener('keyup', (e) => {
        if (/** @type {KeyboardEvent} */ (e).key !== ' ') return;
        if (space !== null && !presses.has(view)) presses.set(view, space);
        space = null;
      });
      // A key let go elsewhere leaves no click: its press is not the next tap's.
      button.addEventListener('blur', () => {
        space = null;
        if (pressed(view, key)?.typed) presses.delete(view);
      });
    },
    /**
     * The click's own press: when it began (now, with none), whether it came down before the guard let a tap through,
     * and whether it went far.
     * @param {Event} e @param {object} view @param {string} key
     * @returns {{ begun: number, early: boolean, far: boolean }}
     */
    take(e, view, key) {
      const own = pressed(view, key);
      const far = own !== null && own.farUp !== null && e.timeStamp - own.farUp < OWN_CLICK_MS;
      // A press that ended far off and is past its click's time is not this click's.
      const begun = own !== null && own.farUp === null ? own.downAt : Date.now();
      // A press still held down is not this click's to end: its own click is yet to come.
      if (own === null || own.up) presses.delete(view);
      const early = own !== null && own.up && own.farUp === null && !own.ok;
      return { begun, early, far };
    },
  };
}
