// @ts-check
// The plain home of a look: the day, top to bottom. Text goes in as text, through h() only.
import { h } from '../h.js';
import { dateText, holdsOf, runOrder, tokensModel } from '../model.js';
import { ALL_ANSWERED, GROUPS_TITLE, NEEDS_YOU, heldWords, setHomeRefresh } from '../view-run.js';
import { macLine, pendingWords } from '../view-home.js';
import { staleEl } from '../view-status.js';
import { heavyHomeSection } from '../view-heavy.js';
import { SETTINGS } from '../view-settings.js';
import { dayOf, goalView } from './day.js';
import { goalBar } from './bar.js';

/** @typedef {import('../model.js').State} State */
/** @typedef {import('../router.js').LookContext} LookContext */
/** @typedef {import('./day.js').Day} Day */

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** @param {number} n */
const decisions = (n) => `${n} ${n === 1 ? 'decision' : 'decisions'}`;

/** The held and on-their-way words, each only when there are some. @param {{ held: number, sending: number, checking: number }} w */
const aside = (w) => [w.held > 0 ? heldWords(w.held) : '', pendingWords(w.sending, w.checking)].filter((x) => x !== '');

/** One row: a name, and its figure at the other end. @param {string} href @param {(Node | string | null)[]} name @param {string} [figure] */
function row(href, name, figure = '') {
  return h(
    'a',
    { class: 'plain-row', href },
    h('span', { class: 'plain-name' }, ...name),
    figure === '' ? null : h('span', { class: 'plain-figure' }, figure),
  );
}

/** @param {Node[]} rows */
const rowsCard = (...rows) => h('div', { class: 'card rows plain-links' }, ...rows);

/** The goal as a way to the plan. @param {import('./day.js').GoalView} goal */
export const goalPart = (goal) => goalBar(goal, { link: true });

/**
 * What a home gives notice of, each null when there is nothing to say. The Mac's line is given marked or not.
 * @param {State} state @param {Pick<Day, 'failed'>} day @param {Date} now
 */
export function noticeParts(state, day, now) {
  const mac = macLine(state, now);
  return {
    stale: staleEl(state, now),
    mac: mac === null ? null : h('p', { class: 'status mac-line' }, mac.marked ? h('strong', null, mac.text) : mac.text),
    heavy: /** @type {HTMLElement | null} */ (heavyHomeSection(state)),
    failed: day.failed === null ? null : h('a', { class: 'run-attention plain-attention', href: day.failed.href }, `${day.failed.count} not delivered`),
  };
}

/** @param {Pick<Day, 'count' | 'first'>} day */
export function needsSection(day) {
  const { count, first } = day;
  const open = count.left + count.held > 0;
  const quiet = !open && count.sending === 0 && count.checking === 0;
  const more = aside(count).join(' · ');
  return h(
    'section',
    null,
    h('h2', { class: 'section-title' }, NEEDS_YOU),
    h(
      'div',
      { class: 'card plain-needs' },
      quiet
        ? h('p', { class: 'plain-clear' }, 'Nothing waiting')
        : h(
            'a',
            { class: 'plain-count', href: '#/list' },
            h('span', { class: 'plain-number' }, decisions(count.left)),
            more === '' ? null : h('span', { class: 'plain-note' }, more),
          ),
      first === null
        ? null
        : h('a', { class: 'plain-first', href: first.href }, h('span', { class: 'capsule' }, first.area), h('span', { class: 'plain-question' }, first.question)),
      open ? h('a', { class: 'button plain-start', href: '#/run' }, 'Start') : null,
    ),
  );
}

/** @param {State} state @param {Day} day */
function areasSection(state, day) {
  if (day.areas.length === 0) return null;
  const display = /** @type {NonNullable<State['display']>} */ (state.display);
  const holds = holdsOf(state);
  return h(
    'section',
    null,
    h('h2', { class: 'section-title' }, GROUPS_TITLE),
    h(
      'div',
      { class: 'card rows' },
      ...day.areas.map((a) => {
        // An area with nothing waiting shows its name alone; one whose answers are all recorded says so.
        const parts = a.left + a.held > 0 ? [decisions(a.left), ...aside(a)] : aside(a);
        const figure = runOrder(display, a.id, holds).length === 0 ? '' : parts.join(' · ') || ALL_ANSWERED;
        return row(a.href, [a.name, a.fresh ? h('span', { class: 'dot', role: 'img', 'aria-label': 'New' }) : null], figure);
      }),
    ),
  );
}

const settingsRow = () => row('#/settings', [SETTINGS]);

/** The week's tokens in a word: the share of the allowance used, or why there is none. @param {State} state @param {Date} now */
export function tokensFigure(state, now) {
  const allowance = state.display ? dayOf(state, now).allowance : null;
  if (allowance !== null) return `${allowance}%`;
  return tokensModel(state) === null ? 'No figures yet' : 'Unavailable';
}

/** @param {State} state @param {LookContext} ctx @param {string} [line] @returns {(Node | null)[]} */
function parts(state, ctx, line) {
  const said = line === undefined ? null : h('p', { class: 'status' }, line);
  if (!state.display) return [said, h('section', { class: 'card' }, h('p', null, 'Nothing here yet.')), rowsCard(settingsRow())];
  const day = dayOf(state, ctx.now);
  const notices = noticeParts(state, day, ctx.now);
  return [
    h('header', { class: 'plain-head' }, h('h1', { class: 'plain-date' }, `${DAYS[ctx.now.getDay()]} ${dateText(ctx.now)}`)),
    said,
    notices.stale,
    notices.mac,
    notices.heavy,
    goalPart(goalView(state)),
    needsSection(day),
    // It comes and goes, so never above Start, which it would push away under a finger.
    notices.failed,
    areasSection(state, day),
    rowsCard(
      row('#/decided', ['Decided for you'], day.decidedNew > 0 ? `${day.decidedNew} new` : 'Nothing new'),
      row('#/tokens', ['Tokens'], tokensFigure(state, ctx.now)),
      ...ctx.entries,
      settingsRow(),
    ),
  ];
}

/**
 * Runs `draw`, which gives the root that holds the links afterwards, and puts the focus back on the link of the same
 * address. Two links may lead to one place: it is the one at the same position among them.
 * @param {HTMLElement} root @param {() => HTMLElement} draw
 */
export function keepingFocus(root, draw) {
  const active = document.activeElement;
  const at = active !== null && root.contains(active) ? active.getAttribute('href') : null;
  const same = (/** @type {HTMLElement} */ r) => [...r.querySelectorAll('a')].filter((a) => a.getAttribute('href') === at);
  const nth = at === null ? -1 : same(root).indexOf(/** @type {HTMLAnchorElement} */ (active));
  const after = draw();
  if (at === null) return;
  const again = same(after);
  (again[nth] ?? again[0])?.focus({ preventScroll: true });
}

/**
 * The plain home as a screen that stays on the page: `update` draws its parts again in the same root, and so does a hold
 * change, with the newest state and context. After `leave` a hold change does nothing. `line`, when given, stands under
 * the head on every draw.
 * @param {State} state @param {LookContext} ctx @param {string} [line]
 * @returns {import('../router.js').Mounted & { node: HTMLElement }}
 */
export function mountedHome(state, ctx, line) {
  const root = h('div', { class: 'plain-home', 'data-screen': 'home' });
  let newest = { state, ctx };
  let left = false;
  const draw = () => root.replaceChildren(.../** @type {Node[]} */ (parts(newest.state, newest.ctx, line).filter((x) => x !== null)));
  const redraw = () =>
    keepingFocus(root, () => {
      draw();
      return root;
    });
  draw();
  setHomeRefresh(() => {
    if (!left && root.isConnected) redraw();
  });
  return {
    node: root,
    update: (next, nextCtx) => {
      newest = { state: next, ctx: nextCtx };
      redraw();
    },
    leave: () => {
      left = true;
    },
  };
}

/** @param {State} state @param {LookContext} ctx @returns {HTMLElement} */
export function plainHome(state, ctx) {
  return mountedHome(state, ctx).node;
}
