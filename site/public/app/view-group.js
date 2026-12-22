// @ts-check
// One group: where it is, what it is doing, what is new, and what waits on the reader.
import { backLink, h } from './h.js';
import { groupModel, newVersionIds, repliesOf, reworkedRows } from './model.js';
import { listRow, reworkedRow } from './view-list.js';
import { track } from './view-home.js';
import { plainLong } from './text.js';
import { NEEDS_YOU, isAnswered } from './view-run.js';

/** @typedef {import('./model.js').State} State */

/** @param {State} state @param {string | null} id */
export function renderGroup(state, id) {
  if (!state.display) return h('section', { class: 'card', 'data-screen': 'group' }, backLink('#/', 'Home'), h('p', null, 'Nothing here yet.'));
  const m = id === null ? null : groupModel(state, id);
  const back = h('a', { class: 'back', href: '#/' }, 'Home');
  if (!m) return h('div', { class: 'group-page', 'data-screen': 'group' }, back, h('section', { class: 'card' }, h('p', null, 'Nothing here.')));

  const replies = repliesOf(state);
  // A row the principal has answered leaves, as on the list.
  const items = m.items.filter((it) => !isAnswered(state, it.id));
  const newVersions = newVersionIds(state.display);
  const { afterItem, tail } = reworkedRows(state.display, m.id);
  // The Replaced rows of a head whose own row is not drawn join the end of the tail.
  const drawn = new Set(items.map((it) => it.id));
  const orphans = [...afterItem].filter(([head]) => !drawn.has(head)).flatMap(([, rows]) => rows);
  const tailRows = [...tail, ...orphans].map((e) => reworkedRow(e, state));
  const info = [
    m.working ? h('p', { class: 'working-line' }, plainLong(m.working)) : null,
    !['', 'nothing'].includes(m.waitsOn.trim().toLowerCase()) ? h('p', { class: 'waits-on' }, h('span', { class: 'label' }, 'Waits on '), plainLong(m.waitsOn)) : null,
  ].filter(Boolean);

  return h(
    'div',
    { class: 'group-page', 'data-screen': 'group', 'data-group': m.id },
    back,
    h(
      'section',
      { class: m.stages.length > 0 || info.length > 0 ? 'card group-summary' : 'group-summary solo' },
      h('span', { class: 'capsule' }, m.name),
      m.stages.length > 0 ? track(m) : null,
      ...info,
    ),
    items.length === 0 && m.news.length === 0 && tailRows.length === 0 ? h('p', { class: 'group-empty' }, 'Nothing waits on you here, and nothing new.') : null,
    m.news.length > 0
      ? h(
          'section',
          { class: 'group-news' },
          h('h2', { class: 'section-title' }, 'News'),
          h(
            'ul',
            { class: 'card rows news-list' },
            ...m.news.map((n) =>
              h(
                'li',
                { class: 'news-line' },
                n.isNew ? h('span', { class: 'dot', role: 'img', 'aria-label': 'New' }) : null,
                h('span', { class: 'news-text' }, plainLong(n.text)),
                h('span', { class: 'news-day' }, n.day),
              ),
            ),
          ),
        )
      : null,
    items.length > 0
      ? h(
          'section',
          { class: 'group-waiting' },
          h('h2', { class: 'section-title' }, NEEDS_YOU),
          h(
            'div',
            { class: 'card rows' },
            ...items.flatMap((it) => [listRow(it, replies, new Set(), newVersions), ...(afterItem.get(it.id) ?? []).map((e) => reworkedRow(e, state))]),
            ...tailRows,
          ),
          h('a', { class: 'start run-start', href: '#/run/' + encodeURIComponent(m.id) }, 'Start a run of these'),
        )
      : tailRows.length > 0
      ? h('section', { class: 'group-reworked' }, h('div', { class: 'card rows' }, ...tailRows))
      : null,
  );
}
