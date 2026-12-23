// @ts-check
// The new look's card and sheet: today's screen, whole, with its answers dressed; "Next" under a locked card of a run;
// and a run's own screen for a decision that is gone, so that no other decision's answers come under the finger.

import { h } from '../h.js';
import { answerPhase, outboxRowsOfLoad } from '../answer.js';
import { LOOSE_ID, holdsOf, runHashItem, runNextHash, runOrder } from '../model.js';
import { move } from '../motion.js';
import { advanced, inFlightKey, openView, showFace, tapOk, tickOf } from '../view-confirm.js';
import { aboveMoved } from '../view-held.js';
import { renderItem } from '../view-item.js';
import { isAnswered, renderRun } from '../view-run.js';
import { staleAbove } from '../view-status.js';
import { dressAnswers } from './answers.js';

/** @typedef {import('../model.js').State} State */
/** @typedef {import('../router.js').LookContext} LookContext */
/** @typedef {import('../view-confirm.js').OpenView} OpenView */
/** @typedef {{ group: string | null, id: string, order: string[] }} Gone */

const END = '#end';
const NEXT = 'Next';
export const GONE = 'That one is no longer waiting.';

/** The states of this page's answers to an item. @param {string} id */
export const answersTo = (id) => outboxRowsOfLoad().filter((r) => r.item === id).map((r) => r.state);
/** Whether an answer of this page is on its way, its Undo perhaps still open. @param {string} id */
export const onWay = (id) => answerPhase(id) === 'sending' || answersTo(id).some((s) => s === 'held' || s === 'waiting' || s === 'sending' || s === 'cancelling');

/** The drawn card's or sheet's answers dressed; null where there is no view: then only the bar has its class, for the strip.
 * @param {Element} root @param {Element | null} drawn @param {State} state @param {() => void} redraw */
function dress(root, drawn, state, redraw) {
  const bar = root.querySelector('.answer-bar');
  bar?.classList.add('plain-card-bar');
  const id = drawn?.getAttribute('data-item');
  const view = id ? openView(state, id, /** @type {any} */ (null)) : null;
  if (view === null) return null;
  dressAnswers(root, state, view, redraw);
  // An Undo or a Cancel that is still being sent has no button in the line, and yet the answer can go out.
  const paint = () => bar?.classList.toggle('plain-on-way', onWay(view.itemId));
  paint();
  const today = view.redraw;
  view.redraw = () => {
    today?.();
    paint();
  };
  return view;
}

/** @param {() => void} onClick */
export const nextButton = (onClick) => {
  const b = h('button', { type: 'button', class: 'plain-next role-secondary' }, NEXT);
  // Never at once: the echo of an answering tap must not take the principal off its Undo.
  b.addEventListener('click', () => {
    if (tapOk()) onClick();
  });
  return b;
};

/**
 * "Next" last in the answer bar, while the engine locks the card and no tap is in flight.
 * @param {Element} root @param {State} state @param {OpenView} view
 */
function addNext(root, state, view) {
  const bar = root.querySelector('.answer-bar');
  if (bar === null) return;
  // Read before the screen this one replaces leaves the page.
  const focused = document.activeElement;
  let had = focused?.getAttribute('data-next') === view.itemId;
  const next = nextButton(() => {
    const to = runNextHash(state, /** @type {string} */ (view.from), view.itemId);
    if (to === null) return;
    const leaving = document.querySelector('#app article.run-card');
    if (leaving !== null) move('forward', leaving);
    location.hash = to;
    advanced(to, runHashItem(to));
  });
  next.setAttribute('data-next', view.itemId);

  /** @param {HTMLElement | null} to */
  const focusOn = (to) => to?.focus({ preventScroll: true });
  const paint = () => {
    const stands = tickOf(view).locked && !view.busy && inFlightKey(view.itemId) === null;
    had ||= document.activeElement === next;
    if (!stands) next.remove();
    else if (next.parentNode !== bar) bar.append(next);
    if (!had) return;
    had = false;
    const to = () => (stands ? next : /** @type {HTMLElement | null} */ (root.querySelector('.plain-answers button')));
    // At a full draw the screen is not in the page yet.
    if (root.isConnected) focusOn(to());
    else queueMicrotask(() => focusOn(to()));
  };
  paint();
  const today = view.redraw;
  view.redraw = () => {
    today?.();
    if (root.isConnected) paint();
  };
}

/**
 * The address as today's run reads it: the group, and the decision it names, or null.
 * @param {NonNullable<State['display']>} display @param {LookContext} ctx
 * @returns {{ group: string | null, named: string | null }}
 */
function readAddress(display, { arg, item }) {
  // A lone token that is no group is an item.
  if (item === null && arg !== null && arg !== LOOSE_ID && !display.groups.some((g) => g.id === arg)) return { group: null, named: arg };
  return { group: arg, named: item };
}

/** @param {State} state @param {LookContext} ctx @param {Gone} gone @param {boolean} standing whether it was on the page already */
function goneScreen(state, ctx, { group, id, order }, standing) {
  const before = document.querySelector('#app [data-screen]');
  const focused = document.activeElement;
  const had = before?.contains(focused) ? focused : null;
  // No view stays open for what is gone; its wait and its Undo are the outbox's.
  openView(state, /** @type {any} */ (null), /** @type {any} */ (null));
  // Today's end screen is drawn and left out of the page, for its Home link. The run then knows this state too, so that
  // the strip's Undo moves to no card that has gone.
  const end = /** @type {Element} */ (renderRun(state, group, END, ctx.now, ctx.act));
  const home = /** @type {HTMLElement} */ (end.querySelector('a.run-home'));
  const next = nextButton(() => {
    const holds = holdsOf(state);
    const to = order.find((x) => !holds.has(x) && !isAnswered(state, x)) ?? END;
    const hash = '#/run/' + (group === null ? '' : encodeURIComponent(group) + '/') + encodeURIComponent(to);
    location.hash = hash;
    advanced(hash, runHashItem(hash));
  });
  const root = h(
    'div',
    { class: 'run', 'data-screen': 'run', 'data-plain-gone': id },
    h('header', { class: 'run-head' }, home),
    h('p', { class: 'screen-line' }, GONE),
    staleAbove('plain-gone:' + id, state, ctx.now),
    next,
  );
  // The guard holds a face only where answers were drawn: one is given here, and its time starts when the screen comes.
  showFace('plain-gone');
  if (!standing) aboveMoved();
  if (had !== null) {
    const to = standing && had.classList.contains('run-home') ? home : next;
    queueMicrotask(() => to.focus({ preventScroll: true }));
  }
  return root;
}

/**
 * The run card and the sheet, as a look's screens.
 * @param {{ redraw: () => void }} page draws the whole screen again
 */
export function cardScreens({ redraw }) {
  /**
   * What each run screen was drawn for: the address as it was read, and the decision that stood there, or null.
   * @type {WeakMap<Node, { at: string, group: string | null, named: string | null, id: string | null }>}
   */
  const stood = new WeakMap();

  /** Today's card, dressed. @param {State} state @param {LookContext} ctx @param {string | null} group @param {string | null} id */
  const card = (state, ctx, group, id) => {
    // With no decision to name, today reads the address itself.
    const [arg, item] = id === null ? [ctx.arg, ctx.item] : [group, id];
    const root = /** @type {Element} */ (renderRun(state, arg, item, ctx.now, ctx.act));
    const view = dress(root, root.querySelector('article.run-card'), state, redraw);
    if (view !== null) addNext(root, state, view);
    return root;
  };

  /**
   * Where a decision has stood, no other's answers come up by themselves: at the same address that one is drawn, in the
   * whole run when it has moved out of the address's group, and else the screen that says it is gone.
   * @param {State} state @param {LookContext} ctx @returns {Node}
   */
  const run = (state, ctx) => {
    const display = state.display;
    if (!display) return card(state, ctx, null, null);
    const before = document.querySelector('#app [data-screen="run"]');
    const last = before === null ? undefined : stood.get(before);
    const here = last?.at === location.hash ? last : null;
    // At an address that names none the group stays what it was read as, though it may have left the display.
    const { group, named } = here !== null && here.named === null ? here : readAddress(display, ctx);
    const id = named ?? here?.id ?? null;
    const holds = holdsOf(state);
    const order = runOrder(display, group, holds);
    const inGroup = id === null || id === END || order.includes(id);
    const waits = inGroup || runOrder(display, null, holds).includes(id);
    const root = waits
      ? card(state, ctx, inGroup ? group : null, id)
      : goneScreen(state, ctx, { group, id, order }, here !== null && before?.getAttribute('data-plain-gone') === id);
    const drawn = waits ? (root.querySelector('article.run-card')?.getAttribute('data-item') ?? null) : id;
    stood.set(root, { at: location.hash, group, named, id: drawn });
    return root;
  };

  /** @param {State} state @param {LookContext} ctx @returns {Node} */
  const item = (state, ctx) => {
    const root = /** @type {Element} */ (renderItem(state, ctx.arg, ctx.now, ctx.act));
    dress(root, root.matches('article.sheet') ? root : null, state, redraw);
    return root;
  };

  return { run, item };
}
