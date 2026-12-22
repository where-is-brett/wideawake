// @ts-check
// More and its menu: one button at the card's top right that opens Chat and Not now, and the whole life of that menu.
// The menu is appended to #app on opening and removed on closing; a closed menu leaves nothing in the page.
// Its items are guarded by the tap guard (More's own press never is); an outside press closes it and the click of
// that same press is swallowed, so the press never lands on what is beneath.
import { h } from './h.js';
import { heldFace, restartGuard, showFace, tapOk } from './view-confirm.js';

/** How long after a press ends its click is still swallowed, in ms. */
const SWALLOW_MS = 400;
/** The menu's width in px, as `app.css` draws it: the menu is placed by this when the page has no size to read. */
const MENU_WIDTH = 200;

/** @typedef {{ more: HTMLElement, menu: HTMLElement, layer: HTMLElement, stop: () => void, prev: string | null }} Open */

/** The menu that is open, if any. @type {Open | null} */
let current = null;
/** Counts openings, so each opening is its own face for the guard. */
let opens = 0;
/** Ends the click swallower of the last outside press, if one is still waiting. @type {(() => void) | null} */
let endSwallow = null;

/** Takes the open menu out of the page and off the document. No guard restart. @param {Open} c */
function teardown(c) {
  if (current === c) current = null;
  c.stop();
  c.menu.remove();
  c.layer.remove();
  c.more.setAttribute('aria-expanded', 'false');
}

/**
 * Closes the open menu, if one is open, and restarts the tap guard.
 * @returns {boolean} whether a menu was open
 */
export function closeMenu() {
  const c = current;
  if (c === null) return false;
  const shown = c.menu.isConnected;
  teardown(c);
  // A menu the page had already taken away (a redraw) leaves nothing to restart. The bar's own face comes back, so
  // an unchanged redraw of the bar later does not restart the guard once more.
  if (shown) {
    if (c.prev !== null) showFace(c.prev);
    restartGuard();
  }
  return shown;
}

/**
 * The click of the press that closed the menu is swallowed, wherever it lands. Every click is swallowed while this
 * lives, and it ends in the first of these:
 * - a click of the closing press's own pointer, or one with no `pointerId`, or any click when the closing press itself
 *   had no `pointerId` (that click is swallowed too);
 * - 400 ms after the closing press ends (`pointerup` or `pointercancel`), so a slow press is still swallowed on
 *   release and a press that becomes a scroll and leaves no click swallows nothing once the 400 ms are past; only
 *   that press's own end counts, another pointer's `pointerup` or `pointercancel` is ignored, and an event with no
 *   `pointerId` counts as the same press, as does any end when the closing press itself had no `pointerId`;
 * - the `pointerdown` of a later press, but only once 400 ms have passed since the closing press's `pointerdown`;
 *   before that the swallower stays and takes that press's click too. This ends it when the closing press's own end
 *   never reaches the document (its target was the layer, which is gone).
 * When the closing press had a `pointerId`, another pointer's click does not end it: it is swallowed and the closing
 * press's own click still is.
 * @param {number | undefined} pointerId the closing press's pointer
 */
function swallowNextClick(pointerId) {
  if (endSwallow !== null) endSwallow();
  const since = Date.now();
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  const done = () => {
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('pointerdown', later, true);
    document.removeEventListener('pointerup', ended, true);
    document.removeEventListener('pointercancel', ended, true);
    if (timer !== null) clearTimeout(timer);
    if (endSwallow === done) endSwallow = null;
  };
  /** @param {Event} e */
  const onClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const other = /** @type {PointerEvent} */ (e).pointerId;
    if (pointerId === undefined || other === undefined || other === pointerId) done();
  };
  const later = () => {
    if (Date.now() - since >= SWALLOW_MS) done();
  };
  /** @param {Event} e */
  const ended = (e) => {
    const other = /** @type {PointerEvent} */ (e).pointerId;
    if (pointerId !== undefined && other !== undefined && other !== pointerId) return;
    if (timer === null) timer = setTimeout(done, SWALLOW_MS);
  };
  endSwallow = done;
  document.addEventListener('click', onClick, true);
  document.addEventListener('pointerdown', later, true);
  document.addEventListener('pointerup', ended, true);
  document.addEventListener('pointercancel', ended, true);
}

/** Puts the menu under More, its right edge on More's, through the element's own style. @param {HTMLElement} menu @param {HTMLElement} more */
function place(menu, more) {
  const r = more.getBoundingClientRect();
  const host = menu.offsetParent;
  const base = host instanceof HTMLElement && host !== document.body && host !== document.documentElement ? host.getBoundingClientRect() : { left: -window.scrollX, top: -window.scrollY };
  const width = menu.offsetWidth || MENU_WIDTH;
  const left = Math.max(r.right - width, 8);
  menu.style.top = Math.round(r.bottom - base.top) + 'px';
  menu.style.left = Math.round(left - base.left) + 'px';
}

/** @param {HTMLElement} more @param {() => Node[]} items */
function open(more, items) {
  if (current !== null) {
    // A second press on More closes the menu; a menu the page already took away is cleared and More opens afresh.
    if (current.menu.isConnected) {
      closeMenu();
      return;
    }
    teardown(current);
  }
  const nodes = items();
  if (nodes.length === 0) return;
  const menu = h('div', { class: 'menu', role: 'menu' }, ...nodes);
  const layer = h('div', { class: 'menu-layer' });
  /** @type {Open} */
  const c = { more, menu, layer, stop: () => {}, prev: heldFace() };
  /** @param {EventTarget | null} t */
  const inside = (t) => t instanceof Node && menu.contains(t);
  /** @param {Event} e */
  const onDown = (e) => {
    if (!menu.isConnected) return teardown(c);
    if (inside(e.target)) return;
    const down = /** @type {PointerEvent} */ (e);
    // A right or middle press of a mouse is not a tap: it leaves the menu open and arms nothing.
    if (down.pointerType === 'mouse' && down.button !== 0) return;
    closeMenu();
    swallowNextClick(down.pointerId);
  };
  /** @param {Event} e */
  const onClick = (e) => {
    if (!menu.isConnected) return teardown(c);
    if (inside(e.target)) {
      // An item answers only once the tap guard has passed.
      if (!tapOk()) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    if (e.target instanceof Node && more.contains(e.target)) return;
    // A click with no press before it, from outside the menu: it closes the menu and presses nothing.
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
  };
  /** @param {KeyboardEvent} e */
  const onKey = (e) => {
    if (!menu.isConnected) return teardown(c);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
      more.focus();
    } else if (e.key === 'Tab') {
      more.focus();
      closeMenu();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const els = /** @type {HTMLElement[]} */ ([...menu.querySelectorAll('[role="menuitem"]')]).filter((el) => !(el instanceof HTMLButtonElement && el.disabled));
      if (els.length === 0) return;
      const at = els.indexOf(/** @type {HTMLElement} */ (document.activeElement));
      const to = e.key === 'ArrowDown' ? (at < 0 ? 0 : (at + 1) % els.length) : at < 0 ? els.length - 1 : (at - 1 + els.length) % els.length;
      /** @type {HTMLElement} */ (els[to]).focus();
    }
  };
  // The menu stays through a hashchange only while the hash, as read when the event is handled, is the one it opened
  // on, and it and More are both still in the page (events queued before More opened can arrive after it). Any other
  // hashchange closes it. The rule leans on the router's hashchange listener (added once the router's first refresh
  // has finished) running before this one (added at opening) and replacing More; the case "a hashchange reporting the
  // opening hash closes the menu when the card was redrawn" pins it. The real router's draw replaces all of #app's
  // children, the menu and its layer with them, so a menu opened before the router's listener was added is left
  // orphaned only until their next event.
  const openedAt = location.hash;
  const onHash = () => {
    if (location.hash === openedAt && menu.isConnected && more.isConnected) return;
    closeMenu();
  };
  // An item of a menu that is not the open one, or whose More is out of the page, does nothing: the press stops here,
  // before the item's own handler.
  menu.addEventListener(
    'click',
    (e) => {
      if (current === c && more.isConnected) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  // Choosing an item closes the menu, after the item's own handler has run. An item that does not move the page leaves
  // focus on More, not on the body. A link moves the page only after its click's listeners have run, so a link to another
  // hash is told by its href, not by the hash read now.
  menu.addEventListener('click', (e) => {
    closeMenu();
    const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
    const to = link === null ? null : link.getAttribute('href');
    const moves = to !== null && to !== openedAt;
    if (!moves && location.hash === openedAt && more.isConnected) more.focus();
  });
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('hashchange', onHash);
  c.stop = () => {
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('hashchange', onHash);
  };
  current = c;
  const root = document.getElementById('app') ?? document.body;
  root.append(layer, menu);
  place(menu, more);
  more.setAttribute('aria-expanded', 'true');
  // Opening changes what is under their finger: the guard starts again, with or without an answer bar.
  showFace(JSON.stringify(['menu', ++opens, location.hash]));
  const first = /** @type {HTMLElement | null} */ (menu.querySelector('[role="menuitem"]'));
  if (first !== null) first.focus();
}

/**
 * The More button: opens the menu of the items `items` builds at that moment, and closes it again.
 * More's own press is never held by the tap guard; the items always are.
 * @param {() => Node[]} items each a `[role="menuitem"]`
 * @returns {HTMLButtonElement}
 */
export function moreButton(items) {
  const more = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', class: 'menu-more role-text', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, 'More'));
  more.addEventListener('click', () => open(more, items));
  return more;
}
