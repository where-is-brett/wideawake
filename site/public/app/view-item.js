// @ts-check
// One decision: the proposal, the other options, "More about this", and where to answer.
import { backLink, h } from './h.js';
import { TAP_GUARD_MS, cardKind, chatOn, holdsOf, itemModel, newVersionIds, offers, runHashItem } from './model.js';
import { headLine } from './text.js';
import { move } from './motion.js';
import { UNDO_OFF_WARNING, advanced, captureWait, cardLineOf, confirmFace, confirmLabel, confirmTap, drawnNow, gateLineOf, inFlightKey, isOpenView, liveShown, modeOf, noneOffer, oneLine, openChatAfterNone, openRunItem, openView, receiptLineOf, showFace, tapOk, tickOf } from './view-confirm.js';
import { moreButton } from './menu.js';
import { staleAbove } from './view-status.js';
import { failureText } from './write.js';
import { AGAIN_WORDS, againFace, pressesOf, tapAgain } from './send-again.js';

/** @typedef {import('./model.js').State} State */
/** @typedef {NonNullable<ReturnType<typeof itemModel>>} ItemModel */
/** @typedef {import('./view-confirm.js').OpenView} OpenView */

/** Items whose "More about this" is open; kept across redraws. @type {Set<string>} */
const moreOpen = new Set();

/** The failure line of the last hold or lift that failed, by item; kept so a redraw shows it, cleared on the next tap. @type {Map<string, string>} */
const holdFailed = new Map();

/** How many times an open card's failure box has changed its line, by item; in the card's face, so a redraw keeps it (A118). @type {Map<string, number>} */
const failMoves = new Map();

/**
 * The parts of a card that a view redraws in place: the choices and the answer rows, each with the node it
 * drew and how to draw it again. A part is redrawn only while its node is in the page, so a card for a view
 * the principal has left draws nothing over the one now open.
 * @type {WeakMap<OpenView, { choices?: { node: Node, draw: () => void }, rows?: { node: Node, draw: () => void } }>}
 */
const drawn = new WeakMap();

/** @param {OpenView} view @param {'choices' | 'rows'} part @param {Node} node @param {() => void} draw */
function register(view, part, node, draw) {
  let entry = drawn.get(view);
  // The choices are drawn first in a render: they start a fresh record.
  if (part === 'choices' || !entry) {
    entry = {};
    drawn.set(view, entry);
  }
  entry[part] = { node, draw };
  view.redraw = () => {
    const cur = drawn.get(view);
    if (!cur) return;
    for (const p of [cur.choices, cur.rows]) if (p && p.node.isConnected) p.draw();
  };
}

/** @param {OpenView} view */
function redrawView(view) {
  if (typeof view.redraw === 'function') view.redraw();
}

/** @param {HTMLElement} box @param {OpenView} view the choices of the open card, each a button @param {boolean} [chat] whether chat is on, which the control needs */
function drawChoices(box, view, chat = false) {
  const none = noneOffer(view, chat);
  const list = offers(view.item).filter((o) => none === null || o.key !== none.key);
  // The tick and the lock, from the one rule (A112): the principal's selection only while Confirm is drawn; the flight's key while
  // their tap is in flight; while anything hides Confirm (a line of any source, the gate, a refusal, a live answer), the
  // hiding line's key if it carries one, else nothing.
  const tick = tickOf(view);
  // The selection follows a carried key when a draw first sees it differ. It cannot differ again while it stands, for
  // the options are locked; after an Undo the line gives Confirm back, so a pick made then is never overwritten.
  if (tick.locked && tick.key !== null && view.selected !== tick.key) view.selected = tick.key;
  const isLocked = () => tickOf(view).locked;
  const locked = tick.locked;
  // Only a locked chosen answer takes the second tap.
  const face = againFace(view.itemId, locked && tick.key !== null ? view.key : null);
  /** @param {string} key */
  const faceOf = (key) => (tick.key === key ? face : null);
  /** @param {'again' | 'going' | null} own */
  const againWords = (own) => (own === null ? null : h('span', { class: 'again-words' }, AGAIN_WORDS[own]));
  /**
   * An answer that says "Tap again to send" sends; one being sent does nothing, but is not `disabled`, so that it can
   * hold the focus; any other picks.
   * @param {HTMLElement} b @param {string} key
   */
  const wire = (b, key) => {
    if (faceOf(key) === 'going') b.setAttribute('aria-disabled', 'true');
    else if (faceOf(key) === 'again') {
      presses.on(b, view, key);
      b.addEventListener('click', (e) => {
        const press = presses.take(e, view, key);
        if (!press.far) tapAgain(view.itemId, press.begun);
      });
    } else {
      b.addEventListener('click', () => {
        if (!tapOk() || isLocked()) return;
        view.selected = key;
        redrawView(view);
      });
    }
    return b;
  };
  /** @param {{ key: string, text: string }} o */
  const choice = (o) => {
    const recommended = o.key === 'proposed';
    const selected = tick.key === o.key;
    const b = h(
      'button',
      {
        type: 'button',
        class: 'option' + (recommended ? ' recommended' : ' other') + (selected ? ' selected' : ''),
        'aria-pressed': selected ? 'true' : 'false',
        'data-key': o.key,
        disabled: locked && faceOf(o.key) === null,
      },
      selected ? h('span', { class: 'selected-mark', 'aria-hidden': 'true' }, '✓') : null,
      h('span', { class: 'option-text' }, o.text),
      recommended ? h('span', { class: 'pill' }, 'Recommended') : null,
      againWords(faceOf(o.key)),
    );
    return wire(b, o.key);
  };
  const proposal = list.find((o) => o.key === 'proposed');
  const others = list.filter((o) => o.key !== 'proposed');
  put(
    box,
    [
      proposal ? choice(proposal) : null,
      others.length > 0 ? h('h3', { class: 'options-title' }, proposal ? 'Other options' : 'Options') : null,
      ...others.map(choice),
      none === null ? null : noneControl(none),
    ].filter((n) => n !== null),
  );
  /** @param {{ key: string, text: string }} o */
  function noneControl(o) {
    const selected = tick.key === o.key;
    const b = h(
      'button',
      {
        type: 'button',
        class: 'none-control role-text' + (selected ? ' selected' : ''),
        'aria-pressed': selected ? 'true' : 'false',
        'data-none': 'true',
        'data-key': o.key,
        disabled: locked && faceOf(o.key) === null,
      },
      selected ? h('span', { class: 'selected-mark', 'aria-hidden': 'true' }, '✓') : null,
      // Beside the words the text is a box of its own, so that a long one stays on the tick's line.
      faceOf(o.key) === null ? o.text : h('span', { class: 'option-text' }, o.text),
      againWords(faceOf(o.key)),
    );
    return wire(b, o.key);
  }
}

/**
 * Puts the choices in the box. A button with the words that stands as it would be drawn is left where it is, so that
 * its name is not read out again; one replaced while it has the focus hands it to the button in its place, where either
 * has the words.
 * @param {HTMLElement} box @param {HTMLElement[]} drawn
 */
function put(box, drawn) {
  const nodes = drawn.map((n) => (n.querySelector('.again-words') && [...box.children].find((old) => old.isEqualNode(n))) || n);
  const focused = document.activeElement;
  const key = focused !== null && focused.parentNode === box ? focused.getAttribute('data-key') : null;
  if (!nodes.some((n) => n.parentNode === box)) box.replaceChildren(...nodes);
  else {
    for (const old of [...box.children]) if (!nodes.includes(/** @type {HTMLElement} */ (old))) old.remove();
    nodes.forEach((n, i) => {
      if (box.children[i] !== n) box.insertBefore(n, box.children[i] ?? null);
    });
  }
  const heir = /** @type {HTMLElement | undefined} */ (key === null ? undefined : nodes.find((n) => n.getAttribute('data-key') === key));
  // Without the words the focus goes where it always went.
  if ([focused, heir].some((b) => b?.querySelector('.again-words'))) heir?.focus({ preventScroll: true });
}

/** The presses on the card's answers that take a second tap. */
const presses = pressesOf(tapOk);

/** @param {string} text @param {boolean} recommended */
function option(text, recommended) {
  return h(
    'div',
    { class: 'option' + (recommended ? ' recommended' : ' other') },
    h('span', { class: 'option-text' }, text),
    recommended ? h('span', { class: 'pill' }, 'Recommended') : null,
  );
}

/**
 * The question, the options and the "More about this" rows, in one block shared by the sheet and the run card.
 * @param {ItemModel} m
 * @param {HTMLElement} owner the element that carries the `expanded` class
 * @param {OpenView} [pick] the open card: its answers are drawn as choices in place of the plain card's blocks
 * @param {boolean} [chat] whether chat is on: the "None of these" control is drawn only then
 */
export function decisionBody(m, owner, pick = undefined, chat = false) {
  const wasOpen = moreOpen.has(m.id);
  if (wasOpen) owner.classList.add('expanded');
  const toggle = h('button', { type: 'button', class: 'more-toggle', 'aria-expanded': wasOpen ? 'true' : 'false' }, 'More about this');
  toggle.addEventListener('click', () => {
    const open = owner.classList.toggle('expanded');
    if (open) moreOpen.add(m.id);
    else moreOpen.delete(m.id);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  const options = h(
    'div',
    { class: 'options' },
    m.proposal !== null ? option(m.proposal, true) : null,
    m.others.length > 0 ? h('h3', { class: 'options-title' }, m.proposal !== null ? 'Other options' : 'Options') : null,
    ...m.others.map((o) => option(o, false)),
  );
  if (pick) {
    drawChoices(options, pick, chat);
    register(pick, 'choices', options, () => drawChoices(options, pick, chat));
  }
  const more = m.more.length
    ? h(
        'div',
        { class: 'more' },
        ...m.more.map((r) =>
          h('div', { class: 'more-row' }, h('span', { class: 'more-label' }, r.label), h('span', { class: 'more-text' }, r.text)),
        ),
      )
    : null;
  return h(
    'div',
    { class: 'decision' },
    h('div', { class: 'decision-main' }, h('h2', { class: 'question' }, m.question), options, more ? toggle : null),
    more,
  );
}

/** The words of the button that takes a card back from Not now, in the held line and in More's menu. */
export const BRING_BACK = 'Bring back';

/** What a card put off says about itself. */
export const HELD_LINE = 'Not now. It waits at the end of a run until you bring it back.';

/** The run line after a Not now: the question's part and the rest, as two spans. @param {string} q the question, cut to one line @returns {[string, string]} */
export const runLineWords = (q) => [`Not now: "${q}".`, ' It waits at the end of this run.'];

export function heldTag() {
  return h('span', { class: 'held-tag' }, 'Not now');
}

/** The tag on the item that replaces an earlier version. */
export function newVersionTag() {
  return h('span', { class: 'new-version-tag' }, 'New version');
}

/**
 * The answer bar of a card: an open card's answer rows, or, for a card the principal cannot answer on the page, a bar that holds
 * nothing of its own. It shows only when something is put in it (the hold strip, a failure line) and card.css hides it while empty.
 * @param {State} state @param {ItemModel} m
 * @param {import('./write.js').Actions} [act]
 * @param {string | null} [next] the hash to go to after a hold the site took (the run's next card); null stays
 * @param {{ key: string, from: string }} [place] the card's place; with it, and an open card, the answer rows replace the plain card's lines
 */
export function answerBar(state, m, act = undefined, next = null, place = undefined) {
  const view = place ? openView(state, m.id, place) : null;
  if (view) return cardBar(state, view, act, next);
  // The session-kind card: the bar holds nothing of its own; the hold strip or a failure line is put in it, and card.css hides it while empty.
  const bar = h('div', { class: 'answer-bar' });
  mountFailureBox(bar, state, m, false);
  return bar;
}

/** Whether each answer bar drawn is an open card's, read when its menu opens. @type {WeakMap<Element, { answering: boolean }>} */
const barMenus = new WeakMap();

/** The latest failure box drawn for each item, with the bar it was drawn for (the box sits in the bar only while it holds a line): where a failed Not now or Bring back from the menu draws its line. @type {Map<string, { bar: HTMLElement, box: HTMLElement }>} */
const failBoxes = new Map();

/**
 * The failure box of the latest bar drawn for the item, read each time a menu item draws or clears its line: when the
 * menu opens, at the tap, and when the write fails. A page redrawn since the menu opened has a new bar, and its box is
 * the one. It is null when no bar for the item is in the page (the principal has moved to another card), and when the item's bar
 * in the page drew no box (a held card with answering off). Then nothing is drawn now, and a stored failure shows at
 * the item's next draw.
 * @param {string} id @returns {HTMLElement | null}
 */
function failBoxFor(id) {
  const latest = failBoxes.get(id);
  return latest !== undefined && latest.bar.isConnected ? latest.box : null;
}

/**
 * The bar's own place for the line of a failed Not now or Bring back, which stays in the sheet when the menu closes.
 * It is in the bar only while it holds a line (a stored failure is drawn at once), so the sheet draws no empty box.
 * The latest box drawn for the item is recorded, so a failure that comes after a redraw finds the new bar's.
 * @param {HTMLElement} bar @param {State} state @param {ItemModel} m @param {boolean} answering whether the bar is an open card's
 * @returns {HTMLElement | null} the box, or null when the card has no failure to show
 */
function mountFailureBox(bar, state, m, answering) {
  const box = h('div', { class: 'later-box' });
  barMenus.set(bar, { answering });
  // Only a card whose menu holds a hold or lift button has a failure to show.
  if (!chatOn(state) || (holdsOf(state).has(m.id) && !answering)) return null;
  failBoxes.set(m.id, { bar, box });
  const stored = holdFailed.get(m.id);
  if (stored) box.append(h('p', { class: 'write-failed', role: 'alert' }, stored));
  const place = () => {
    if (box.childElementCount === 0) box.remove();
    else if (box.parentNode !== bar) bar.append(box);
  };
  box.addEventListener('failurechange', place);
  place();
  return box;
}

/**
 * The More button for a card, when chat is on: its menu holds Chat and Not now (Bring back on a card put off).
 * The failure line of a hold or lift that fails is drawn in the latest failure box drawn for the item (`failBoxFor`),
 * found each time a line is drawn or cleared, never in the menu. `bar` is read when the menu opens, only for whether
 * the bar is an open card's.
 * @param {State} state @param {ItemModel} m @param {import('./write.js').Actions | undefined} act @param {string | null} next
 * @param {() => Element | null} bar the answer bar drawn for this card, read when the menu opens
 * @returns {HTMLButtonElement | null}
 */
export function moreFor(state, m, act, next, bar) {
  if (!chatOn(state)) return null;
  return moreButton(() => {
    const own = bar();
    const info = own === null ? undefined : barMenus.get(own);
    return laterItems(state, m, act, next, info ? info.answering : false, () => failBoxFor(m.id));
  });
}

/** @param {string} t */
const lineEl = (t) => h('p', { class: 'screen-line' }, t);

/** The caption under Confirm while the Face ID check is off. */
const FACE_OFF_CAPTION = 'Face ID check off';

/**
 * Called after every move to another run card or the end, with the hash the principal is now at: for `TAP_GUARD_MS`, while they
 * are still at that hash, an open card's Not now and Bring back are dead, so a double tap cannot land on the next card.
 * @param {string} hash
 */
export function guardAfterAdvance(hash) {
  advanceHash = hash;
  advanceUntil = Date.now() + TAP_GUARD_MS;
  wakes.push(setTimeout(syncButtons, TAP_GUARD_MS));
  syncButtons();
}

/**
 * The ms left of the guard after a move (`guardAfterAdvance`) while the principal is still at the hash it was set for, else 0.
 * A pure read: no guard state moves. Never throws.
 * @returns {number}
 */
export function afterAdvanceLeft() {
  try {
    if (advanceHash === null || location.hash !== advanceHash) return 0;
    return Math.max(0, advanceUntil - Date.now());
  } catch {
    return 0;
  }
}

/**
 * The answer rows of an open card, and the Chat / Not now row under them when chat is on.
 * @param {State} state @param {OpenView} view @param {import('./write.js').Actions | undefined} act @param {string | null} next
 */
function cardBar(state, view, act, next) {
  const kind = cardKind(view.item, state);
  captureWait(view, state);
  const m = /** @type {ItemModel} */ (itemModel(view.display, view.itemId));
  const rows = h('div', { class: 'answer-rows' });
  const bar = h('div', { class: 'answer-bar' }, rows);
  // Mounted before the first draw, so the face reads its line from the start.
  const failBox = mountFailureBox(bar, state, m, true);
  /** The box's text when last read. */
  let failSeen = failBox === null ? '' : failBox.textContent;
  /** @param {string} label @param {string} cls @param {() => void} onClick @param {boolean} [off] */
  const button = (label, cls, onClick, off = false) => {
    const b = h('button', { type: 'button', class: 'button ' + cls, disabled: off }, label);
    b.addEventListener('click', onClick);
    return b;
  };
  const draw = () => {
    const face = confirmFace(view);
    const later = cardLineOf(view.itemId);
    const a = h('div', { class: 'answer-row row-a' });
    const b = h('div', { class: 'answer-row row-b' });
    /** @type {Node[]} */
    const tail = [];
    const held = liveShown(view);
    // With the mode off, the caption stands under Confirm while Confirm is drawn; it is a state the principal chose and it changes what is signed.
    /** @type {Node[]} */
    const caption = modeOf(state) === 'off' && face !== 'hidden' ? [h('p', { class: 'answer-caption tone-neutral' }, FACE_OFF_CAPTION)] : [];
    // A card that sends on its own tap says before the tap that Undo is off; one that goes to Confirm says it there.
    if (kind === 'tap' && face !== 'hidden' && view.wait === 0) caption.push(h('p', { class: 'answer-caption tone-neutral' }, UNDO_OFF_WARNING));
    // One status line: W30, or else the first of the order (`oneLine`).
    const one = oneLine(view, later, gateLineOf(view.itemId));
    if (one !== null) tail.push(one);
    // The receipt under W30, and nothing else: when the card's line withholds Confirm, only the receipt's own line
    // (Sent, Picked up or Done) is drawn, never the hold's.
    const receipt = held && later && later.confirm === false ? receiptLineOf(view.itemId) : null;
    if (receipt && receipt.confirm === false) tail.push(receipt.line);
    if (kind === 'tap') {
      if (face !== 'hidden') {
        a.append(
          button(confirmLabel(view, false), 'confirm role-primary', () => {
            if (!tapOk() || confirmFace(view) !== 'enabled' || view.selected === null) return;
            // The move after a given answer holds only while the principal is still on this run card, redrawn or not.
            const at = location.hash;
            // A hash that names no item draws the open card; the move holds only while that is still this card.
            const named = at.endsWith('/' + encodeURIComponent(view.itemId));
            const picked = view.selected;
            const result = confirmTap(view, picked);
            redrawView(view);
            void result.then((r) => {
              if (r === 'ignored') return;
              // A given "None of these" opens the chat, on a run in place of the move to the next card.
              if (r === 'given' && location.hash === at && isOpenView(view) && openChatAfterNone(view, picked, chatOn(state))) {
                redrawView(view);
                return;
              }
              if (r === 'given' && next !== null && view.key.startsWith('run:') && location.hash === at && isOpenView(view) && (named || openRunItem() === view.itemId)) {
                // The answered card leaves as the hash changes; a copy is laid over it first.
                const leaving = document.querySelector('#app article.run-card');
                if (leaving !== null) move('forward', leaving);
                location.hash = next;
                advanced(next, runHashItem(next));
              }
              redrawView(view);
            });
          }, face === 'disabled'),
        );
      }
      b.append(...caption, ...tail);
    } else {
      if (face !== 'hidden') {
        a.append(
          button(confirmLabel(view, true), 'confirm role-primary', () => {
            if (!tapOk() || confirmFace(view) !== 'enabled' || view.selected === null) return;
            location.hash = '#/confirm/' + encodeURIComponent(view.itemId) + '/' + view.selected;
          }, face === 'disabled'),
        );
      }
      b.append(...caption, ...tail);
    }
    rows.replaceChildren(a, b);
    // The guard's face (change E): whatever moves the buttons under the principal's finger restarts the 600 ms.
    drawn = [
      view.key, view.selected, view.live === null ? null : [view.live.at], view.line, view.given, face === 'hidden', caption.length > 0,
      view.refusal ? [view.refusal.line.textContent, view.refusal.confirm] : null,
      later ? [later.line.textContent, later.confirm] : null,
      confirmLabel(view, kind !== 'tap'),
      // A tap's flight starting and settling moves Confirm under the principal's finger: the 600 ms run again from Confirm live.
      view.busy, inFlightKey(view.itemId) !== null,
    ];
    showFace(faceNow());
  };
  /** The face's terms as the rows' last draw read them. @type {unknown[]} */
  let drawn = [];
  // A failed Not now or Bring back puts its line in the bar's box, which on a phone grows the foot-anchored bar upward
  // under Confirm (A118). Its line and the count of its changes are in the face: the count, because the menu, on
  // closing, gives back the face from before it opened, which can hold the same line as one put back after it.
  const faceNow = () => JSON.stringify([...drawn, failBox === null ? null : [failBox.textContent, failMoves.get(view.itemId) ?? 0]]);
  draw();
  register(view, 'rows', rows, draw);
  // The line comes or goes when the write settles, outside any draw: the face is read again then, with the rows' own
  // terms as last drawn. The rows are not drawn again, so Confirm stays the node under the principal's finger.
  if (failBox !== null) {
    failBox.addEventListener('failurechange', () => {
      if (failBox.textContent === failSeen) return;
      failSeen = failBox.textContent;
      failMoves.set(view.itemId, (failMoves.get(view.itemId) ?? 0) + 1);
      showFace(faceNow());
    });
  }
  return bar;
}

/** The last Not now in a run: the item held, the card that came next, and the held card's own run hash. @type {{ id: string, on: string, back: string } | null} */
let lastHold = null;

/**
 * Holds and lifts in flight, and the guard that keeps a hold button dead for a moment after a hold, on whatever card
 * is drawn at the hash the hold moved to (the expected next card, or the one drawn in its place).
 */
let inflight = 0;
let guardUntil = 0;
/** @type {string | null} */
let guardHash = null;
/** The guard after a move to another run card: an open card's hold buttons are dead at this hash until the time. */
let advanceUntil = 0;
/** @type {string | null} */
let advanceHash = null;
/** Counts resets: a write begun before the last reset changes nothing when it settles. */
let generation = 0;

/**
 * The hold, lift and Undo buttons last drawn, by kind and key: the node, where its failure line goes, the item it
 * writes for, and whether a taken write keeps it dead until the page moves on.
 * An open card's (answering on) is drawn as before this piece: only its own tap disables it.
 * The held line's Undo (`held-undo`) is not held back after an advance: `heldUndo` marks it.
 * @type {Map<string, { button: HTMLButtonElement, show: (line: string | undefined) => void, id: string, kind: 'hold' | 'lift', answering: boolean, locked: boolean, heldUndo: boolean }>}
 */
const live = new Map();
/** @type {ReturnType<typeof setTimeout>[]} */
let wakes = [];

/** Draws every live button's disabled state from the writes in flight and the guard window now. */
function syncButtons() {
  for (const e of live.values()) {
    const after = !e.heldUndo && advanceHash !== null && location.hash === advanceHash && advanceUntil - Date.now() > 0;
    if (e.answering) {
      e.button.disabled = after || e.locked;
      continue;
    }
    const guarded = e.kind === 'hold' && guardHash !== null && location.hash === guardHash && guardUntil - Date.now() > 0;
    e.button.disabled = inflight > 0 || guarded || after || e.locked;
  }
}

/** Forgets what the page remembers between draws: the last hold, the writes in flight, the tap guard and its timers. */
export function resetPageMemory() {
  generation++;
  lastHold = null;
  inflight = 0;
  guardUntil = 0;
  guardHash = null;
  advanceUntil = 0;
  advanceHash = null;
  for (const t of wakes) clearTimeout(t);
  wakes = [];
  live.clear();
  sheetBase = null;
  lastOther = null;
}

/** The last hash drawn whose screen is Home, a group, the list or a run. @type {string | null} */
let sheetBase = null;
/** The last hash drawn whose screen is not a chat and not a page slot screen. @type {string | null} */
let lastOther = null;

/**
 * Notes the screen being drawn, so a sheet and a chat can close back to where the principal came from.
 * The router passes the screen name `route` parsed and whether the hash is a slot screen (this file cannot import the router).
 * @param {string} hash @param {string} screen @param {boolean} isSlot
 */
export function notePlace(hash, screen, isSlot) {
  if (isSlot || screen === 'chat') return;
  const at = screen === 'home' ? '#/' : String(hash);
  lastOther = at;
  if (['home', 'group', 'list', 'run'].includes(screen)) sheetBase = at;
}

/** Where a sheet closes to: the last Home, group, list or run drawn, else the list. @returns {string} */
export function sheetBack() {
  return sheetBase ?? '#/list';
}

/** Whether the router has noted an earlier in-app place (a screen that was not a chat or a slot screen). @returns {boolean} */
export function placeNoted() {
  return lastOther !== null;
}

/** Where a chat closes to: the last screen that was not a chat or a slot screen, else its own back. @param {string} fallback @returns {string} */
export function chatBack(fallback) {
  return lastOther ?? fallback;
}

/** Whether the last hold of a run still stands, is for the card after it, and the held item is still on display. @param {State} state @param {string} id @returns {{ id: string, on: string, back: string } | null} */
export function lastHoldFor(state, id) {
  if (!lastHold || lastHold.on !== id || !holdsOf(state).has(lastHold.id)) return null;
  if (!state.display || !itemModel(state.display, lastHold.id)) return null;
  return lastHold;
}

/** Where the card just held came from: the card after it when held, while that hold stands and is on display; else null. @param {State} state @param {string} id @returns {string | null} */
export function heldBack(state, id) {
  if (!lastHold || lastHold.id !== id || !holdsOf(state).has(id)) return null;
  if (!state.display || !itemModel(state.display, id)) return null;
  // A card it moved on to that is held too sits at the end with it: the run's own Back then.
  if (lastHold.on !== '#end' && holdsOf(state).has(lastHold.on)) return null;
  return lastHold.on;
}

/**
 * A hold or lift button, with its failure line in the box.
 * @param {'hold' | 'lift'} kind @param {string} id @param {import('./write.js').Actions | undefined} act
 * @param {string} cls @param {string} label @param {HTMLElement | (() => HTMLElement | null)} box where a failure line goes: the
 * box itself, or (a menu item's) a lookup read each time a line is drawn or cleared, that gives null when there is no box in the page
 * @param {string} failKey @param {() => boolean} onOk what follows a write the site took; true when the page moves on
 * @param {boolean} [answering] an open card's button: guarded only after an advance, no shared in-flight count, live again after its write
 */
function holdButton(kind, id, act, cls, label, box, failKey, onOk, answering = false) {
  const button = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', class: cls }, label));
  /** @param {string | undefined} line */
  const show = (line) => {
    const at = typeof box === 'function' ? box() : box;
    if (at === null) return;
    at.querySelector('.write-failed')?.remove();
    if (line) at.append(h(at.classList.contains('held-line') ? 'div' : 'p', { class: 'write-failed', role: 'alert' }, line));
    // A sheet's own failure box puts itself in the bar while it holds a line, and takes itself out when it holds none.
    at.dispatchEvent(new Event('failurechange'));
  };
  show(holdFailed.get(failKey));
  /** @type {{ button: HTMLButtonElement, show: (line: string | undefined) => void, id: string, kind: 'hold' | 'lift', answering: boolean, locked: boolean, heldUndo: boolean }} */
  const entry = { button, show, id, kind, answering, locked: false, heldUndo: cls === 'held-undo' };
  const key = cls + ':' + failKey;
  live.set(key, entry);
  const afterLeft = !entry.heldUndo && location.hash === advanceHash ? advanceUntil - Date.now() : 0;
  const left = !answering && kind === 'hold' && location.hash === guardHash ? guardUntil - Date.now() : 0;
  if (Math.max(left, afterLeft) > 0) wakes.push(setTimeout(syncButtons, Math.max(left, afterLeft)));
  syncButtons();
  button.addEventListener('click', async () => {
    if (!act || button.disabled) return;
    const gen = generation;
    if (!answering) inflight++;
    entry.locked = true;
    syncButtons();
    holdFailed.delete(failKey);
    live.get(key)?.show(undefined);
    let result;
    try {
      result = await act[kind](id);
    } finally {
      if (gen === generation && !answering) inflight--;
    }
    if (gen !== generation) return;
    if (result.ok) {
      const moved = onOk();
      entry.locked = answering ? false : moved;
      // A button redrawn while this write was in flight is dead too once the page moves on.
      if (moved) for (const e of live.values()) if (e.id === id && e.kind === kind && !e.answering) e.locked = true;
      syncButtons();
      return;
    }
    const line = failureText(kind, result.reason);
    holdFailed.set(failKey, line);
    entry.locked = false;
    for (const e of live.values()) if (e.id === id) e.locked = false;
    live.get(key)?.show(line);
    show(line);
    syncButtons();
  });
  return button;
}

/** @param {HTMLElement} el @returns {HTMLElement} the element, as a menu item */
const menuItem = (el) => {
  el.setAttribute('role', 'menuitem');
  return el;
};

/**
 * The items of More's menu, built when it opens: Chat, and Not now. With answering on (an open card's bar) it draws as
 * before this piece: a held card keeps Bring back here, and a hold leaves no held line or Undo behind. A held card
 * with answering off has Chat only; its Bring back is in the held line.
 * @param {State} state @param {ItemModel} m @param {import('./write.js').Actions | undefined} act @param {string | null} next
 * @param {boolean} answering whether the bar is an open card's
 * @param {() => HTMLElement | null} box where the line of a failed hold or lift is drawn, found when it is drawn: the sheet's own, not the menu
 * @returns {HTMLElement[]}
 */
function laterItems(state, m, act, next, answering, box) {
  const held = holdsOf(state).has(m.id);
  const row = [menuItem(h('a', { class: 'later-chat', href: '#/chat/' + encodeURIComponent(m.id) }, 'Chat'))];
  if (held) {
    if (answering) row.push(menuItem(holdButton('lift', m.id, act, 'later-lift', BRING_BACK, box, m.id, () => false, true)));
    return row;
  }
  row.push(
    menuItem(holdButton('hold', m.id, act, 'later-hold', 'Not now', box, m.id, () => {
      if (next === null) return false;
      const cut = next.lastIndexOf('/') + 1;
      // An open card's Not now leaves no Undo line; its move guards the card it lands on.
      if (!answering) {
        lastHold = { id: m.id, on: decodeURIComponent(next.slice(cut)), back: next.slice(0, cut) + encodeURIComponent(m.id) };
        guardHash = next;
        guardUntil = Date.now() + TAP_GUARD_MS;
      }
      location.hash = next;
      // The card the principal lands on is guarded like any other. Not `advanced`: no focus move rides on a Not now.
      guardAfterAdvance(next);
      return true;
    }, answering)),
  );
  return row;
}

/**
 * The held line: on a held card, what Not now means with Bring back; in a run, on the card after a Not now, the
 * held question with Undo. Nothing while chat is off.
 * @param {State} state @param {ItemModel} m @param {import('./write.js').Actions | undefined} act @param {{ run?: boolean }} [ctx]
 * @returns {HTMLElement | null}
 */
export function heldLine(state, m, act, ctx = {}) {
  if (!chatOn(state)) return null;
  if (holdsOf(state).has(m.id)) {
    const line = h('div', { class: 'held-line' }, h('span', null, HELD_LINE));
    line.append(holdButton('lift', m.id, act, 'later-lift', BRING_BACK, line, m.id, () => false));
    return line;
  }
  const last = ctx.run ? lastHoldFor(state, m.id) : null;
  const was = last && state.display ? itemModel(state.display, last.id) : null;
  if (!last || !was) return null;
  const [asked, rest] = runLineWords(headLine(was.question));
  const line = h('div', { class: 'held-line' }, h('span', { class: 'held-q' }, asked), h('span', null, rest));
  line.append(
    holdButton('lift', last.id, act, 'held-undo', 'Undo', line, 'undo:' + last.id, () => {
      lastHold = null;
      location.hash = last.back;
      return true;
    }),
  );
  return line;
}

/** @param {string} message */
function note(message) {
  return h('section', { class: 'card', 'data-screen': 'item' }, backLink('#/', 'Home'), h('p', null, message));
}

/** @param {State} state @param {string | null} id @param {Date} [now] @param {import('./write.js').Actions} [act] the writes */
export function renderItem(state, id, now = new Date(), act = undefined) {
  if (!state.display) return h('section', { class: 'card', 'data-screen': 'item' }, backLink('#/', 'Home'), h('p', null, 'Nothing here yet.'));
  const place = { key: 'item:' + id, from: '#/item/' + id };
  const view = id === null ? null : openView(state, id, place);
  const m = id === null ? null : itemModel(view ? view.display : state.display, id);
  if (!m) return note('That one is no longer waiting.');
  const sheet = h('article', { class: 'sheet', 'data-screen': 'item', 'data-item': m.id });
  /** The answer bar, drawn after the body: More's menu reads it when it opens. @type {HTMLElement | null} */
  let bar = null;
  sheet.append(
    h('a', { class: 'scrim', href: sheetBack(), 'aria-label': sheetBack() === '#/list' ? 'Back to the list' : 'Back' }),
    h(
      'div',
      { class: 'sheet-body' },
      h(
        'div',
        { class: 'sheet-head' },
        h('span', { class: 'capsule' }, m.groupName),
        newVersionIds(state.display).has(m.id) ? newVersionTag() : null,
        holdsOf(state).has(m.id) ? heldTag() : null,
        // The session's status slot, empty until a session fills it.
        h('span', { class: 'session-until' }),
        moreFor(state, m, act, null, () => bar),
        h('a', { class: 'close', href: sheetBack(), 'aria-label': 'Close' }, 'Close'),
      ),
      view ? null : heldLine(state, m, act),
      decisionBody(m, sheet, view ?? undefined, chatOn(state)),
      staleAbove('item:' + m.id, state, now),
    ),
  );
  bar = answerBar(state, m, act, null, place);
  sheet.append(bar);
  // The slot is a fresh empty one: the session slot fills it after this draw, when it has a hook.
  drawnNow();
  return sheet;
}
