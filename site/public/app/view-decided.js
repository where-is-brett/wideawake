// @ts-check
// Decided for you: newest first; what was decided since the last visit is marked.
import { backLink, h } from './h.js';
import { chatOn, decidedItemModel, decidedModel, repliesOf } from './model.js';

/** @typedef {import('./model.js').State} State */

/** @param {State} state */
export function renderDecided(state) {
  if (!state.display) return h('section', { class: 'card', 'data-screen': 'decided' }, backLink('#/', 'Home'), h('p', null, 'Nothing here yet.'));
  const rows = decidedModel(state);
  const open = chatOn(state);
  const replies = repliesOf(state);
  const fresh = rows.filter((r) => r.isNew).length;
  return h(
    'div',
    { class: 'decided', 'data-screen': 'decided' },
    h('a', { class: 'back', href: '#/' }, 'Home'),
    h('header', { class: 'list-head page-head' }, h('h1', { class: 'list-title' }, 'Decided for you'), fresh > 0 ? h('span', { class: 'decided-new' }, `${fresh} new`) : null),
    rows.length === 0
      ? h('section', { class: 'card' }, h('p', null, 'Nothing decided yet.'))
      : h(
          'div',
          { class: 'card rows' },
          ...rows.map((r) =>
            h(
              open ? 'a' : 'div',
              {
                class: 'decided-row' + (r.isNew ? ' is-new' : ''),
                'data-decided': r.id,
                ...(open ? { href: '#/decided/' + encodeURIComponent(r.id) } : {}),
              },
              r.isNew ? h('span', { class: 'dot', role: 'img', 'aria-label': 'New' }) : null,
              h('span', { class: 'decided-text' }, r.text),
              replies.has(r.id) ? h('span', { class: 'reply-tag' }, 'Reply for you') : null,
              h('span', { class: 'decided-day' }, r.day),
            ),
          ),
        ),
  );
}

/** @param {State} state @param {string | null} id */
export function renderDecidedItem(state, id) {
  if (!state.display) return h('section', { class: 'card', 'data-screen': 'decided-item' }, backLink('#/decided', 'Decided for you'), h('p', null, 'Nothing here yet.'));
  const m = id === null ? null : decidedItemModel(state.display, id);
  if (!m) {
    return h('section', { class: 'card', 'data-screen': 'decided-item' }, backLink('#/decided', 'Decided for you'), h('p', null, 'That one is no longer here.'));
  }
  const sheet = h('article', { class: 'sheet', 'data-screen': 'decided-item', 'data-decided': m.id });
  sheet.append(
    h('a', { class: 'scrim', href: '#/decided', 'aria-label': 'Back to decided for you' }),
    h(
      'div',
      { class: 'sheet-body' },
      h('div', { class: 'sheet-head' }, h('span', { class: 'capsule' }, m.groupName), h('a', { class: 'close', href: '#/decided', 'aria-label': 'Close' }, 'Close')),
      h('h2', { class: 'question' }, m.text),
      h('p', { class: 'decided-when' }, `Decided for you \u00b7 ${m.day}`),
      h('p', { class: 'decided-stands' }, 'This stands unless you change it.'),
    ),
  );
  if (chatOn(state)) {
    sheet.append(h('div', { class: 'answer-bar' }, h('div', { class: 'later' }, h('a', { class: 'later-chat', href: '#/chat/' + encodeURIComponent(m.id) }, 'Chat'))));
  }
  return sheet;
}
