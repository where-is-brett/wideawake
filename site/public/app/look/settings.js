// @ts-check
// A look's Settings: today's page with the choice of the look, the Mac and the tokens added. It is drawn under today's
// stylesheet too, so its classes are today's, but for two that base.css alone knows. What it says of a tap is kept here,
// not in the page, so a page drawn anew says it again.
import { h } from '../h.js';
import { route } from '../router.js';
import { macLine } from '../view-home.js';
import { SECTION_ABOUT, renderSettings } from '../view-settings.js';
import { tokensFigure } from './home.js';

/** @typedef {import('../model.js').State} State */
/** @typedef {import('../router.js').LookContext} LookContext */
/** @typedef {{ id: string, name: string }} Name */
/** @typedef {{ names: readonly Name[], worn: () => string | null, pick: (id: string) => Promise<boolean> }} Choosing */

/** The id of the look that is loading, or null. @type {string | null} */
let loading = null;
/** What is said of a look that did not load, or nothing. */
let failure = '';
/** Counts the taps and the leavings: only the latest tap's outcome is told. */
let latest = 0;
/** Brings the Look section drawn last up to what is kept here. */
let paint = () => {};

function left() {
  if (route(location.hash).screen === 'settings') return;
  loading = null;
  failure = '';
  latest += 1;
  window.removeEventListener('hashchange', left);
}

/** @param {Choosing} choosing @param {Name} look */
async function choose({ names, worn, pick }, { id, name }) {
  if (worn() === id) return;
  const mine = ++latest;
  loading = id;
  failure = '';
  window.addEventListener('hashchange', left);
  paint();
  const changed = await pick(id);
  if (mine !== latest) return;
  loading = null;
  // False with the look worn all the same is no failure.
  if (!changed && worn() !== id) {
    const stays = names.find((n) => n.id === worn());
    failure = `${name} could not be loaded.` + (stays ? ` ${stays.name} stays.` : '');
  }
  paint();
}

/** What ends a look's row: "Loading", the tick, or nothing. @param {boolean} waiting @param {boolean} on */
function mark(waiting, on) {
  if (waiting) return h('span', { class: 'row-value' }, 'Loading');
  return on ? h('span', { class: 'row-value', 'aria-hidden': 'true' }, '✓') : null;
}

/** @param {Choosing} choosing @param {Name} look */
function lookRow(choosing, look) {
  // A button centres its words: the empty label takes the room between them.
  const button = h(
    'button',
    { type: 'button', class: 'role-text w-100', 'data-look-choice': look.id },
    h('span', null, look.name),
    h('span', { class: 'row-label', 'aria-hidden': 'true' }),
  );
  button.addEventListener('click', () => void choose(choosing, look));
  return button;
}

/** The look whose button has the focus, or null. */
const focusedLook = () => document.activeElement?.getAttribute('data-look-choice') ?? null;

/**
 * Gives the focus to the button of the same look, once the new page has taken the old one's place.
 * @param {HTMLElement[]} buttons @param {string} id
 */
function focusAgain(buttons, id) {
  queueMicrotask(() => {
    const active = document.activeElement;
    if (active !== null && active !== document.body && active.isConnected) return;
    buttons.find((b) => b.getAttribute('data-look-choice') === id)?.focus({ preventScroll: true });
  });
}

/** The heading, the rows and the line for a failure. @param {Choosing} choosing @returns {HTMLElement[]} */
function lookSection(choosing) {
  const buttons = choosing.names.map((look) => lookRow(choosing, look));
  const line = h('p', { class: 'status plain-said', role: 'status' });
  // Changed in place, so the focus stays and the line that stands is the one a phone speaks.
  paint = () => {
    for (const button of buttons) {
      const id = button.getAttribute('data-look-choice');
      const on = choosing.worn() === id;
      button.setAttribute('aria-pressed', String(on));
      button.querySelector('.row-value')?.remove();
      // Once the tapped look is worn there is nothing left to wait for.
      const end = mark(loading === id && !on, on);
      if (end !== null) button.append(end);
    }
    line.textContent = failure;
  };
  paint();
  const held = focusedLook();
  if (held !== null) focusAgain(buttons, held);
  // Each button stands in a row, as the Lock button does.
  const rows = buttons.map((button) => h('div', { class: 'role-row plain-choice' }, button));
  return [h('h2', { class: 'section-title' }, 'Look'), h('div', { class: 'card rows' }, ...rows), line];
}

/** @param {string} title @param {HTMLElement} row @returns {HTMLElement[]} */
const section = (title, row) => [h('h2', { class: 'section-title' }, title), h('div', { class: 'card rows' }, row)];

/** @param {State} state @param {Date} now */
function macSection(state, now) {
  const mac = macLine(state, now);
  if (mac === null) return [];
  return section('This Mac', h('p', { class: 'role-row' }, mac.marked ? h('strong', null, mac.text) : mac.text));
}

/** @param {State} state @param {Date} now */
function tokensSection(state, now) {
  const figure = h('span', { class: 'row-value' }, tokensFigure(state, now));
  return section('Tokens', h('a', { class: 'role-row', href: '#/tokens' }, h('span', { class: 'row-label' }, 'This week'), figure));
}

/**
 * The look's Settings screen. With fewer than two names there is nothing to choose, and no Look section.
 * `pick` changes to a look and says whether it could; it never throws.
 * @param {Choosing} choosing
 */
export function settingsScreen(choosing) {
  return (/** @type {State} */ state, /** @type {LookContext} */ ctx) => {
    const page = renderSettings(state, ctx.rows, ctx.now);
    if (choosing.names.length > 1) page.querySelector('header')?.after(...lookSection(choosing));
    const about = [...page.querySelectorAll(':scope > h2')].find((x) => x.textContent === SECTION_ABOUT) ?? null;
    for (const node of [...macSection(state, ctx.now), ...tokensSection(state, ctx.now)]) page.insertBefore(node, about);
    return page;
  };
}
