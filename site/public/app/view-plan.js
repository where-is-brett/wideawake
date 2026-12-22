// @ts-check
// Plan: what is being built now, what is next, what is later. Drawn only from the display's plan block; no style attributes.
import { h } from './h.js';

/** @typedef {import('./model.js').State} State */

/**
 * The display's plan block when it is an object that is not an array, else null.
 * @param {State} state @returns {any}
 */
export function planOf(state) {
  const plan = /** @type {any} */ (state?.display)?.plan;
  return plan !== null && typeof plan === 'object' && !Array.isArray(plan) ? plan : null;
}

/** The bar width class in whole percents. Called only with total > 0. @param {number} done @param {number} total */
export function planWidth(done, total) {
  return 'w-' + Math.floor((done * 100) / total);
}

/** @param {any} now */
const counted = (now) => now !== null && typeof now === 'object' && Number(now.total) > 0;

/** The shown count: done clamped to 0..total. Called only when counted. @param {any} now */
const shown = (now) => {
  const total = Number(now.total);
  return { total, done: Math.min(total, Math.max(0, Number(now.done) || 0)) };
};

/** The Home entry, or null when there is no plan. @param {State} state @returns {HTMLElement | null} */
export function planEntry(state) {
  const plan = planOf(state);
  if (plan === null) return null;
  const now = plan.now;
  const note = counted(now) ? `${shown(now).done} of ${shown(now).total}` : null;
  const quiet = now !== null && typeof now === 'object' ? 'Not counted yet' : 'Nothing now';
  return h(
    'a',
    { class: 'card entry plan-entry', href: '#/plan' },
    h('span', { class: 'entry-label' }, 'Plan'),
    note ? h('span', { class: 'entry-note' }, note) : h('span', { class: 'entry-quiet' }, quiet),
  );
}

/** @param {any} now */
function nowCard(now) {
  if (now === null || typeof now !== 'object') {
    return h('section', { class: 'card plan-now' }, h('h2', { class: 'panel-title' }, 'Now'), h('p', { class: 'muted plan-quiet' }, 'Nothing now.'));
  }
  const title = h('p', { class: 'working-line plan-now-title' }, String(now.title ?? ''));
  if (!counted(now)) {
    return h('section', { class: 'card plan-now' }, h('h2', { class: 'panel-title' }, 'Now'), title, h('p', { class: 'muted plan-quiet' }, 'Not counted yet'));
  }
  const { done, total } = shown(now);
  return h(
    'section',
    { class: 'card plan-now' },
    h('h2', { class: 'panel-title' }, 'Now'),
    title,
    h(
      'div',
      { class: 'bar-track', role: 'progressbar', 'aria-label': 'Progress', 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': done },
      h('span', { class: `bar-fill ${planWidth(done, total)}` }),
    ),
    h('p', { class: 'muted plan-count' }, `${done} of ${total} done`),
  );
}

/** @param {State} state @returns {HTMLElement} */
export function renderPlan(state) {
  const back = h('a', { class: 'back', href: '#/' }, 'Home');
  if (!state.display) return h('section', { class: 'card', 'data-screen': 'plan' }, back, h('p', null, 'Nothing here yet.'));
  const head = h('header', { class: 'list-head page-head' }, h('h1', { class: 'list-title' }, 'Plan'));
  const plan = planOf(state);
  if (plan === null) return h('div', { class: 'group-page', 'data-screen': 'plan' }, back, head, h('section', { class: 'card' }, h('p', null, 'No plan yet.')));

  const next = Array.isArray(plan.next) ? plan.next : [];
  const later = Array.isArray(plan.later) ? plan.later : [];
  return h(
    'div',
    { class: 'group-page', 'data-screen': 'plan' },
    back,
    head,
    nowCard(plan.now),
    next.length > 0
      ? h(
          'section',
          { class: 'plan-next' },
          h('h2', { class: 'section-title' }, 'Next'),
          h(
            'div',
            { class: 'card rows' },
            h(
              'ol',
              { class: 'news-list' },
              ...next.map((/** @type {any} */ n, /** @type {number} */ i) =>
                h('li', { class: 'decided-row' }, h('span', { class: 'decided-day plan-num' }, String(i + 1)), h('span', { class: 'decided-text plan-text' }, String(n?.title ?? ''))),
              ),
            ),
          ),
        )
      : null,
    later.length > 0
      ? h(
          'section',
          { class: 'plan-later' },
          h('h2', { class: 'section-title' }, 'Later'),
          h(
            'div',
            { class: 'card rows' },
            h('ul', { class: 'news-list' }, ...later.map((/** @type {any} */ t) => h('li', { class: 'decided-row' }, h('span', { class: 'decided-text muted plan-text' }, String(t))))),
          ),
        )
      : null,
  );
}
