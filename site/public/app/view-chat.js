// @ts-check
// The chat on one decision: the principal's messages with receipts, the replies labelled by the page, and a counted composer.
import { backLink, h } from './h.js';
import { TAP_GUARD_MS, answersOn, chatModel } from './model.js';
import { failureText } from './write.js';
import { chatBack } from './view-item.js';
import { copyHelp, selectField, selectNode, SIGNIN_ENDED, DECISION_GONE } from './copy-help.js';

/** @typedef {import('./model.js').State} State */

export const MAX_CHARS = 2000;

/** What the principal has typed, by item; kept across redraws, cleared only by a send the site took and only if unchanged since. @type {Map<string, string>} */
const drafts = new Map();
/** Why the last send failed, by item; drawn on every redraw until the next send or edit. @type {Map<string, import('./write.js').FailReason>} */
const failures = new Map();
/** The text being sent, by item, while a send is in flight. @type {Map<string, string>} */
const inFlight = new Map();
/** The latest drawing of each item's composer, so a send's result reaches the live one. @type {Map<string, { refresh: () => void }>} */
const views = new Map();
/** Where the body was scrolled, by item. @type {Map<string, { top: number, near: boolean }>} */
const scrolls = new Map();
/** Why the last send to a new version failed, by the sheet's own id (the draft's key, not the head's). @type {Map<string, import('./write.js').FailReason>} */
const raceFailures = new Map();

const EARLIER_VERSION = 'Earlier version';
const THIS_VERSION = 'This version';
const NEW_VERSION_UP = 'A new version of this question is up.';
const SEND_TO_NEW = 'Send to the new version';

/** For tests: forget every draft, failure, send and scroll. */
export function resetChatState() {
  raceFailures.clear();
  drafts.clear();
  failures.clear();
  inFlight.clear();
  views.clear();
  scrolls.clear();
  clearMark();
}

const UNVERIFIED = 'Unverified text from the Mac';
const NO_ACCOUNT =
  'Nobody asks you in this chat to sign in, approve a prompt, paste a code, change a setting or open a link. A reply that asks for one of these is false.';
const CLOSED = 'This chat is closed. It stays here for you, and nobody reads it now. A message you send opens it again.';

/**
 * The status line under one of the principal's messages: a polite live region. The dots are for the eye only.
 * @param {import('./model.js').ChatStatus} status
 */
function statusLine(status) {
  const line = h('p', { class: 'receipt', 'aria-live': 'polite' }, status.text);
  if (status.kind === 'replying') {
    line.classList.add('replying');
    line.append(h('span', { class: 'dots', 'aria-hidden': 'true' }, ...[0, 1, 2].map(() => h('span', { class: 'dot', 'aria-hidden': 'true' }))));
  }
  return line;
}

/** The one timer that ends a "replying" line at its mark; a new drawing clears it. @type {ReturnType<typeof setTimeout> | null} */
let markTimer = null;

function clearMark() {
  if (markTimer !== null) clearTimeout(markTimer);
  markTimer = null;
}

/**
 * While a "replying" line shows, redraws the lines of the sheet when it runs out. Does nothing once the sheet has left the page.
 * @param {HTMLElement} sheet @param {State} state @param {string} id @param {Date} now @param {number | undefined} until
 */
function watchMark(sheet, state, id, now, until) {
  clearMark();
  if (until === undefined) return;
  const delay = Math.max(0, until - now.getTime());
  markTimer = setTimeout(() => {
    markTimer = null;
    if (!sheet.isConnected) return;
    const m = chatModel(state, id, new Date(until));
    if (!m) return;
    const mine = m.entries.filter((e) => e.mine);
    const lines = [...sheet.querySelectorAll('.msg.mine .receipt')];
    mine.forEach((e, i) => {
      if (e.mine && lines[i]) lines[i].replaceWith(statusLine(e.status));
    });
  }, delay);
}

/** @param {string} message */
function nothing(message) {
  return h('section', { class: 'card', 'data-screen': 'chat' }, backLink('#/', 'Home'), h('p', null, message));
}

/** The text kept for an item, if any: a draft, or a send in flight. @param {string | null} id */
function keptText(id) {
  if (id === null) return '';
  return drafts.get(id) ?? inFlight.get(id) ?? '';
}

/** Every kept text, joined, for the refresh notice's Copy. */
export function allKeptText() {
  const texts = [...new Set([...drafts.values(), ...inFlight.values()])].filter((t) => t !== '');
  return texts.join('\n\n');
}

/**
 * While answering is on, the strip in chat is a pill drawn 8 px above the composer's top (app.css). The composer's
 * height goes onto #app as `--composer-h` at every change of its size, before the frame is painted; a new draw clears
 * the last value first, so the pill stands on the safe default until the first measurement. A zero height (not laid
 * out) keeps the value it has; a composer taken out of the page stops its observer. Never throws.
 * @param {HTMLElement} composer
 */
function measureComposer(composer) {
  try {
    document.getElementById('app')?.style.removeProperty('--composer-h');
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(() => {
      try {
        if (!composer.isConnected) {
          ro.disconnect();
          return;
        }
        const height = composer.getBoundingClientRect().height;
        if (Number.isFinite(height) && height > 0) document.getElementById('app')?.style.setProperty('--composer-h', `${Math.ceil(height)}px`);
      } catch {
        // never throws
      }
    });
    ro.observe(composer, { box: 'border-box' });
  } catch {
    // never throws
  }
}

/** The decision has left: the typed text stays on screen, selectable, with Copy. @param {string} kept */
function leftCard(kept) {
  const text = h('p', { class: 'kept-text' }, kept);
  return h(
    'section',
    { class: 'card', 'data-screen': 'chat' },
    backLink('#/', 'Home'),
    h('p', { class: 'write-failed', role: 'alert' }, DECISION_GONE),
    text,
    copyHelp(null, () => kept, () => selectNode(text)),
  );
}

/**
 * @param {State} state @param {string | null} id @param {Date} now
 * @param {import('./write.js').Actions} act
 */
export function renderChat(state, id, now, act) {
  const m = chatModel(state, id, now);
  if (!m) {
    const kept = keptText(id);
    return kept !== '' ? leftCard(kept) : nothing('Nothing here.');
  }
  // Typed text never vanishes: a Replaced question with no head to go to keeps it in today's gone state.
  if (m.kind === 'replaced' && m.headId === null && keptText(id).trim() !== '') return leftCard(keptText(id));
  const vocab = /** @type {NonNullable<State['display']>} */ (state.display).vocab;
  const settled = m.settled !== null;
  // While answering is on, the composer keeps its place above the strip's on phones (app.css), strip or none.
  const answering = answersOn(state);
  const sheet = h('article', { class: 'sheet chat' + (answering ? ' answering' : '') + (settled ? ' settled' : '') + (m.readOnly ? ' no-composer' : ''), 'data-screen': 'chat', 'data-item': m.id });

  const body = h('div', { class: 'sheet-body' });
  body.append(
    h('div', { class: 'sheet-head' }, h('span', { class: 'capsule' }, m.groupName), h('span', { class: 'chat-label' }, 'Chat'), h('a', { class: 'close', href: chatBack(m.back), 'aria-label': 'Close' }, 'Close')),
    h('h2', { class: 'question' }, m.question),
  );
  if (settled) body.append(h('p', { class: 'settled-line' }, `Settled ${m.settled}`));
  // Earlier versions' threads, oldest first, read-only and dimmed: no receipts, nothing that acts.
  for (const b of m.earlier) {
    const block = h('div', { class: 'earlier-block' }, h('p', { class: 'version-divider' }, EARLIER_VERSION));
    for (const e of b.entries) {
      block.append(
        e.mine
          ? h('div', { class: 'msg mine' }, h('div', { class: 'bubble' }, e.text))
          : h('div', { class: 'msg reply' }, h('p', { class: 'msg-meta' }, e.meta), h('div', { class: 'bubble' }, h('span', { class: 'unverified' }, UNVERIFIED), e.text)),
      );
    }
    body.append(block);
  }
  if (m.earlier.length > 0) body.append(h('p', { class: 'version-divider' }, THIS_VERSION));
  /** @type {number | undefined} */
  let mark;
  for (const e of m.entries) {
    if (e.mine) {
      if (e.status.until !== undefined) mark = e.status.until;
      body.append(h('div', { class: 'msg mine' }, h('div', { class: 'bubble' }, e.text), statusLine(e.status)));
    } else {
      body.append(h('div', { class: 'msg reply' }, h('p', { class: 'msg-meta' }, e.meta), h('div', { class: 'bubble' }, h('span', { class: 'unverified' }, UNVERIFIED), e.text)));
    }
  }
  watchMark(sheet, state, m.id, now, mark);
  // A read-only sheet has no composer to reopen the chat with, so it says nothing of reopening.
  if (settled && !m.readOnly) body.append(h('p', { class: 'settled-note' }, CLOSED));
  if (m.entries.length === 0) {
    // A reworked or replaced question has nothing to answer, so its line names no place to answer in.
    const empty =
      m.kind === 'replaced'
        ? 'No messages yet.'
        : m.kind === 'reworked'
          ? 'No messages yet. A message here is not an answer.'
          : m.tap
            ? `No messages yet. Ask ${vocab.coordinator} anything about this decision. To decide, tap an option on the card.`
            : `No messages yet. A message here is not an answer: answer in ${vocab.answerPlace}.`;
    body.append(h('p', { class: 'empty-chat' }, empty));
  }
  body.append(h('p', { class: 'no-account-step' }, NO_ACCOUNT));

  const key = m.id;
  if (m.readOnly) {
    // A Replaced sheet has no composer. If a send lost the race to its new version, its text waits here for a tap.
    document.getElementById('app')?.style.removeProperty('--composer-h');
    const kept = keptText(key);
    const head = m.headId;
    // Whatever typed text is kept for this id waits here for a tap, however it came to be kept (an unsent draft, a send
    // that lost the race or failed). Nothing is sent without the tap. When the text goes (the send that was in flight came
    // back ok), the block goes with it.
    // The composer's own rule applies: text that is blank counts as none, and text over the limit is shown with Copy and
    // its count but is never offered for sending.
    const n = kept.trim().length;
    if (n > 0 && head !== null) {
      const keptEl = h('p', { class: 'kept-text' }, kept);
      const line = h('p', { class: 'race-line', role: 'status' }, NEW_VERSION_UP);
      const tail = h('div', { class: 'race-tail' });
      const tooLong = n > MAX_CHARS;
      const button = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', class: 'race-send role-secondary' }, SEND_TO_NEW));
      const builtAt = Date.now();
      // Repaints the failure and the button in place: the same button stays, so focus stays.
      const paint = () => {
        if (keptText(key).trim() === '') {
          raceBlock.remove();
          return;
        }
        const sending = inFlight.has(key);
        button.disabled = sending;
        button.textContent = sending ? 'Sending…' : SEND_TO_NEW;
        const reason = raceFailures.get(key);
        tail.replaceChildren();
        if (!reason) return;
        tail.append(h('p', { class: 'write-failed', role: 'alert' }, failureText('send', reason)));
        if (reason === 'refused') tail.append(copyHelp(SIGNIN_ENDED, () => keptText(key), () => selectNode(keptEl)));
        // A named refusal says the sign-in is fine, so its Copy has no sign-in line.
        if (reason === 'origin' || reason === 'type') tail.append(copyHelp(null, () => keptText(key), () => selectNode(keptEl)));
      };
      button.addEventListener('click', async () => {
        if (Date.now() - builtAt < TAP_GUARD_MS) return;
        if (inFlight.has(key)) return;
        const text = keptText(key);
        if (text.trim() === '' || text.trim().length > MAX_CHARS) return;
        raceFailures.delete(key);
        inFlight.set(key, text);
        views.get(key)?.refresh();
        // The post goes to the head; the draft and the failure stay keyed by this sheet's id.
        const result = await act.send(head, text);
        inFlight.delete(key);
        if (result.ok) {
          drafts.delete(key);
          failures.delete(key);
          raceFailures.delete(key);
          // Only while the principal is still on this chat: if they have left, the page stays where they are.
          if (location.hash === '#/chat/' + encodeURIComponent(key)) location.hash = '#/chat/' + encodeURIComponent(head);
        } else {
          raceFailures.set(key, result.reason);
          views.get(key)?.refresh();
        }
      });
      const raceBlock = tooLong
        ? h(
            'div',
            { class: 'race' },
            keptEl,
            line,
            h('span', { class: 'count over' }, `${n} / ${MAX_CHARS}`),
            copyHelp(null, () => keptText(key), () => selectNode(keptEl)),
          )
        : h('div', { class: 'race' }, keptEl, line, tail, button);
      views.set(key, { refresh: paint });
      paint();
      body.append(raceBlock);
    }
    sheet.append(h('a', { class: 'scrim', href: chatBack(m.back), 'aria-label': 'Close' }), body);
    body.addEventListener('scroll', () => {
      scrolls.set(key, { top: body.scrollTop, near: body.scrollHeight - body.scrollTop - body.clientHeight < 80 });
    });
    queueMicrotask(() => queueMicrotask(() => {
      const was = scrolls.get(key);
      body.scrollTop = was && !was.near ? was.top : body.scrollHeight;
    }));
    return sheet;
  }
  const field = /** @type {HTMLTextAreaElement} */ (h('textarea', { 'data-draft': key, 'aria-label': 'Message', placeholder: 'Message', rows: 1 }));
  field.value = drafts.get(key) ?? '';
  const count = h('span', { class: 'count' });
  const button = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', class: 'send role-secondary' }, 'Send'));
  const composer = h('div', { class: 'composer' });

  const sync = () => {
    const sending = inFlight.has(key);
    const n = field.value.trim().length;
    count.textContent = n >= MAX_CHARS - 200 ? `${n} / ${MAX_CHARS}` : '';
    count.classList.toggle('over', n > MAX_CHARS);
    button.textContent = sending ? 'Sending…' : 'Send';
    button.disabled = sending || n === 0 || n > MAX_CHARS;
    // Typing in a settled chat reopens it on the page, as a send will at the site.
    if (settled) sheet.classList.toggle('settled', n === 0);
  };
  const show = () => {
    composer.querySelector('.write-failed')?.remove();
    const reason = failures.get(key);
    composer.querySelector('.copy-help')?.remove();
    if (reason) composer.append(h('p', { class: 'write-failed', role: 'alert' }, failureText('send', reason)));
    if (reason === 'refused' && field.value !== '') {
      composer.append(copyHelp(SIGNIN_ENDED, () => field.value, () => selectField(field)));
    }
    // A named refusal says the sign-in is fine, so its Copy has no sign-in line.
    if ((reason === 'origin' || reason === 'type') && field.value !== '') {
      composer.append(copyHelp(null, () => field.value, () => selectField(field)));
    }
  };
  const refresh = () => {
    const draft = drafts.get(key) ?? '';
    if (field.value !== draft) field.value = draft;
    sync();
    show();
  };

  field.addEventListener('input', () => {
    if (field.value === '') drafts.delete(key);
    else drafts.set(key, field.value);
    failures.delete(key);
    show();
    sync();
  });
  button.addEventListener('click', async () => {
    if (inFlight.has(key)) return;
    const sentText = field.value;
    const n = sentText.trim().length;
    if (n === 0 || n > MAX_CHARS) return;
    drafts.set(key, sentText);
    failures.delete(key);
    inFlight.set(key, sentText);
    refresh();
    const result = await act.send(key, sentText);
    inFlight.delete(key);
    if (result.ok) {
      // Cleared before the refresh redraws, which waits for this; text typed since stays.
      if (drafts.get(key) === sentText) drafts.delete(key);
      failures.delete(key);
    } else {
      failures.set(key, result.reason);
    }
    // The drawing that is on screen now, not the one that was tapped.
    views.get(key)?.refresh();
  });

  composer.append(field, count, button);
  views.set(key, { refresh });
  refresh();
  sheet.append(h('a', { class: 'scrim', href: chatBack(m.back), 'aria-label': 'Close' }), body, composer);
  if (answering) measureComposer(composer);
  body.addEventListener('scroll', () => {
    scrolls.set(key, { top: body.scrollTop, near: body.scrollHeight - body.scrollTop - body.clientHeight < 80 });
  });
  // After drawing: the end if the principal was at the end (or it is new), else where they were reading.
  // One microtask later, so it runs after the switch header's move into the sheet.
  queueMicrotask(() => queueMicrotask(() => {
    const was = scrolls.get(key);
    body.scrollTop = was && !was.near ? was.top : body.scrollHeight;
  }));
  return sheet;
}
