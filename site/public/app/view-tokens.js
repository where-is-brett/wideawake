// @ts-check
// Tokens: the allowance, then what was used by model, by day and by where the work ran. No money figure.
// Bar sizes are classes in whole percents (w-N, ht-N): the page sets no style attributes.
import { h } from './h.js';
import { dateText, formatCount, tokensModel } from './model.js';

/** @typedef {import('./model.js').State} State */

/** @param {number} p */
const bar = (p) => 'w-' + Math.min(100, Math.max(0, Math.round(p)));

/** @param {string} title @param {...(Node | null)} body */
const panel = (title, ...body) => h('section', { class: 'card tokens-panel' }, h('h2', { class: 'panel-title' }, title), ...body);

/** " · as of 7 Dec 2026, 14:05" in the phone's local time, always with the date; empty for a time it cannot read. @param {string | undefined} iso */
const asOf = (iso) => {
  const d = new Date(iso ?? '');
  if (Number.isNaN(d.getTime())) return '';
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return ` · as of ${dateText(d)}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** @param {State} state */
export function renderTokens(state) {
  const back = h('a', { class: 'back', href: '#/' }, 'Home');
  const head = h('header', { class: 'list-head page-head' }, h('h1', { class: 'list-title' }, 'Tokens'));
  if (!state.display) return h('section', { class: 'card', 'data-screen': 'tokens' }, back, h('p', null, 'Nothing here yet.'));
  const m = tokensModel(state);
  if (!m) return h('div', { class: 'tokens', 'data-screen': 'tokens' }, back, head, h('section', { class: 'card' }, h('p', null, 'No figures yet.')));

  const allowance = h(
    'section',
    { class: 'card allowance' },
    ...(m.allowance === null
      ? [h('p', { class: 'allowance-none' }, 'Allowance unavailable')]
      : [
          h('p', { class: 'allowance-line' }, `${m.allowance}% of the week${asOf(state.display.usage?.allowance?.at)}`),
          h('div', { class: 'bar-track', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.min(100, m.allowance), 'aria-label': 'Allowance used' }, h('span', { class: `bar-fill ${bar(m.allowance)}` })),
        ]),
  );

  const legend = h(
    'p',
    { class: 'legend' },
    h('span', { class: 'key key-input' }, 'Input'),
    h('span', { class: 'key key-cached' }, 'Cached'),
    h('span', { class: 'key key-output' }, 'Output'),
  );

  /** @param {{ label: string, input: number, cached: number, output: number, length: number, parts: number[] }} r */
  const modelRow = (r) =>
    h(
      'div',
      { class: 'model-row', 'data-model': r.label },
      h('span', { class: 'model-name' }, r.label),
      h(
        'div',
        { class: 'stack-track' },
        h(
          'div',
          { class: `stacked ${bar(r.length)}` },
          h('span', { class: `seg seg-input ${bar(r.parts[0] ?? 0)}` }),
          h('span', { class: `seg seg-cached ${bar(r.parts[1] ?? 0)}` }),
          h('span', { class: `seg seg-output ${bar(r.parts[2] ?? 0)}` }),
        ),
      ),
      h(
        'p',
        { class: 'model-nums' },
        h('span', { class: 'num num-input' }, formatCount(r.input)),
        h('span', { class: 'num num-cached' }, formatCount(r.cached)),
        h('span', { class: 'num num-output' }, formatCount(r.output)),
      ),
    );

  const byModel = panel('By model', legend, m.models.length ? h('div', { class: 'model-rows' }, ...m.models.map(modelRow)) : h('p', { class: 'muted' }, 'No figures yet.'));

  const byDay = panel(
    'Output by day',
    h(
      'div',
      { class: 'days' },
      ...m.days.map((d) =>
        h(
          'div',
          { class: 'day', 'data-output': String(d.output), ...(d.known ? {} : { 'data-known': 'false' }) },
          h('span', { class: 'day-value' }, d.output > 0 ? formatCount(d.output) : ''),
          h('span', { class: 'day-col' }, h('span', { class: `day-fill ht-${d.height}` })),
          h('span', { class: 'day-name' }, d.name),
        ),
      ),
    ),
  );

  const byPlace = panel(
    'Output by where the work ran',
    m.places.length
      ? h(
          'div',
          { class: 'place-rows' },
          ...m.places.map((p) =>
            h(
              'div',
              { class: 'place-row', 'data-place': p.label },
              h('span', { class: 'place-line' }, h('span', { class: 'place-name' }, p.label), h('span', { class: 'place-out' }, formatCount(p.output))),
              h('div', { class: 'bar-track thin' }, h('span', { class: `bar-fill ${bar(p.length)}` })),
            ),
          ),
        )
      : h('p', { class: 'muted' }, 'No figures yet.'),
  );

  return h('div', { class: 'tokens', 'data-screen': 'tokens' }, back, head, allowance, byModel, byDay, byPlace);
}
