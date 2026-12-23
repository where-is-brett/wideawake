// @ts-check
// The new look's answers on a drawn card. Today's answers and Confirm are hidden and go on being drawn; the ones here
// sign and send at one tap; with Undo off at the second. The guard, the lines and the flight are the engine's: nothing
// here holds a face, and its one time is the mark's.

import { h } from '../h.js';
import { TAP_GUARD_MS, cardKind, chatOn, offers } from '../model.js';
import { confirmFace, confirmTap, holdPrepared, isOpenView, noneOffer, openChatAfterNone, openView, ready, tapOk, tickOf } from '../view-confirm.js';
import { aboveMoved } from '../view-held.js';

/** @typedef {import('../model.js').State} State */
/** @typedef {import('../view-confirm.js').OpenView} OpenView */

/** How far the pointer may go between down and up, short of which the press is a tap. */
const MOVED_PX = 10;
/** How long after its pointerup a click is still that press's own. */
const OWN_CLICK_MS = 500;
const AGAIN = 'Tap again to send';

/**
 * With Undo off, the first tap's answer and time, with what stood then: the hash, the count of leavings and the refusal
 * lines. Held on the view object, so it cannot outlive the view.
 * @typedef {{ key: string, at: number, hash: string, left: number, line: string | null, refusal: unknown }} Mark
 * @type {WeakMap<OpenView, Mark>}
 */
const marks = new WeakMap();
/**
 * The pointer's last press on one of the view's answers: `downAt` on the mark's clock, `ok` whether the guard let a tap
 * through then, `up` once it has lifted, `farUp` when it ended away from where it began. Held on the view object, so that
 * it outlives a redraw and passes to no other decision; its key keeps it from another answer.
 * @typedef {{ key: string, x: number, y: number, downAt: number, ok: boolean, up: boolean, farUp: number | null }} Press
 * @type {WeakMap<OpenView, Press>}
 */
const presses = new WeakMap();
/** Whether each view's answers were last drawn with room for the words. @type {WeakMap<OpenView, boolean>} */
const rooms = new WeakMap();
/** Each drawn block's paint. @type {WeakMap<Element, () => void>} */
const paints = new WeakMap();
// A hash that left and came back reads the same, and so does a page hidden and shown: each leaving is counted.
let left = 0;
window.addEventListener('hashchange', () => left++);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden') return;
  left++;
  for (const block of document.querySelectorAll('.plain-answers')) paints.get(block)?.();
});

/**
 * The open view dropped and the item's opened anew, so its asks are made again.
 * @param {State} state @param {string} id @param {{ key: string, from: string | null }} place
 * @returns {OpenView | null}
 */
export function freshView(state, id, place) {
  openView(state, /** @type {any} */ (null), /** @type {any} */ (null));
  return openView(state, id, place);
}

/** Whether a first tap's mark stands on the view, as its last painting left it. @param {OpenView} view */
export const marked = (view) => marks.has(view);

/** @param {Element} node */
function hide(node) {
  node.setAttribute('hidden', '');
  node.setAttribute('inert', '');
  node.classList.add('plain-hidden');
}

/**
 * Called after every full draw of a card, with the whole screen just drawn.
 * @param {Element} root @param {State} state @param {OpenView} view
 * @param {() => void} redraw draws the whole screen again
 */
export function dressAnswers(root, state, view, redraw) {
  const kind = cardKind(view.item, state);
  const options = root.querySelector('.options');
  if (options === null || root.querySelector('.row-a') === null || (kind !== 'tap' && kind !== 'confirm')) return;
  // Read before anything is removed. The screen this one replaces may still be in the page, or this may be that screen.
  const focused = document.activeElement;
  const had = focused?.closest('.plain-answers')?.getAttribute('data-item') === view.itemId ? focused?.getAttribute('data-key') : null;
  root.querySelector('.plain-answers')?.remove();
  hide(options);
  root.querySelector('.answer-bar')?.classList.add('plain-answers-bar');

  const none = noneOffer(view, chatOn(state));

  // An ids ask that failed, with none in flight: the engine sets the answer back to 'pending' before it asks.
  const failed = () => typeof view.answer === 'object' && 'error' in view.answer;

  /** The view's mark while it still holds; one that no longer does is taken away. */
  const markNow = () => {
    const m = marks.get(view);
    if (m === undefined) return null;
    const gone =
      view.wait !== 0 ||
      tickOf(view).locked ||
      failed() ||
      m.hash !== location.hash ||
      m.left !== left ||
      (view.line !== null && view.line !== m.line) ||
      (view.refusal !== null && view.refusal !== m.refusal);
    if (gone) marks.delete(view);
    return gone ? null : m;
  };

  /**
   * With Undo off: whether this tap is the second, which alone may go on to sign. Any other marks or does nothing.
   * With nothing ready it only asks, by the one way that cannot sign, and the mark's time starts again.
   * @param {string} key @param {number} begun when this touch began
   */
  const secondTap = (key, begun) => {
    let m = markNow();
    if (m !== null && m.key !== key) {
      marks.delete(view);
      m = null;
    }
    if (!ready(view)) {
      if (m !== null) m.at = Date.now();
      holdPrepared('tap');
      view.redraw?.();
      return false;
    }
    if (m === null) {
      marks.set(view, { key, at: Date.now(), hash: location.hash, left, line: view.line, refusal: view.refusal });
      paint();
      return false;
    }
    return begun - m.at >= TAP_GUARD_MS;
  };

  /** The engine asks by itself only when a newer state comes: a view opened anew asks now. */
  const askAgain = () => {
    freshView(state, view.itemId, { key: view.key, from: view.from });
    try {
      redraw();
    } catch {
      // the page stays as it is
    }
  };

  /** @param {{ key: string, text: string }} offer */
  const answer = (offer) => {
    const isNone = none !== null && offer.key === none.key;
    const recommended = offer.key === 'proposed';
    const b = h(
      'button',
      {
        type: 'button',
        class: isNone ? 'none-control role-text' : 'option ' + (recommended ? 'recommended' : 'other'),
        'data-none': isNone ? 'true' : null,
        'data-key': offer.key,
      },
      h('span', { class: 'option-text' }, offer.text),
      recommended ? h('span', { class: 'pill' }, 'Recommended') : null,
    );
    const pressed = () => {
      const press = presses.get(view);
      return press?.key === offer.key ? press : null;
    };
    b.addEventListener('pointerdown', (e) => {
      const at = /** @type {MouseEvent} */ (e);
      presses.set(view, { key: offer.key, x: at.clientX, y: at.clientY, downAt: Date.now(), ok: tapOk(), up: false, farUp: null });
    });
    b.addEventListener('pointerup', (e) => {
      const at = /** @type {MouseEvent} */ (e);
      const press = pressed();
      if (press === null) return;
      press.up = true;
      if (Math.hypot(at.clientX - press.x, at.clientY - press.y) >= MOVED_PX) press.farUp = at.timeStamp;
    });
    b.addEventListener('pointercancel', () => presses.delete(view));
    b.addEventListener('keydown', (e) => {
      // A key's click has no press of its own, whatever an earlier one did.
      presses.delete(view);
      // A held key repeats its click: only the first is a touch.
      const at = /** @type {KeyboardEvent} */ (e);
      if (at.repeat && (at.key === 'Enter' || at.key === ' ')) e.preventDefault();
    });
    b.addEventListener('click', (e) => {
      const own = pressed();
      const far = own !== null && own.farUp !== null && e.timeStamp - own.farUp < OWN_CLICK_MS;
      // When this touch began. A press that ended far off and is past its click's time is not this click's.
      const begun = own !== null && own.farUp === null ? own.downAt : Date.now();
      // A press still held down is not this click's to end: its own click is yet to come.
      if (own === null || own.up) presses.delete(view);
      // The finger came down on what had only just come.
      const early = own !== null && own.up && own.farUp === null && !own.ok;
      if (far || early || !isOpenView(view) || tickOf(view).locked || !tapOk()) return;
      // This tap only asks: the answer needs a tap of its own.
      if (failed()) return askAgain();
      // A confirming answer is never sent from the card: its screen opens, on today's conditions.
      if (cardKind(view.item, state) !== 'tap') {
        view.selected = offer.key;
        if (confirmFace(view) !== 'enabled') return view.redraw?.();
        location.hash = '#/confirm/' + encodeURIComponent(view.itemId) + '/' + offer.key;
        return;
      }
      if (view.wait === 0 && !secondTap(offer.key, begun)) return;
      marks.delete(view);
      const at = location.hash;
      view.selected = offer.key;
      const result = confirmTap(view, offer.key);
      view.redraw?.();
      void result.then((r) => {
        if (r === 'given' && location.hash === at && isOpenView(view)) openChatAfterNone(view, offer.key, chatOn(state));
      });
    });
    return b;
  };

  const list = offers(view.item).filter((o) => none === null || o.key !== none.key);
  const proposal = list.find((o) => o.key === 'proposed');
  const others = list.filter((o) => o.key !== 'proposed');
  const buttons = [...(proposal ? [proposal] : []), ...others, ...(none ? [none] : [])].map(answer);
  const block = h('div', { class: 'plain-answers', 'data-item': view.itemId }, ...buttons);
  if (others.length > 0) {
    const title = h('h3', { class: 'options-title' }, proposal ? 'Other options' : 'Options');
    block.insertBefore(title, buttons[proposal ? 1 : 0] ?? null);
  }

  const paint = () => {
    const row = root.querySelector('.row-a');
    if (row !== null) hide(row);
    const tick = tickOf(view);
    // Where a tap would ask again, the answers are not shown as dead.
    const dead = tick.locked || (!ready(view) && !failed());
    const mark = markNow();
    const room = view.wait === 0 && cardKind(view.item, state) === 'tap';
    // The room coming or going moves the answers under the finger, where today's face may see no change.
    if (rooms.has(view) && rooms.get(view) !== room) aboveMoved();
    rooms.set(view, room);
    for (const b of buttons) {
      // The words stand in every button, unseen, so that a mark coming or going moves nothing.
      let again = b.querySelector('.plain-again');
      if (!room) again?.remove();
      else if (again === null) b.append((again = h('span', { class: 'plain-again' }, AGAIN)));
      const waits = mark !== null && mark.key === b.getAttribute('data-key');
      b.classList.toggle('plain-marked', waits);
      if (waits) again?.removeAttribute('aria-hidden');
      else again?.setAttribute('aria-hidden', 'true');
      // Marked only while the engine locks the answers: otherwise the view's selection says nothing.
      const marked = tick.locked && tick.key === b.getAttribute('data-key');
      b.classList.toggle('selected', marked);
      if (marked) b.setAttribute('aria-pressed', 'true');
      else b.removeAttribute('aria-pressed');
      // Not `disabled`, which would take the focus away.
      if (dead) b.setAttribute('aria-disabled', 'true');
      else b.removeAttribute('aria-disabled');
      const ticked = b.querySelector('.selected-mark');
      if (!marked) ticked?.remove();
      else if (ticked === null) b.prepend(h('span', { class: 'selected-mark', 'aria-hidden': 'true' }, '✓'));
    }
  };

  options.after(block);
  paints.set(block, paint);
  paint();
  const today = view.redraw;
  // A block that an earlier dressing of the same screen put in is out of the page, and paints nothing.
  view.redraw = () => {
    today?.();
    if (block.isConnected) paint();
  };

  if (had) {
    queueMicrotask(() => {
      if (block.isConnected) buttons.find((b) => b.getAttribute('data-key') === had)?.focus({ preventScroll: true });
    });
  }
}
