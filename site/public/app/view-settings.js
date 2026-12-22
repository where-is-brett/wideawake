// @ts-check
// The Settings screen: the rows the slots bring, under Answering, and the build line, under About.
// It imports nothing from answer.js or view-switch.js; the slots' rows come in as nodes.
import { h } from './h.js';
import { dayLabel, statusLine, switchOffered } from './model.js';
import { pageFetch } from './page-fetch.js';
import { VisitKey, makePost } from './visit-key.js';

/** @typedef {import('./model.js').State} State */

export const SETTINGS = 'Settings';
export const SECTION_ANSWERING = 'Answering';
export const SECTION_ABOUT = 'About';
export const FACE_ID_FALLBACK = 'Face ID check';

/** @param {Node} node */
function placeOf(node) {
  return node instanceof Element ? node.getAttribute('data-setting') : null;
}

/** Where a row sits: the Face ID row first, the key row second, the rest as given. @param {Node} node */
function rank(node) {
  const place = placeOf(node);
  return place === 'face-id' ? 0 : place === 'key' ? 1 : 2;
}

/** The key row's day, drawn as the page draws days: "(from 2026-12-01)" becomes "(from 1 Dec 2026)". @param {Node} node */
function dayInKeyRow(node) {
  if (placeOf(node) !== 'key' || !(node instanceof Element)) return;
  const value = node.querySelector('.row-value');
  const m = value?.textContent ? /^(.*\(from )(\d{4}-\d{2}-\d{2})\)$/.exec(value.textContent) : null;
  const day = m ? dayLabel(m[2]) : '';
  if (value && m && day !== '') value.textContent = `${m[1]}${day})`;
}

export const LOCK = 'Lock';

/** L8: ends the session at the site (signed, through the page's fetch), then drops its key; the lock draws itself again. */
async function lockNow() {
  const cur = VisitKey.current();
  if (cur !== null) {
    try {
      await makePost((url, init) => pageFetch(url, /** @type {RequestInit} */ (init)))('/api/answering/stop', { session: cur.session });
    } catch {
      // the row ends at its until; the key is dropped all the same
    }
  }
  VisitKey.drop('locked');
}

/** The lock button, only while a session is held: with none, there is nothing to lock. */
function lockRow() {
  if (VisitKey.current() === null) return null;
  const button = h('button', { type: 'button', class: 'button role-secondary lock-now' }, LOCK);
  button.addEventListener('click', () => {
    void lockNow();
  });
  return h('div', { class: 'card rows' }, h('div', { class: 'role-row' }, button));
}

/** The row that leads to the Face ID check screen, for when no slot brought its own. */
function fallbackRow() {
  return h(
    'a',
    { class: 'role-row', href: '#/switch' },
    h('span', { class: 'row-label' }, FACE_ID_FALLBACK),
    h('span', { class: 'row-chev', 'aria-hidden': 'true' }, '›'),
  );
}

/**
 * @param {State} state
 * @param {Node[]} rows the slots' rows, each carrying its place in `data-setting`
 * @param {Date} now
 * @returns {HTMLElement}
 */
export function renderSettings(state, rows, now) {
  const ordered = rows
    .map((node, i) => ({ node, i }))
    .sort((a, b) => rank(a.node) - rank(b.node) || a.i - b.i)
    .map((x) => x.node);
  for (const node of rows) dayInKeyRow(node);
  const hasFace = rows.some((node) => placeOf(node) === 'face-id');
  if (!hasFace && switchOffered(state)) ordered.unshift(fallbackRow());

  const line = statusLine(state, now);
  return h(
    'div',
    { class: 'list', 'data-screen': 'settings' },
    h(
      'header',
      { class: 'list-head' },
      h('a', { class: 'back role-text', href: '#/' }, 'Home'),
      h('h1', { class: 'list-title' }, SETTINGS),
    ),
    ordered.length > 0 ? h('h2', { class: 'section-title' }, SECTION_ANSWERING) : null,
    ordered.length > 0 ? h('div', { class: 'card rows' }, ...ordered) : null,
    lockRow(),
    line === null ? null : h('h2', { class: 'section-title' }, SECTION_ABOUT),
    line === null ? null : h('div', { class: 'card rows' }, h('p', { class: 'role-row build-row' + (line.stale ? ' stale' : '') }, line.text)),
  );
}
