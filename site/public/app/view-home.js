// @ts-check
// Home and Nothing waiting. Every word the project chooses comes from the display.
import { h } from './h.js';
import { answersOn, dateText, holdsOf, homeModel, itemModel, runOrder, tokensModel } from './model.js';
import { ALL_ANSWERED, GROUPS_TITLE, NEEDS_YOU, heldWords, isAnswered, needsYouOf, setHomeRefresh, waitingOf } from './view-run.js';
import { staleEl } from './view-status.js';
import { headLine, plainLong } from './text.js';
import { SETTINGS } from './view-settings.js';
import { heavyHomeSection } from './view-heavy.js';
import { planEntry } from './view-plan.js';

/** @typedef {import('./model.js').State} State */
/** @typedef {import('./model.js').GroupCard} GroupCard */

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** @param {Date} now */
function dateLine(now) {
  return `${DAYS[now.getDay()]} ${dateText(now)}`;
}

/** @param {string} id */
function groupHref(id) {
  return '#/group/' + encodeURIComponent(id);
}

/** The track: one segment per stage, the current one marked. @param {{ stages: string[], stageIndex: number }} g */
export function track(g) {
  if (g.stages.length === 0) return null;
  return h(
    'ol',
    { class: 'track' },
    ...g.stages.map((name, i) =>
      h(
        'li',
        {
          class: 'stage' + (i < g.stageIndex ? ' done' : '') + (i === g.stageIndex ? ' current' : ''),
          'aria-current': i === g.stageIndex ? 'step' : null,
        },
        name,
      ),
    ),
  );
}

/** The word for n decisions, written once. @param {number} n */
function decisionWord(n) {
  return n === 1 ? 'decision' : 'decisions';
}

/** @param {number} n */
function decisions(n) {
  return `${n} ${decisionWord(n)}`;
}

/**
 * The parts for answers on their way: "3 sending", "1 being checked", each only when not 0.
 * @param {number} sending @param {number} checking
 */
function pendingParts(sending, checking) {
  return [sending > 0 ? `${sending} sending` : '', checking > 0 ? `${checking} being checked` : ''].filter((x) => x !== '');
}

/**
 * The words for answers on their way: the parts joined by " · ", empty when both are 0.
 * @param {number} sending @param {number} checking
 */
export function pendingWords(sending, checking) {
  return pendingParts(sending, checking).join(' · ');
}

/**
 * A group card's count, by the run's rule, as its parts.
 * @param {{ left: number, held: number, pending: number, sending: number, checking: number }} w
 */
function groupCountParts(w) {
  if (w.left === 0 && w.held === 0) return w.pending === 0 ? [ALL_ANSWERED] : pendingParts(w.sending, w.checking);
  return [decisions(w.left), ...(w.held > 0 ? [heldWords(w.held)] : []), ...(w.pending > 0 ? pendingParts(w.sending, w.checking) : [])];
}

/**
 * A group card's count drawn as parts: each its own span, which never wraps inside, with " · " between them.
 * @param {{ left: number, held: number, pending: number, sending: number, checking: number }} w @returns {Node[]}
 */
function groupCountNodes(w) {
  /** @type {Node[]} */
  const out = [];
  for (const part of groupCountParts(w)) {
    if (out.length > 0) out.push(document.createTextNode(' · '));
    out.push(h('span', { class: 'count-part' }, part));
  }
  return out;
}

/**
 * The stage names when every group that has a track uses the same ones, else null.
 * @param {GroupCard[]} groups
 */
function sharedStages(groups) {
  const lists = groups.filter((g) => g.stages.length > 0).map((g) => g.stages);
  const [first] = lists;
  if (!first || lists.some((l) => l.join('\u0000') !== first.join('\u0000'))) return null;
  return first;
}

/** At desktop width the stage names are shown once, here, above the lanes. @param {string[]} stages */
function laneHead(stages) {
  return h('ol', { class: 'lane-head', 'aria-hidden': 'true' }, ...stages.map((name) => h('li', { class: 'lane-stage' }, name)));
}

/** @param {GroupCard} g @param {boolean} dot @param {Node[]} countParts */
function needsCard(g, dot, countParts) {
  const line = headLine(g.working);
  return h(
    'a',
    { class: 'card group-card', href: groupHref(g.id), 'data-group': g.id },
    h(
      'span',
      { class: 'group-head' },
      h('span', { class: 'group-name' }, h('span', { class: 'capsule' }, g.name), dot ? h('span', { class: 'dot', role: 'img', 'aria-label': 'New' }) : null),
      h('span', { class: 'group-count' }, ...countParts),
    ),
    track(g),
    line ? h('span', { class: 'working', title: plainLong(g.working) }, line) : null,
  );
}

/** @param {GroupCard} g @param {boolean} dot */
function movingRow(g, dot) {
  const line = headLine(g.working);
  const n = g.stages.length;
  const k = g.stageIndex < 0 ? 0 : g.stageIndex + 1;
  const pct = n > 0 ? Math.round(((k / n) * 100) / 5) * 5 : 0;
  return h(
    'a',
    { class: 'group-row', href: groupHref(g.id), 'data-group': g.id },
    h('span', { class: `ring ring-${pct}`, 'data-ring': `${k}/${n}`, 'aria-hidden': 'true' }),
    h(
      'span',
      { class: 'row-main' },
      h('span', { class: 'row-name' }, g.name, dot ? h('span', { class: 'dot', role: 'img', 'aria-label': 'New' }) : null),
      line ? h('span', { class: 'working', title: plainLong(g.working) }, line) : null,
    ),
    track(g),
    g.stage ? h('span', { class: 'stage-pill' }, g.stage) : null,
  );
}

/** @param {string} label @param {string} href @param {string | null} note @param {string} quiet what to say when there is no note */
function entry(label, href, note, quiet) {
  return h(
    'a',
    { class: 'card entry', href },
    h('span', { class: 'entry-label' }, label),
    note ? h('span', { class: 'entry-note' }, note) : h('span', { class: 'entry-quiet' }, quiet),
  );
}

/** The order line and Start, drawn together or not at all. @returns {HTMLElement[]} */
function startParts() {
  return [h('span', { class: 'hero-sub' }, 'most blocking first'), h('a', { class: 'start', href: '#/run' }, 'Start')];
}

/** The last thing on Home: one row to Settings. */
function settingsGroup() {
  return h(
    'div',
    { class: 'card rows' },
    h(
      'a',
      { class: 'role-row settings-entry', href: '#/settings' },
      h('span', { class: 'row-label' }, SETTINGS),
      h('span', { class: 'row-chev', 'aria-hidden': 'true' }, '›'),
    ),
  );
}

/** How old the Mac's last sign can be before the line is marked. */
const MAC_STALE_MS = 180000;

/** "14:05" in local time. @param {Date} d */
const clock = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/**
 * The Mac line's words and whether it is marked, or null when there is nothing to draw. It moves with the clock as well
 * as the state, so a redraw is due when it changes even if the state has not. Marked when it is stale or the wake is
 * off, unloaded or missing; the stale wording wins when both apply. Nothing without a `mac`.
 * @param {State} state @param {Date} now @returns {{ text: string, marked: boolean } | null}
 */
export function macLine(state, now) {
  const mac = state?.mac;
  if (mac === null || mac === undefined || typeof mac !== 'object') return null;
  const seen = new Date(mac.seenAt);
  if (Number.isNaN(seen.getTime())) return null;
  const age = now.getTime() - seen.getTime();
  const down = mac.wake === 'off' || mac.wake === 'unloaded' || mac.wake === 'missing';
  const stale = age > MAC_STALE_MS;
  const words = stale
    ? `not seen since ${clock(seen)} — ${Math.floor(age / 60000)} min`
    : `seen ${clock(seen)} · wake ${mac.wake}${down ? ': the lead is not told of new items' : ''}`;
  return { text: `Mac ${words}`, marked: stale || down };
}

/** The Mac line as drawn. @param {State} state @param {Date} now @returns {HTMLElement | null} */
function macEl(state, now) {
  const line = macLine(state, now);
  if (line === null) return null;
  // Marked is bold, as the stale line is, with no style of its own.
  return h('p', { class: 'status mac-line' + (line.marked ? ' marked' : '') }, line.marked ? h('strong', null, line.text) : line.text);
}

/** @param {State} state @param {Date} now @param {Node[]} [homeEntries] the slots' entries, drawn after Tokens */
export function renderHome(state, now, homeEntries = []) {
  const display = state.display;
  if (!display) {
    return h('div', { class: 'home', 'data-screen': 'home' }, h('section', { class: 'card' }, h('p', null, 'Nothing here yet.')), settingsGroup());
  }
  const m = homeModel(state, now);
  const holds = holdsOf(state);
  const order = runOrder(display, null, holds);
  const w = waitingOf(state, order);
  const pendingLine = pendingWords(w.sending + w.away, w.checking);
  const quiet = w.left === 0 && w.held === 0 && w.pending === 0 && w.away === 0;

  const first = w.left + w.held > 0 ? order.find((x) => !isAnswered(state, x)) : undefined;
  const firstItem = first ? itemModel(display, first) : null;
  const stackSize = Math.min(3, w.left + w.held);

  // The answers that need the principal again, in the full run and not answered by the run's rule (`isAnswered`: listed
  // live, or answered by this page just now): the control leads to the oldest.
  const attention = attentionOf(state, order);

  const hero = quiet
    ? h(
        'section',
        { class: 'hero quiet' },
        h('span', { class: 'hero-label' }, NEEDS_YOU),
        h('p', { class: 'hero-clear' }, 'Nothing waiting'),
      )
    : h(
        'section',
        { class: 'hero' },
        h(
          'div',
          { class: 'hero-main' },
          h('span', { class: 'hero-label' }, NEEDS_YOU),
          h(
            'a',
            { class: 'hero-count', href: '#/list' },
            h('span', { class: 'hero-num' }, w.left),
            ` ${decisionWord(w.left)}`,
          ),
          // The order line is drawn only beside Start: with nothing to start, it describes an order of nothing.
          ...(w.left + w.held > 0 ? startParts() : []),
          // The lines that come and go live below Start, so Start keeps its place.
          h(
            'div',
            { class: 'hero-status' },
            w.held > 0 ? h('span', { class: 'hero-held' }, heldWords(w.held)) : null,
            pendingLine !== '' ? h('span', { class: 'hero-pending tone-neutral' }, pendingLine) : null,
            attention,
          ),
        ),
        firstItem
          ? h(
              'div',
              { class: 'stack' },
              ...Array.from({ length: stackSize }, (_, i) =>
                i === 0
                  ? h(
                      'div',
                      { class: 'stack-card first' },
                      h('span', { class: 'capsule' }, firstItem.groupName),
                      h('p', { class: 'stack-question' }, plainLong(firstItem.question)),
                    )
                  : h('div', { class: 'stack-card peek', 'aria-hidden': 'true' }),
              ),
            )
          : null,
      );

  const entries = h(
    'div',
    { class: 'entries' },
    entry('Decided for you', '#/decided', m.decidedNew > 0 ? `${m.decidedNew} new` : null, 'Nothing new'),
    // The quiet line says what #/tokens shows: its figures without an allowance, or none at all.
    entry('Tokens', '#/tokens', m.allowance === null ? null : `${m.allowance}%`, tokensModel(state) === null ? 'No figures yet' : 'Unavailable'),
    ...homeEntries,
    planEntry(state),
  );

  const stages = sharedStages([...m.needs, ...m.moving]);
  const lead = quiet ? 'moving' : m.needs.length ? 'needs' : 'moving';
  const head = () => (stages ? laneHead(stages) : null);

  const needs = m.needs.length
    ? h(
        'section',
        { class: 'needs' },
        h('h2', { class: 'section-title' }, GROUPS_TITLE),
        lead === 'needs' ? head() : null,
        h('div', { class: 'groups' }, ...m.needs.map((g) => needsCard(g, m.newsDot.has(g.id), groupCountNodes(waitingOf(state, runOrder(display, g.id, holds)))))),
      )
    : null;

  const moving = m.moving.length
    ? h(
        'section',
        { class: 'moving' },
        h('h2', { class: 'section-title' }, 'Moving without you'),
        lead === 'moving' ? head() : null,
        h('div', { class: 'card rows' }, ...m.moving.map((g) => movingRow(g, m.newsDot.has(g.id)))),
      )
    : null;

  const root = h(
    'div',
    { class: 'home' + (quiet ? ' is-quiet' : '') + (stages ? ' shared-stages' : ''), 'data-screen': 'home' },
    h('header', { class: 'home-head' }, h('span', { class: 'home-date' }, dateLine(now))),
    staleEl(state, now),
    macEl(state, now),
    heavyHomeSection(state),
    hero,
    entries,
    ...(quiet ? [moving, needs] : [needs, moving]),
    settingsGroup(),
  );
  setHomeRefresh(() => refreshHome(root, hero, state, display));
  return root;
}

/**
 * Home's "k not delivered" link: the answers that need the principal again, in the full run and not answered by the run's rule
 * (`isAnswered`: listed live, or answered by this page just now); it leads to the oldest. Null with none.
 * @param {State} state @param {string[]} order @returns {HTMLElement | null}
 */
function attentionOf(state, order) {
  if (!answersOn(state)) return null;
  /** @type {Map<string, number>} */
  const need = new Map();
  for (const x of needsYouOf()) if (!need.has(x.item) || x.at < /** @type {number} */ (need.get(x.item))) need.set(x.item, x.at);
  const hit = order.filter((x) => need.has(x) && !isAnswered(state, x));
  if (hit.length === 0) return null;
  let oldest = /** @type {string} */ (hit[0]);
  for (const x of hit) if (/** @type {number} */ (need.get(x)) < /** @type {number} */ (need.get(oldest))) oldest = x;
  return h('a', { class: 'run-attention', href: '#/run/' + encodeURIComponent(oldest) }, `${hit.length} not delivered`);
}

/**
 * Rewrites the drawn Home's figures in place while its hero is on screen: the count, the held and pending lines, Start
 * with its order line, and each group card's count. The stack and the quiet form wait for the next draw.
 * @param {HTMLElement} root @param {HTMLElement} hero @param {State} state @param {NonNullable<State['display']>} display
 */
function refreshHome(root, hero, state, display) {
  if (!hero.isConnected) return;
  const holds = holdsOf(state);
  const w = waitingOf(state, runOrder(display, null, holds));
  const num = hero.querySelector('.hero-num');
  const countEl = hero.querySelector('.hero-count');
  const main = hero.querySelector('.hero-main');
  const status = hero.querySelector('.hero-status');
  if (num !== null && countEl !== null && main !== null && status !== null) {
    num.textContent = String(w.left);
    const word = num.nextSibling;
    if (word !== null) word.textContent = ` ${decisionWord(w.left)}`;
    // The lines that come and go land in the status area, in order: held, pending, not delivered; never above Start.
    let held = status.querySelector('.hero-held');
    if (w.held > 0) {
      if (held === null) {
        held = h('span', { class: 'hero-held' });
        status.prepend(held);
      }
      held.textContent = heldWords(w.held);
    } else held?.remove();
    const pendingLine = pendingWords(w.sending + w.away, w.checking);
    let pending = status.querySelector('.hero-pending');
    if (pendingLine !== '') {
      if (pending === null) {
        pending = h('span', { class: 'hero-pending tone-neutral' });
        const after = status.querySelector('.hero-held');
        if (after !== null) after.after(pending);
        else status.prepend(pending);
      }
      pending.textContent = pendingLine;
    } else pending?.remove();
    // The "not delivered" link, as the draw gives it: added, rewritten or taken away, last in the status area.
    const next = attentionOf(state, runOrder(display, null, holds));
    const have = status.querySelector('a.run-attention');
    if (next === null) have?.remove();
    else if (have === null) status.append(next);
    else {
      have.textContent = next.textContent;
      have.setAttribute('href', /** @type {string} */ (next.getAttribute('href')));
    }
    const start = hero.querySelector('a.start');
    const sub = hero.querySelector('.hero-sub');
    if (w.left + w.held > 0) {
      if (start === null) {
        sub?.remove();
        status.before(...startParts());
      }
    } else {
      start?.remove();
      sub?.remove();
    }
  }
  for (const card of root.querySelectorAll('.group-card[data-group]')) {
    const el = card.querySelector('.group-count');
    if (el !== null) el.replaceChildren(...groupCountNodes(waitingOf(state, runOrder(display, card.getAttribute('data-group'), holds))));
  }
}
