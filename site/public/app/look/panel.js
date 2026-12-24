// @ts-check
// The new look's panel: one decision with its answers, to stand on a home. The card is made by today's functions and
// dressed; nothing here signs, stores or sends.

import { h } from '../h.js';
import { answerPhase, restrip } from '../answer.js';
import { closeMenu } from '../menu.js';
import { cardKind, chatOn, holdsOf, itemModel, liveAt, newVersionIds } from '../model.js';
import { cardLineOf, inFlightKey, openView, showFace } from '../view-confirm.js';
import { aboveMoved } from '../view-held.js';
import { answerBar, decisionBody, guardAfterAdvance, heldTag, moreFor, newVersionTag } from '../view-item.js';
import { NEEDS_YOU, isAnswered } from '../view-run.js';
import { dressAnswers, freshView, marked } from './answers.js';
import { GONE, answersTo, nextButton, onWay } from './card.js';
import { countLink, needsSection, quietCount } from './home.js';

/** @typedef {import('../model.js').State} State */
/** @typedef {import('./day.js').DayView} DayView */
/** @typedef {import('../view-confirm.js').OpenView} OpenView */
/** @typedef {{ long: boolean, key: string, width: number, size: string }} Form */

/** How long a sent decision stays. */
const GO_ON_MS = 1500;
/** What keeps the focus through a draw, besides the answers, which dressAnswers keeps. */
const FOCUS = ['plain-next', 'menu-more', 'more-toggle', 'plain-count', 'plain-read'];
/** A decision or its gone line under the heading, in one section; the needs block brings its own. @param {(Node | null)[]} parts */
const headed = (...parts) => h('section', null, h('h2', { class: 'section-title' }, NEEDS_YOU), ...parts);
/** The count of what waits, when there is anything to count. @param {DayView['count']} count @param {boolean} [under] */
const counted = (count, under) => (quietCount(count) ? null : countLink(count, under));

/** Whether this page's answer was taken back and the card still says so: its own line, and Confirm given back. @param {string} id */
const takenBack = (id) => {
  const line = cardLineOf(id);
  return line?.own === true && line.confirm === true;
};
/** Answered, by the state or by this page. One taken back here is not, whatever the state still lists. @param {State} state @param {string} id */
const answeredHere = (state, id) => !takenBack(id) && isAnswered(state, id);
/** Unanswered, with nothing of this page on its way. @param {State} state @param {string} id */
const isOpen = (state, id) => !answeredHere(state, id) && !onWay(id);
/** Sent by this page, and since then neither taken back nor waiting again. @param {State} state @param {string} id */
const justSent = (state, id) => !onWay(id) && answersTo(id).includes('sent') && answeredHere(state, id);
/** On its way, from the tap itself on, or just sent. @param {State} state @param {string} id */
const underway = (state, id) => inFlightKey(id) !== null || onWay(id) || justSent(state, id);

/**
 * @param {{ measure?: (node: Element) => number | null, redraw: () => void, say: (text: string) => void }} options
 * `redraw` draws the whole page again, and so calls `show`.
 */
export function panel({ measure = (node) => node.getBoundingClientRect().height, redraw, say }) {
  const body = h('div', { class: 'plain-panel-body' });
  // With no decision in the panel this is where the strip goes; an answer bar only then.
  const stripPlace = h('div', { class: 'plain-strip' });
  const node = h('div', { class: 'plain-panel' }, body, stripPlace);

  /** @type {{ state: State, view: DayView, act: import('../write.js').Actions } | null} */
  let last = null;
  /** The decision stood on, and whether it has left the display unanswered. @type {string | null} */
  let on = null;
  let lost = false;
  /** Whether, as last drawn, it stood unanswered with nothing on its way: its leaving then moves nothing by itself. */
  let stoodOpen = false;
  /** Whether it was put off when last seen: only one put off since is left for it. */
  let wasHeld = false;
  /** Selected while a tap was in flight. @type {string | null} */
  let pending = null;
  /** Passed with "Next": not taken again by itself. @type {Set<string>} */
  const passed = new Set();
  /** The last draw's decision, as `on` and `lost` name it; undefined before the first. @type {string | undefined} */
  let drawn;
  /** Whether the next decision drawn came by itself, and is to be said. */
  let bySelf = false;
  /** Whether the person moved it with the focus inside. */
  let takeFocus = false;
  /** @type {Form | null} */
  let form = null;
  /** The decision as it stands in the page, and what it was drawn from. @type {{ made: ReturnType<typeof decision>, state: State } | null} */
  let stood = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  /** The pointers down on the panel, and whether the going on waits for them. @type {Set<number>} */
  const fingers = new Set();
  let due = false;
  let left = false;
  /** @type {MutationObserver | null} */
  let observer = null;
  /** Copies of what stood before the home in #app when last read; null before it could be read. @type {Node[] | null} */
  let above = null;

  const textSize = () => getComputedStyle(document.documentElement).fontSize;
  const measures = () => window.innerWidth + ' ' + textSize();
  /** The width and text size as last seen. */
  let seen = measures();

  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    due = false;
  };

  /** @param {string | null} id */
  const stand = (id) => {
    if (id !== on) stopTimer();
    on = id;
    lost = false;
    wasHeld = id !== null && last !== null && holdsOf(last.state).has(id);
  };

  /** The person, or the panel itself, moves off the decision. @param {string | null} to */
  const move = (to) => {
    // Gone by itself it is spoken, and takes no focus besides.
    takeFocus = !bySelf && node.contains(document.activeElement);
    stand(to);
    redraw();
  };

  const goOn = () => {
    bySelf = true;
    move(null);
  };

  const arm = () => {
    if (timer !== null || due || document.visibilityState !== 'visible') return;
    timer = setTimeout(() => {
      timer = null;
      if (fingers.size > 0) due = true;
      else goOn();
    }, GO_ON_MS);
  };

  /** Whether the decision is sent and nothing else is left to do with it. */
  const done = () => last !== null && on !== null && !lost && justSent(last.state, on);

  /** While it is on its way or just sent, the bar stands at the foot, so that its Undo is in sight. */
  const paintFoot = () => node.classList.toggle('plain-underway', last !== null && on !== null && !lost && underway(last.state, on));

  /** @param {string} id */
  const isWaiting = (id) => last?.view.waiting.some((w) => w.id === id) === true;
  /** Whether the person can be taken to it: waiting, or with an answer of this page on its way. @param {string} id */
  const reachable = (id) => isWaiting(id) || (onWay(id) && last?.state.display?.items.some((i) => i.id === id) === true);

  /** Which decision the draw is for. */
  const choose = () => {
    const { state, view } = /** @type {NonNullable<typeof last>} */ (last);
    for (const id of passed) if (!isWaiting(id)) passed.delete(id);
    if (on !== null) {
      const holds = holdsOf(state);
      if (!state.display?.items.some((i) => i.id === on)) {
        // Only one that is answered, on its way or just put off goes on by itself.
        if (!lost && (!stoodOpen || answerPhase(on) !== null || (holds.has(on) && !wasHeld))) {
          stand(null);
          bySelf = true;
        } else lost = true;
      } else {
        lost = false;
        if (inFlightKey(on) === null) {
          if (holds.has(on) && !wasHeld && isWaiting(on)) {
            stand(null);
            bySelf = true;
          } else wasHeld = holds.has(on);
        }
      }
    }
    // A selection that waited goes once the tap has settled, or its decision has been left.
    if (pending !== null && (on === null || inFlightKey(on) === null)) {
      if (reachable(pending)) {
        stand(pending);
        bySelf = false;
      }
      pending = null;
    }
    if (on === null) stand(view.waiting.find((w) => !w.heldBack && !passed.has(w.id))?.id ?? null);
  };

  /**
   * The view for the decision, opened anew with the text of now when the project has changed it and nothing hangs on
   * the old one.
   * @param {State} state @param {string} id @param {{ key: string, from: string }} place
   */
  const open = (state, id, place) => {
    const view = openView(state, id, place);
    if (view === null) return { view, fresh: false };
    const item = state.display?.items.find((i) => i.id === id);
    // A mark, a tap in flight, a wait, or a line.
    const hangs =
      marked(view) || inFlightKey(id) !== null || onWay(id) ||
      view.line !== null || view.refusal !== null || view.live !== null || cardLineOf(id) !== null;
    if (hangs || JSON.stringify(item) === JSON.stringify(view.item)) return { view, fresh: false };
    return { view: freshView(state, id, place), fresh: true };
  };

  /**
   * "Next" last in the bar, once the decision is answered and the tap has settled, also while its wait runs.
   * @param {Element} card @param {State} state @param {string} id @param {OpenView | null} view
   */
  const paintNext = (card, state, id, view) => {
    const bar = card.querySelector('.answer-bar');
    if (bar === null) return;
    // The view's live mark comes from the same listing, so one taken back overrules it too.
    const stands = inFlightKey(id) === null && (answeredHere(state, id) || (view?.live != null && !takenBack(id)));
    const have = bar.querySelector(':scope > .plain-next');
    if (!stands) return have?.remove();
    if (have !== null) {
      // The line of a failed "Not now" comes in behind it. "Next" itself stays, for a press on it.
      while (have.nextSibling !== null) have.before(have.nextSibling);
      return;
    }
    bar.append(
      nextButton(() => {
        passed.add(id);
        move(null);
      }),
    );
  };

  /** The count last under the decision, so that it can grow a line and move nothing. @param {Element} under @param {string} id */
  const paintCount = (under, id) => {
    const have = under.querySelector(':scope > .plain-count');
    const count = counted(/** @type {NonNullable<typeof last>} */ (last).view.count, isWaiting(id));
    if (have !== null && count !== null && have.isEqualNode(count)) return;
    have?.remove();
    if (count !== null) under.append(count);
  };

  /** The article, whole, and what stands under it. @param {string} id @param {{ key: string, from: string }} place @param {OpenView | null} view */
  const decision = (id, place, view) => {
    const { state, act } = /** @type {NonNullable<typeof last>} */ (last);
    const display = /** @type {NonNullable<State['display']>} */ (state.display);
    const m = /** @type {NonNullable<ReturnType<typeof itemModel>>} */ (itemModel(view ? view.display : display, id));
    const card = h('article', { class: 'run-card', 'data-item': id });
    const under = h('div', { class: 'plain-under' });
    // The row of what waits on it stands in the card; the other rows are the reasons, under it.
    const waits = m.waiting > 0 ? m.more.at(-1) : undefined;
    const decided = decisionBody({ ...m, more: waits ? m.more.slice(0, -1) : m.more }, under, view ?? undefined, chatOn(state));
    const main = /** @type {Element} */ (decided.querySelector('.decision-main'));
    const options = /** @type {Element} */ (main.querySelector('.options'));
    const toggle = main.querySelector('.more-toggle');
    const reasons = decided.querySelector('.more');
    if (toggle !== null) toggle.textContent = 'Reasons';
    under.append(...[toggle, reasons].filter((x) => x !== null));
    if (waits) {
      options.before(h('div', { class: 'more-row plain-waits' }, h('span', { class: 'more-label' }, waits.label), h('span', { class: 'more-text' }, waits.text)));
    }
    /** @type {HTMLElement | null} */
    let bar = null;
    const menu = moreFor(state, m, act, null, () => bar);
    bar = answerBar(state, m, act, null, place);
    card.append(
      h('div', { class: 'sheet-head' }, h('span', { class: 'capsule' }, m.groupName), newVersionIds(display).has(id) ? newVersionTag() : null, holdsOf(state).has(id) ? heldTag() : null),
      decided,
      bar,
    );
    if (view !== null) dressAnswers(card, state, view, redraw);
    else {
      // Without a view nobody can answer here: the options stay as text. "Next" asks the guard, which needs a face.
      showFace('panel:' + id);
      const where = display.vocab.answerPlace;
      if (typeof where === 'string') main.querySelector('h2.question')?.after(h('p', { class: 'screen-line' }, `Answer in ${where}`));
      main.append(h('a', { class: 'plain-read role-primary', href: '#/item/' + encodeURIComponent(id) }, 'Read more'));
      // And the bar draws no line of the answer, so the strip must not take this for the card that does.
      if (onWay(id)) card.removeAttribute('data-item');
    }
    if (menu !== null) under.append(menu);
    paintCount(under, id);
    return { card, under, main, view, m, kind: view === null ? null : cardKind(view.item, state) };
  };

  /** Whether the form as measured still holds for the view. @param {OpenView | null} view @param {string} id */
  const formHolds = (view, id) =>
    form !== null &&
    ((view !== null && (inFlightKey(id) !== null || onWay(id) || marked(view))) || (form.width === window.innerWidth && form.size === textSize()));

  /**
   * Whether a draw would make again what stands: the same view, from the same state and in the same form. It is then only
   * painted, for a button taken out of the page loses the press that is on it.
   * @param {string} id @param {OpenView | null} view
   */
  const stands = (id, view) =>
    stood !== null && view !== null && stood.made.view === view && stood.state === last?.state && stood.made.card.isConnected && formHolds(view, id);

  /**
   * Short or long. Measured in the page, and again for another width, text size or text; from the tap until the answer is
   * settled the form stays.
   * @param {ReturnType<typeof decision>} made @param {string} id
   */
  const measured = (made, id) => {
    const key = JSON.stringify([id, made.kind, made.m.question, made.m.proposal, made.m.others, made.m.waiting]);
    if (form !== null && form.key === key && formHolds(made.view, id)) return form.long;
    if (!node.isConnected) {
      form = null;
      // The router puts the home in the page as soon as it has it.
      queueMicrotask(() => {
        if (node.isConnected && form === null) draw();
      });
      return true;
    }
    const height = measure(made.main);
    // No height to read: long for now, and nothing kept, so the next draw measures again.
    if (!(typeof height === 'number' && height > 0)) {
      form = null;
      return true;
    }
    form = { key, width: window.innerWidth, size: textSize(), long: height > 0.6 * window.innerHeight };
    return form.long;
  };

  const draw = () => {
    if (left || last === null) return;
    const { state, view: day } = last;
    choose();
    const id = on;
    const shown = id === null ? '' : lost ? 'gone:' + id : id;
    const changed = drawn !== undefined && drawn !== shown;
    const focused = document.activeElement;
    const inside = node.contains(focused);
    const held = !changed && inside ? FOCUS.find((c) => focused?.classList.contains(c)) : undefined;
    const wasLong = !changed && body.querySelector('.plain-long') !== null;
    // An open menu would lose its button in this draw, or be taken out by the page's own: it closes, and the guard starts again.
    if (body.querySelector('.menu-more[aria-expanded="true"]') !== null) closeMenu();
    const place = { key: 'panel:' + id, from: '#/' };
    const { view: opened, fresh } = id === null || lost ? { view: null, fresh: false } : open(state, id, place);
    const kept = id !== null && stands(id, opened) ? stood : null;
    stood = null;

    /** @type {ReturnType<typeof decision> | null} */
    let made = null;
    if (kept !== null && id !== null) {
      made = kept.made;
      opened?.redraw?.();
      paintCount(made.under, id);
    } else if (id === null) {
      openView(state, /** @type {any} */ (null), /** @type {any} */ (null));
      body.replaceChildren(needsSection(day));
    } else if (lost) {
      openView(state, /** @type {any} */ (null), /** @type {any} */ (null));
      // As the card's screen for one that is gone: a face of its own, whose time starts now.
      showFace('plain-gone:' + id);
      const next = nextButton(() => move(null));
      const count = counted(day.count);
      body.replaceChildren(headed(h('p', { class: 'screen-line' }, GONE), next, count === null ? null : h('div', { class: 'plain-under' }, count)));
      if (changed && inside) queueMicrotask(() => next.focus({ preventScroll: true }));
    } else {
      made = decision(id, place, opened);
      body.replaceChildren(headed(made.card, made.under));
    }
    stripPlace.classList.toggle('answer-bar', made === null);
    paintFoot();
    drawn = shown;

    if (made !== null && id !== null && kept === null) {
      const { card, view, main } = made;
      const answerable = view !== null && (made.kind === 'tap' || made.kind === 'confirm');
      const long = answerable && measured(made, id);
      if (long) {
        card.classList.add('plain-long');
        // Emptied, not taken out: dressed, it goes on hiding today's Confirm.
        card.querySelector('.plain-answers')?.replaceChildren();
        main.append(h('a', { class: 'plain-read role-primary', href: '#/run/' + encodeURIComponent(id) }, 'Read and answer'));
      }
      if (!changed && answerable && wasLong !== long) aboveMoved();
      paintNext(card, state, id, view);
      if (view !== null) {
        const today = view.redraw;
        view.redraw = () => {
          today?.();
          if (!card.isConnected) return;
          // Taken back: open again. An answer given since is read when the decision leaves.
          if (isOpen(state, id)) stoodOpen = true;
          paintNext(card, state, id, view);
          paintFoot();
          // The selection that waited for the tap goes now, outside the engine's own draw.
          if (pending !== null && inFlightKey(id) === null) queueMicrotask(() => pending !== null && redraw());
        };
      }
    }
    // Something else under the finger. A face may have been shown before: after the plain words it comes back unchanged.
    if (changed || fresh) aboveMoved();
    if (made !== null) stood = { made, state };
    // The line's Undo counts its 600 ms from the answer: one gone back to comes to the foot with them long past.
    if (changed && id !== null && node.classList.contains('plain-underway')) guardAfterAdvance(location.hash);
    if (changed) node.scrollTop = 0;
    // Also while answering is off, and never on another person's page: `restrip` knows both.
    if (node.isConnected) restrip();

    // What had the focus and is still here has it again.
    if (inside && node.contains(focused)) {
      if (document.activeElement !== focused) /** @type {HTMLElement} */ (focused).focus({ preventScroll: true });
    } else if (held !== undefined)/** @type {HTMLElement | null} */ (node.querySelector('.' + held))?.focus({ preventScroll: true });
    else if (changed && takeFocus && made !== null) {
      const heading = made.card.querySelector('h2.question');
      if (heading !== null) {
        heading.id = 'plain-panel-question';
        made.card.setAttribute('aria-labelledby', heading.id);
      }
      made.card.setAttribute('tabindex', '-1');
      made.card.focus({ preventScroll: true });
    }
    takeFocus = false;
    if (changed && bySelf && made !== null) say(made.m.question);
    bySelf = false;
    stoodOpen = made !== null && id !== null && isOpen(state, id);
    if (done()) arm();
    else stopTimer();
  };

  /** Copies of what stands before the home in #app: the strip apart, whose coming and going is guarded by itself. */
  const readAbove = () => {
    const app = document.getElementById('app');
    if (app === null || !app.contains(node)) return null;
    /** @type {Node[]} */
    const copies = [];
    for (const child of app.children) {
      if (child.contains(node)) break;
      if (!child.classList.contains('hold-strip')) copies.push(child.cloneNode(true));
    }
    return copies;
  };

  const watch = () => {
    const app = document.getElementById('app');
    if (observer !== null || app === null) return;
    above = readAbove();
    observer = new MutationObserver(() => {
      const now = readAbove();
      if (now === null) return;
      const before = above;
      if (before !== null && (now.length !== before.length || now.some((n, i) => !n.isEqualNode(before[i] ?? null)))) aboveMoved();
      above = now;
    });
    observer.observe(app, { childList: true });
  };

  const down = (/** @type {Event} */ e) => {
    const { pointerId, isPrimary } = /** @type {PointerEvent} */ (e);
    // A first finger: whatever is still counted never told of its lift.
    if (isPrimary) fingers.clear();
    fingers.add(pointerId);
  };
  const up = (/** @type {Event} */ e) => {
    fingers.delete(/** @type {PointerEvent} */ (e).pointerId);
    if (fingers.size > 0 || !due) return;
    due = false;
    // After this press's own click, so that it still lands where it began.
    timer = setTimeout(() => {
      timer = null;
      goOn();
    }, 0);
  };
  const shownOrHidden = () => {
    if (document.visibilityState !== 'visible') {
      stopTimer();
      fingers.clear();
    } else if (done()) arm();
  };
  const resized = () => {
    const now = measures();
    if (now === seen) return;
    seen = now;
    draw();
    // The answers have moved, whether or not their form changed.
    aboveMoved();
  };
  node.addEventListener('pointerdown', down);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  window.addEventListener('resize', resized);
  document.addEventListener('visibilitychange', shownOrHidden);

  return {
    node,
    /** @param {State} state @param {DayView} view @param {import('../write.js').Actions} act */
    show(state, view, act) {
      last = { state, view, act };
      draw();
      watch();
    },
    /** @param {string} id */
    select(id) {
      // Back to the one that stands: what was waiting to be selected is dropped.
      if (id === on) pending = null;
      if (left || id === on || !reachable(id)) return;
      passed.delete(id);
      stopTimer();
      if (on !== null && !lost && inFlightKey(on) !== null) pending = id;
      else move(id);
    },
    at: () => (lost ? null : on),
    leave() {
      left = true;
      stopTimer();
      observer?.disconnect();
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('resize', resized);
      document.removeEventListener('visibilitychange', shownOrHidden);
    },
  };
}
