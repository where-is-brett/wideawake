// Test helper only: a made-up theme, seven made-up days, and a check of what every home must offer. Nothing under
// site/public names this file. Made-up values only.
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { ANSWERING_ON } from './fake-answering.ts';
import { panelOffers } from './look-offer.ts';
import { useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';
import * as kit from '../public/app/look/theme-kit.js';

// ------------------------------------------------------------------------------------------------------- the made theme

export const SPOT_NAMES = ['panel', 'goal', 'notices', 'strip'] as const;
export type SpotName = (typeof SPOT_NAMES)[number];

export type MadeOver = {
  /** A spot the theme leaves out. */
  without?: SpotName;
  /** A spot that is given as something other than an element. */
  notElement?: SpotName;
  noNode?: boolean;
  /** A spot that is made and never put into the node. */
  detached?: SpotName;
  /** A spot given as the node itself. */
  isNode?: SpotName;
  /** The second spot given as the first one's element. */
  shared?: [SpotName, SpotName];
  /** The second spot put inside the first. */
  inside?: [SpotName, SpotName];
  /** A spot that each `update` takes out of the node, or empties. */
  updateRemoves?: SpotName;
  updateEmpties?: SpotName;
  /** `leave` empties the theme's own node. */
  leaveEmpties?: boolean;
  homeThrows?: boolean;
  /** The call of `update` that throws, 1 for the first; every later one throws too. */
  updateThrowsAt?: number;
  leaveThrows?: boolean;
  /** The theme's `move`, as `useMotion` takes it. */
  move?: { move: (kind: string, node: Element) => void };
};

export type Made = {
  homes: number;
  views: any[];
  tools: any[];
  updates: any[];
  leaves: number;
  nodes: HTMLElement[];
  spots: Record<SpotName, HTMLElement>[];
};

/** A theme builds its own parts with the kit's `h`: it may not name `document`. */
const h: (tag: string, attrs: Record<string, string | null>, ...children: (Node | string | null)[]) => HTMLElement = (...all) =>
  (kit as any).h(...all);

/** The theme's own drawing: the four spots, a way to every area, what is new, Decided and Settings. */
export function madeUpTheme(over: MadeOver = {}) {
  const made: Made = { homes: 0, views: [], tools: [], updates: [], leaves: 0, nodes: [], spots: [] };

  const home = (view: any, tools: any) => {
    made.homes += 1;
    made.views.push(view);
    made.tools.push(tools);
    if (over.homeThrows) throw new Error('home broke');
    const spots = Object.fromEntries(SPOT_NAMES.map((n) => [n, h('div', { class: `made-${n}` })])) as Record<SpotName, HTMLElement>;
    made.spots.push(spots);
    const own = h('nav',{ class: 'made-own' });
    const fill = (v: any) => {
      own.replaceChildren(
        ...v.areas.map((a: any) =>
          h('a', { href: a.href }, a.name, a.fresh ? h('span', { role: 'img', 'aria-label': 'New' }) : null),
        ),
        h('a', { href: tools.link('decided') }, 'Decided', v.decidedNew > 0 ? ` ${v.decidedNew} new` : ''),
        h('a', { href: tools.link('settings') }, 'Settings'),
      );
    };
    fill(view);
    const node = h('div',{ class: 'made-home' }, spots.notices, spots.goal, spots.panel, own, spots.strip);
    made.nodes.push(node);
    const given: Record<string, unknown> = { ...spots };
    if (over.without !== undefined) delete given[over.without];
    if (over.notElement !== undefined) given[over.notElement] = 'not an element';
    if (over.detached !== undefined) spots[over.detached].remove();
    if (over.isNode !== undefined) {
      spots[over.isNode].remove();
      given[over.isNode] = node;
    }
    if (over.shared !== undefined) {
      spots[over.shared[1]].remove();
      given[over.shared[1]] = spots[over.shared[0]];
    }
    if (over.inside !== undefined) spots[over.inside[0]].append(spots[over.inside[1]]);
    return {
      node: (over.noNode ? undefined : node) as HTMLElement,
      spots: given as Record<SpotName, HTMLElement>,
      update: (next: any) => {
        made.updates.push(next);
        if (over.updateThrowsAt !== undefined && made.updates.length >= over.updateThrowsAt) throw new Error('update broke');
        fill(next);
        if (over.updateRemoves !== undefined) spots[over.updateRemoves].remove();
        if (over.updateEmpties !== undefined) spots[over.updateEmpties].replaceChildren();
      },
      leave: () => {
        made.leaves += 1;
        if (over.leaveEmpties) node.replaceChildren();
        if (over.leaveThrows) throw new Error('leave broke');
      },
    };
  };

  /** What theme.js gives: one frozen object, as the module's default. */
  const theme = Object.freeze({ home, ...(over.move === undefined ? {} : { move: over.move }) });
  return { theme, module: { default: theme }, made };
}

// ------------------------------------------------------------------------------------------------- seven made-up days

export const NOW = new Date('2026-12-23T02:00:00.000Z');
export const FRESH = '2026-12-23T01:50:00.000Z';

export type MadeDay = {
  name: string;
  state: any;
  /** Items this page has just answered, and those whose answer was not delivered. */
  answeredNow: string[];
  needsYou: { item: string; at: number }[];
};

const group = (i: number, news: { day: string; text: string }[] = []) => ({
  id: 'g' + i,
  name: 'Area ' + i,
  track: { stages: [], current: -1 },
  working: '',
  waitsOn: '',
  news,
});
const item = (id: string, groupId: string, order: number) => ({
  id,
  group: groupId,
  order,
  answerAt: 'the coordinator',
  fields: [{ name: 'question', text: `Question ${id}?` }],
  waiting: 0,
});
/** `counts[i]` waiting items in area `g<i>`. */
const areasOf = (counts: number[]) => {
  let order = 0;
  return {
    groups: counts.map((_, i) => group(i)),
    items: counts.flatMap((n, i) => Array.from({ length: n }, (_, k) => item(`g${i}-${k}`, 'g' + i, ++order))),
  };
};

const stateOf = (display: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: {
    ...exampleDisplayV2,
    built: { ...exampleDisplayV2.built, at: FRESH },
    groups: [],
    items: [],
    decided: [],
    plan: undefined,
    ...display,
  } as any,
  receivedAt: FRESH,
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
  ...over,
});
const answering = (display: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  stateOf(display, { answering: ANSWERING_ON, liveAnswers: [], ...over });

const dayOfItems = (name: string, state: any): MadeDay => ({ name, state, answeredNow: [], needsYou: [] });

const heavyOf = (groupKey: string) => ({
  key: groupKey.repeat(64).slice(0, 64),
  project: 'proj-a',
  action: 'do-it',
  params: {},
  title: `Heavy ${groupKey}`,
  text: ['Pick one.'],
  group: groupKey,
  askedAt: FRESH,
  goneAt: null,
});

const PIECES = ['done', 'done', 'building', 'todo', 'todo', 'todo'].map((state, i) => ({
  id: 'p' + i,
  title: 'Piece ' + i,
  group: null,
  state,
  day: null,
  waits: [] as string[],
}));

/** Everything at once: each line of what a home must offer has something to show. */
function everything(): MadeDay {
  const { groups, items } = areasOf([3, 2, 1, 0]);
  groups[0] = group(0, [{ day: '2026-12-22', text: 'Made up.' }]);
  const state = answering(
    {
      groups,
      items,
      decided: [1, 2].map((n) => ({ id: 'd-' + n, group: null, text: 'Decided ' + n, day: '2026-12-22' })),
      plan: { now: { id: 'p-1', title: 'The intake form', done: 2, total: PIECES.length, pieces: PIECES }, next: [], later: [] },
    },
    {
      receivedAt: '2026-12-20T00:00:00.000Z',
      previousVisit: '2026-12-21T00:00:00.000Z',
      holds: ['g2-0'],
      mac: { seenAt: FRESH, wake: 'off' },
      heavy: { items: [heavyOf('a'), heavyOf('b')], records: [], pausedSince: null },
    },
  );
  return { name: 'everything at once', state, answeredNow: ['g1-1'], needsYou: [{ item: 'g0-1', at: 1 }] };
}

/** The seven days, made anew at each call. */
export function madeUpDays(): MadeDay[] {
  const three = areasOf([2, 1]);
  return [
    dayOfItems('an empty day', stateOf({})),
    dayOfItems('one decision', stateOf(areasOf([1]))),
    dayOfItems('nine in one area', stateOf(areasOf([9]))),
    dayOfItems('22 in 12 areas', stateOf(areasOf([2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1]))),
    dayOfItems('all put off', stateOf(three, { holds: three.items.map((i) => i.id) })),
    dayOfItems('all answered', answering(three, { liveAnswers: three.items.map((i) => ({ item: i.id, at: FRESH })) })),
    everything(),
  ];
}

/** Puts in place what this page knows of the day's answers. */
export function useDay(day: MadeDay) {
  useAnsweredNow((id: string) => day.answeredNow.includes(id));
  useNeedsYou(() => day.needsYou);
}

// ------------------------------------------------------------------------------------- what every home must offer

/** Line 5, the lead's conversation: the site does not offer it to a home yet, so no home is asked for it. */
export const LINE_5 = Object.freeze({ line: '5 lead conversation', held: 'not offered by the site' });

/**
 * The lines of what every home must offer that `root` does not hold for this day, each as its number and its name.
 * Of the notices (line 8), the three a home draws: out of date, the Mac, not delivered.
 */
export function offersMissing(root: Element, view: any): string[] {
  const out: string[] = [];
  const to = (href: string) => [...root.querySelectorAll('a')].filter((a) => a.getAttribute('href') === href);
  const holds = (nodes: Element[], words: string) => nodes.some((n) => n.textContent!.includes(words));
  const whole = root.textContent!;
  const goal = view.goal;

  // 1. The goal with its bar, opening the plan.
  const title =
    goal.kind === 'none' ? goal.project : goal.kind === 'nothing' ? (goal.last === null ? 'Nothing now' : `${goal.last}: done`) : goal.title;
  const counted = goal.kind === 'counted' || goal.kind === 'pieces';
  const bars = to('#/plan').filter((a) => a.textContent!.includes(title));
  if (title.trim() !== '' && !(counted ? holds(bars, `${goal.done} of ${goal.total}`) : bars.length > 0)) out.push('1 goal');

  // 2. How many decisions wait.
  const { left, held, sending, checking } = view.count;
  const waits = left + held + sending + checking > 0;
  const number = `${left} ${left === 1 ? 'decision' : 'decisions'}`;
  if (waits ? !holds(to('#/list'), number) : !whole.includes('Nothing waiting')) out.push('2 count');

  // 3. The first waiting decision: its link, or its panel with a way to answer or open it.
  if (view.first !== null && !holds(to(view.first.href), view.first.question) && !panelOffers(root, view.first)) out.push('3 first');

  // 4. A way to every waiting decision, every area, Decided and Settings.
  const each = view.waiting.length > 0 && view.waiting.every((w: any) => to(w.href).length > 0);
  if (waits && to('#/list').length === 0 && !each) out.push('4 waiting');
  for (const a of view.areas) if (to(a.href).length === 0) out.push(`4 area ${a.id}`);
  if (to('#/decided').length === 0) out.push('4 Decided');
  if (to('#/settings').length === 0) out.push('4 Settings');

  // 6. What is new since the last visit.
  for (const a of view.areas) {
    const marked = to(a.href).some((x) => x.querySelector('[aria-label="New"]') !== null || /\bNew\b/.test(x.textContent!.replace(a.name, '')));
    if (a.fresh && !marked) out.push(`6 area ${a.id}`);
  }
  if (view.decidedNew > 0 && !holds(to('#/decided'), `${view.decidedNew} new`)) out.push('6 decided');

  // 7. Heavy decisions, when any wait.
  const heavy = new Set([...root.querySelectorAll('a[href^="#/heavy/"]')].map((a) => a.getAttribute('href')));
  if (heavy.size < view.heavy) out.push('7 heavy');

  // 8. The notices.
  if (view.stale && !whole.includes('Last brought up to date')) out.push('8 out of date');
  if (view.mac && !/Mac (not seen since|seen )/.test(whole)) out.push('8 Mac');
  if (view.failed !== null && !holds(to(view.failed.href), `${view.failed.count} not delivered`)) out.push('8 not delivered');
  return out;
}
