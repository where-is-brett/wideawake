// @vitest-environment happy-dom
// The goal and its bar: what there is to say (look/day.js), how it is drawn (look/bar.js), and the plain home as a
// screen that stays on the page (look/home.js). Made-up values only.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { rulesOf } from './css-rules.ts';
import { ANSWERING_ON } from './fake-answering.ts';
import { fakeIdb } from './fake-idb.ts';
import { resetHoldState, useHold } from '../public/app/answer.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { load } from '../public/app/router.js';
import { makeActions } from '../public/app/write.js';
import { resetChatState } from '../public/app/view-chat.js';
import { answeringChanged } from '../public/app/view-confirm.js';
import { useAboveMoved } from '../public/app/view-held.js';
import { heavyHomeSection, resetHeavy } from '../public/app/view-heavy.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { setHomeRefresh, useAnswerPhase, useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';

// Read by a path in a variable, so that each case fails on its own while a module or an export is missing.
const DAY_JS = '../public/app/look/day.js';
const BAR_JS = '../public/app/look/bar.js';
const HOME_JS = '../public/app/look/home.js';
const dayModule = async (): Promise<any> => import(/* @vite-ignore */ DAY_JS);
const goalView = async (state: unknown) => (await dayModule()).goalView(state);
const dayView = async (state: unknown, now: Date = NOW) => (await dayModule()).dayView(state, now);
const goalBar = async (goal: unknown, o: { link: boolean } = { link: true }): Promise<HTMLElement | null> =>
  (await import(/* @vite-ignore */ BAR_JS)).goalBar(goal, o);
const homeModule = async (): Promise<any> => import(/* @vite-ignore */ HOME_JS);

const NOW = new Date('2026-12-23T02:00:00.000Z');
const FRESH = '2026-12-23T01:50:00.000Z';
const TITLE = 'The intake form';
const OPENS = 'Opens the plan.';

type Over = Record<string, unknown>;
const piece = (id: string, state: unknown, over: Over = {}) => ({
  id,
  title: 'Piece ' + id,
  group: 'alpha' as unknown,
  state,
  day: null as unknown,
  waits: [] as unknown,
  ...over,
});
/** `n` pieces in the given state, with ids of their own. */
const many = (n: number, state: string, over: Over = {}) => Array.from({ length: n }, (_, i) => piece(`${state}-${i}`, state, over));
const planOfPieces = (pieces: any[], over: Over = {}) => ({
  now: { id: 'p-1', title: TITLE, done: pieces.filter((p) => p?.state === 'done').length, total: pieces.length, pieces, ...over },
  next: [],
  later: [],
});
const planOfCount = (done: number, total: number, over: Over = {}) => ({ now: { id: 'p-1', title: TITLE, done, total, ...over }, next: [], later: [] });

const stateOf = (over: Over = {}, display: Over = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: { ...exampleDisplayV2, built: { ...exampleDisplayV2.built, at: FRESH }, plan: planOfCount(3, 5) as unknown, ...display } as unknown,
  receivedAt: FRESH,
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {} as Record<string, unknown>,
  ...over,
});
const withPlan = (plan: unknown, over: Over = {}) => stateOf(over, { plan });

/** Five pieces: three built, one that names a waiting decision, one not started. */
const five = () => [
  piece('a', 'done', { day: '2026-12-20' }),
  piece('b', 'done', { group: 'beta' }),
  piece('c', 'done', { group: null }),
  piece('d', 'building', { waits: ['v2-tap'] }),
  piece('e', 'todo'),
];

const ctxOf = (over: Over = {}) => ({
  now: NOW,
  arg: null,
  item: null,
  entries: [] as Node[],
  rows: [] as Node[],
  act: makeActions((async () => ({ ok: true, status: 200, json: async () => ({}) })) as never, async () => {}),
  ...over,
});

const deeplyFrozen = (v: unknown): boolean =>
  typeof v !== 'object' || v === null || (Object.isFrozen(v) && Object.values(v).every(deeplyFrozen));

const STATES = ['built', 'building', 'waits', 'todo'];
/** The state each drawn part shows, in document order. */
const drawnStates = (el: Element) =>
  [...el.querySelectorAll('.plain-part')].map((p) => {
    const mine = STATES.filter((s) => p.classList.contains('plain-part-' + s));
    expect(mine, p.getAttribute('class') ?? '').toHaveLength(1);
    return mine[0]!;
  });
const picture = (el: Element) => [...el.querySelectorAll('[aria-hidden="true"]')].map((x) => x.outerHTML).join('');
const barOf = async (state: unknown, o: { link: boolean } = { link: true }) => (await goalBar(await goalView(state), o))!;

/** One link to the plan, with one label; its pictures hidden; nothing inside it to stop at. */
const expectLink = (el: HTMLElement, label: string) => {
  expect(el.matches('a.plain-bar[href="#/plan"]'), el.outerHTML).toBe(true);
  expect(el.getAttribute('aria-label')).toBe(label);
  expect(el.querySelectorAll('a, button, [tabindex], [aria-label]')).toHaveLength(0);
  for (const part of el.querySelectorAll('.plain-part')) expect(part.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(el.hasAttribute('style') || el.querySelector('[style]') !== null).toBe(false);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  resetHeavy();
  useAnsweredNow(null);
  useAnswerPhase(null);
  useNeedsYou(null);
});
afterEach(() => {
  setHomeRefresh(null);
  useAnsweredNow(null);
  useAnswerPhase(null);
  useNeedsYou(null);
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('goalView', () => {
  const part = (id: string, state: string, over: Over = {}) => ({
    id,
    title: 'Piece ' + id,
    area: { id: 'alpha', name: 'Alpha' } as unknown,
    state,
    day: null as unknown,
    holds: [] as unknown[],
    ...over,
  });
  const PHONE = { id: 'v2-tap', question: 'Should the form ask for a phone number?', href: '#/run/v2-tap' };

  it('gives a part for each piece, in the order of the plan', async () => {
    expect(await goalView(withPlan(planOfPieces(five(), { short: 'Intake' })))).toEqual({
      kind: 'pieces',
      title: TITLE,
      short: 'Intake',
      done: 3,
      total: 5,
      waiting: 1,
      parts: [
        part('a', 'built', { day: '2026-12-20' }),
        part('b', 'built', { area: { id: 'beta', name: 'Beta' } }),
        part('c', 'built', { area: null }),
        part('d', 'waits', { holds: [PHONE] }),
        part('e', 'todo'),
      ],
    });
  });

  it.each([
    ['absent', {}],
    ['a number', { short: 7 }],
    ['null', { short: null }],
  ])('has the title for a short that is %s', async (_name, over) => {
    expect((await goalView(withPlan(planOfPieces(five(), over)))).short).toBe(TITLE);
    expect((await goalView(withPlan(planOfCount(1, 2, over)))).short).toBe(TITLE);
  });

  it('gives no area for a group that is no area, and for none', async () => {
    const pieces = [piece('a', 'todo', { group: 'nowhere' }), piece('b', 'todo', { group: undefined }), piece('c', 'todo', { group: 7 })];
    expect((await goalView(withPlan(planOfPieces(pieces)))).parts.map((p: any) => p.area)).toEqual([null, null, null]);
  });

  it.each([
    ['another word', 'shipped'],
    ['absent', undefined],
    ['a number', 3],
  ])('counts a state that is %s as todo', async (_name, state) => {
    expect((await goalView(withPlan(planOfPieces([piece('a', state)])))).parts[0].state).toBe('todo');
  });

  it('lets waits win over building and todo, never over done', async () => {
    const pieces = [
      piece('a', 'done', { waits: ['v2-session'] }),
      piece('b', 'building', { waits: ['v2-tap'] }),
      piece('c', 'todo', { waits: ['v2-confirm'] }),
      piece('d', 'building'),
    ];
    const goal = await goalView(withPlan(planOfPieces(pieces)));
    expect(goal.parts.map((p: any) => p.state)).toEqual(['built', 'waits', 'waits', 'building']);
    expect(goal.parts[0].holds).toEqual([]);
    expect(goal.waiting).toBe(2);
  });

  it('counts a decision that two pieces name once', async () => {
    const pieces = [piece('a', 'todo', { waits: ['v2-tap'] }), piece('b', 'building', { waits: ['v2-tap', 'v2-confirm'] })];
    const goal = await goalView(withPlan(planOfPieces(pieces)));
    expect(goal.waiting).toBe(2);
    expect(goal.parts.map((p: any) => p.holds.map((x: any) => x.id))).toEqual([['v2-tap'], ['v2-tap', 'v2-confirm']]);
  });

  it('stops waiting when the decision is answered on this page', async () => {
    const state = withPlan(planOfPieces(five()));
    useAnsweredNow((id) => id === 'v2-tap');
    const goal = await goalView(state);
    expect(goal.waiting).toBe(0);
    expect(goal.parts[3]).toEqual(part('d', 'building'));
  });

  it('passes over a decision that is no longer in the display', async () => {
    const goal = await goalView(withPlan(planOfPieces([piece('a', 'todo', { waits: ['gone'] })])));
    expect(goal.waiting).toBe(0);
    expect(goal.parts[0]).toEqual(part('a', 'todo'));
  });

  it('still waits for a decision that is held back', async () => {
    const goal = await goalView(withPlan(planOfPieces(five()), { holds: ['v2-tap'] }));
    expect(goal.waiting).toBe(1);
    expect(goal.parts[3].state).toBe('waits');
  });

  it.each([
    ['absent', undefined],
    ['a string', 'v2-tap'],
    ['null', null],
  ])('waits for nothing where waits is %s', async (_name, waits) => {
    const goal = await goalView(withPlan(planOfPieces([piece('a', 'todo', { waits })])));
    expect([goal.waiting, goal.parts[0].state, goal.parts[0].holds]).toEqual([0, 'todo', []]);
  });

  it.each([
    ['shorter than total', five().slice(1)],
    ['longer than total', [...five(), piece('f', 'todo')]],
    ['not a list', 'five'],
    ['holding what is no object', [...five().slice(1), null]],
  ])('goes by the count where the pieces are %s', async (_name, pieces) => {
    expect(await goalView(withPlan(planOfCount(3, 5, { pieces })))).toEqual({ kind: 'counted', title: TITLE, short: TITLE, done: 3, total: 5 });
  });

  it('goes by the count with no pieces, clamped as today', async () => {
    expect(await goalView(withPlan(planOfCount(9, 5, { short: 'Intake' })))).toEqual({ kind: 'counted', title: TITLE, short: 'Intake', done: 5, total: 5 });
  });

  it('has nothing counted with a total of 0', async () => {
    expect(await goalView(withPlan(planOfCount(0, 0)))).toEqual({ kind: 'uncounted', title: TITLE, short: TITLE });
  });

  const done = (title: string, day: string) => ({ id: title, title, day });
  it.each([
    ['the newest by day', [done('Older', '2026-12-01'), done('Refunds', '2026-12-09'), done('Oldest', '2026-11-01')], 'Refunds'],
    ['the first of those with the same day', [done('Refunds', '2026-12-09'), done('Exports', '2026-12-09')], 'Refunds'],
    ['null with an empty list', [], null],
    ['null with no list', undefined, null],
    ['null with a list that is none', 'Refunds', null],
  ])('with nothing under way, the last finished goal is %s', async (_name, past, last) => {
    expect(await goalView(withPlan({ now: null, next: [], later: [], past }))).toEqual({ kind: 'nothing', last });
  });

  it('with no plan has the project\'s name', async () => {
    expect(await goalView(withPlan(undefined))).toEqual({ kind: 'none', project: 'Example Project' });
  });

  it('is frozen right through and leaves the state as it was', async () => {
    const state = withPlan(planOfPieces(five()));
    const before = JSON.stringify(state);
    const goal = await goalView(state);
    expect(goal.parts[3].holds).toHaveLength(1);
    expect(deeplyFrozen(goal)).toBe(true);
    expect(JSON.stringify(state)).toBe(before);
    expect(Object.isFrozen((state.display as any).plan.now.pieces[0])).toBe(false);
  });
});

describe('dayView', () => {
  const heavy = {
    items: [{ key: 'a'.repeat(64), project: 'proj-a', action: 'do-it', params: {}, title: 'T', text: ['L'], group: 'g1', askedAt: FRESH, goneAt: null }],
    records: [],
    pausedSince: null,
  };

  it('is the day, with the goal in full', async () => {
    const state = withPlan(planOfPieces(five()));
    const view = await dayView(state);
    const day = (await dayModule()).dayOf(state, NOW);
    expect(view.goal).toEqual(await goalView(state));
    for (const key of ['project', 'count', 'first', 'failed', 'decidedNew', 'allowance']) expect(view[key], key).toEqual(day[key]);
    expect(view.areas).toEqual(day.areas.map((a: any) => ({ ...a, place: null })));
    expect([view.heavy, view.stale, view.mac]).toEqual([0, false, false]);
  });

  it('has each waiting decision in the order of the run, the held back last, with its full question', async () => {
    const view = await dayView(stateOf({ holds: ['v2-confirm'] }));
    expect(view.waiting.map((w: any) => [w.id, w.heldBack])).toEqual([
      ['v2-tap', false],
      ['v2-session', false],
      ['v2-check', false],
      ['v2-bare', false],
      ['v2-confirm', true],
    ]);
    expect(view.waiting[0]).toEqual({
      id: 'v2-tap',
      area: 'alpha',
      areaName: 'Alpha',
      question: 'Should the form ask for a phone number?',
      href: '#/run/v2-tap',
      heldBack: false,
    });
    expect([view.waiting[3].area, view.waiting[3].areaName]).toEqual([null, 'Not in a lane']);
  });

  it('does not shorten a question, and leaves out what is answered on this page', async () => {
    const long = 'Which colour? The rest is detail.\nAnd a second line.';
    const items = exampleDisplayV2.items.map((i) =>
      i.id === 'v2-confirm' ? { ...i, fields: i.fields.map((f) => (f.name === 'question' ? { ...f, text: long } : f)) } : i,
    );
    useAnsweredNow((id) => id === 'v2-tap');
    const view = await dayView(stateOf({}, { items }));
    expect(view.waiting.find((w: any) => w.id === 'v2-confirm').question).toBe(long);
    expect(view.waiting.map((w: any) => w.id)).not.toContain('v2-tap');
    expect(view.waiting).toHaveLength(4);
  });

  it('has the questions without their marks', async () => {
    const items = exampleDisplayV2.items.map((i) => ({
      ...i,
      fields: i.fields.map((f) => (f.name === 'question' ? { ...f, text: `Is **${i.id}** \`right\`?` } : f)),
    }));
    const view = await dayView(stateOf({}, { items }));
    expect(view.waiting.map((w: any) => w.question)).toEqual(view.waiting.map((w: any) => `Is ${w.id} right?`));
  });

  it('gives each area its place where the display has one', async () => {
    const groups = exampleDisplayV2.groups.map((g, i) => ({ ...g, place: i === 2 ? 'third' : 7 - i }));
    const view = await dayView(stateOf({}, { groups }));
    const places = Object.fromEntries(view.areas.map((a: any) => [a.id, a.place]));
    expect(places).toEqual({ alpha: 7, beta: 6, gamma: null, '#loose': null });
  });

  it('counts the heavy decisions, and says when the display is out of date', async () => {
    const view = await dayView(stateOf({ heavy, receivedAt: '2026-12-20T00:00:00Z' }));
    expect([view.heavy, view.stale]).toEqual([1, true]);
  });

  /** An option of a heavy decision: the entries of one group are one card. */
  const option = (key: string, group: string, over: Over = {}) => ({ ...heavy.items[0]!, key: key.repeat(64), group, ...over });
  const blockOf = (items: unknown, records: unknown[] = []) => ({ items, records, pausedSince: null });
  const approved = { id: 'r1', group: 'g1', title: 'T', text: ['L'], state: 'approved', approvedAt: '2026-12-23T00:00:00Z' };

  it.each([
    ['one decision with two options', blockOf([option('a', 'g1'), option('b', 'g1')]), 1],
    ['two decisions', blockOf([option('a', 'g1'), option('b', 'g1'), option('c', 'g2'), option('d', 'g2')]), 2],
    ['a decision that is gone beside one that is not', blockOf([option('a', 'g1'), option('c', 'g2', { goneAt: FRESH }), option('d', 'g2', { goneAt: FRESH })]), 1],
    ['one already approved and not gone', blockOf([option('a', 'g1'), option('b', 'g1')], [approved]), 1],
    [
      'entries the card refuses',
      blockOf([
        option('a', 'g1', { params: null }),
        option('b', 'g2', { action: 7 }),
        option('c', 'g3', { project: undefined }),
        option('d', 'g4', { text: [7] }),
        option('e', 'g5', { title: null }),
        null,
      ]),
      0,
    ],
    ['no block', undefined, 0],
    ['a block that is a string', 'heavy', 0],
    ['a block that is a list', [option('a', 'g1')], 0],
    ['a block that is null', null, 0],
    ['items that are no list', blockOf('a'), 0],
  ])('counts as many heavy decisions as the home draws cards: %s', async (_name, block, count) => {
    const state = stateOf({ heavy: block });
    expect((await dayView(state)).heavy).toBe(count);
    const section = heavyHomeSection(state as never) as Element | null;
    expect(section === null ? 0 : section.querySelectorAll('a[href^="#/heavy/"]').length).toBe(count);
  });

  it.each([
    ['a Mac line that is marked', { seenAt: FRESH, wake: 'off' }, true],
    ['a Mac seen a minute ago', { seenAt: '2026-12-23T01:59:00.000Z', wake: 'on' }, false],
    ['no word of the Mac', undefined, false],
  ])('with %s says so', async (_name, mac, marked) => {
    expect((await dayView(stateOf({ mac }))).mac).toBe(marked);
  });

  it('is frozen right through and leaves the state as it was', async () => {
    useNeedsYou(() => [{ item: 'v2-tap', at: 1 }]);
    const state = withPlan(planOfPieces(five()), { answering: ANSWERING_ON, liveAnswers: [], heavy, holds: ['v2-session'] });
    const before = JSON.stringify(state);
    const view = await dayView(state);
    expect(view.failed).not.toBeNull();
    expect(view.waiting.length).toBeGreaterThan(0);
    expect(deeplyFrozen(view)).toBe(true);
    expect(JSON.stringify(state)).toBe(before);
    expect(Object.isFrozen(state)).toBe(false);
  });
});

describe('the bar: its words and its label', () => {
  const waiting = (n: number) => [...many(3, 'done'), ...['v2-tap', 'v2-confirm'].slice(0, n).map((id) => piece(id, 'todo', { waits: [id] })), ...many(2 - n, 'todo')];
  const stretched = (n: number) => [...many(7, 'done'), ...many(n, 'todo', { waits: ['v2-tap'] }), ...many(5 - n, 'building')];
  const past = [{ id: 'q', title: 'Refunds', day: '2026-12-09' }];

  const ROWS: [string, unknown, string, string][] = [
    ['5 pieces, none waiting', planOfPieces(waiting(0)), '3 of 5 built', `${TITLE}. 3 of 5 pieces built. ${OPENS}`],
    ['5 pieces, one decision', planOfPieces(waiting(1)), '3 of 5 built · 1 waits for you', `${TITLE}. 3 of 5 pieces built. 1 waits for you. ${OPENS}`],
    ['5 pieces, two decisions', planOfPieces(waiting(2)), '3 of 5 built · 2 wait for you', `${TITLE}. 3 of 5 pieces built. 2 wait for you. ${OPENS}`],
    ['12 pieces, none waiting', planOfPieces(stretched(0)), '7 of 12 pieces built', `${TITLE}. 7 of 12 pieces built. ${OPENS}`],
    ['12 pieces, one decision', planOfPieces(stretched(1)), '7 of 12 pieces built · 1 waits for you', `${TITLE}. 7 of 12 pieces built. 1 waits for you. ${OPENS}`],
    ['counted, 3 of 5', planOfCount(3, 5), '3 of 5 done', `${TITLE}. 3 of 5 done. ${OPENS}`],
    ['counted, 120 of 400', planOfCount(120, 400), '120 of 400 done', `${TITLE}. 120 of 400 done. ${OPENS}`],
    ['uncounted', planOfCount(0, 0), 'Not counted yet', `${TITLE}. Not counted yet. ${OPENS}`],
  ];
  it.each(ROWS)('%s', async (_name, plan, shown, label) => {
    const el = await barOf(withPlan(plan));
    expect(el.textContent).toBe(TITLE + shown);
    expectLink(el, label);
  });

  it.each([
    ['nothing under way, with a finished goal', { now: null, next: [], later: [], past }, 'Refunds: done', `Refunds: done. ${OPENS}`],
    ['nothing under way', { now: null, next: [], later: [] }, 'Nothing now', `Nothing now. ${OPENS}`],
    ['no plan', undefined, 'Example Project', `Example Project. ${OPENS}`],
  ])('%s', async (_name, plan, shown, label) => {
    const el = await barOf(withPlan(plan));
    expect(el.textContent).toBe(shown);
    expectLink(el, label);
    expect(el.querySelectorAll('.plain-part')).toHaveLength(0);
  });

  it.each(['', '   '])('is nothing with no plan and the name %j', async (name) => {
    const goal = await goalView(stateOf({}, { plan: undefined, project: { ...exampleDisplayV2.project, name } }));
    expect(await goalBar(goal, { link: true })).toBeNull();
    expect(await goalBar(goal, { link: false })).toBeNull();
  });

  it.each(ROWS)('without its link is a plain block: %s', async (_name, plan, shown) => {
    const el = await barOf(withPlan(plan), { link: false });
    expect(el.matches('.plain-bar')).toBe(true);
    expect(el.matches('a') || el.hasAttribute('href') || el.querySelector('a, [href]') !== null).toBe(false);
    expect(el.textContent).toContain(TITLE + shown);
    expect(el.outerHTML).not.toContain('Opens the plan');
    expect(el.hasAttribute('aria-label') || el.querySelector('[aria-label]') !== null).toBe(false);
    expect(el.querySelectorAll('.plain-part')).toHaveLength((await barOf(withPlan(plan))).querySelectorAll('.plain-part').length);
    for (const p of el.querySelectorAll('.plain-part')) expect(p.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it.each([
    ['counted', planOfCount(3, 5, { title: '' }), `3 of 5 done. ${OPENS}`],
    ['uncounted, spaces for a title', planOfCount(0, 0, { title: '   ' }), `Not counted yet. ${OPENS}`],
    ['pieces, with no title at all', planOfPieces(five(), { title: undefined }), `3 of 5 pieces built. 1 waits for you. ${OPENS}`],
  ])('with an empty title the label begins with the words: %s', async (_name, plan, label) => {
    expectLink(await barOf(withPlan(plan)), label);
  });

  it('draws the title, not the short', async () => {
    for (const plan of [planOfPieces(five(), { short: 'Intake' }), planOfCount(3, 5, { short: 'Intake' }), planOfCount(0, 0, { short: 'Intake' })]) {
      const el = await barOf(withPlan(plan));
      expect(el.textContent!.startsWith(TITLE)).toBe(true);
      expect(el.outerHTML).not.toContain('Intake<');
      expect(el.getAttribute('aria-label')!.startsWith(TITLE + '. ')).toBe(true);
    }
  });

  it('shows a title as markup as text', async () => {
    const el = await barOf(withPlan(planOfCount(1, 2, { title: '<b>Goal</b>' })));
    expect(el.textContent).toContain('<b>Goal</b>');
    expect(el.querySelector('b')).toBeNull();
    const last = await barOf(withPlan({ now: null, next: [], later: [], past: [{ id: 'q', title: '<i>Old</i>', day: '2026-12-09' }] }));
    expect(last.textContent).toBe('<i>Old</i>: done');
    expect(last.querySelector('i')).toBeNull();
  });
});

describe('the bar: its parts', () => {
  it('has a part for each piece up to 8, in the order of the plan', async () => {
    const pieces = [piece('a', 'todo'), piece('b', 'done'), piece('c', 'building'), piece('d', 'todo', { waits: ['v2-tap'] }), piece('e', 'done')];
    expect(drawnStates(await barOf(withPlan(planOfPieces(pieces))))).toEqual(['todo', 'built', 'building', 'waits', 'built']);
    expect(drawnStates(await barOf(withPlan(planOfPieces(many(8, 'done')))))).toHaveLength(8);
  });

  it('has one bar above 8, in the order built, being built, waits, not started', async () => {
    const pieces = [
      piece('t1', 'todo'),
      piece('w1', 'todo', { waits: ['v2-tap'] }),
      piece('b1', 'building'),
      ...many(7, 'done'),
      piece('b2', 'building'),
      piece('t2', 'todo'),
    ];
    expect(drawnStates(await barOf(withPlan(planOfPieces(pieces))))).toEqual(['built', 'building', 'waits', 'todo']);
    expect(drawnStates(await barOf(withPlan(planOfPieces(many(9, 'done')))))).toEqual(expect.arrayContaining(['built']));
    expect((await barOf(withPlan(planOfPieces(many(9, 'done'))))).querySelectorAll('.plain-part').length).toBeLessThanOrEqual(4);
  });

  it('draws the stretches as long as their counts', async () => {
    const of12 = (n: number) => barOf(withPlan(planOfPieces([...many(n, 'done'), ...many(12 - n, 'todo')])));
    expect(picture(await of12(7))).not.toBe(picture(await of12(2)));
    const counted = (n: number) => barOf(withPlan(planOfCount(n, 400)));
    expect(picture(await counted(120))).not.toBe(picture(await counted(300)));
  });

  it('has at most 4 parts for 40 pieces', async () => {
    const pieces = [...many(10, 'done'), ...many(10, 'building'), ...many(10, 'todo', { waits: ['v2-tap'] }), ...many(10, 'todo').map((p) => ({ ...p, id: 'x' + p.id }))];
    const el = await barOf(withPlan(planOfPieces(pieces)));
    expect(drawnStates(el)).toEqual(['built', 'building', 'waits', 'todo']);
  });

  it('has full and outline parts for a count up to 8', async () => {
    expect(drawnStates(await barOf(withPlan(planOfCount(3, 5))))).toEqual(['built', 'built', 'built', 'todo', 'todo']);
    expect(drawnStates(await barOf(withPlan(planOfCount(0, 8))))).toEqual(Array(8).fill('todo'));
  });

  it.each([
    [3, 9],
    [120, 400],
    [3000, 10_000],
  ])('has two stretches for a count of %i of %i', async (done, total) => {
    const el = await barOf(withPlan(planOfCount(done, total)));
    expect(drawnStates(el)).toEqual(['built', 'todo']);
    expect(el.querySelectorAll('*').length).toBeLessThan(10);
  });

  const fourStates = [...many(6, 'done'), ...many(3, 'building'), ...many(2, 'todo', { waits: ['v2-tap'] }), piece('last', 'todo')];
  it.each([
    ['120 of 400', planOfCount(120, 400), [['built', '0%', '30%'], ['todo', '30%', '100%']]],
    ['1 of 10,000', planOfCount(1, 10_000), [['built', '0%', '3%'], ['todo', '3%', '100%']]],
    ['9,999 of 10,000', planOfCount(9999, 10_000), [['built', '0%', '97%'], ['todo', '97%', '100%']]],
    [
      '12 pieces in all four states',
      planOfPieces(fourStates),
      [['built', '0%', '50%'], ['building', '50%', '75%'], ['waits', '75%', '91.667%'], ['todo', '91.667%', '100%']],
    ],
  ])('draws each stretch from and to its own place: %s', async (_name, plan, want) => {
    const el = await barOf(withPlan(plan));
    const lines = [...el.querySelectorAll('line.plain-part')];
    const states = drawnStates(el);
    expect(lines.map((l, i) => [states[i], l.getAttribute('x1'), l.getAttribute('x2')])).toEqual(want);
    let end = 0;
    for (const l of lines) {
      expect(parseFloat(l.getAttribute('x1')!)).toBe(end);
      end = parseFloat(l.getAttribute('x2')!);
    }
    expect(end).toBe(100);
  });

  it('has no parts where nothing is counted', async () => {
    const el = await barOf(withPlan(planOfCount(0, 0)));
    expect(el.querySelectorAll('.plain-part')).toHaveLength(0);
  });
});

describe("the bar's rules in base.css", () => {
  const rules = () => rulesOf(readFileSync('site/public/app/look/base.css', 'utf8'));
  /** What a state sets, pseudo-elements and at-rules included, every colour blanked: its form. */
  const formOf = (state: string) =>
    rules()
      .flatMap((r) =>
        r.selectors
          .filter((s) => new RegExp(`\\.plain-part-${state}(?![\\w-])`).test(s))
          .flatMap((s) =>
            [...r.decls]
              .filter(([prop]) => !/^(color|fill|stroke|background-color|border-color|outline-color)$/.test(prop))
              .map(([prop, v]) => `${r.ctx.join(' ')} ${s.slice(s.indexOf('.plain-part-' + state) + 12 + state.length)} ${prop}: ${v.replace(/var\(--(?!r-)[\w-]+\)/g, 'C')}`),
          ),
      )
      .sort()
      .join('; ');

  it('gives each of the four states a form of its own, not a colour alone', () => {
    const forms = STATES.map(formOf);
    for (const [i, form] of forms.entries()) expect(form, STATES[i]).not.toBe('');
    expect(new Set(forms).size, forms.join('\n')).toBe(4);
  });

  /** What a line of this state is stroked with, outside any at-rule: the shared part rule, then its own. */
  const strokeOf = (state: string) =>
    Object.fromEntries(
      rules()
        .filter((r) => r.ctx.length === 0 && r.selectors.some((s) => s === '.plain-part' || s === `.plain-part-${state}`))
        .flatMap((r) => [...r.decls].filter(([prop]) => prop === 'stroke' || prop.startsWith('stroke-'))),
    );
  const STROKES: Record<string, Record<string, string>> = {
    built: { 'stroke-width': '12px' },
    building: { 'stroke-width': '6px' },
    waits: { 'stroke-width': '8px', 'stroke-linecap': 'round', 'stroke-dasharray': '0 10', 'stroke-dashoffset': '-3' },
    todo: { 'stroke-width': '2px' },
  };

  it.each(STATES)('strokes a stretch that is %s in its own form', (state) => {
    const { stroke, ...form } = strokeOf(state);
    expect(stroke).toMatch(/^var\(--[\w-]+\)$/);
    expect(form).toEqual(STROKES[state]);
  });

  it('strokes the four states in four forms, colour aside', () => {
    const forms = STATES.map((state) => {
      const { stroke: _colour, ...form } = strokeOf(state);
      return JSON.stringify(form);
    });
    expect(new Set(forms).size, forms.join('\n')).toBe(4);
  });

  it('is still seen where the system takes backgrounds and shadows away', () => {
    const forced = (selector: string) =>
      Object.fromEntries(
        rules()
          .filter((r) => r.ctx.join(' ') === '@media (forced-colors: active)' && r.selectors.includes(selector))
          .flatMap((r) => [...r.decls]),
      );
    expect(forced('.plain-part')).toMatchObject({ 'forced-color-adjust': 'none', stroke: 'CanvasText' });
    expect(forced('.plain-part-built')).toEqual({ background: 'CanvasText' });
    expect(forced('.plain-part-building')).toEqual({ background: 'CanvasText' });
    expect(forced('.plain-part-waits')).toEqual({ background: 'radial-gradient(circle, CanvasText 0 6px, transparent 6.5px)' });
    expect(forced('.plain-part-todo')).toEqual({ 'box-shadow': 'inset 0 0 0 2px CanvasText' });
    // It wins by coming after the rules it replaces, all of one class each.
    const all = rules();
    const last = (test: (ctx: string) => boolean) =>
      all.reduce((at, r, i) => (test(r.ctx.join(' ')) && r.selectors.some((s) => /^\.plain-part(-\w+)?$/.test(s)) ? i : at), -1);
    const firstForced = all.findIndex((r) => r.ctx.join(' ') === '@media (forced-colors: active)' && r.selectors.includes('.plain-part'));
    expect(firstForced).toBeGreaterThan(last((ctx) => ctx === ''));
  });

  it('gives no part a least width above 4 px', () => {
    const parts = rules().filter((r) => r.selectors.some((s) => /\.plain-part(?![\w])/.test(s) && !s.includes('::')));
    expect(parts.length).toBeGreaterThan(0);
    for (const r of parts) {
      for (const prop of ['min-width', 'width', 'flex-basis']) {
        const v = r.decls.get(prop);
        if (v === undefined || v === 'auto' || /%$/.test(v)) continue;
        expect(v, `${r.selectors.join(', ')} ${prop}`).toMatch(/^(0|\d+(\.\d+)?px)$/);
        expect(parseFloat(v), `${r.selectors.join(', ')} ${prop}`).toBeLessThanOrEqual(4);
      }
    }
  });

  it('gives the bar at least 44 px of height', () => {
    const heights = rules()
      .filter((r) => r.ctx.length === 0 && r.selectors.some((s) => /(^|\s)\.plain-bar(\[href\]|:any-link|:is\(a\))?$/.test(s)))
      .flatMap((r) => (r.decls.has('min-height') ? [parseFloat(r.decls.get('min-height')!)] : []));
    expect(heights.length).toBeGreaterThan(0);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  });
});

describe('the plain home as a screen that stays', () => {
  const mount = async (state: unknown, over: Over = {}) => {
    const mounted = (await homeModule()).mountedHome(state, ctxOf(over));
    const main = document.createElement('main');
    main.id = 'app';
    main.append(mounted.node);
    document.body.replaceChildren(main);
    return mounted as { node: HTMLElement; update: (s: unknown, c: unknown) => void; leave: () => void };
  };
  const link = (root: Element, href: string) => root.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);

  it('has the words and links of the plain home', async () => {
    const state = withPlan(planOfPieces(five()), { holds: ['v2-session'] });
    const { node } = await mount(state);
    expect(node.matches('div.plain-home[data-screen="home"]')).toBe(true);
    expect(node.innerHTML).toBe((await homeModule()).plainHome(state, ctxOf()).innerHTML);
    expect(link(node, '#/plan')!.getAttribute('aria-label')).toBe(`${TITLE}. 3 of 5 pieces built. 1 waits for you. ${OPENS}`);
  });

  /** What stands in `root` after each call that puts in or takes out its children. A call inside another counts once. */
  const watched = (root: Element) => {
    const stood: ChildNode[][] = [];
    let depth = 0;
    const wrap = (target: any, names: string[]) => {
      for (const name of names) {
        const real = target[name].bind(target);
        vi.spyOn(target, name as never).mockImplementation(((...args: unknown[]) => {
          depth++;
          try {
            return real(...args);
          } finally {
            if (--depth === 0) stood.push([...root.childNodes]);
          }
        }) as never);
      }
    };
    wrap(root, ['replaceChildren', 'append', 'prepend', 'appendChild', 'insertBefore', 'removeChild', 'replaceChild']);
    for (const child of root.children) wrap(child, ['remove', 'before', 'after', 'replaceWith']);
    return stood;
  };

  it('draws again in the same root, the panel never out of the page and the rest never half drawn, and puts the focus back without scrolling', async () => {
    const { node, update } = await mount(stateOf());
    link(node, '#/group/alpha')!.focus();
    const panel = node.querySelector(':scope > .plain-panel')!;
    const before = [...node.childNodes].filter((n) => n !== panel);
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((found) => records.push(...found));
    observer.observe(node, { childList: true });
    const stood = watched(node);
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    update(withPlan(planOfCount(4, 5)), ctxOf({ now: new Date('2026-12-24T02:00:00.000Z') }));
    records.push(...observer.takeRecords());
    observer.disconnect();
    expect(document.querySelector('#app > .plain-home')).toBe(node);
    expect(node.querySelector(':scope > .plain-panel')).toBe(panel);
    expect(records.length, 'the observer saw the draw').toBeGreaterThan(0);
    expect(records.flatMap((r) => [...r.removedNodes]).includes(panel), 'the panel was taken out').toBe(false);
    const after = [...node.childNodes].filter((n) => n !== panel);
    expect(after.some((n) => before.includes(n)), 'the rest is drawn anew').toBe(false);
    expect(stood.length, 'the calls were seen').toBeGreaterThan(0);
    const whole = (now: ChildNode[], rest: ChildNode[]) => rest.every((n) => now.includes(n));
    expect(stood.filter((now) => !whole(now, before) && !whole(now, after)).length, 'moments half drawn').toBe(0);
    expect(link(node, '#/plan')!.textContent).toContain('4 of 5 done');
    expect(node.querySelector('h1')!.textContent).toBe('Thu 24 Dec 2026');
    expect(document.activeElement).toBe(link(node, '#/group/alpha'));
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    focus.mockRestore();
  });

  it('follows a hold change with the newest state and context it was given', async () => {
    const { node, update } = await mount(stateOf());
    update(withPlan(planOfCount(4, 5)), ctxOf({ now: new Date('2026-12-24T02:00:00.000Z') }));
    useAnsweredNow((id) => id === 'v2-confirm');
    answeringChanged();
    expect(link(node, '#/list')!.textContent).toContain('4 decisions');
    expect(link(node, '#/plan')!.textContent).toContain('4 of 5 done');
    expect(node.querySelector('h1')!.textContent).toBe('Thu 24 Dec 2026');
  });

  it('after leave follows no hold change', async () => {
    const { node, leave } = await mount(stateOf());
    leave();
    const before = node.innerHTML;
    useAnsweredNow((id) => id === 'v2-confirm');
    answeringChanged();
    expect(node.innerHTML).toBe(before);
  });

  it('draws what a first mount would for a state with no display, and back', async () => {
    const none = { ...stateOf(), display: null };
    const { node, update } = await mount(stateOf());
    const first = node.innerHTML;
    update(none, ctxOf());
    expect(node.textContent).toContain('Nothing here yet.');
    expect(node.innerHTML).toBe((await homeModule()).mountedHome(none, ctxOf()).node.innerHTML);
    update(stateOf(), ctxOf());
    expect(node.innerHTML).toBe(first);
  });
});

describe('the plain home through load, across a changed refresh', () => {
  const added: [EventTarget, string, any][] = [];
  const settle = async () => {
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    resetPageMemory();
    resetHoldState();
    resetChatState();
    useHold(null);
    useIdbFactory(fakeIdb().factory as never);
    useAboveMoved(() => {});
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, type: 'basic', json: async () => ({ held: [] }) }));
    // Each load adds its own listeners: they are taken off after the test.
    for (const target of [window, document] as EventTarget[]) {
      const real = target.addEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
        if (fn !== null) added.push([target, type, fn]);
        real(type, fn, o);
      }) as never);
    }
    vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
    const main = document.createElement('main');
    main.id = 'app';
    document.body.replaceChildren(main);
  });
  afterEach(() => {
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useIdbFactory(null);
    useAboveMoved(null);
  });

  it('holds the markup plainHome gives, on the first draw and after a changed refresh', async () => {
    const { mountedHome, plainHome } = await homeModule();
    let state = stateOf();
    const fetcher = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? state : {}) });
    const page = await (load as any)(fetcher, () => {}, [], { screens: { home: mountedHome } });
    await settle();
    const app = document.getElementById('app')!;
    const first = app.innerHTML;
    expect(first).toBe(plainHome(page.state(), ctxOf()).outerHTML);
    state = withPlan(planOfCount(4, 5), { holds: ['v2-tap'] });
    await page.refresh();
    await settle();
    expect(app.innerHTML).not.toBe(first);
    expect(app.innerHTML).toBe(plainHome(page.state(), ctxOf()).outerHTML);
  });

  it('keeps its root and the focused link, and does not scroll', async () => {
    const { mountedHome } = await homeModule();
    let state = stateOf();
    const fetcher = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? state : {}) });
    const page = await (load as any)(fetcher, () => {}, [], { screens: { home: mountedHome } });
    await settle();
    const app = document.getElementById('app')!;
    const root = app.querySelector<HTMLElement>('.plain-home')!;
    root.querySelector<HTMLElement>('a[href="#/group/alpha"]')!.focus();
    document.documentElement.scrollTop = 120;
    const scrolls = ['scroll', 'scrollTo', 'scrollBy'].map((name) => vi.spyOn(window, name as 'scrollTo'));
    state = withPlan(planOfCount(4, 5));
    await page.refresh();
    await settle();
    expect(app.querySelector('.plain-home')).toBe(root);
    expect(root.querySelector('a[href="#/plan"]')!.textContent).toContain('4 of 5 done');
    expect(document.activeElement).toBe(root.querySelector('a[href="#/group/alpha"]'));
    expect(document.documentElement.scrollTop).toBe(120);
    for (const spy of scrolls) expect(spy).not.toHaveBeenCalled();
    document.documentElement.scrollTop = 0;
  });
});
