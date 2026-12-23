// @vitest-environment happy-dom
// The plain home of a look: what the day holds (look/day.js) and how it is drawn (look/home.js). Made-up values only.
import { readFileSync } from 'node:fs';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { rulesOf } from './css-rules.ts';
import { ANSWERING_ON, fakeDeps } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { makeActions } from '../public/app/write.js';
import { answeringChanged, useAnswering } from '../public/app/view-confirm.js';
import { setHomeRefresh, useAnswerPhase, useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';
import { macLine, renderHome } from '../public/app/view-home.js';
import { staleEl } from '../public/app/view-status.js';
import { heavyHomeSection, resetHeavy } from '../public/app/view-heavy.js';

// Read by a path in a variable, so that each case fails on its own while a module is missing.
const DAY_JS = '../public/app/look/day.js';
const HOME_JS = '../public/app/look/home.js';
const dayOf = async (state: unknown, now: Date = NOW) => (await import(/* @vite-ignore */ DAY_JS)).dayOf(state, now);
const plainHome = async (state: unknown, ctx: unknown): Promise<HTMLElement> => (await import(/* @vite-ignore */ HOME_JS)).plainHome(state, ctx);

const NOW = new Date('2026-12-23T02:00:00.000Z'); // Wed 23 Dec, mid afternoon in the tests' zone
const FRESH = '2026-12-23T01:50:00.000Z';
const Q1 = 'Which colour for the submit button?';

const planNow = (done: number, total: number) => ({ now: { id: 'p-1', title: 'The intake form', done, total }, next: [], later: [] });
const displayOf = (over: Record<string, unknown> = {}) => ({ ...exampleDisplayV2, built: { ...exampleDisplayV2.built, at: FRESH }, plan: planNow(3, 5) as unknown, ...over });
const stateOf = (over: Record<string, unknown> = {}, display: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: displayOf(display) as unknown,
  receivedAt: FRESH,
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
  ...over,
});
const answering = (over: Record<string, unknown> = {}, display: Record<string, unknown> = {}) =>
  stateOf({ answering: ANSWERING_ON, liveAnswers: [], ...over }, display);

const group = (id: string, name: string) => ({ id, name, track: { stages: [], current: -1 }, working: '', waitsOn: '', news: [] });
let nth = 0;
const item = (id: string, groupId: string | null, question = 'Question ' + id) => ({
  id,
  group: groupId,
  order: ++nth,
  answerAt: 'the coordinator',
  fields: [{ name: 'question', text: question }],
  waiting: 0,
});
/** `counts[i]` waiting items in area `g<i>`, named `Area <i>`. */
const areasOf = (counts: number[]) => ({
  groups: counts.map((_, i) => group('g' + i, 'Area ' + i)),
  items: counts.flatMap((n, i) => Array.from({ length: n }, (_, k) => item(`g${i}-${k}`, 'g' + i))),
});

const ctxOf = (over: Record<string, unknown> = {}) => ({
  now: NOW,
  arg: null,
  item: null,
  entries: [] as Node[],
  rows: [] as Node[],
  act: makeActions((async () => ({ ok: true, status: 200, json: async () => ({}) })) as never, async () => {}),
  ...over,
});

const hrefs = (root: Element) => [...root.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')!);
const link = (root: Element, href: string) => root.querySelector(`a[href="${href}"]`);
const words = (el: Element | null) => (el === null ? null : el.textContent!.trim());

/** The plain home, mounted as the router leaves it; every link it holds stays on the page. */
const draw = async (state: unknown, over: Record<string, unknown> = {}) => {
  const root = await plainHome(state, ctxOf(over));
  const main = document.createElement('main');
  main.id = 'app';
  main.append(root);
  document.body.replaceChildren(main);
  for (const href of hrefs(root)) expect(href.startsWith('#/'), href).toBe(true);
  expect(root.matches('div.plain-home[data-screen="home"]')).toBe(true);
  return root;
};

const deeplyFrozen = (v: unknown): boolean =>
  typeof v !== 'object' || v === null || (Object.isFrozen(v) && Object.values(v).every(deeplyFrozen));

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

const area = (id: string, name: string, left: number, fresh: boolean, over: Record<string, number> = {}) => ({
  id,
  name,
  href: '#/group/' + encodeURIComponent(id),
  left,
  held: 0,
  sending: 0,
  checking: 0,
  fresh,
  ...over,
});

describe('the example day', () => {
  it('is counted as today\'s home counts it', async () => {
    expect(await dayOf(stateOf())).toEqual({
      project: 'Example Project',
      goal: { kind: 'counted', title: 'The intake form', done: 3, total: 5 },
      count: { left: 5, held: 0, sending: 0, checking: 0 },
      first: { id: 'v2-confirm', area: 'Alpha', question: Q1, href: '#/run/v2-confirm' },
      failed: null,
      areas: [
        area('alpha', 'Alpha', 2, true),
        area('beta', 'Beta', 2, true),
        area('#loose', 'Not in a lane', 1, false),
        area('gamma', 'Gamma', 0, false),
      ],
      decidedNew: 2,
      allowance: null,
    });
  });

  it('is drawn with its words and links, top to bottom', async () => {
    const root = await draw(stateOf());
    expect(words(root.querySelector('h1'))).toBe('Wed 23 Dec 2026');
    expect(words(root.firstElementChild)).toBe('Wed 23 Dec 2026');
    const goal = link(root, '#/plan')!;
    expect(goal.matches('a.plain-bar')).toBe(true);
    expect(goal.textContent).toContain('The intake form');
    expect(goal.textContent).toContain('3 of 5 done');
    expect(root.textContent).toContain('Needs you');
    expect(link(root, '#/list')!.textContent).toContain('5 decisions');
    const first = root.querySelector('.plain-panel article[data-item="v2-confirm"]')!;
    expect(first.textContent).toContain('Alpha');
    expect(first.textContent).toContain(Q1);
    expect(root.textContent).toContain('Areas');
    expect(link(root, '#/group/alpha')!.textContent).toContain('Alpha');
    expect(link(root, '#/group/alpha')!.textContent).toContain('2 decisions');
    expect(link(root, '#/group/alpha')!.querySelector('[aria-label="New"]')).not.toBeNull();
    expect(link(root, '#/group/beta')!.textContent).toContain('2 decisions');
    expect(link(root, '#/group/%23loose')!.textContent).toContain('1 decision');
    expect(link(root, '#/group/%23loose')!.textContent).not.toContain('1 decisions');
    expect(link(root, '#/group/%23loose')!.querySelector('[aria-label="New"]')).toBeNull();
    expect(words(link(root, '#/group/gamma'))).toBe('Gamma');
    // Neither the stage nor the working line is on the home.
    expect(root.textContent).not.toContain('Building the intake form');
    expect(link(root, '#/decided')!.textContent).toContain('Decided for you');
    expect(link(root, '#/decided')!.textContent).toContain('2 new');
    expect(link(root, '#/tokens')!.textContent).toContain('Tokens');
    expect(link(root, '#/tokens')!.textContent).toContain('Unavailable');
    expect(link(root, '#/settings')!.textContent).toContain('Settings');
    expect(hrefs(root)).toEqual([
      '#/plan', '#/item/v2-confirm', '#/list',
      '#/group/alpha', '#/group/beta', '#/group/%23loose', '#/group/gamma',
      '#/decided', '#/tokens', '#/settings',
    ]);
  });

  it("puts the slots' entries after Tokens and before Settings", async () => {
    const entry = h('a', { href: '#/answers' }, 'Your answers');
    const root = await draw(stateOf(), { entries: [entry] });
    expect(link(root, '#/answers')).toBe(entry);
    expect(hrefs(root).slice(-3)).toEqual(['#/tokens', '#/answers', '#/settings']);
  });
});

describe('made-up days', () => {
  it('with no waiting decision says "Nothing waiting" alone', async () => {
    const state = stateOf({}, { items: [] });
    const day = await dayOf(state);
    expect(day.count).toEqual({ left: 0, held: 0, sending: 0, checking: 0 });
    expect(day.first).toBeNull();
    const root = await draw(state);
    expect(root.textContent).toContain('Needs you');
    expect(root.textContent).toContain('Nothing waiting');
    expect(root.textContent).not.toContain('0 decisions');
    expect(link(root, '#/list')).toBeNull();
    expect(hrefs(root).filter((x) => x.startsWith('#/run'))).toEqual([]);
    expect(words(link(root, '#/group/alpha'))).toBe('Alpha');
  });

  it('with 22 decisions in two areas', async () => {
    const state = stateOf({}, areasOf([11, 11]));
    expect((await dayOf(state)).count.left).toBe(22);
    const root = await draw(state);
    expect(link(root, '#/list')!.textContent).toContain('22 decisions');
    expect(link(root, '#/group/g0')!.textContent).toContain('11 decisions');
    expect(link(root, '#/group/g1')!.textContent).toContain('11 decisions');
    expect(root.querySelector('.plain-panel article[data-item="g0-0"]')!.textContent).toContain('Question g0-0');
  });

  it('with 9 areas of none, one and many', async () => {
    const counts = [0, 1, 5, 0, 1, 7, 0, 1, 3];
    const state = stateOf({}, areasOf(counts));
    const day = await dayOf(state);
    expect(day.areas.map((a: any) => [a.id, a.left])).toEqual([
      ['g1', 1], ['g2', 5], ['g4', 1], ['g5', 7], ['g7', 1], ['g8', 3], ['g0', 0], ['g3', 0], ['g6', 0],
    ]);
    const root = await draw(state);
    expect(link(root, '#/list')!.textContent).toContain('18 decisions');
    counts.forEach((n, i) => {
      const row = link(root, '#/group/g' + i)!;
      if (n === 0) expect(words(row)).toBe('Area ' + i);
      else {
        expect(row.textContent).toContain('Area ' + i);
        expect(row.textContent).toContain(n === 1 ? '1 decision' : `${n} decisions`);
        if (n === 1) expect(row.textContent).not.toContain('1 decisions');
      }
    });
  });

  it('with one held and one answered just now', async () => {
    useAnsweredNow((id) => id === 'v2-confirm');
    const state = stateOf({ holds: ['v2-tap'] });
    const day = await dayOf(state);
    expect(day.count).toEqual({ left: 3, held: 1, sending: 1, checking: 0 });
    expect(day.first).toEqual({ id: 'v2-session', area: 'Beta', question: 'Do we need a second reviewer?', href: '#/run/v2-session' });
    expect(day.areas[0]).toEqual(area('alpha', 'Alpha', 0, true, { held: 1, sending: 1 }));
    const root = await draw(state);
    expect(link(root, '#/list')!.textContent).toContain('3 decisions');
    expect(root.textContent).toContain('1 not now');
    expect(root.textContent).toContain('1 sending');
    expect(link(root, '#/group/alpha')!.textContent).toContain('1 not now');
    expect(link(root, '#/group/alpha')!.textContent).toContain('1 sending');
    expect(link(root, '#/run/v2-confirm')).toBeNull();
    expect(root.querySelector('.plain-panel article')!.getAttribute('data-item')).toBe('v2-session');
  });

  it('counts an answer being checked, and adds those away to sending on the whole, not on an area', async () => {
    useAnsweredNow((id) => id === 'v2-confirm', () => 2);
    useAnswerPhase(() => 'checking');
    const state = stateOf();
    const day = await dayOf(state);
    expect(day.count).toEqual({ left: 4, held: 0, sending: 2, checking: 1 });
    expect(day.areas[0]).toEqual(area('alpha', 'Alpha', 1, true, { checking: 1 }));
    const root = await draw(state);
    expect(root.textContent).toContain('2 sending');
    expect(root.textContent).toContain('1 being checked');
    expect(link(root, '#/group/alpha')!.textContent).not.toContain('sending');
  });

  it('with every answer on its way has no Start and no first decision', async () => {
    useAnsweredNow(() => true);
    const state = stateOf();
    const day = await dayOf(state);
    expect(day.count).toEqual({ left: 0, held: 0, sending: 5, checking: 0 });
    expect(day.first).toBeNull();
    const root = await draw(state);
    expect(root.textContent).toContain('5 sending');
    expect(root.textContent).not.toContain('Nothing waiting');
    expect(root.textContent).not.toContain('Start');
    expect(link(root, '#/list')).not.toBeNull();
    expect(hrefs(root).filter((x) => x.startsWith('#/run'))).toEqual([]);
  });

  it('with every answer recorded says so on each area', async () => {
    const state = answering({ liveAnswers: exampleDisplayV2.items.map((i) => ({ item: i.id, at: FRESH })) });
    const root = await draw(state);
    expect(root.textContent).toContain('Nothing waiting');
    expect(link(root, '#/group/alpha')!.textContent).toContain('All answered');
    expect(link(root, '#/group/%23loose')!.textContent).toContain('All answered');
    expect(words(link(root, '#/group/gamma'))).toBe('Gamma');
  });

  it('with every item loose has the one area', async () => {
    const state = stateOf({}, { groups: [], items: [item('a', null), item('b', null), item('c', null)] });
    expect((await dayOf(state)).areas).toEqual([area('#loose', 'Not in a lane', 3, false)]);
    const root = await draw(state);
    expect(link(root, '#/group/%23loose')!.textContent).toContain('Not in a lane');
    expect(link(root, '#/group/%23loose')!.textContent).toContain('3 decisions');
    expect(hrefs(root).filter((x) => x.startsWith('#/group/'))).toEqual(['#/group/%23loose']);
  });

  const TITLE = 'The intake form';
  const PLANS: [string, unknown, Record<string, unknown>, string[]][] = [
    ['counted', planNow(3, 5), { kind: 'counted', title: TITLE, done: 3, total: 5 }, [TITLE, '3 of 5 done']],
    ['done above total', planNow(9, 5), { kind: 'counted', title: TITLE, done: 5, total: 5 }, [TITLE, '5 of 5 done']],
    ['done below 0', planNow(-2, 5), { kind: 'counted', title: TITLE, done: 0, total: 5 }, [TITLE, '0 of 5 done']],
    ['total 0', planNow(0, 0), { kind: 'uncounted', title: TITLE }, [TITLE, 'Not counted yet']],
    ['now: null', { now: null, next: [], later: [] }, { kind: 'nothing' }, ['Nothing now']],
    ['absent', undefined, { kind: 'none' }, []],
    ['a string', 'soon', { kind: 'none' }, []],
    ['an array', [], { kind: 'none' }, []],
  ];
  it.each(PLANS)('a plan that is %s', async (_name, plan, goal, shown) => {
    const state = stateOf({}, { plan });
    expect((await dayOf(state)).goal).toEqual(goal);
    const root = await draw(state);
    const to = link(root, '#/plan')!;
    for (const part of shown) expect(to.textContent).toContain(part);
    if (shown.length === 0) expect(words(to)).toBe('Example Project');
  });

  it('with no usage says there are no figures; with an allowance, its share', async () => {
    const none = stateOf({}, { usage: null });
    expect((await dayOf(none)).allowance).toBeNull();
    expect(link(await draw(none), '#/tokens')!.textContent).toContain('No figures yet');
    const some = stateOf({}, { usage: { ...exampleDisplayV2.usage, allowance: { usedPercent: 41 } } });
    expect((await dayOf(some)).allowance).toBe(41);
    expect(link(await draw(some), '#/tokens')!.textContent).toContain('41%');
  });

  it('says how many were decided since the last visit, or "Nothing new"', async () => {
    const three = [1, 2, 3].map((n) => ({ id: 'd-' + n, group: null, text: 'Decided ' + n, day: '2026-12-22' }));
    expect(link(await draw(stateOf({ previousVisit: '2026-12-21T00:00:00Z' }, { decided: three })), '#/decided')!.textContent).toContain('3 new');
    const old = stateOf({ previousVisit: '2026-12-23T00:00:00Z' }, { decided: three });
    expect((await dayOf(old)).decidedNew).toBe(0);
    expect(link(await draw(old), '#/decided')!.textContent).toContain('Nothing new');
  });

  it('links the answers not delivered to the oldest of them', async () => {
    useNeedsYou(() => [{ item: 'v2-tap', at: 2 }, { item: 'v2-confirm', at: 1 }]);
    const state = answering();
    expect((await dayOf(state)).failed).toEqual({ count: 2, href: '#/run/v2-confirm' });
    const root = await draw(state);
    const failed = [...root.querySelectorAll('a')].find((a) => a.textContent!.includes('not delivered'))!;
    expect(words(failed)).toBe('2 not delivered');
    expect(failed.getAttribute('href')).toBe('#/run/v2-confirm');
    // With answering off there is none.
    expect((await dayOf(stateOf())).failed).toBeNull();
    expect((await draw(stateOf())).textContent).not.toContain('not delivered');
  });

  it('draws each notice only when there is one', async () => {
    const quiet = await draw(stateOf());
    expect(quiet.textContent).not.toContain('Last brought up to date');
    expect(quiet.textContent).not.toContain('Mac ');
    expect(quiet.textContent).not.toContain('Decisions');
    const heavy = {
      items: [{
        key: 'a'.repeat(64), project: 'proj-a', action: 'do-it', params: {}, title: 'Decision: option 1', text: ['Pick one.'],
        group: 'g1', askedAt: FRESH, goneAt: null,
      }],
      records: [],
      pausedSince: null,
    };
    const state = stateOf({ receivedAt: '2026-12-20T00:00:00Z', mac: { seenAt: FRESH, wake: 'on' }, heavy });
    const root = await draw(state);
    const stale = staleEl(state as never, NOW)!.textContent!;
    const mac = macLine(state as never, NOW)!.text;
    expect(stale).toContain('Last brought up to date');
    expect(root.textContent).toContain(stale);
    expect(root.textContent).toContain(mac);
    expect(root.textContent).toContain('Decisions');
    const todays = (heavyHomeSection(state as never) as Element).querySelector('a[href="#/heavy/g1"]')!;
    expect(link(root, '#/heavy/g1')!.outerHTML).toBe(todays.outerHTML);
    expect(root.textContent!.indexOf(stale)).toBeLessThan(root.textContent!.indexOf('The intake form'));
    expect(root.textContent!.indexOf(mac)).toBeLessThan(root.textContent!.indexOf('Pick one.'));
  });

  it('shows markup in the records as text', async () => {
    const state = stateOf({}, {
      groups: [group('alpha', '<b>Alpha</b>')],
      items: [item('a', 'alpha', '<b>Bold</b> move?')],
      plan: { now: { id: 'p-1', title: '<b>Goal</b>', done: 1, total: 2 }, next: [], later: [] },
    });
    const root = await draw(state);
    expect(root.querySelector('.plain-panel article[data-item="a"]')!.textContent).toContain('<b>Bold</b> move?');
    expect(link(root, '#/group/alpha')!.textContent).toContain('<b>Alpha</b>');
    expect(link(root, '#/plan')!.textContent).toContain('<b>Goal</b>');
    expect(root.querySelector('b')).toBeNull();
    expect(root.querySelector('[style]')).toBeNull();
  });

  it("links every place today's home links for the same state", async () => {
    useNeedsYou(() => [{ item: 'v2-tap', at: 1 }]);
    const heavy = {
      items: [{ key: 'a'.repeat(64), project: 'proj-a', action: 'do-it', params: {}, title: 'T', text: ['L'], group: 'g 1', askedAt: FRESH, goneAt: null }],
      records: [],
      pausedSince: null,
    };
    const state = answering({ heavy, holds: ['v2-session'] });
    const entries = () => [h('a', { class: 'card entry', href: '#/answers' }, 'Your answers')];
    const today = new Set(hrefs(renderHome(state as never, NOW, entries()) as HTMLElement));
    for (const need of ['#/list', '#/run', '#/plan', '#/group/alpha', '#/group/gamma', '#/decided', '#/tokens', '#/settings', '#/heavy/g%201', '#/run/v2-tap', '#/answers']) {
      expect([...today], need).toContain(need);
    }
    const root = await draw(state, { entries: entries() });
    const plain = hrefs(root);
    // Start is gone: the first waiting decision stands in the panel.
    for (const href of today) if (href !== '#/run') expect(plain, href).toContain(href);
    const standing = root.querySelector('.plain-panel article')!.getAttribute('data-item');
    expect('#/run/' + standing).toBe((await dayOf(state)).first.href);
  });

  it('without a display says "Nothing here yet." and keeps the Settings row', async () => {
    const root = await draw({ ...stateOf(), display: null });
    expect(root.textContent).toContain('Nothing here yet.');
    expect(hrefs(root)).toEqual(['#/settings']);
    expect(link(root, '#/settings')!.textContent).toContain('Settings');
  });
});

describe('dayOf is a plain reading of the state', () => {
  it('gives the same for the same state, now and answers, frozen right through, and changes nothing', async () => {
    useAnsweredNow((id) => id === 'v2-confirm');
    useNeedsYou(() => [{ item: 'v2-tap', at: 1 }]);
    const state = answering({ holds: ['v2-session'] });
    const before = JSON.stringify(state);
    const one = await dayOf(state);
    vi.setSystemTime(new Date('2027-03-01T00:00:00Z'));
    vi.stubGlobal('document', undefined);
    let two: unknown;
    try {
      two = await dayOf(state);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(two).toEqual(one);
    expect(deeplyFrozen(one)).toBe(true);
    expect(JSON.stringify(state)).toBe(before);
    expect(Object.isFrozen(state)).toBe(false);
    expect(Object.isFrozen((state.display as any).plan.now)).toBe(false);
  });
});

describe('the plain home follows a hold change in place', () => {
  it('draws its parts again in the same root and puts the focus back on the same link', async () => {
    const root = await draw(stateOf());
    const before = link(root, '#/group/alpha') as HTMLElement;
    before.focus();
    expect(document.activeElement).toBe(before);
    useAnsweredNow((id) => id === 'v2-confirm');
    answeringChanged();
    expect(document.querySelector('#app > .plain-home')).toBe(root);
    expect(link(root, '#/list')!.textContent).toContain('4 decisions');
    expect(link(root, '#/group/alpha')!.textContent).toContain('1 sending');
    expect(link(root, '#/run/v2-confirm')).toBeNull();
    expect(document.activeElement).toBe(link(root, '#/group/alpha'));
    expect(root.querySelectorAll('h1').length).toBe(1);
  });

  it('with the root off the page changes nothing', async () => {
    const root = await draw(stateOf());
    document.body.replaceChildren();
    const before = root.innerHTML;
    useAnsweredNow((id) => id === 'v2-confirm');
    answeringChanged();
    expect(root.innerHTML).toBe(before);
    expect(before).toContain('data-item="v2-confirm"');
  });

  it('puts the focus back on the same one of two links that lead to one place', async () => {
    const entry = h('a', { class: 'card entry', href: '#/settings' }, 'A made entry');
    const root = await draw(answering(), { entries: [entry] });
    const both = () => [...root.querySelectorAll('a[href="#/settings"]')] as HTMLElement[];
    expect(both().map((a) => a.textContent!.includes('Settings'))).toEqual([false, true]);
    both()[1]!.focus();
    answeringChanged();
    expect(document.activeElement).toBe(both()[1]);
    both()[0]!.focus();
    answeringChanged();
    expect(document.activeElement).toBe(both()[0]);
  });
});

describe('what stands on the plain home', () => {
  it.each([
    ['of two sentences', 'Which colour? The rest is detail.', 'Which colour?'],
    ['of two lines', 'Which colour\nand the rest below', 'Which colour'],
  ])('shows a question %s whole, though the day holds it shortened as headLine does', async (_name, question, short) => {
    const state = stateOf({}, { groups: [group('alpha', 'Alpha')], items: [item('a', 'alpha', question)] });
    expect((await dayOf(state)).first.question).toBe(short);
    const card = (await draw(state)).querySelector('article.run-card[data-item="a"]')!;
    expect(card.querySelector('.question')!.textContent).toBe(question);
  });

  const heavy = {
    items: [{ key: 'a'.repeat(64), project: 'proj-a', action: 'do-it', params: {}, title: 'T', text: ['L'], group: 'g1', askedAt: FRESH, goneAt: null }],
    records: [],
    pausedSince: null,
  };

  it('puts the notices in order, stale, Mac, heavy, then the goal and the panel, and not delivered under them, before the areas', async () => {
    useNeedsYou(() => [{ item: 'v2-tap', at: 1 }]);
    const root = await draw(answering({ receivedAt: '2026-12-20T00:00:00Z', mac: { seenAt: FRESH, wake: 'on' }, heavy }));
    const order = ['.status.stale', '.mac-line', 'a[href="#/heavy/g1"]', 'a[href="#/plan"]', '.plain-panel', '.plain-attention', 'a[href="#/group/alpha"]'];
    const found = order.map((s) => root.querySelector(s));
    expect(found.every((el) => el !== null)).toBe(true);
    for (let i = 1; i < found.length; i++) {
      expect(found[i - 1]!.compareDocumentPosition(found[i]!) & Node.DOCUMENT_POSITION_FOLLOWING, `${order[i - 1]} before ${order[i]}`).toBeTruthy();
    }
    // Directly after the panel.
    expect(root.querySelector('.plain-attention')!.previousElementSibling).toBe(root.querySelector('.plain-panel'));
  });

  // The link comes and goes: above the panel it would push the answers away under a finger.
  describe('not delivered never moves the panel', () => {
    // With answering plugged in, so that the panel has its answers to measure down to.
    beforeEach(async () => useAnswering((await fakeDeps()).deps));
    afterEach(() => useAnswering(null));
    const state = () => answering();
    const failing = () => useNeedsYou(() => [{ item: 'v2-tap', at: 1 }]);
    /** The kinds of the nodes from the top of the home to the panel's first answer or "Read and answer", included. */
    const downToStart = (root: Element) => {
      const all = [...root.querySelectorAll('*')];
      const start = all.indexOf(root.querySelector('.plain-panel .plain-answers > button, .plain-panel .plain-read')!);
      expect(start).toBeGreaterThan(0);
      return all.slice(0, start + 1).map((el) => `${el.localName}.${el.className}`);
    };
    const shown = (root: Element) => root.querySelector('.plain-attention') !== null;

    it('in the first drawing', async () => {
      const without = await draw(state());
      expect(shown(without)).toBe(false);
      const kinds = downToStart(without);
      failing();
      const withIt = await draw(state());
      expect(shown(withIt)).toBe(true);
      expect(downToStart(withIt)).toEqual(kinds);
    });

    it('when a refresh brings it, and when one takes it away', async () => {
      const root = await draw(state());
      const kinds = downToStart(root);
      failing();
      answeringChanged();
      expect(shown(root)).toBe(true);
      expect(downToStart(root)).toEqual(kinds);
      useNeedsYou(null);
      answeringChanged();
      expect(shown(root)).toBe(false);
      expect(downToStart(root)).toEqual(kinds);
    });
  });

  it('marks a Mac line in bold, and only a marked one', async () => {
    const off = stateOf({ mac: { seenAt: FRESH, wake: 'off' } });
    expect(macLine(off as never, NOW)!.marked).toBe(true);
    expect(words((await draw(off)).querySelector('.mac-line > strong'))).toBe(macLine(off as never, NOW)!.text);
    // Seen a minute ago: within the three after which the line is marked.
    const on = await draw(stateOf({ mac: { seenAt: '2026-12-23T01:59:00.000Z', wake: 'on' } }));
    expect(on.querySelector('.mac-line')).not.toBeNull();
    expect(on.querySelector('strong')).toBeNull();
  });

  it('has the count line word for word with held, sending and checking', async () => {
    useAnsweredNow((id) => id === 'v2-confirm' || id === 'v2-tap');
    useAnswerPhase((id) => (id === 'v2-confirm' ? 'checking' : 'sending'));
    const root = await draw(stateOf({ holds: ['v2-session'] }));
    expect([...link(root, '#/list')!.children].map((c) => c.textContent)).toEqual(['2 decisions', '1 not now · 1 sending · 1 being checked']);
  });

  it('counts an answer in the phase answered in neither sending nor checking', async () => {
    useAnsweredNow((id) => id === 'v2-confirm');
    useAnswerPhase(() => 'answered');
    const state = stateOf();
    expect((await dayOf(state)).count).toEqual({ left: 4, held: 0, sending: 0, checking: 0 });
    const root = await draw(state);
    expect(link(root, '#/list')!.textContent).toBe('All 4 decisions');
    expect(root.textContent).not.toContain('sending');
    expect(root.textContent).not.toContain('being checked');
  });

  it.each([
    ['no project name', ''],
    ['a project name of only spaces', '   '],
  ])('with no plan and %s has no goal link at all', async (_name, name) => {
    const state = stateOf({}, { plan: undefined, project: { ...exampleDisplayV2.project, name } });
    expect((await dayOf(state)).goal).toEqual({ kind: 'none' });
    const root = await draw(state);
    expect(link(root, '#/plan')).toBeNull();
    expect(root.querySelector('.plain-bar')).toBeNull();
  });
});

describe("the plain home's rules in base.css", () => {
  const rules = () => rulesOf(readFileSync('site/public/app/look/base.css', 'utf8'));
  /** What the rule with this one selector, outside any at-rule, sets; empty with no such rule. */
  const one = (selector: string) =>
    Object.fromEntries(rules().find((r) => r.ctx.length === 0 && r.selectors.join(', ') === selector)?.decls ?? []);

  it('lets a heavy link keep its height and a figure its words', () => {
    expect(one('.plain-home > section > .entry')).toEqual({ flex: 'none' });
    expect(one('.plain-figure')).toMatchObject({ flex: 'none', 'overflow-wrap': 'normal', 'max-width': '60%' });
  });

  it('has no text of its own under 13 px', () => {
    // `.plain-link` is today's class, not the plain home's.
    const own = rules().filter((r) => r.selectors.every((s) => /^\.plain-(?!link(?![\w-]))/.test(s)));
    const sizes = own.flatMap((r) => (r.decls.has('font-size') ? [r.decls.get('font-size')!] : []));
    expect(sizes.length).toBeGreaterThan(5);
    for (const size of sizes) {
      expect(size).toMatch(/^\d+(\.\d+)?px$/);
      expect(parseFloat(size), size).toBeGreaterThanOrEqual(13);
    }
    expect(own.filter((r) => r.decls.has('font'))).toEqual([]);
  });

  it('gives every link of the home at least 44 px', () => {
    expect(one('.plain-home a')).toEqual({ 'min-height': '44px' });
  });
});
