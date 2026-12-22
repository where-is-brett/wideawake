// @ts-check
// The announcer: one polite live region, a child of the body outside #app (every draw replaces #app's children, and a
// live region made inside it is announced unreliably). Writes are queued and announced one after another: the region is cleared,
// then given its text ANNOUNCE_GAP_MS later, and the next write's clear comes no sooner than that gap after the text
// was set. So the same text twice is two changes, each text stands at least the gap, and no write is lost or merged.
// It imports nothing.

export const ANNOUNCE_GAP_MS = 100;

/** @type {HTMLElement | null} */
let node = null;
/** The writes not yet announced, in order. @type {string[]} */
let queue = [];
/** Whether a write is being announced (its clear made, its text not yet stood the gap). */
let busy = false;
/** The pending timer, so a reset can end it. @type {ReturnType<typeof setTimeout> | null} */
let timer = null;
/** Bumped by a reset: a timer of an earlier life does nothing. */
let life = 0;

/** The region, made again if it was taken out of the body. Never throws. @returns {HTMLElement | null} */
function region() {
  try {
    if (node !== null && node.isConnected && node.parentNode === document.body) return node;
    const el = document.createElement('div');
    el.setAttribute('aria-live', 'polite');
    el.className = 'announcer';
    document.body.appendChild(el);
    node = el;
    return el;
  } catch {
    return null;
  }
}

/** Sets the region's text. Never throws. @param {string} text @returns {void} */
function put(text) {
  try {
    const el = region();
    if (el !== null) el.textContent = text;
  } catch {
    // never throws
  }
}

/** Announces the next queued write: clears now, sets its text a gap later, then goes on a gap after that. @param {number} mine @returns {void} */
function step(mine) {
  if (mine !== life) return;
  const next = queue.shift();
  if (next === undefined) {
    busy = false;
    return;
  }
  busy = true;
  put('');
  timer = setTimeout(() => {
    if (mine !== life) return;
    put(next);
    timer = setTimeout(() => {
      timer = null;
      step(mine);
    }, ANNOUNCE_GAP_MS);
  }, ANNOUNCE_GAP_MS);
}

/**
 * Queues a text for the screen reader. The region is made on first use. Never throws.
 * @param {string} text
 * @returns {void}
 */
export function announce(text) {
  try {
    if (typeof text !== 'string') return;
    region();
    queue.push(text);
    if (!busy) step(life);
  } catch {
    // never throws
  }
}

/** Tests only: drops the region, the queue and every timer. @returns {void} */
export function resetAnnouncerForTests() {
  life++;
  if (timer !== null) clearTimeout(timer);
  timer = null;
  queue = [];
  busy = false;
  try {
    if (node !== null) node.remove();
  } catch {
    // never throws
  }
  node = null;
}
