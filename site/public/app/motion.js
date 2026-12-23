// @ts-check
// Motion, last and separable. Two moments only: an answered card leaves and the next rises (or the mirror, after an
// Undo), and the strip comes and goes. Every move is through `move(kind, node)`, a no-op while unplugged and never
// throwing. A leaving card or strip is copied into a layer that is a child of the body, so a redraw of #app cannot
// wipe it; the copy takes no input, has no id, is hidden from assistive technology, and is removed on finish, on
// cancel and on any throw. Only transform and opacity are animated. It imports nothing.

/** @typedef {'forward' | 'back' | 'strip-in' | 'strip-out'} MotionKind */
/** @typedef {{ move(kind: MotionKind, node: Element): void }} MotionImpl */
/** @typedef {{ copy: HTMLElement, anims: Animation[], dead: boolean, hearer: (() => void) | null, timer: ReturnType<typeof setTimeout> | null }} Run */

/** The iOS sheet curve: it starts fast and settles, so the card answers the tap at once. */
export const CARD_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
export const CARD_MS = 300;
export const STRIP_EASE = 'cubic-bezier(0.23, 1, 0.32, 1)';
export const STRIP_MS = 200;
const REDUCED_MS = 150;
/** How long a leaving copy waits for the router's hashchange before it only leaves. */
const WAIT_MS = 1000;
/** The place of the card waiting behind the one on screen. */
const PEEK = 'translateY(12px) scale(0.97)';
const WIDE_PX = 1024;

/** @type {MotionImpl | null} */
let impl = null;

/**
 * Plugs the motion, or unplugs it with null (or anything that is not one).
 * @param {MotionImpl | null} m
 * @returns {void}
 */
export function useMotion(m) {
  impl = m !== null && typeof m === 'object' && typeof m.move === 'function' ? m : null;
}

/**
 * Moves a card or the strip. `forward` and `back` are called with the card leaving, just before the hash changes;
 * `strip-in` with the strip just put in the page; `strip-out` with the strip about to be taken out. A no-op while
 * unplugged. Never throws.
 * @param {MotionKind} kind
 * @param {Element} node
 * @returns {void}
 */
export function move(kind, node) {
  try {
    if (impl !== null) impl.move(kind, node);
  } catch {
    // never throws
  }
}

/** The card move in flight, or null. @type {Run | null} */
let current = null;

/** Whether the page asks for reduced motion, read at each call. Never throws. @returns {boolean} */
function reducedNow() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

/** Whether this page can animate at all. @returns {boolean} */
function canAnimate() {
  return typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';
}

/** The layer, a child of the body, made when first needed. @returns {HTMLElement} */
function layer() {
  const have = document.querySelector('body > .motion-layer');
  if (have !== null) return /** @type {HTMLElement} */ (have);
  const el = document.createElement('div');
  el.className = 'motion-layer';
  document.body.appendChild(el);
  return el;
}

/**
 * Puts the strip's drawn shape on its copy: the edge, the shadow, the padding, and how its line wraps.
 * @param {Element} node
 * @param {HTMLElement} copy
 * @returns {void}
 */
function keepShape(node, copy) {
  try {
    const from = getComputedStyle(node);
    for (const p of ['border-radius', 'box-shadow', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left']) {
      const v = from.getPropertyValue(p);
      if (v !== '') copy.style.setProperty(p, v);
    }
    for (const part of [':scope > p', ':scope > .hold-more']) {
      const line = node.querySelector(part);
      const copyLine = /** @type {HTMLElement | null} */ (copy.querySelector(part));
      if (line === null || copyLine === null) continue;
      const lineFrom = getComputedStyle(line);
      for (const p of ['flex-wrap', 'justify-content', 'gap', 'padding-right', 'text-align']) {
        const v = lineFrom.getPropertyValue(p);
        if (v !== '') copyLine.style.setProperty(p, v);
      }
    }
  } catch {
    // never throws
  }
}

/**
 * A copy of a node, laid in the layer over the node's own rect: no id anywhere in it, hidden, inert, taking no pointer.
 * @param {Element} node
 * @returns {HTMLElement}
 */
function makeCopy(node) {
  const rect = node.getBoundingClientRect();
  const copy = /** @type {HTMLElement} */ (node.cloneNode(true));
  for (const e of [copy, ...copy.querySelectorAll('[id], [tabindex]')]) {
    e.removeAttribute('id');
    e.removeAttribute('tabindex');
  }
  copy.setAttribute('aria-hidden', 'true');
  copy.setAttribute('inert', '');
  const s = copy.style;
  s.position = 'fixed';
  s.margin = '0';
  s.boxSizing = 'border-box';
  s.left = rect.left + 'px';
  s.top = rect.top + 'px';
  s.width = rect.width + 'px';
  s.height = rect.height + 'px';
  s.pointerEvents = 'none';
  // The strip's shape can come from a rule about its place in #app (the chat pill), which the layer is outside of.
  if (node.matches('.hold-strip')) keepShape(node, copy);
  layer().appendChild(copy);
  return copy;
}

/**
 * Ends a run: takes its listener and timer away, cancels what it started and, unless it is handed on, removes its copy.
 * @param {Run} run
 * @param {boolean} [keepCopy] true when a later move takes the copy over
 * @returns {void}
 */
function retire(run, keepCopy = false) {
  if (run.dead) return;
  run.dead = true;
  if (run.hearer !== null) window.removeEventListener('hashchange', run.hearer);
  run.hearer = null;
  if (run.timer !== null) clearTimeout(run.timer);
  run.timer = null;
  if (current === run) current = null;
  for (const a of run.anims) {
    try {
      a.cancel();
    } catch {
      // never throws
    }
  }
  if (!keepCopy) run.copy.remove();
}

/**
 * Retires the run when this animation ends or is cancelled.
 * @param {Run} run
 * @param {Animation} anim
 * @returns {void}
 */
function watch(run, anim) {
  const end = () => {
    retire(run);
  };
  if (anim.finished && typeof anim.finished.then === 'function') anim.finished.then(end, end);
  else {
    anim.addEventListener('finish', end);
    anim.addEventListener('cancel', end);
  }
}

/**
 * An animation nobody awaits: its `finished` rejects when it is cancelled, so say that is expected. Never throws.
 * @param {Animation} anim
 * @returns {Animation}
 */
function quiet(anim) {
  try {
    if (anim.finished && typeof anim.finished.then === 'function') anim.finished.then(undefined, () => {});
  } catch {
    // never throws
  }
  return anim;
}

/** The card or end card now in #app. @returns {Element | null} */
function arrived() {
  return document.querySelector('#app article.run-card, #app .run-end');
}

/**
 * A card move: the copy leaves at once, and once the router has drawn the new card (its hashchange listener was added
 * first, so it has run) the live new card comes in.
 * @param {'forward' | 'back'} kind
 * @param {Element} node
 * @returns {void}
 */
function moveCard(kind, node) {
  const reduced = reducedNow();
  /** @type {Run | null} */
  let run = null;
  try {
    let fromTransform = 'none';
    let fromOpacity = '1';
    const prev = current;
    /** @type {HTMLElement} */
    let copy;
    if (prev !== null && !prev.dead && prev.copy.isConnected) {
      // Interrupted: the copy goes on from where it is on screen now, never from its end.
      try {
        const cs = getComputedStyle(prev.copy);
        if (cs.transform && cs.transform !== '') fromTransform = cs.transform;
        if (cs.opacity && cs.opacity !== '') fromOpacity = cs.opacity;
      } catch {
        // the rest stands
      }
      retire(prev, true);
      copy = prev.copy;
    } else {
      if (!node || !node.isConnected) return;
      copy = makeCopy(node);
    }
    /** @type {Run} */
    const mine = { copy, anims: [], dead: false, hearer: null, timer: null };
    run = mine;
    current = mine;
    const leaves = kind === 'forward' ? 'translateX(-100%)' : PEEK;
    const frames = reduced ? [{ opacity: fromOpacity }, { opacity: 0 }] : [{ transform: fromTransform, opacity: fromOpacity }, { transform: leaves, opacity: 0 }];
    const leave = copy.animate(frames, { duration: reduced ? REDUCED_MS : CARD_MS, easing: CARD_EASE, fill: 'forwards' });
    mine.anims.push(leave);
    watch(mine, leave);
    const heard = () => {
      window.removeEventListener('hashchange', heard);
      mine.hearer = null;
      if (mine.timer !== null) clearTimeout(mine.timer);
      mine.timer = null;
      if (mine.dead) return;
      try {
        const next = arrived();
        if (next === null) return;
        const inFrames = reduced
          ? [{ opacity: 0 }, { opacity: 1 }]
          : kind === 'forward'
          ? [{ transform: PEEK }, { transform: 'none' }]
          : [{ transform: 'translateX(-100%)', opacity: 0 }, { transform: 'none', opacity: 1 }];
        mine.anims.push(quiet(next.animate(inFrames, { duration: reduced ? REDUCED_MS : CARD_MS, easing: CARD_EASE })));
      } catch {
        // the copy only leaves
      }
    };
    mine.hearer = heard;
    window.addEventListener('hashchange', heard);
    // No hashchange: the copy only leaves, and goes at the latest after this wait.
    mine.timer = setTimeout(() => retire(mine), WAIT_MS);
  } catch {
    if (run !== null) retire(run);
  }
}

/**
 * Whether the strip moves along the bottom edge: #app's own child under 1024 px, and not chat's pill, which stands
 * over the composer and only fades, so it never crosses Send. Never throws.
 * @param {Element} node
 * @returns {boolean}
 */
function slides(node) {
  try {
    const app = document.getElementById('app');
    return node.parentElement === app && window.innerWidth < WIDE_PX && app?.querySelector('.sheet.chat.answering') === null;
  } catch {
    return false;
  }
}

/**
 * The strip comes in: it rises from the bottom edge where it `slides`, else it fades.
 * @param {Element} node
 * @param {boolean} reduced
 * @returns {void}
 */
function stripIn(node, reduced) {
  if (!node.isConnected) return;
  const rises = !reduced && slides(node);
  const frames = rises ? [{ transform: 'translateY(100%)' }, { transform: 'none' }] : [{ opacity: 0 }, { opacity: 1 }];
  quiet(node.animate(frames, { duration: reduced ? REDUCED_MS : STRIP_MS, easing: STRIP_EASE }));
}

/**
 * The strip goes out: a copy of it in the layer falls or fades, and is removed when done.
 * @param {Element} node
 * @param {boolean} reduced
 * @returns {void}
 */
function stripOut(node, reduced) {
  if (!node.isConnected) return;
  const falls = !reduced && slides(node);
  /** @type {Run | null} */
  let run = null;
  try {
    const copy = makeCopy(node);
    /** @type {Run} */
    const mine = { copy, anims: [], dead: false, hearer: null, timer: null };
    run = mine;
    const frames = falls ? [{ transform: 'none' }, { transform: 'translateY(100%)' }] : [{ opacity: 1 }, { opacity: 0 }];
    const out = copy.animate(frames, { duration: reduced ? REDUCED_MS : STRIP_MS, easing: STRIP_EASE, fill: 'forwards' });
    mine.anims.push(out);
    watch(mine, out);
    mine.timer = setTimeout(() => retire(mine), WAIT_MS);
  } catch {
    if (run !== null) retire(run);
  }
}

/** @type {MotionImpl} */
export const realMotion = {
  move(kind, node) {
    try {
      if (!canAnimate()) return;
      if (kind === 'forward' || kind === 'back') moveCard(kind, node);
      else if (kind === 'strip-in') stripIn(node, reducedNow());
      else if (kind === 'strip-out') stripOut(node, reducedNow());
    } catch {
      // never throws
    }
  },
};
