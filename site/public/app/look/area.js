// @ts-check
// An area's page in a look: today's node, with its own words for the run and what was decided in that area.
import { h } from '../h.js';
import { LOOSE_ID, groupModel } from '../model.js';
import { renderGroup } from '../view-group.js';
import { setHomeRefresh } from '../view-run.js';
import { decidedRows } from './decided.js';
import { keepingFocus } from './home.js';

/** @typedef {import('../model.js').State} State */
/** @typedef {import('../router.js').LookContext} LookContext */

const MOST = 10;

/** The newest of what was decided in the area, and the way to all of it; null with nothing decided. @param {State} state @param {string} id */
function decidedHere(state, id) {
  const group = id === LOOSE_ID ? null : id;
  const rows = decidedRows(state).filter((r) => r.entry.group === group);
  if (rows.length === 0) return null;
  return h(
    'section',
    { class: 'plain-list' },
    h('h2', { class: 'section-title' }, 'Decided here'),
    h('div', { class: 'card rows' }, ...rows.slice(0, MOST).map((r) => r.node)),
    h('a', { class: 'plain-all', href: '#/decided' }, 'All decided'),
  );
}

/**
 * The page `build` gives, kept right while it is on the page: after a hold change it is built again from the same state
 * and context, and takes the old one's place where it differs.
 * @param {() => HTMLElement} build @returns {HTMLElement}
 */
export function followed(build) {
  let page = build();
  // The one place called after every hold change; whichever screen was drawn last holds it.
  setHomeRefresh(() => {
    if (!page.isConnected) return;
    const next = build();
    if (next.isEqualNode(page)) return;
    keepingFocus(page, () => {
      page.replaceWith(next);
      page = next;
      return next;
    });
  });
  return page;
}

/** @param {State} state @param {LookContext} ctx @returns {HTMLElement} */
export function areaScreen(state, ctx) {
  return followed(() => areaPage(state, ctx));
}

/** @param {State} state @param {LookContext} ctx @returns {HTMLElement} */
function areaPage(state, ctx) {
  const node = renderGroup(state, ctx.arg);
  if (ctx.arg === null || !groupModel(state, ctx.arg)) return node;
  const run = node.querySelector('.run-start');
  if (run !== null) run.textContent = 'Answer these';
  const section = decidedHere(state, ctx.arg);
  if (section !== null) node.append(section);
  return node;
}
