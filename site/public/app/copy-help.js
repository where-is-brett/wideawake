// @ts-check
// Copy help: where the page may lose the principal's text (a reload, or a decision that has left), a Copy button for it.
import { h } from './h.js';

export const SIGNIN_ENDED = 'Your sign-in has ended, so this message was not sent. Copy it before you reload.';
export const DECISION_GONE = 'This decision is no longer waiting, so your message was not sent. Copy it if you want to keep it.';

/**
 * A line and a Copy button. If the clipboard refuses, the text is selected and the principal is told to copy it by hand.
 * @param {string | null} line the sentence above the button; null for none
 * @param {() => string} getText the text to copy, read at the tap
 * @param {(() => boolean) | null} select selects the text on screen; null shows it in a read-only field and selects that
 * @param {(() => void) | null} [moved] called once the tap has changed the status line's text or added the field, so
 * what is below it has moved; not called when the tap changed neither (a field given new text is not added)
 * @returns {HTMLElement}
 */
export function copyHelp(line, getText, select, moved = null) {
  const status = h('p', { class: 'copy-status', role: 'status' });
  const button = h('button', { type: 'button', class: 'copy-draft' }, 'Copy');
  button.addEventListener('click', async () => {
    const text = getText();
    const before = status.textContent;
    let added = false;
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = 'Copied.';
    } catch {
      status.textContent = 'Select and copy it';
      if (select) {
        select();
      } else {
        // One box, however often it is tapped: a box already there takes the new text (A119).
        const next = status.nextElementSibling;
        const had = next instanceof HTMLTextAreaElement && next.classList.contains('copy-box') ? next : null;
        const box = had ?? /** @type {HTMLTextAreaElement} */ (h('textarea', { class: 'copy-box', 'aria-label': 'Your message', rows: 3 }));
        box.value = text;
        box.readOnly = true;
        if (had === null) {
          status.after(box);
          added = true;
        }
        selectField(box);
      }
    }
    if (moved !== null && (added || status.textContent !== before)) moved();
  });
  return h('div', { class: 'copy-help' }, ...(line === null ? [] : [h('p', null, line)]), button, status);
}

/** Select all of a field's text. @param {HTMLTextAreaElement} field */
export function selectField(field) {
  field.focus();
  field.select();
  field.setSelectionRange(0, field.value.length);
  return true;
}

/** Select a node's text. @param {Node} node */
export function selectNode(node) {
  const sel = window.getSelection();
  if (!sel) return false;
  const range = document.createRange();
  range.selectNodeContents(node);
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}
