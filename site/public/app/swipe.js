// @ts-check
// A touch swipe on a run card: a horizontal swipe moves to the card the chevrons go to, exactly as the arrow keys do
// (it sets the hash to the href of `a.run-next` or `a.run-back`, only when that chevron is a link), with the card
// motion as Confirm's advance has it. It never records, undoes, puts aside or presses anything: the click an owned
// gesture leaves behind is swallowed, once, however late it comes, and the next pointer press ends that.
import { CARD_EASE, CARD_MS, move } from './motion.js';

/** Presses this close to either screen edge are the browser's own (history back), in px. */
const EDGE_PX = 24;
/** Movement before the direction is decided, in px. */
const DECIDE_PX = 10;
/** The window the release's velocity is taken from, in ms. */
const VELOCITY_MS = 100;
/** The deceleration rate of the projected end. */
const RATE = 0.998;

/** The mark a swallower leaves on the click it takes, so no other waiting swallower takes that click too. */
const TAKEN = Symbol('swallowed');
/** Where a swiped card answers whether it tracks a press, and takes the swallowers that wait on that press. */
const SWIPE = Symbol('swipe');

/** @typedef {{ defer(p: PointerEvent, done: () => void): boolean }} SwipeHook */

/**
 * The swallower of one owned gesture: it swallows exactly one click (the gesture's own, however late it comes), then
 * takes itself away. A click no pointer made passes and leaves it waiting. Its state lives in its own listeners, so
 * nothing outlives them.
 *
 * It ends unswallowed at the next press, by this rule: a `pointerdown` that a swiped card tracks (a touch on the card,
 * away from the edges, while the card follows no other pointer) defers: if that press becomes owned, the waiting
 * swallowers stay and its own is added at its end; if it ends unowned (its release, its giving up as vertical, or its
 * cancel before owning), the waiting swallowers end then, before its click. Any other `pointerdown` (another element,
 * a non-touch pointer, an edge press, a second pointer) ends them at once.
 * @returns {void}
 */
function armSwallower() {
  const done = () => {
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('pointerdown', onDown, true);
  };
  /** @param {Event} e */
  const onClick = (e) => {
    // A click no pointer made (Enter, Space, some screen readers) counts no presses: not the gesture's own, it passes.
    if (/** @type {MouseEvent} */ (e).detail === 0) return;
    const mark = /** @type {any} */ (e);
    if (mark[TAKEN] === true) return;
    mark[TAKEN] = true;
    done();
    e.preventDefault();
    e.stopPropagation();
  };
  /** @param {Event} e */
  const onDown = (e) => {
    const t = /** @type {any} */ (e.target);
    const card = t !== null && typeof t.closest === 'function' ? t.closest('article.run-card') : null;
    /** @type {SwipeHook | undefined} */
    const hook = card === null ? undefined : card[SWIPE];
    if (hook !== undefined && hook.defer(/** @type {PointerEvent} */ (e), done)) return;
    done();
  };
  document.addEventListener('click', onClick, true);
  document.addEventListener('pointerdown', onDown, true);
}

/** Ends each waiting swallower in the list, and empties it. @param {(() => void)[]} list */
function free(list) {
  for (const end of list.splice(0)) end();
}

/** @returns {boolean} */
function reducedNow() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

/** The chevron of a direction (-1 toward Next, 1 toward Back) when it is a link, else null. @param {number} dir */
function linkFor(dir) {
  return document.querySelector('#app header.run-head a.' + (dir < 0 ? 'run-next' : 'run-back'));
}

/** @param {HTMLElement} card @returns {number} */
function widthOf(card) {
  return card.offsetWidth || card.clientWidth || card.getBoundingClientRect().width || 1;
}

/**
 * Adds the swipe to a run card.
 * @param {HTMLElement} card
 * @returns {void}
 */
export function swipeOn(card) {
  /**
   * The press followed: its start, whether the swipe owns it, the swallowers waiting on its outcome, and its end
   * listener on the document.
   * @type {{ id: number, x0: number, y0: number, owned: boolean, reduced: boolean, w: number, dx: number, samples: { t: number, x: number }[], waiting: (() => void)[], onEnd: (e: Event) => void } | null}
   */
  let st = null;
  /** Swallowers deferred to a press during its capture, before the card's own `pointerdown` takes them. @type {{ id: number, waiting: (() => void)[] } | null} */
  let early = null;

  /** Whether the card follows this press. @param {PointerEvent} p @returns {boolean} */
  const tracks = (p) => p.pointerType === 'touch' && st === null && p.clientX >= EDGE_PX && p.clientX <= window.innerWidth - EDGE_PX;

  /** @type {SwipeHook} */
  const hook = {
    defer(p, done) {
      if (!tracks(p)) return false;
      if (early === null || early.id !== p.pointerId) {
        if (early !== null) free(early.waiting);
        early = { id: p.pointerId, waiting: [] };
      }
      early.waiting.push(done);
      return true;
    },
  };
  /** @type {any} */ (card)[SWIPE] = hook;

  /** Puts the card back, from where it is, over the card's own curve. */
  const springBack = () => {
    const from = card.style.transform;
    card.style.transform = '';
    if (from === '' || typeof card.animate !== 'function') return;
    try {
      card.animate([{ transform: from }, { transform: 'translateX(0px)' }], { duration: CARD_MS, easing: CARD_EASE });
    } catch {
      // the spring is only a look
    }
  };
  /** @param {number} id */
  const release = (id) => {
    try {
      card.releasePointerCapture(id);
    } catch {
      // nothing held
    }
  };
  /** Stops following the press: its end listeners are taken away. @returns {NonNullable<typeof st>} */
  const stop = () => {
    const s = /** @type {NonNullable<typeof st>} */ (st);
    st = null;
    document.removeEventListener('pointerup', s.onEnd, true);
    document.removeEventListener('pointercancel', s.onEnd, true);
    return s;
  };

  /**
   * The followed press ends, seen on the document whether or not the card is still in the page.
   * @param {boolean} cancelled
   */
  const finish = (cancelled) => {
    const s = stop();
    if (!s.owned) {
      free(s.waiting);
      return;
    }
    // Owned: the swallowers waiting on it stay, and its own is added.
    s.waiting.length = 0;
    release(s.id);
    armSwallower();
    // A card no longer in the page moves nothing.
    if (cancelled || !card.isConnected) {
      springBack();
      return;
    }
    const now = Date.now();
    const recent = s.samples.filter((m) => now - m.t <= VELOCITY_MS);
    const first = recent[0];
    const last = recent[recent.length - 1];
    const v = first !== undefined && last !== undefined && last.t > first.t ? ((last.x - first.x) / (last.t - first.t)) * 1000 : 0;
    const end = s.dx + (v / 1000) * (RATE / (1 - RATE));
    const link = Math.abs(end) > s.w / 3 ? linkFor(end < 0 ? -1 : 1) : null;
    const to = link === null ? null : link.getAttribute('href');
    if (to === null) {
      springBack();
      return;
    }
    // The card leaves as the hash changes, as after Confirm's advance; under reduced motion it cross-fades.
    move(end < 0 ? 'forward' : 'back', card);
    location.hash = to;
  };

  card.addEventListener('pointerdown', (e) => {
    const p = /** @type {PointerEvent} */ (e);
    const before = early;
    early = null;
    /** @type {(() => void)[]} */
    let waiting = [];
    if (before !== null) {
      if (before.id === p.pointerId) waiting = before.waiting;
      else free(before.waiting);
    }
    // A second pointer, a mouse or an edge press is not followed.
    if (!tracks(p)) {
      free(waiting);
      return;
    }
    const id = p.pointerId;
    /** @param {Event} ev */
    const onEnd = (ev) => {
      if (/** @type {PointerEvent} */ (ev).pointerId !== id || st === null || st.id !== id) return;
      finish(ev.type === 'pointercancel');
    };
    st = { id, x0: p.clientX, y0: p.clientY, owned: false, reduced: reducedNow(), w: widthOf(card), dx: 0, samples: [], waiting, onEnd };
    document.addEventListener('pointerup', onEnd, true);
    document.addEventListener('pointercancel', onEnd, true);
  });

  card.addEventListener('pointermove', (e) => {
    const p = /** @type {PointerEvent} */ (e);
    if (st === null || p.pointerId !== st.id) return;
    const dx = p.clientX - st.x0;
    const dy = p.clientY - st.y0;
    if (!st.owned) {
      if (Math.hypot(dx, dy) < DECIDE_PX) return;
      if (Math.abs(dx) <= Math.abs(dy)) {
        // Mostly vertical: it gives up, unowned.
        free(stop().waiting);
        return;
      }
      st.owned = true;
      try {
        card.setPointerCapture(p.pointerId);
      } catch {
        // the capture is a help
      }
    }
    st.dx = dx;
    st.samples.push({ t: Date.now(), x: p.clientX });
    if (st.reduced) return;
    // Toward a disabled chevron the card follows at a rubber-band rate.
    const x = linkFor(dx < 0 ? -1 : 1) === null ? (dx * st.w * 0.55) / (st.w + 0.55 * Math.abs(dx)) : dx;
    card.style.transform = `translateX(${x}px)`;
  });
}
