// @ts-check
// The list: every decision waiting, grouped; it is also the run's index.
import { backLink, h } from './h.js';
import { answersOn, chatOn, dayLabel, holdsOf, listModel, newVersionIds, repliesOf, runOrder, upFirst } from './model.js';
import { plainLong } from './text.js';
import { newVersionTag } from './view-item.js';
import { NEEDS_YOU, heldWords, isAnswered, needsYouOf, waitingOf } from './view-run.js';

/** @typedef {import('./model.js').State} State */

/**
 * One row of the list or the group page.
 * @param {{ id: string, question: string, proposal: string | null, held: boolean }} it @param {Set<string>} replies
 * @param {Set<string>} [unrecorded] the items whose answer needs the principal again; the list passes it, the group page does not
 * @param {Set<string>} [newVersions] the items that replace an earlier version
 */
export function listRow(it, replies, unrecorded = new Set(), newVersions = new Set()) {
  return h(
    'a',
    { class: 'list-row', href: '#/item/' + encodeURIComponent(it.id), 'data-item': it.id, 'data-held': it.held ? 'true' : null },
    h('span', { class: 'row-q' }, plainLong(it.question)),
    it.proposal !== null ? h('span', { class: 'row-p' }, `Recommended: ${plainLong(it.proposal)}`) : null,
    newVersions.has(it.id) ? newVersionTag() : null,
    it.held ? h('span', { class: 'held-tag' }, 'Not now') : null,
    unrecorded.has(it.id) ? h('span', { class: 'attention-tag' }, 'Not delivered') : null,
    replies.has(it.id) ? h('span', { class: 'reply-tag' }, 'Reply for you') : null,
  );
}

/**
 * A row for an earlier version of a question the principal answered "None of these": Being reworked while no new version is
 * up, Replaced once one is. It has no options and no control; with chat on it opens that item's chat.
 * @param {import('../../../format/display.ts').Reworked} entry @param {State} state
 */
export function reworkedRow(entry, state) {
  const being = entry.replacedBy === null;
  const coordinator = state.display ? state.display.vocab.coordinator : '';
  const body = [
    h('span', { class: 'reworked-tag' }, being ? 'Being reworked' : 'Replaced'),
    h('span', { class: 'row-q' }, plainLong(entry.text)),
    h('span', { class: 'reworked-line' }, being ? `You said none of these fit. ${upFirst(coordinator)} is writing a new version.` : `Earlier version. You said none of these fit, ${dayLabel(entry.day)}.`),
  ];
  const attrs = { class: 'list-row reworked-row', 'data-reworked': entry.id, 'data-state': being ? 'reworked' : 'replaced' };
  return chatOn(state) ? h('a', { ...attrs, href: '#/chat/' + encodeURIComponent(entry.id) }, ...body) : h('div', attrs, ...body);
}

/** @param {State} state */
export function renderList(state) {
  if (!state.display) return h('section', { class: 'card', 'data-screen': 'list' }, backLink('#/', 'Home'), h('p', null, 'Nothing here yet.'));
  const holds = holdsOf(state);
  // A row the principal has answered leaves (the head counts the same way); a group left with no rows goes.
  const groups = listModel(state.display, holds)
    .map((g) => ({ ...g, items: g.items.filter((it) => !isAnswered(state, it.id)) }))
    .filter((g) => g.items.length > 0);
  const replies = repliesOf(state);
  // The items whose answer needs the principal again, not answered by the run's rule.
  const unrecorded = new Set(answersOn(state) ? needsYouOf().filter((x) => !isAnswered(state, x.item)).map((x) => x.item) : []);
  const display = state.display;
  const newVersions = newVersionIds(display);
  /** @param {string} id */
  const countOf = (id) => {
    const w = waitingOf(state, runOrder(display, id, holds));
    return w.held > 0 ? `${w.left} · ${heldWords(w.held)}` : String(w.left);
  };
  const head = h('header', { class: 'list-head' }, h('a', { class: 'back', href: '#/' }, 'Home'), h('h1', { class: 'list-title' }, NEEDS_YOU));
  if (groups.length === 0) {
    return h('div', { class: 'list', 'data-screen': 'list' }, head, h('section', { class: 'card' }, h('p', null, 'Nothing waiting')));
  }
  return h(
    'div',
    { class: 'list', 'data-screen': 'list' },
    head,
    ...groups.map((g) =>
      h(
        'section',
        { class: 'list-group', 'data-group': g.group.id },
        h('div', { class: 'list-group-head' }, h('span', { class: 'capsule' }, g.group.name), h('span', { class: 'group-count' }, countOf(g.group.id))),
        h(
          'div',
          { class: 'card rows' },
          ...g.items.map((it) => listRow(it, replies, unrecorded, newVersions)),
        ),
      ),
    ),
  );
}
