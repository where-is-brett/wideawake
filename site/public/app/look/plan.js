// @ts-check
// The plan page in a look: today's node, with the goal piece by piece where the display has the pieces, what waits for
// the reader before what comes next, and what is finished.
import { h } from '../h.js';
import { dayLabel, itemModel } from '../model.js';
import { isAnswered } from '../view-run.js';
import { planOf, renderPlan } from '../view-plan.js';
import { plainLong } from '../text.js';
import { goalView } from './day.js';
import { goalBar } from './bar.js';
import { said } from './decided.js';
import { followed } from './area.js';

/** @typedef {import('../model.js').State} State */
/** @typedef {import('../router.js').LookContext} LookContext */
/** @typedef {import('./day.js').Part} Part */

const WORDS = { built: 'Built', building: 'Being built', waits: 'Waits for you', todo: 'Not started' };

/** A link to a decision's card, showing its question. @param {string} href @param {string} question */
const decision = (href, question) => h('a', { class: 'plain-hold', href }, plainLong(question));

/**
 * The words and the decisions under them as one group: the list is named by the words. They are read on their own too,
 * since heard twice is better than not heard.
 * @param {string} words @param {HTMLElement[]} links @param {string} [wordsClass]
 */
const waiting = (words, links, wordsClass) => [
  h('span', { class: wordsClass }, words),
  h('ul', { class: 'plain-waiting', role: 'list', 'aria-label': words }, ...links.map((a) => h('li', null, a))),
];

/** @param {Part} part */
function piece(part) {
  const day = part.state === 'built' ? dayLabel(part.day ?? '') : '';
  return h(
    'li',
    { class: 'plain-piece' },
    h('span', { class: 'plain-title' }, part.title),
    h('span', { class: 'plain-note' }, day === '' ? WORDS[part.state] : `${WORDS[part.state]} ${day}`),
    part.area === null
      ? null
      : h('a', { class: 'plain-area', href: '#/group/' + encodeURIComponent(part.area.id) }, h('span', { class: 'capsule' }, part.area.name)),
    ...(part.holds.length === 0 ? [] : waiting('Holds up this piece:', part.holds.map((d) => decision(d.href, d.question)), 'plain-note')),
  );
}

/** The bar and the pieces take the place of today's card for the goal. @param {State} state @param {HTMLElement} node */
function drawPieces(state, node) {
  const goal = goalView(state);
  if (goal.kind !== 'pieces') return;
  node.querySelector('.plan-now')?.replaceWith(
    /** @type {HTMLElement} */ (goalBar(goal, { link: false })),
    h('ul', { class: 'card rows news-list' }, ...goal.parts.map(piece)),
  );
}

/** The decisions that what comes next waits for: each in the display and not answered on this page. @param {State} state @param {unknown} asks */
function asked(state, asks) {
  const display = /** @type {NonNullable<State['display']>} */ (state.display);
  return (Array.isArray(asks) ? [...new Set(asks)] : [])
    .filter((id) => display.items.some((i) => i.id === id) && !isAnswered(state, id))
    .map((id) => decision('#/run/' + encodeURIComponent(id), itemModel(display, id)?.question ?? ''));
}

/** Puts them first under "Next", which is made for them alone where today's page has none. @param {HTMLElement} node @param {HTMLElement[]} links */
function drawAsks(node, links) {
  if (links.length === 0) return;
  let section = node.querySelector('.plan-next');
  if (section === null) {
    section = h('section', { class: 'plan-next' }, h('h2', { class: 'section-title' }, 'Next'));
    const later = node.querySelector('.plan-later');
    if (later === null) node.append(section);
    else later.before(section);
  }
  section.querySelector('h2')?.after(h('div', { class: 'card plain-asks' }, ...waiting('What comes next waits for you', links)));
}

/** The finished goals with a title, the newest day first; null with none. @param {unknown} past */
function finished(past) {
  const day = (/** @type {any} */ e) => (typeof e.day === 'string' ? e.day : '');
  const rows = (Array.isArray(past) ? past : [])
    .filter((e) => said(e?.title) !== null)
    .sort((a, b) => day(b).localeCompare(day(a)));
  if (rows.length === 0) return null;
  return h(
    'section',
    null,
    h('h2', { class: 'section-title' }, 'Finished'),
    h(
      'div',
      { class: 'card rows' },
      h(
        'ul',
        { class: 'news-list' },
        ...rows.map((e) =>
          h(
            'li',
            { class: 'decided-row' },
            h('span', { class: 'decided-text plan-text' }, e.title),
            dayLabel(day(e)) === '' ? null : h('span', { class: 'decided-day' }, dayLabel(day(e))),
          ),
        ),
      ),
    ),
  );
}

/** @param {State} state @param {LookContext} _ctx @returns {HTMLElement} */
export function planScreen(state, _ctx) {
  return followed(() => planPage(state));
}

/** @param {State} state @returns {HTMLElement} */
function planPage(state) {
  const node = renderPlan(state);
  const plan = planOf(state);
  if (plan === null) return node;
  drawPieces(state, node);
  drawAsks(node, asked(state, plan.asks));
  const past = finished(plan.past);
  if (past !== null) node.append(past);
  return node;
}
