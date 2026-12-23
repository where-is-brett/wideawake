// @ts-check
// The one bar for the current goal. The picture is for the eye; the words, and the link's one label, say the same.
import { h } from '../h.js';
import { draw } from './draw.js';

/** @typedef {import('./day.js').GoalView} GoalView */
/** @typedef {import('./day.js').PartState} PartState */

/** Up to this many, one part each; above it, one unbroken bar. */
const MOST_PARTS = 8;
/** The stretches of an unbroken bar, in their order. @type {PartState[]} */
const ORDER = ['built', 'building', 'waits', 'todo'];
/** The least share of an unbroken bar that a stretch takes, in percent: one piece in 10,000 is still seen. */
const LEAST = 3;

/** @param {PartState} state */
const classOf = (state) => `plain-part plain-part-${state}`;

/**
 * The stretches with their shares in percent. A small one is widened to the least share, at the cost of the longest.
 * @param {[PartState, number][]} counts
 */
function shares(counts) {
  const all = counts.reduce((sum, [, n]) => sum + n, 0);
  const out = counts.filter(([, n]) => n > 0).map(([state, n]) => ({ state, share: Math.max(LEAST, (n * 100) / all) }));
  const longest = out.reduce((a, b) => (b.share > a.share ? b : a));
  longest.share -= out.reduce((sum, s) => sum + s.share, 0) - 100;
  return out;
}

/** @param {[PartState, number][]} counts */
function stretched(counts) {
  let at = 0;
  const lines = shares(counts).map(({ state, share }) => {
    const from = at;
    at += share;
    return draw('line', { class: classOf(state), x1: `${+from.toFixed(3)}%`, x2: `${+at.toFixed(3)}%`, y1: '50%', y2: '50%' });
  });
  return draw('svg', { class: 'plain-stretches' }, ...lines);
}

/** @param {PartState[]} states */
const row = (states) => h('span', { class: 'plain-parts', 'aria-hidden': 'true' }, ...states.map((s) => h('span', { class: classOf(s) })));

/** @param {Extract<GoalView, { kind: 'pieces' | 'counted' }>} goal */
function picture(goal) {
  const { total, done } = goal;
  if (total <= MOST_PARTS) {
    const states = goal.kind === 'pieces' ? goal.parts.map((p) => p.state) : Array.from({ length: Math.ceil(total) }, (_, i) => (i < done ? 'built' : 'todo'));
    return row(/** @type {PartState[]} */ (states));
  }
  return stretched(
    goal.kind === 'pieces'
      ? ORDER.map((s) => [s, goal.parts.filter((p) => p.state === s).length])
      : [['built', done], ['todo', total - done]],
  );
}

/** What is drawn under or beside the title, and what a screen reader is told after it. @param {GoalView} goal */
function wordsOf(goal) {
  if (goal.kind === 'none') return { title: goal.project, shown: '', said: '' };
  if (goal.kind === 'nothing') return { title: goal.last === null ? 'Nothing now' : `${goal.last}: done`, shown: '', said: '' };
  if (goal.kind === 'uncounted') return { title: goal.title, shown: 'Not counted yet', said: 'Not counted yet.' };
  const count = `${goal.done} of ${goal.total}`;
  if (goal.kind === 'counted') return { title: goal.title, shown: `${count} done`, said: `${count} done.` };
  const waits = goal.waiting === 0 ? '' : `${goal.waiting} ${goal.waiting === 1 ? 'waits' : 'wait'} for you`;
  const built = goal.total <= MOST_PARTS ? `${count} built` : `${count} pieces built`;
  return {
    title: goal.title,
    shown: waits === '' ? built : `${built} · ${waits}`,
    said: `${count} pieces built.${waits === '' ? '' : ` ${waits}.`}`,
  };
}

/**
 * The goal as one link to the plan, or as a plain block on the plan's own page. Null when there is nothing to say: no
 * plan and no name.
 * @param {GoalView} goal @param {{ link: boolean }} options @returns {HTMLElement | null}
 */
export function goalBar(goal, { link }) {
  const { title, shown, said } = wordsOf(goal);
  if (title.trim() === '' && goal.kind === 'none') return null;
  const inside = [
    h('span', { class: 'plain-title' }, title),
    goal.kind === 'pieces' || goal.kind === 'counted' ? picture(goal) : null,
    shown === '' ? null : h('span', { class: 'plain-note' }, shown),
  ];
  const label = [title.trim() === '' ? '' : `${title}.`, said, 'Opens the plan.'].filter((x) => x !== '').join(' ');
  return link
    ? h('a', { class: 'card plain-bar', href: '#/plan', 'aria-label': label }, ...inside)
    : h('div', { class: 'card plain-bar' }, ...inside);
}
