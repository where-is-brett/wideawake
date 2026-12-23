// @ts-check
// The lines of a held answer. Text as text, built with h(). The only state is the strip last placed (`placed`), whether
// it carries the count of the others (`lined`, and `alone` when it holds nothing else), the call made when it moves
// (`stripMoved`), and the calls made when something else above the answer buttons moves (`aboveFn`, `heavyFn`).

import { h } from './h.js';
import { move } from './motion.js';

const W12_REST = '. If your phone does not send it, this page says so when you come back.';

export const W13 = 'Undone. Nothing was sent.';

/** What a held answer says inside the last minute of the session: no Undo. */
export const NOW = 'Sending now';

/** A send whose outcome the page does not know yet, while it checks; Confirm kept. */
export const W37 = 'No reply yet. Checking…';

/** @param {number} n @returns {string} */
export function w12(n) {
  return `Sending in ${n} s · Undo${W12_REST}`;
}

/** @param {number} n @returns {string} */
export function w12First(n) {
  return `Sending in ${n} s · Undo.`;
}

/** @param {string} coordinator @returns {string} */
export function w31(coordinator) {
  return `This dashboard does not hold this answer; the reason is unknown, and it may still have reached the record. Ask ${coordinator} before you answer again.`;
}

/**
 * The held line: the full W12 on a card, or on the strip a span and an Undo, nothing between them. The seconds change in
 * place. Inside the last minute (`near`) it is "Sending now" with no Undo, on the card and the strip alike.
 * @param {number} n
 * @param {() => void} onUndo
 * @param {boolean} first
 * @param {boolean} [near]
 * @param {boolean} [rest] whether the card's line says the rest of W12 after Undo; an answer held in memory alone does
 *   not, since no later load will say anything of it
 * @param {Names | null} [names] the strip only (`first`): the option held, and the question when the strip is not on
 *   that answer's own card; without an option text the words are today's
 * @returns {{ node: HTMLElement, setSeconds(n: number): void, setNear(near: boolean): void, setNames(names: Names | null): void }}
 */
export function heldLine(n, onUndo, first, near = false, rest = true, names = null) {
  const lead = first ? '' : ' · ';
  /** @type {Names | null} */
  let named = first ? usableNames(names) : null;
  const seconds = h('span', { class: 'held-seconds' }, near ? NOW : `Sending in ${n} s${lead}`);
  /** The tail of a named line, which the seconds change in. @type {HTMLElement | null} */
  let tail = null;
  /** Puts the words of the span: today's, "Sending now", or the named line. Only this span changes, never the line's other parts. */
  const fill = () => {
    tail = null;
    const isNamed = named !== null && !isNear;
    seconds.classList.toggle('named', isNamed);
    // hold.css and card.css are pinned by tests, so the named line's few layout properties are set here (CSP allows CSSOM):
    // the question gives way first and ends in an ellipsis; a long option is cut after it; the seconds never shrink.
    seconds.style.display = isNamed ? 'flex' : '';
    seconds.style.minWidth = isNamed ? '0px' : '';
    seconds.style.flex = isNamed ? '1 1 auto' : '';
    if (seconds.getAttribute('style') === '') seconds.removeAttribute('style');
    if (isNear) {
      seconds.textContent = NOW;
    } else if (named === null) {
      seconds.textContent = `Sending in ${secs} s${lead}`;
    } else {
      seconds.textContent = '';
      const head = h('span', { class: 'held-head' }, `Sending "${named.option}"` + (named.question === null ? '' : ' for '));
      Object.assign(head.style, { flex: '0 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'pre', minWidth: '0px' });
      seconds.appendChild(head);
      if (named.question !== null) {
        const q = h('span', { class: 'held-question' }, `"${named.question}"`);
        Object.assign(q.style, { flex: '0 1000 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: '0px' });
        seconds.appendChild(q);
      }
      tail = h('span', { class: 'held-tail' }, ` in ${secs} s`);
      Object.assign(tail.style, { flex: '0 0 auto', whiteSpace: 'pre' });
      seconds.appendChild(tail);
    }
  };
  const button = h('button', { type: 'button', class: 'held-undo' }, 'Undo');
  button.addEventListener('click', () => {
    try {
      onUndo();
    } catch {
      // never throws
    }
  });
  // The button and the stop after it go together, so the stop can never start a line.
  const join = h('span', { class: 'held-join' });
  join.appendChild(button);
  if (!first) join.appendChild(document.createTextNode('.'));
  const p = first ? h('p', null) : h('p', { class: 'held-line' });
  const node = first ? h('div', { class: 'hold-strip' }, p) : p;
  let isNear = near;
  let secs = n;
  const draw = () => {
    fill();
    p.textContent = '';
    p.appendChild(seconds);
    if (isNear) return;
    if (first) {
      p.appendChild(button);
      return;
    }
    p.appendChild(join);
    if (rest) p.appendChild(document.createTextNode(W12_REST.slice(1)));
  };
  draw();
  return {
    node,
    setSeconds(next) {
      secs = next;
      if (isNear) return;
      if (tail !== null) tail.textContent = ` in ${secs} s`;
      else seconds.textContent = `Sending in ${secs} s${lead}`;
    },
    setNear(next) {
      if (next === isNear) return;
      isNear = next;
      draw();
    },
    setNames(next) {
      const now = first ? usableNames(next) : null;
      if (now === named || (now !== null && named !== null && now.option === named.option && now.question === named.question)) return;
      named = now;
      fill();
    },
  };
}

/** @typedef {{ option: string, question: string | null }} Names */

/** The names if they have an option text to say, else null; an empty question is none. @param {Names | null | undefined} names @returns {Names | null} */
function usableNames(names) {
  if (!names || typeof names.option !== 'string' || names.option === '') return null;
  return { option: names.option, question: typeof names.question === 'string' && names.question !== '' ? names.question : null };
}

/** @param {string} text @returns {HTMLElement} */
export function textLine(text) {
  return h('p', { class: 'held-line' }, text);
}

/**
 * The item of the run card or sheet drawn in the page, or null with none. Never throws.
 * @returns {string | null}
 */
export function onScreenItem() {
  try {
    const app = document.getElementById('app');
    if (app === null) return null;
    const el = app.querySelector('article.run-card[data-item], article.sheet[data-screen="item"][data-item]');
    const id = el === null ? null : el.getAttribute('data-item');
    return id === null || id === '' ? null : id;
  } catch {
    return null;
  }
}

/**
 * The item of the chat sheet drawn in the page, or null with none. Never throws.
 * @returns {string | null}
 */
export function onScreenChat() {
  try {
    const app = document.getElementById('app');
    if (app === null) return null;
    const id = app.querySelector('article.sheet[data-screen="chat"][data-item]')?.getAttribute('data-item');
    return id === undefined || id === null || id === '' ? null : id;
  } catch {
    return null;
  }
}

/** What `placeStrip` calls when a strip is added, removed or swapped (the confirm view's guard restart); none by default. @type {(() => void) | null} */
let stripMoved = null;

/** One source of the strip-moved call, set by the confirm view; anything not a function clears it. @param {(() => void) | null} fn */
export function useStripMoved(fn) {
  stripMoved = typeof fn === 'function' ? fn : null;
}

/** What `aboveMoved` calls first (the confirm view's guard restart); none by default. @type {(() => void) | null} */
let aboveFn = null;

/** One source of the above-moved call, set by the confirm view; anything not a function clears it. @param {(() => void) | null} fn */
export function useAboveMoved(fn) {
  aboveFn = typeof fn === 'function' ? fn : null;
}

/** What `aboveMoved` and `placeStrip` call as well (the heavy card's guard restart); none by default. @type {(() => void) | null} */
let heavyFn = null;

/** One place, taken by the heavy card drawn last; anything not a function clears it. @param {(() => void) | null} fn */
export function useHeavyMoved(fn) {
  heavyFn = typeof fn === 'function' ? fn : null;
}

/**
 * Something drawn outside the view's own draw was put into or taken out of the flow above the answer buttons (the
 * router's notice, its copy help, the session's slot, the run head's control): the buttons moved under the principal's finger.
 * Never throws.
 */
export function aboveMoved() {
  // Each in its own try: one that throws does not keep the other from being called.
  try {
    if (aboveFn !== null) aboveFn();
  } catch {
    // never throws
  }
  try {
    if (heavyFn !== null) heavyFn();
  } catch {
    // never throws
  }
}

/** The strip the last `placeStrip` was given, or null. @type {Node | null} */
let placed = null;

/** @param {number} n @returns {string} */
export function moreText(n) {
  return `${n} more can still be undone`;
}

/** The strip that holds the line alone, made when first needed. @type {Element | null} */
let alone = null;

/** Whether the strip last placed carries the line. */
let lined = false;

/**
 * Keeps the line in a strip as its last child, or takes it out with 0. The same link stays: only its words change. Never
 * throws.
 * @param {Node} strip
 * @param {number} n
 */
function keepLine(strip, n) {
  try {
    const el = /** @type {Element} */ (strip);
    let link = el.querySelector(':scope > .hold-more');
    if (n === 0) {
      link?.remove();
      return;
    }
    if (link === null) link = h('a', { class: 'hold-more', href: '#/answers' });
    const words = moreText(n);
    if (link.textContent !== words) link.textContent = words;
    if (el.lastChild !== link) el.appendChild(link);
  } catch {
    // never throws
  }
}

/**
 * Keeps at most one strip in the page, `node` itself: every other one goes. The node is the first child of the first
 * answer bar in the page, or of the page itself when there is none; null takes every strip away. With `more` above 0 the
 * strip ends with the line of the other answers that can still be undone, and with null it holds that line alone.
 * @param {Node | null} node
 * @param {number} [more]
 * @returns {void}
 */
export function placeStrip(node, more = 0) {
  const app = document.getElementById('app');
  if (app === null) return;
  const strip = node ?? (more > 0 ? (alone ??= h('div', { class: 'hold-strip' })) : null);
  // The strip comes and goes with motion only from nothing and to nothing: a swap for another strip, or the same strip
  // put back after a draw, is instant.
  const appeared = strip !== null && placed === null;
  const leaving = strip === null && placed !== null;
  const swapped = strip !== null && placed !== null && strip !== placed;
  const lineMoved = more > 0 !== lined;
  placed = strip;
  lined = more > 0;
  if (strip !== null) keepLine(strip, more);
  // The bar changes under the principal's finger: the guard starts again, the confirm view's and the heavy card's, each in
  // its own try, once however much of it changed. Not on the per-second restrip, which gives the same node, nor when the
  // line's number alone changes.
  if (appeared || leaving || swapped || lineMoved) {
    try {
      if (stripMoved !== null) stripMoved();
    } catch {
      // never throws
    }
    try {
      if (heavyFn !== null) heavyFn();
    } catch {
      // never throws
    }
  }
  for (const s of [...app.querySelectorAll('.hold-strip')]) {
    if (s === strip) continue;
    if (leaving) move('strip-out', s);
    s.remove();
  }
  if (strip === null) return;
  const at = app.querySelector('.answer-bar') ?? app;
  if (at.firstChild !== strip) at.prepend(strip);
  if (appeared) move('strip-in', /** @type {Element} */ (strip));
}
