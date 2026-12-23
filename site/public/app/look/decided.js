// @ts-check
// Decided, and one decided entry, in a look: today's nodes, with who decided, the question and why. Every new key of
// the display may be missing or of the wrong kind.
import { h } from '../h.js';
import { dayLabel } from '../model.js';
import { plainLong } from '../text.js';
import { renderDecided, renderDecidedItem } from '../view-decided.js';

/** @typedef {import('../model.js').State} State */
/** @typedef {import('../router.js').LookContext} LookContext */

/** The text, or null for what is no string or is blank. @param {unknown} v @returns {string | null} */
export const said = (v) => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** The same without its marks. @param {unknown} v @returns {string | null} */
const unmarked = (v) => (typeof v === 'string' ? said(plainLong(v)) : null);

/** @param {any} entry */
const decider = (entry) => (entry?.by === 'principal' || entry?.by === 'coordinator' ? entry.by : null);

/** @param {State} state @param {string | null} id @returns {any} */
const entryOf = (state, id) => state.display?.decided.find((d) => d.id === id);

/**
 * Today's row as a link, with chat off too, and with the question on a line of its own above the text.
 * @param {HTMLElement} row @param {any} entry
 */
function linked(row, entry) {
  const question = unmarked(entry.question);
  if (question !== null) {
    const text = /** @type {HTMLElement} */ (row.querySelector('.decided-text'));
    const words = h('span', { class: 'plain-words' });
    text.replaceWith(words);
    words.append(h('span', { class: 'plain-asked' }, question), text);
  }
  const href = '#/decided/' + encodeURIComponent(entry.id);
  return h('a', { class: row.className, 'data-decided': entry.id, href }, ...row.childNodes);
}

/**
 * The rows of today's Decided page, in its order, as a look draws them: here and on an area's page.
 * @param {State} state one with a display @param {HTMLElement} [today] today's page, when the caller has it
 * @returns {{ entry: any, node: HTMLElement }[]}
 */
export function decidedRows(state, today = renderDecided(state)) {
  return [...today.querySelectorAll('[data-decided]')].map((row) => {
    const entry = entryOf(state, row.getAttribute('data-decided'));
    return { entry, node: linked(/** @type {HTMLElement} */ (row), entry) };
  });
}

/** @param {Node[]} nodes @param {string} [more] a class besides */
const card = (nodes, more) => (nodes.length === 0 ? null : h('div', { class: more ? `card rows ${more}` : 'card rows' }, ...nodes));

/** The slots' entries, drawn as the home draws them. @param {Node[]} entries */
const entriesCard = (entries) => card(entries, 'plain-links');

/** One list under its heading; null with nothing in it. @param {string} title @param {(HTMLElement | null)[]} cards */
function list(title, ...cards) {
  const filled = /** @type {HTMLElement[]} */ (cards.filter((c) => c !== null));
  return filled.length === 0 ? null : h('section', { class: 'plain-list' }, h('h2', { class: 'section-title' }, title), ...filled);
}

/** Two lists where every entry says who decided it and the coordinator has a word; else the one. @param {State} state @param {ReturnType<typeof decidedRows>} rows @param {Node[]} entries */
function lists(state, rows, entries) {
  const lead = said(state.display?.vocab.coordinator);
  if (lead === null || !rows.every((r) => decider(r.entry) !== null)) return [card(rows.map((r) => r.node)), entriesCard(entries)];
  const by = (/** @type {string} */ who) => card(rows.filter((r) => decider(r.entry) === who).map((r) => r.node));
  return [list(`By ${lead}`, by('coordinator')), list('By you', by('principal'), entriesCard(entries))];
}

/** @param {State} state @param {LookContext} ctx @returns {HTMLElement} */
export function decidedScreen(state, ctx) {
  const node = renderDecided(state);
  if (!state.display) return node;
  /** @type {HTMLElement} */ (node.querySelector('.list-title')).textContent = 'Decided';
  const rows = decidedRows(state, node);
  // With no entries today's card says so, and stays.
  const parts = rows.length === 0 ? [entriesCard(ctx.entries)] : lists(state, rows, ctx.entries);
  if (rows.length > 0) node.querySelector('.rows')?.remove();
  node.append(.../** @type {HTMLElement[]} */ (parts.filter((p) => p !== null)));
  return node;
}

/** @param {State} state @param {LookContext} ctx @returns {HTMLElement} */
export function decidedItemScreen(state, ctx) {
  const node = renderDecidedItem(state, ctx.arg);
  const entry = entryOf(state, ctx.arg);
  if (!entry) return node;
  const when = /** @type {HTMLElement} */ (node.querySelector('.decided-when'));
  for (const [label, words] of [['Question', unmarked(entry.question)], ['Why', unmarked(entry.why)]]) {
    if (words !== null) when.before(h('p', { class: 'plain-told' }, h('span', { class: 'label' }, `${label} `), words));
  }
  if (decider(entry) === 'principal') {
    when.textContent = `Decided by you \u00b7 ${dayLabel(entry.day)}`;
    node.querySelector('.decided-stands')?.remove();
  }
  return node;
}
