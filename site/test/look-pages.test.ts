// @vitest-environment happy-dom
// A look's Area page (look/area.js), Decided and one decided entry (look/decided.js) and plan page (look/plan.js).
// Made-up values only.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { rulesOf } from './css-rules.ts';
import { fakeIdb } from './fake-idb.ts';
import { MODES, fakeFetch, fakeVisitKey, itemById, signedFor } from './fake-hold.ts';
import { answeringState } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { makeActions } from '../public/app/write.js';
import { dayLabel } from '../public/app/model.js';
import { setHomeRefresh, useAnswerPhase, useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { answerPhase, answeredNow, holdAnswer, resetCardLines, resetHoldState, unsettledAway, useHold } from '../public/app/answer.js';
import { answeringChanged, resetCardState } from '../public/app/view-confirm.js';
import { load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { renderGroup } from '../public/app/view-group.js';
import { renderDecided, renderDecidedItem } from '../public/app/view-decided.js';
import { renderPlan } from '../public/app/view-plan.js';

// Read by a path in a variable, so that each case fails on its own while a module or an export is missing.
const AREA_JS = '../public/app/look/area.js';
const DECIDED_JS = '../public/app/look/decided.js';
const PLAN_JS = '../public/app/look/plan.js';
const DAY_JS = '../public/app/look/day.js';
const BAR_JS = '../public/app/look/bar.js';

type Over = Record<string, unknown>;

async function screen(path: string, name: string, state: unknown, over: Over = {}): Promise<HTMLElement> {
  const make = (await import(/* @vite-ignore */ path))[name];
  expect(typeof make, `${name} of ${path}`).toBe('function');
  const node = make(state, ctxOf(over));
  expect(node, `${name} gives a Node`).toBeInstanceOf(Node);
  return node as HTMLElement;
}

/** Puts a screen on the page; every link it holds stays on the page, and nothing is styled or made of markup. */
function onPage(root: HTMLElement) {
  document.body.replaceChildren(root);
  for (const a of root.querySelectorAll('a')) expect(a.getAttribute('href')?.startsWith('#'), a.outerHTML).toBe(true);
  expect(root.matches('[style]') || root.querySelector('[style]') !== null).toBe(false);
  return root;
}

const area = async (state: unknown, arg: string | null, over: Over = {}) => onPage(await screen(AREA_JS, 'areaScreen', state, { arg, ...over }));
const decided = async (state: unknown, over: Over = {}) => onPage(await screen(DECIDED_JS, 'decidedScreen', state, over));
const entry = async (state: unknown, arg: string | null, over: Over = {}) => onPage(await screen(DECIDED_JS, 'decidedItemScreen', state, { arg, ...over }));
const planPage = async (state: unknown, over: Over = {}) => onPage(await screen(PLAN_JS, 'planScreen', state, over));

const NOW = new Date('2026-12-23T02:00:00.000Z');
const FRESH = '2026-12-23T01:50:00.000Z';
const VISIT = '2026-12-19T08:00:00.000Z';
const TITLE = 'The intake form';
const Q_TAP = 'Should the form ask for a phone number?';
const Q_SESSION = 'Do we need a second reviewer?';
const Q_CONFIRM = 'Which colour for the submit button?';
const ASKS_LINE = 'What comes next waits for you';

const ctxOf = (over: Over = {}) => ({
  now: NOW,
  arg: null,
  item: null,
  entries: [] as Node[],
  rows: [] as Node[],
  act: makeActions((async () => ({ ok: true, status: 200, json: async () => ({}) })) as never, async () => {}),
  ...over,
});

/** An entry of the slots, made for one draw. */
const slotRow = () => h('a', { class: 'card entry', href: '#/answers' }, h('span', { class: 'entry-label' }, 'Your answers'));

const D1 = { id: 'd-one', group: 'alpha', text: 'One page for the whole form.', day: '2026-12-20', by: 'principal', question: 'One page or three steps?', why: 'Fewer taps on a phone.' };
const D2 = { id: 'd-two', group: 'alpha', text: 'Save a draft every minute.', day: '2026-12-18', by: 'coordinator' };
const D3 = { id: 'd-three', group: null, text: 'Check in on Mondays.', day: '2026-12-19', by: 'coordinator', question: 'Which day for the check-in?' };
const D4 = { id: 'd-four', group: 'beta', text: 'No pictures in the first round.', day: '2026-12-10', by: 'principal' };
const DECIDED = [D2, D4, D1, D3]; // not in the order of their days
const without = (row: Record<string, unknown>, ...keys: string[]) => Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));

const PIECES = [
  { id: 'a', title: 'Address block', group: 'alpha', state: 'done', day: '2026-11-24', waits: [] as string[] },
  { id: 'b', title: 'Date picker', group: 'beta', state: 'done', day: null, waits: [] },
  { id: 'c', title: 'Error texts', group: null, state: 'done', day: null, waits: [] },
  { id: 'd', title: 'Phone entry', group: 'alpha', state: 'building', day: null, waits: ['v2-tap'] },
  { id: 'e', title: 'Double check', group: 'alpha', state: 'building', day: null, waits: [] },
  { id: 'f', title: 'Summary view', group: 'alpha', state: 'todo', day: null, waits: [] },
];
const TITLES = PIECES.map((p) => p.title);
const PAST = [
  { id: 'q1', title: 'Sign-up page', day: '2026-11-02' },
  { id: 'q2', title: 'Refund flow', day: '2026-12-09' },
  { id: 'q3', title: 'Export tool', day: '2026-11-20' },
];
const NEXT = [{ id: 'n1', title: 'Reminder mails' }];
const LATER = ['A second language'];
const ASKS = ['v2-session', 'v2-confirm'];
const nowOf = (over: Over = {}) => ({ id: 'p-1', title: TITLE, short: 'Intake', done: 3, total: PIECES.length, pieces: PIECES, ...over });
const COUNTED = { id: 'p-1', title: TITLE, done: 2, total: 5 };
const planOf = (over: Over = {}) => ({ now: nowOf() as unknown, next: NEXT as unknown, later: LATER as unknown, past: PAST as unknown, asks: ASKS as unknown, ...over });

/** The made-up display with everything, with what a case changes. */
const stateOf = (display: Over = {}, over: Over = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: { ...exampleDisplayV2, built: { ...exampleDisplayV2.built, at: FRESH }, decided: DECIDED, plan: planOf(), ...display } as unknown,
  receivedAt: FRESH,
  holds: [] as string[],
  previousVisit: VISIT as string | null,
  chats: {} as Record<string, unknown>,
  ...over,
});
const withPlan = (plan: unknown, over: Over = {}) => stateOf({ plan }, over);
const withDecided = (rows: unknown[], over: Over = {}, display: Over = {}) => stateOf({ decided: rows, ...display }, over);
/** The example display as it is. */
const example = () => ({ ...stateOf(), display: exampleDisplayV2 as unknown, previousVisit: null });
const noDisplay = () => ({ ...stateOf(), display: null });
const vocab = (coordinator: unknown) => ({ vocab: { ...exampleDisplayV2.vocab, coordinator } });

const today = {
  area: (state: unknown, arg: string | null) => renderGroup(state as never, arg) as HTMLElement,
  decided: (state: unknown) => renderDecided(state as never) as HTMLElement,
  entry: (state: unknown, arg: string | null) => renderDecidedItem(state as never, arg) as HTMLElement,
  plan: (state: unknown) => renderPlan(state as never) as HTMLElement,
};

const text = (el: Element | null) => (el === null ? null : el.textContent!.trim());
const hrefs = (el: Element) => [...el.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')!);
const headings = (root: Element) => [...root.querySelectorAll('h2')].map((x) => text(x)!);
const heading = (root: Element, name: string) => [...root.querySelectorAll('h2')].find((x) => text(x) === name) ?? null;
const sectionOf = (root: Element, name: string) => heading(root, name)?.closest('section') ?? null;
const follows = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
const count = (whole: string, part: string) => whole.split(part).length - 1;
const row = (root: Element, id: string) => root.querySelector<HTMLElement>(`[data-decided="${id}"]`);
const rowIds = (root: Element) => [...root.querySelectorAll('[data-decided]')].map((r) => r.getAttribute('data-decided'));
/** The headings and the decided rows, in the order of the page. */
const listed = (root: Element) =>
  [...root.querySelectorAll('h2, [data-decided]')].map((x) => (x.matches('h2') ? `# ${text(x)}` : x.getAttribute('data-decided')));
/** Nothing is named with nothing under it. */
const noEmptyHeading = (root: Element) => {
  for (const title of root.querySelectorAll('h2')) expect(text(title.nextElementSibling) ?? '', `under ${text(title)}`).not.toBe('');
};
const noNonsense = (root: Element) => {
  for (const word of ['undefined', 'null', 'NaN', '[object']) expect(root.textContent).not.toContain(word);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  useAnsweredNow(null);
  useAnswerPhase(null);
  useNeedsYou(null);
});
afterEach(() => {
  useAnsweredNow(null);
  useAnswerPhase(null);
  useNeedsYou(null);
  setHomeRefresh(null);
  document.body.replaceChildren();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------------------------------- the Area page

/** The page without what a look adds to it, and with today's words back on the run link. */
function areaAsToday(root: HTMLElement) {
  const copy = root.cloneNode(true) as HTMLElement;
  sectionOf(copy, 'Decided here')?.remove();
  const run = copy.querySelector('.run-start');
  if (run !== null) run.textContent = 'Start a run of these';
  return copy.outerHTML;
}
const manyDecided = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `m-${i + 1}`, group: 'alpha', text: `Entry number ${i + 1}.`, day: `2026-12-${String(i + 1).padStart(2, '0')}` }));

describe('the Area page', () => {
  it('says "Answer these" for the run, with the same link', async () => {
    const root = await area(stateOf(), 'alpha');
    const run = root.querySelector('a.run-start')!;
    expect(text(run)).toBe('Answer these');
    expect(run.getAttribute('href')).toBe('#/run/alpha');
    expect(root.textContent).not.toContain('Start a run');
  });

  it.each(['alpha', 'beta', 'gamma', '#loose'])("is today's node with the words and the section alone changed: %s", async (id) => {
    const state = stateOf();
    const root = await area(state, id);
    expect(areaAsToday(root)).toBe(today.area(state, id).outerHTML);
  });

  it('has "Decided here" after all that today\'s page has, with the area\'s entries newest first and then "All decided"', async () => {
    const root = await area(stateOf(), 'alpha');
    const section = sectionOf(root, 'Decided here')!;
    expect(section).not.toBeNull();
    expect(section).toBe(root.lastElementChild);
    expect(heading(root, 'Decided here')!.matches('.section-title')).toBe(true);
    expect(rowIds(section)).toEqual(['d-one', 'd-two']);
    expect(hrefs(section)).toEqual(['#/decided/d-one', '#/decided/d-two', '#/decided']);
    expect(text(section.querySelector('a[href="#/decided"]'))).toBe('All decided');
  });

  it('has for the loose area the entries whose group is null, and no other', async () => {
    const stray = { id: 'd-stray', group: 'nowhere', text: 'A group that is no area.', day: '2026-12-21' };
    const root = await area(withDecided([...DECIDED, stray]), '#loose');
    expect(rowIds(sectionOf(root, 'Decided here')!)).toEqual(['d-three']);
  });

  it.each([
    [10, 10],
    [11, 10],
    [25, 10],
  ])('shows of %i entries at most %i, the newest', async (n, shown) => {
    const root = await area(withDecided(manyDecided(n)), 'alpha');
    expect(rowIds(sectionOf(root, 'Decided here')!)).toEqual(Array.from({ length: shown }, (_, i) => `m-${n - i}`));
    expect(root.querySelector('a[href="#/decided"]')).not.toBeNull();
  });

  it('draws each row as the Decided page does', async () => {
    const state = stateOf({}, { chats: { 'd-one': { settledAt: null, messages: [{ from: 'the coordinator' }] } } });
    const all = await decided(state);
    const rows = new Map(['d-one', 'd-two', 'd-three'].map((id) => [id, row(all, id)!.outerHTML]));
    const alpha = await area(state, 'alpha');
    expect(row(alpha, 'd-one')!.outerHTML).toBe(rows.get('d-one'));
    expect(row(alpha, 'd-two')!.outerHTML).toBe(rows.get('d-two'));
    expect(row(alpha, 'd-one')!.textContent).toContain('Reply for you');
    expect(row((await area(state, '#loose')), 'd-three')!.outerHTML).toBe(rows.get('d-three'));
  });

  it('links each row with chat off too', async () => {
    const root = await area(stateOf({}, { chat: false }), 'alpha');
    expect(row(root, 'd-one')!.matches('a[href="#/decided/d-one"]')).toBe(true);
    expect(row(root, 'd-two')!.matches('a[href="#/decided/d-two"]')).toBe(true);
  });

  it('keeps "Nothing waits on you here, and nothing new." above "Decided here"', async () => {
    const root = await area(stateOf(), 'gamma');
    expect(sectionOf(root, 'Decided here')).toBeNull();
    const state = withDecided([{ ...D2, group: 'gamma' }]);
    const quiet = await area(state, 'gamma');
    const line = quiet.querySelector('.group-empty')!;
    expect(text(line)).toBe('Nothing waits on you here, and nothing new.');
    expect(follows(line, sectionOf(quiet, 'Decided here')!)).toBe(true);
  });

  it('has no section, no heading and no "All decided" for an area with nothing decided', async () => {
    const state = stateOf();
    const root = await area(state, 'gamma');
    expect(headings(root)).not.toContain('Decided here');
    expect(root.querySelector('a[href="#/decided"]')).toBeNull();
    expect(root.outerHTML).toBe(today.area(state, 'gamma').outerHTML);
  });

  it.each([['nowhere'], [null], ['#nothing'], ['']])("is today's node for an address that is no area: %j", async (arg) => {
    const state = withDecided([...DECIDED, { id: 'd-stray', group: 'nowhere', text: 'Stray.', day: '2026-12-21' }]);
    expect((await area(state, arg)).outerHTML).toBe(today.area(state, arg).outerHTML);
  });

  it("with no display is today's node", async () => {
    const root = await area(noDisplay(), 'alpha');
    expect(root.textContent).toContain('Nothing here yet.');
    expect(root.outerHTML).toBe(today.area(noDisplay(), 'alpha').outerHTML);
  });

  it('on the example display holds no empty heading and nothing the display does not say', async () => {
    for (const [id, rows] of [['alpha', ['d-1']], ['beta', []], ['gamma', []], ['#loose', ['d-2']]] as [string, string[]][]) {
      const root = await area(example(), id);
      noEmptyHeading(root);
      noNonsense(root);
      expect(rowIds(root), id).toEqual(rows);
      expect(headings(root).includes('Decided here'), id).toBe(rows.length > 0);
      expect(areaAsToday(root), id).toBe(today.area(example(), id).outerHTML);
    }
  });

  it('shows markup in an entry as text', async () => {
    const root = await area(withDecided([{ ...D1, text: '<b>Bold</b>', question: '<i>Which?</i>' }]), 'alpha');
    const section = sectionOf(root, 'Decided here')!;
    expect(section.textContent).toContain('<b>Bold</b>');
    expect(section.textContent).toContain('<i>Which?</i>');
    expect(section.querySelector('b, i')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------- Decided

const BOTH = ['# By the coordinator', 'd-three', 'd-two', '# By you', 'd-one', 'd-four'];
const ONE = ['d-one', 'd-three', 'd-two', 'd-four'];

describe('Decided', () => {
  it('is headed "Decided", with the way home and the count of the new over all entries', async () => {
    const root = await decided(stateOf());
    expect([...root.querySelectorAll('h1')].map(text)).toEqual(['Decided']);
    expect(root.querySelector('a[href="#/"]')!.textContent).toBe('Home');
    expect(text(root.querySelector('.decided-new'))).toBe('2 new');
    expect(root.textContent).not.toContain('Decided for you');
  });

  it('has two lists when every entry has by, the lead\'s first, each newest first', async () => {
    const root = await decided(stateOf());
    expect(listed(root)).toEqual(BOTH);
    for (const title of root.querySelectorAll('h2')) expect(title.matches('.section-title')).toBe(true);
    noEmptyHeading(root);
  });

  it("names the lead with the display's own word", async () => {
    const root = await decided(stateOf(vocab('the lead')));
    expect(headings(root)).toEqual(['By the lead', 'By you']);
  });

  it.each([
    ['one of three has no by', [D1, without(D2, 'by'), D3], ['d-one', 'd-three', 'd-two']],
    ['one has a by that is neither word', [D1, { ...D2, by: 'lead' }, D3], ['d-one', 'd-three', 'd-two']],
    ['one has the word with a capital', [{ ...D1, by: 'Principal' }, D2], ['d-one', 'd-two']],
    ['one has a by that is a number', [D1, { ...D2, by: 7 }], ['d-one', 'd-two']],
    ['one has a blank by', [D1, { ...D2, by: ' ' }], ['d-one', 'd-two']],
    ['none has by', [without(D1, 'by'), without(D2, 'by')], ['d-one', 'd-two']],
  ])('has the one list, without a heading of its own, when %s', async (_name, rows, order) => {
    const root = await decided(withDecided(rows));
    expect(listed(root)).toEqual(order);
    expect([...root.querySelectorAll('h1')].map(text)).toEqual(['Decided']);
  });

  it.each([
    ['blank', '  '],
    ['empty', ''],
    ['absent', undefined],
    ['a number', 7],
  ])('has the one list where the word for the coordinator is %s', async (_name, word) => {
    const root = await decided(stateOf(vocab(word)));
    expect(listed(root)).toEqual(ONE);
    noNonsense(root);
  });

  it.each([
    ['the principal', [D1, D4], ['# By you', 'd-one', 'd-four']],
    ['the coordinator', [D2, D3], ['# By the coordinator', 'd-three', 'd-two']],
  ])('has no heading for a list with nothing in it: all by %s', async (_name, rows, order) => {
    expect(listed(await decided(withDecided(rows)))).toEqual(order);
  });

  it('has "By you" without entries for the slots\' row', async () => {
    const mine = slotRow();
    const root = await decided(withDecided([D2, D3]), { entries: [mine] });
    expect(headings(root)).toEqual(['By the coordinator', 'By you']);
    expect(follows(heading(root, 'By you')!, mine)).toBe(true);
    expect(follows(row(root, 'd-two')!, mine)).toBe(true);
    noEmptyHeading(root);
  });

  it('puts the slots\' rows under "By you", once each', async () => {
    const entries = [slotRow(), h('a', { class: 'card entry', href: '#/more' }, 'More')];
    const root = await decided(stateOf(), { entries });
    for (const node of entries) {
      expect(root.querySelectorAll(`a[href="${node.getAttribute('href')}"]`)).toHaveLength(1);
      expect(root.querySelector(`a[href="${node.getAttribute('href')}"]`)).toBe(node);
      expect(follows(heading(root, 'By you')!, node)).toBe(true);
      for (const id of ONE) expect(follows(row(root, id)!, node), id).toBe(true);
    }
    expect(follows(entries[0]!, entries[1]!)).toBe(true);
  });

  it("puts the slots' rows at the end of the one list", async () => {
    const mine = slotRow();
    const root = await decided(withDecided([D1, without(D2, 'by'), D3]), { entries: [mine] });
    expect(headings(root)).toEqual([]);
    expect(root.querySelector('a[href="#/answers"]')).toBe(mine);
    for (const id of ['d-one', 'd-two', 'd-three']) expect(follows(row(root, id)!, mine), id).toBe(true);
  });

  it('with no entries says "Nothing decided yet."', async () => {
    const root = await decided(withDecided([]));
    expect(root.textContent).toContain('Nothing decided yet.');
    expect(headings(root)).toEqual([]);
    expect(rowIds(root)).toEqual([]);
    expect(root.querySelector('.decided-new')).toBeNull();
  });

  it("with no entries has the slots' row under those words", async () => {
    const mine = slotRow();
    const root = await decided(withDecided([]), { entries: [mine] });
    const words = [...root.querySelectorAll('p')].find((p) => p.textContent === 'Nothing decided yet.')!;
    expect(root.querySelector('a[href="#/answers"]')).toBe(mine);
    expect(follows(words, mine)).toBe(true);
    expect(headings(root)).toEqual([]);
  });

  it('shows the question of an entry above its text', async () => {
    const root = await decided(stateOf());
    for (const d of [D1, D3]) {
      const whole = row(root, d.id)!.textContent!;
      expect(whole).toContain(d.question);
      expect(whole.indexOf(d.question!)).toBeLessThan(whole.indexOf(d.text));
    }
  });

  it('shows the question of an entry without its marks, here and on the area\'s page', async () => {
    const state = withDecided([{ ...D1, question: 'Use the **blue** `button`?' }]);
    for (const root of [await decided(state), await area(state, 'alpha')]) {
      expect(text(row(root, D1.id)!.querySelector('.plain-asked'))).toBe('Use the blue button?');
    }
  });

  it("draws a row whose question is blank without its marks as today's", async () => {
    const state = withDecided([{ ...D2, question: '[ ](x)' }]);
    expect(row(await decided(state), 'd-two')!.outerHTML).toBe(row(today.decided(state), 'd-two')!.outerHTML);
  });

  it.each([
    ['blank', '   '],
    ['a number', 7],
    ['an object', {}],
    ['null', null],
  ])("draws a row whose question is %s as today's", async (_name, question) => {
    const state = withDecided([{ ...D2, question }]);
    const root = await decided(state);
    expect(row(root, 'd-two')!.outerHTML).toBe(row(today.decided(state), 'd-two')!.outerHTML);
  });

  it("marks the new ones with today's dot, and keeps \"Reply for you\"", async () => {
    const chats = { 'd-two': { settledAt: null, messages: [{ from: 'the coordinator' }] } };
    const state = stateOf({}, { chats });
    const root = await decided(state);
    const was = today.decided(state);
    for (const id of ['d-two', 'd-four']) expect(row(root, id)!.outerHTML, id).toBe(row(was, id)!.outerHTML);
    expect(row(root, 'd-one')!.matches('.decided-row.is-new')).toBe(true);
    expect(row(root, 'd-one')!.querySelector('.dot[aria-label="New"]')).not.toBeNull();
    expect(row(root, 'd-four')!.querySelector('.dot')).toBeNull();
    expect(text(row(root, 'd-two')!.querySelector('.reply-tag'))).toBe('Reply for you');
    expect(text(row(root, 'd-one')!.querySelector('.decided-day'))).toBe(dayLabel(D1.day));
    expect(text(row(root, 'd-one')!.querySelector('.decided-text'))).toBe(D1.text);
  });

  it.each([true, false])('makes every row a link to its entry, with chat %j', async (chat) => {
    const odd = { id: 'd 5/?', group: null, text: 'An id with marks in it.', day: '2026-12-01', by: 'principal' };
    const root = await decided(withDecided([...DECIDED, odd], { chat }));
    for (const id of [...ONE, odd.id]) {
      expect(row(root, id)!.matches('a.decided-row'), id).toBe(true);
      expect(row(root, id)!.getAttribute('href'), id).toBe('#/decided/' + encodeURIComponent(id));
    }
  });

  it("with no display says today's words", async () => {
    const root = await decided(noDisplay());
    expect(root.textContent).toContain('Nothing here yet.');
    expect(root.outerHTML).toBe(today.decided(noDisplay()).outerHTML);
  });

  it('on the example display has the one list and nothing the display does not say', async () => {
    const root = await decided(example());
    expect(headings(root)).toEqual([]);
    expect(rowIds(root)).toEqual(['d-1', 'd-2']);
    for (const d of exampleDisplayV2.decided) {
      expect(row(root, d.id)!.outerHTML).toBe(row(today.decided(example()), d.id)!.outerHTML);
    }
    noNonsense(root);
  });

  it('shows markup in each new text as text', async () => {
    const root = await decided(stateOf({ decided: [{ ...D2, question: '<i>Which?</i>' }, D1], ...vocab('<b>lead</b>') }));
    expect(headings(root)[0]).toBe('By <b>lead</b>');
    expect(row(root, 'd-two')!.textContent).toContain('<i>Which?</i>');
    expect(root.querySelector('b, i')).toBeNull();
  });
});

// -------------------------------------------------------------------------------------------------------- one entry

const labels = (root: Element) => [...root.querySelectorAll<HTMLElement>('.sheet-body .label')];
/** What the label stands before. */
const labelled = (label: HTMLElement) => label.parentElement!.textContent!.slice(label.textContent!.length).trim();
/** The entry's page without what stands between the text and the day. */
function entryWithoutAdded(root: HTMLElement) {
  const copy = root.cloneNode(true) as HTMLElement;
  const body = copy.querySelector('.sheet-body')!;
  let at = body.querySelector(':scope > h2.question')!.nextElementSibling!;
  while (!at.matches('.decided-when')) {
    const next = at.nextElementSibling!;
    at.remove();
    at = next;
  }
  return copy.outerHTML;
}
const plainClass = (label: HTMLElement) => [...label.parentElement!.classList].find((c) => c.startsWith('plain-'));

describe('one decided entry', () => {
  it('has its question and "Why" between the text and the day', async () => {
    const d = { ...D1, by: 'coordinator' };
    const root = await entry(withDecided([d]), d.id);
    expect(labels(root).map(text)).toEqual(['Question', 'Why']);
    expect(labels(root).map(labelled)).toEqual([d.question, d.why]);
    for (const label of labels(root)) {
      expect(follows(root.querySelector('h2.question')!, label)).toBe(true);
      expect(follows(label, root.querySelector('.decided-when')!)).toBe(true);
      expect(plainClass(label), label.parentElement!.outerHTML).toBeDefined();
    }
  });

  it.each([true, false])("is today's sheet with those alone added, by the coordinator, with chat %j", async (chat) => {
    const d = { ...D1, by: 'coordinator' };
    const state = withDecided([d], { chat });
    const root = await entry(state, d.id);
    expect(root.matches('article.sheet[data-screen="decided-item"]')).toBe(true);
    expect(entryWithoutAdded(root)).toBe(today.entry(state, d.id).outerHTML);
    expect(text(root.querySelector('.decided-when'))).toBe(`Decided for you \u00b7 ${dayLabel(d.day)}`);
    expect(text(root.querySelector('.decided-stands'))).toBe('This stands unless you change it.');
    expect(root.querySelector('a.later-chat') !== null).toBe(chat);
  });

  it('says "Decided by you" for one by the principal, and not that it stands unless changed', async () => {
    const state = withDecided([D1]);
    const root = await entry(state, D1.id);
    expect(text(root.querySelector('.decided-when'))).toBe(`Decided by you \u00b7 ${dayLabel(D1.day)}`);
    expect(root.textContent).not.toContain('Decided for you \u00b7');
    expect(root.textContent).not.toContain('This stands unless you change it.');
    expect(root.querySelector('.decided-stands')).toBeNull();
    expect(labels(root).map(labelled)).toEqual([D1.question, D1.why]);
    const was = today.entry(state, D1.id);
    was.querySelector('.decided-stands')!.remove();
    was.querySelector('.decided-when')!.textContent = `Decided by you \u00b7 ${dayLabel(D1.day)}`;
    expect(entryWithoutAdded(root)).toBe(was.outerHTML);
    expect(root.querySelector('a.later-chat')!.getAttribute('href')).toBe('#/chat/d-one');
  });

  it.each([
    ['only a question', { why: undefined }, ['Question'], [D1.question]],
    ['only a why', { question: undefined }, ['Why'], [D1.why]],
    ['a blank question', { question: '  ' }, ['Why'], [D1.why]],
    ['a why that is a number', { why: 7 }, ['Question'], [D1.question]],
  ])('with %s shows that one alone', async (_name, over, names, values) => {
    const root = await entry(withDecided([{ ...D1, ...over }]), D1.id);
    expect(labels(root).map(text)).toEqual(names);
    expect(labels(root).map(labelled)).toEqual(values);
    noNonsense(root);
  });

  it.each([
    ['neither', without(D2, 'by')],
    ['blank ones', { ...without(D2, 'by'), question: ' ', why: '' }],
    ['ones of the wrong kind', { ...without(D2, 'by'), question: {}, why: ['x'] }],
    ['a by of the wrong kind', { ...D2, by: {} }],
    ['a by that is neither word', { ...D2, by: 'me' }],
  ])("with %s is today's sheet", async (_name, d) => {
    const state = withDecided([d]);
    expect((await entry(state, D2.id)).outerHTML).toBe(today.entry(state, D2.id).outerHTML);
  });

  it.each([['gone'], [null]])("for an entry that is not there says today's words: %j", async (arg) => {
    const root = await entry(stateOf(), arg);
    expect(root.textContent).toContain('That one is no longer here.');
    expect(root.outerHTML).toBe(today.entry(stateOf(), arg).outerHTML);
  });

  it("with no display says today's words", async () => {
    const root = await entry(noDisplay(), 'd-one');
    expect(root.textContent).toContain('Nothing here yet.');
    expect(root.outerHTML).toBe(today.entry(noDisplay(), 'd-one').outerHTML);
  });

  it.each(['d-1', 'd-2'])("on the example display is today's sheet: %s", async (id) => {
    expect((await entry(example(), id)).outerHTML).toBe(today.entry(example(), id).outerHTML);
  });

  it('shows markup in the question and the why as text', async () => {
    const root = await entry(withDecided([{ ...D1, question: '<b>Which?</b>', why: '<i>Because.</i>' }]), D1.id);
    expect(labels(root).map(labelled)).toEqual(['<b>Which?</b>', '<i>Because.</i>']);
    expect(root.querySelector('b, i')).toBeNull();
  });

  it('shows the question and the why without their marks', async () => {
    const root = await entry(withDecided([{ ...D1, question: 'Use the **blue** `button`?', why: 'Because **it** [reads](x) well.' }]), D1.id);
    expect(labels(root).map(labelled)).toEqual(['Use the blue button?', 'Because it reads well.']);
  });

  it('has its labels set as ".waits-on .label" is, under a class of the look\'s own that cuts nothing off', async () => {
    const root = await entry(withDecided([D1]), D1.id);
    const rules = rulesOf(readFileSync('site/public/app/look/base.css', 'utf8'));
    const weight = rules.find((r) => r.selectors.includes('.waits-on .label'))!.decls.get('font-weight');
    expect(labels(root)).toHaveLength(2);
    for (const label of labels(root)) {
      const own = plainClass(label)!;
      expect(own).toBeDefined();
      const set = rules.filter((r) => r.ctx.length === 0 && r.selectors.includes(`.${own} .label`));
      expect(set.map((r) => r.decls.get('font-weight')), `.${own} .label`).toContain(weight);
      for (const r of rules.filter((x) => x.selectors.includes(`.${own}`))) expect(r.decls.has('-webkit-line-clamp')).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------------------------------- the plan page

/** The element that holds this piece and no other: the widest one around its title that names no other piece. */
function pieceBlock(root: Element, title: string, titles: string[] = TITLES): HTMLElement {
  const holding = [...root.querySelectorAll<HTMLElement>('*')].filter((el) => el.textContent!.includes(title) && !el.matches('.plain-bar *'));
  let at = holding.at(-1)!;
  expect(at, title).toBeDefined();
  const others = titles.filter((t) => t !== title);
  while (at.parentElement !== null && at.parentElement !== root && !others.some((t) => at.parentElement!.textContent!.includes(t))) {
    at = at.parentElement;
  }
  return at;
}
const STATE_WORDS = /Built|Being built|Waits for you|Not started/g;
const stateWords = (block: Element) => block.textContent!.match(STATE_WORDS) ?? [];
const bar = async (state: unknown): Promise<HTMLElement> => {
  const goal = (await import(/* @vite-ignore */ DAY_JS)).goalView(state);
  return (await import(/* @vite-ignore */ BAR_JS)).goalBar(goal, { link: false });
};
const onePiece = (over: Over) => planOf({ now: nowOf({ done: 0, total: 1, pieces: [{ ...PIECES[5], ...over }] }) });

describe('the plan page with pieces', () => {
  it("has the goal's full title once, in the bar without its link", async () => {
    const root = await planPage(stateOf());
    expect(root.matches('[data-screen="plan"]')).toBe(true);
    expect(root.querySelector('a[href="#/"]')!.textContent).toBe('Home');
    const drawn = root.querySelectorAll('.plain-bar');
    expect(drawn).toHaveLength(1);
    expect(drawn[0]!.outerHTML).toBe((await bar(stateOf())).outerHTML);
    expect(root.querySelector('a[href="#/plan"]')).toBeNull();
    expect(count(root.textContent!, TITLE)).toBe(1);
    expect(root.textContent).not.toMatch(/Intake(?! form)/);
    expect(root.querySelector('.plan-now, [role="progressbar"]')).toBeNull();
  });

  it('has each piece in the order of the plan, after the bar', async () => {
    const root = await planPage(stateOf());
    const blocks = TITLES.map((t) => pieceBlock(root, t));
    expect(follows(root.querySelector('.plain-bar')!, blocks[0]!)).toBe(true);
    for (let i = 1; i < blocks.length; i++) expect(follows(blocks[i - 1]!, blocks[i]!), TITLES[i]).toBe(true);
    for (const title of TITLES) expect(count(root.textContent!, title), title).toBe(1);
  });

  it.each([
    ['Address block', 'Built'],
    ['Date picker', 'Built'],
    ['Error texts', 'Built'],
    ['Phone entry', 'Waits for you'],
    ['Double check', 'Being built'],
    ['Summary view', 'Not started'],
  ])('says in words how %s stands: %s', async (title, words) => {
    const block = pieceBlock(await planPage(stateOf()), title);
    expect(stateWords(block)).toEqual([words]);
  });

  it('gives the day of a built piece by dayLabel, and none where there is none', async () => {
    const root = await planPage(stateOf());
    expect(pieceBlock(root, 'Address block').textContent).toContain('Built 24 Nov 2026');
    expect(dayLabel('2026-11-24')).toBe('24 Nov 2026');
    for (const title of ['Date picker', 'Error texts']) expect(pieceBlock(root, title).textContent).not.toMatch(/\d/);
    noNonsense(root);
  });

  it.each([
    ['another word', { state: 'shipped' }, 'Not started'],
    ['no state', { state: undefined }, 'Not started'],
    ['a day that is a number', { state: 'done', day: 7 }, 'Built'],
    ['a day that is no date', { state: 'done', day: 'soon' }, 'Built'],
  ])('with %s still says one of the words', async (_name, over, words) => {
    const block = pieceBlock(await planPage(withPlan(onePiece(over))), 'Summary view', ['Summary view', ...LATER]);
    expect(stateWords(block)).toEqual([words]);
    expect(block.textContent).not.toMatch(/\d|soon/);
  });

  it('has the area of a piece as a link, and no area line without one', async () => {
    const root = await planPage(stateOf());
    const areas = (title: string) =>
      [...pieceBlock(root, title).querySelectorAll('a[href^="#/group/"]')].map((a) => [a.getAttribute('href'), text(a)]);
    expect(areas('Address block')).toEqual([['#/group/alpha', 'Alpha']]);
    expect(areas('Date picker')).toEqual([['#/group/beta', 'Beta']]);
    expect(areas('Error texts')).toEqual([]);
    expect(pieceBlock(root, 'Error texts').textContent).not.toContain('Not in a lane');
  });

  it('has under a waiting piece what holds it up, each decision as a link to its card', async () => {
    const pieces = PIECES.map((p) => (p.id === 'd' ? { ...p, waits: ['v2-tap', 'v2-session'] } : p));
    const root = await planPage(withPlan(planOf({ now: nowOf({ pieces }) })));
    const block = pieceBlock(root, 'Phone entry');
    expect(block.textContent).toContain('Holds up this piece:');
    const links = [...block.querySelectorAll('a[href^="#/run/"]')];
    expect(links.map((a) => [a.getAttribute('href'), text(a)])).toEqual([['#/run/v2-tap', Q_TAP], ['#/run/v2-session', Q_SESSION]]);
    expect(block.textContent!.indexOf('Holds up this piece:')).toBeLessThan(block.textContent!.indexOf(Q_TAP));
    expect(count(root.textContent!, 'Holds up this piece:')).toBe(1);
  });

  it('shows a question without its marks, under a piece and before what comes next', async () => {
    const items = exampleDisplayV2.items.map((i) => ({
      ...i,
      fields: i.fields.map((f) => (f.name === 'question' ? { ...f, text: `**Which** \`${i.id}\`?` } : f)),
    }));
    const root = await planPage(stateOf({ items }));
    expect(text(pieceBlock(root, 'Phone entry').querySelector('a[href="#/run/v2-tap"]'))).toBe('Which v2-tap?');
    expect(text(sectionOf(root, 'Next')!.querySelector('a[href="#/run/v2-session"]'))).toBe('Which v2-session?');
  });

  it.each([
    ['under its piece', 'Holds up this piece:', ['#/run/v2-tap'], (root: HTMLElement) => pieceBlock(root, 'Phone entry')],
    ['in Next', ASKS_LINE, ['#/run/v2-session', '#/run/v2-confirm'], (root: HTMLElement) => sectionOf(root, 'Next')!],
  ])('has what waits %s as one list, named by its words, which are read on their own too', async (_name, words, links, place) => {
    const block = place(await planPage(stateOf()));
    const list = block.querySelector(`ul[aria-label="${words}"]`)!;
    expect(list).not.toBeNull();
    expect(list.getAttribute('role')).toBe('list');
    expect([...list.querySelectorAll(':scope > li > a')].map((a) => a.getAttribute('href'))).toEqual(links);
    const shown = [...block.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent === words)!;
    // Heard twice is better than not heard.
    expect(shown.closest('[aria-hidden]')).toBeNull();
  });

  it('has no longer a question under its piece once answered on this page', async () => {
    useAnsweredNow((id) => id === 'v2-tap');
    const root = await planPage(stateOf());
    const block = pieceBlock(root, 'Phone entry');
    expect(stateWords(block)).toEqual(['Being built']);
    expect(root.textContent).not.toContain('Holds up this piece:');
    expect(root.querySelector('a[href="#/run/v2-tap"]')).toBeNull();
  });

  it('still has it under its piece when it is held back', async () => {
    const root = await planPage(stateOf({}, { holds: ['v2-tap'] }));
    expect(pieceBlock(root, 'Phone entry').querySelector('a[href="#/run/v2-tap"]')).not.toBeNull();
  });

  it('then has Next, Later and Finished, in that order', async () => {
    const root = await planPage(stateOf());
    expect(headings(root).filter((x) => ['Next', 'Later', 'Finished'].includes(x))).toEqual(['Next', 'Later', 'Finished']);
    expect(follows(pieceBlock(root, 'Summary view'), heading(root, 'Next')!)).toBe(true);
    expect(sectionOf(root, 'Next')!.textContent).toContain('Reminder mails');
    expect(sectionOf(root, 'Later')!.textContent).toContain('A second language');
    for (const name of ['Next', 'Later', 'Finished']) expect(heading(root, name)!.matches('.section-title')).toBe(true);
    noEmptyHeading(root);
  });

  it('has the finished goals newest day first, each with its day', async () => {
    const whole = sectionOf(await planPage(stateOf()), 'Finished')!.textContent!;
    const order = ['Refund flow', 'Export tool', 'Sign-up page'];
    expect(order.map((t) => whole.indexOf(t)).every((x) => x >= 0)).toBe(true);
    for (let i = 1; i < order.length; i++) expect(whole.indexOf(order[i - 1]!)).toBeLessThan(whole.indexOf(order[i]!));
    for (const p of PAST) expect(whole).toContain(dayLabel(p.day));
  });

  it('says first in Next that what comes next waits for you, with a link for each open decision', async () => {
    const root = await planPage(stateOf());
    const section = sectionOf(root, 'Next')!;
    expect(section.textContent!.startsWith('Next' + ASKS_LINE)).toBe(true);
    expect(count(root.textContent!, ASKS_LINE)).toBe(1);
    const links = [...section.querySelectorAll('a[href^="#/run/"]')];
    expect(links.map((a) => [a.getAttribute('href'), text(a)])).toEqual([['#/run/v2-session', Q_SESSION], ['#/run/v2-confirm', Q_CONFIRM]]);
    expect(section.textContent!.indexOf(Q_CONFIRM)).toBeLessThan(section.textContent!.indexOf('Reminder mails'));
  });

  it('has Next for that alone when nothing is next', async () => {
    const root = await planPage(withPlan(planOf({ next: [] })));
    const section = sectionOf(root, 'Next')!;
    expect(section.textContent!.startsWith('Next' + ASKS_LINE)).toBe(true);
    expect(hrefs(section)).toEqual(['#/run/v2-session', '#/run/v2-confirm']);
    noEmptyHeading(root);
  });

  it('counts for Next only a decision in the display and not answered on this page, each once', async () => {
    useAnsweredNow((id) => id === 'v2-confirm');
    const root = await planPage(withPlan(planOf({ asks: ['gone', 'v2-confirm', 'v2-session', 'v2-session', 7, null] })));
    expect(hrefs(sectionOf(root, 'Next')!)).toEqual(['#/run/v2-session']);
  });

  it.each([
    ['absent', undefined],
    ['empty', []],
    ['only a decision that is gone', ['gone']],
    ['only an answered one', ['v2-tap']],
    ['a string', 'v2-session'],
    ['an object', { 0: 'v2-session' }],
  ])('says nothing about what comes next where asks is %s', async (_name, asks) => {
    useAnsweredNow((id) => id === 'v2-tap');
    const root = await planPage(withPlan(planOf({ asks })));
    expect(root.textContent).not.toContain(ASKS_LINE);
    expect(hrefs(sectionOf(root, 'Next')!)).toEqual([]);
    const none = await planPage(withPlan(planOf({ asks, next: [] })));
    expect(headings(none)).not.toContain('Next');
  });

  it.each([
    ['absent', undefined],
    ['empty', []],
    ['a string', 'Refunds'],
    ['an object', { title: 'Refunds', day: '2026-12-09' }],
    ['holding nothing with a title', [null, 7, 'Refunds', {}, { title: '  ', day: '2026-12-09' }, { title: 7, day: '2026-12-09' }]],
  ])('has no Finished where past is %s', async (_name, past) => {
    const root = await planPage(withPlan(planOf({ past })));
    expect(headings(root)).not.toContain('Finished');
    noNonsense(root);
  });

  it('has no heading for Next, Later or Finished with nothing to put there', async () => {
    const root = await planPage(withPlan({ now: nowOf(), next: [], later: [] }));
    for (const name of ['Next', 'Later', 'Finished']) expect(headings(root)).not.toContain(name);
    noEmptyHeading(root);
  });

  it('shows markup in each new text as text', async () => {
    const root = await planPage(
      stateOf({
        groups: exampleDisplayV2.groups.map((g) => (g.id === 'alpha' ? { ...g, name: '<u>Alpha</u>' } : g)),
        items: exampleDisplayV2.items.map((i) => ({ ...i, fields: i.fields.map((f) => (f.name === 'question' ? { ...f, text: `<b>${i.id}</b>` } : f)) })),
        plan: planOf({
          now: nowOf({ title: '<em>Goal</em>', done: 0, total: 1, pieces: [{ ...PIECES[3], title: '<i>Piece</i>' }] }),
          past: [{ id: 'q', title: '<s>Old</s>', day: '2026-12-09' }],
        }),
      }),
    );
    for (const words of ['<em>Goal</em>', '<i>Piece</i>', '<u>Alpha</u>', '<b>v2-tap</b>', '<b>v2-session</b>', '<s>Old</s>']) {
      expect(root.textContent).toContain(words);
    }
    expect(root.querySelector('u, b, i, s, em')).toBeNull();
  });
});

const NO_PIECES: [string, unknown][] = [
  ['a goal that is only counted', COUNTED],
  ['pieces that are not the whole list', nowOf({ pieces: PIECES.slice(1) })],
  ['pieces holding what is no object', nowOf({ pieces: [...PIECES.slice(1), null] })],
  ['pieces that are a string', nowOf({ pieces: 'six' })],
  ['a goal not counted', { id: 'p-1', title: TITLE, done: 0, total: 0, pieces: [] }],
  ['nothing under way', null],
];

describe("the plan page without pieces, or with nothing under way, is today's", () => {
  it.each(NO_PIECES)('with %s and neither asks nor past: the same page', async (_name, now) => {
    const state = withPlan({ now, next: NEXT, later: LATER });
    expect((await planPage(state)).outerHTML).toBe(today.plan(state).outerHTML);
  });

  it.each(NO_PIECES)('with %s: Finished added after it', async (_name, now) => {
    const state = withPlan({ now, next: NEXT, later: LATER, past: PAST });
    const root = await planPage(state);
    const section = sectionOf(root, 'Finished')!;
    expect(section).toBe(root.lastElementChild);
    const whole = section.textContent!;
    expect(whole.indexOf('Refund flow')).toBeLessThan(whole.indexOf('Export tool'));
    expect(whole.indexOf('Export tool')).toBeLessThan(whole.indexOf('Sign-up page'));
    expect(whole).toContain(dayLabel('2026-12-09'));
    const copy = root.cloneNode(true) as HTMLElement;
    sectionOf(copy, 'Finished')!.remove();
    expect(copy.outerHTML).toBe(today.plan(state).outerHTML);
  });

  it.each(NO_PIECES)('with %s: what comes next waits for you, first in Next', async (_name, now) => {
    const state = withPlan({ now, next: NEXT, later: LATER, asks: ASKS });
    const root = await planPage(state);
    const was = today.plan(state);
    const section = sectionOf(root, 'Next')!;
    expect(section.textContent!.startsWith('Next' + ASKS_LINE)).toBe(true);
    expect(hrefs(section)).toEqual(['#/run/v2-session', '#/run/v2-confirm']);
    expect(section.querySelector('ol')!.outerHTML).toBe(was.querySelector('.plan-next ol')!.outerHTML);
    expect(root.querySelector('.plan-now')!.outerHTML).toBe(was.querySelector('.plan-now')!.outerHTML);
    expect(root.querySelector('.plan-later')!.outerHTML).toBe(was.querySelector('.plan-later')!.outerHTML);
    expect(root.querySelector('.plain-bar')).toBeNull();
  });

  it('with nothing next, has Next for those words alone, before Later', async () => {
    const root = await planPage(withPlan({ now: COUNTED, next: [], later: LATER, asks: ASKS }));
    expect(headings(root).filter((x) => x === 'Next' || x === 'Later')).toEqual(['Next', 'Later']);
    expect(sectionOf(root, 'Next')!.textContent!.startsWith('Next' + ASKS_LINE)).toBe(true);
    noEmptyHeading(root);
  });

  it.each([
    ['no plan', undefined],
    ['a plan that is a string', 'soon'],
    ['a plan that is a list', []],
  ])("with %s is today's page", async (_name, plan) => {
    const state = withPlan(plan);
    expect((await planPage(state)).outerHTML).toBe(today.plan(state).outerHTML);
  });

  it("with no display says today's words", async () => {
    const root = await planPage(noDisplay());
    expect(root.textContent).toContain('Nothing here yet.');
    expect(root.outerHTML).toBe(today.plan(noDisplay()).outerHTML);
  });

  it("on the example display is today's page", async () => {
    const root = await planPage(example());
    expect(root.outerHTML).toBe(today.plan(example()).outerHTML);
    noEmptyHeading(root);
  });
});

// ---------------------------------------------------------------------------------------- the rules of a row's question

describe("a row's question in base.css", () => {
  const rules = () => rulesOf(readFileSync('site/public/app/look/base.css', 'utf8'));
  const setting = (selector: string) =>
    Object.fromEntries(rules().filter((r) => r.selectors.includes(selector)).flatMap((r) => [...r.decls]));

  it('stands on lines of its own above the text', () => {
    expect(setting('.plain-words')).toMatchObject({ display: 'flex', 'flex-direction': 'column' });
  });

  it('is at least 13 px, muted, and not cut off', () => {
    const asked = setting('.plain-asked');
    expect(parseFloat(asked['font-size']!)).toBeGreaterThanOrEqual(13);
    expect(asked['color']).toBe('var(--muted)');
    for (const cut of ['-webkit-line-clamp', 'line-clamp', 'overflow', 'white-space', 'text-overflow', 'max-height', 'height']) {
      expect(asked[cut], cut).toBeUndefined();
    }
  });
});

// ------------------------------------------------------------------------------------- the pages follow a held answer

describe('the plan and Area pages follow an answer while they are open', () => {
  const T0 = new Date('2026-12-02T22:00:00Z');
  let loads: string[];
  const added: [EventTarget, string, any][] = [];

  const app = () => document.getElementById('app')!;
  const page = (name: 'plan' | 'group' | 'home') => app().querySelector<HTMLElement>(`[data-screen="${name}"]`)!;
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };
  /** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
  const go = async (hash: string) => {
    if (location.hash === hash) return;
    const moved = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
    location.hash = hash;
    await moved;
    await advance(0);
  };
  const stateReads = () => loads.filter((u) => u === '/api/state').length;
  const open = async (hash: string) => {
    await go(hash);
    const state = answeringState({ display: { ...exampleDisplayV2, decided: DECIDED, plan: planOf() } });
    const fetcher = async (url: string) => {
      loads.push(url);
      return { ok: true, status: 200, json: async () => (url === '/api/state' ? state : {}) };
    };
    const look = {
      screens: {
        home: (await import(/* @vite-ignore */ '../public/app/look/' + 'home.js')).mountedHome,
        group: (await import(/* @vite-ignore */ AREA_JS)).areaScreen,
        plan: (await import(/* @vite-ignore */ PLAN_JS)).planScreen,
      },
    };
    await (load as any)(fetcher, () => {}, [{}, {}, {}, holdSlot, {}, {}], look);
    await advance(0);
  };
  const answer = async (item: string) => {
    expect(await holdAnswer(signedFor(itemById(item), 'proposed', MODES[0]!, 1))).toEqual({ ok: true });
    await advance(600);
  };
  const undoByStrip = async () => {
    const button = app().querySelector('.hold-strip button.held-undo');
    expect(button, 'Undo on the strip').not.toBeNull();
    button!.dispatchEvent(new Event('click', { bubbles: true }));
    await advance(0);
  };

  beforeEach(async () => {
    loads = [];
    for (const target of [window, document] as EventTarget[]) {
      const real = target.addEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
        if (fn !== null) added.push([target, type, fn]);
        real(type, fn, o);
      }) as never);
    }
    vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
    vi.setSystemTime(T0);
    resetHoldState();
    resetCardState();
    resetCardLines();
    useAnsweredNow(answeredNow, unsettledAway);
    useAnswerPhase(answerPhase);
    useIdbFactory(fakeIdb().factory as never);
    const net = fakeFetch();
    vi.stubGlobal('fetch', net.fetcher);
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(MODES[0]!), answeringChanged });
    const main = document.createElement('main');
    main.id = 'app';
    document.body.replaceChildren(main);
  });
  afterEach(() => {
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
    resetHoldState();
    useHold(null);
    resetCardState();
    resetCardLines();
    useIdbFactory(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('the plan page: an answer given takes the question away, and its Undo brings it back, with no state read', async () => {
    await open('#/plan');
    const block = () => pieceBlock(page('plan'), 'Phone entry');
    expect(stateWords(block())).toEqual(['Waits for you']);
    const reads = stateReads();
    await answer('v2-tap');
    expect(stateWords(block())).toEqual(['Being built']);
    expect(page('plan').querySelector('a[href="#/run/v2-tap"]')).toBeNull();
    await undoByStrip();
    expect(stateWords(block())).toEqual(['Waits for you']);
    expect(block().querySelector('a[href="#/run/v2-tap"]')).not.toBeNull();
    expect(app().querySelectorAll('[data-screen="plan"]')).toHaveLength(1);
    expect(stateReads()).toBe(reads);
  });

  it('the Area page: an answered row leaves, and its Undo brings it back, with no state read', async () => {
    await open('#/group/alpha');
    const waiting = () => page('group').querySelector('.group-waiting')!.textContent!;
    expect(waiting()).toContain(Q_TAP);
    const reads = stateReads();
    await answer('v2-tap');
    expect(waiting()).not.toContain(Q_TAP);
    await undoByStrip();
    expect(waiting()).toContain(Q_TAP);
    expect(text(page('group').querySelector('.run-start'))).toBe('Answer these');
    expect(rowIds(page('group'))).toEqual(['d-one', 'd-two']);
    expect(stateReads()).toBe(reads);
  });

  it.each([
    ['#/plan', 'plan', '#/group/alpha', 2],
    ['#/group/alpha', 'group', '#/decided', 0],
  ] as const)('%s keeps the focus on the same link, without scrolling', async (hash, name, href, nth) => {
    await open(hash);
    const links = () => [...page(name).querySelectorAll<HTMLAnchorElement>(`a[href="${href}"]`)];
    const old = page(name);
    links()[nth]!.focus();
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    await answer('v2-tap');
    expect(page(name)).not.toBe(old);
    expect(document.activeElement).toBe(links()[nth]);
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  });

  it.each([
    ['#/plan', 'plan', 'v2-check'],
    ['#/group/alpha', 'group', 'v2-session'],
  ] as const)('%s keeps its node where a change alters nothing on it', async (hash, name, item) => {
    await open(hash);
    const old = page(name);
    await answer(item);
    expect(app().querySelector('.hold-strip')).not.toBeNull();
    expect(page(name)).toBe(old);
  });

  it('the home and these pages each follow with their own refresh', async () => {
    await open('#/plan');
    const first = page('plan');
    await go('#/');
    const before = first.outerHTML;
    await answer('v2-tap');
    expect(first.outerHTML).toBe(before);
    expect(page('home').querySelector('a[href="#/list"]')!.textContent).toContain('4 decisions');
    await go('#/plan');
    expect(stateWords(pieceBlock(page('plan'), 'Phone entry'))).toEqual(['Being built']);
    await undoByStrip();
    expect(stateWords(pieceBlock(page('plan'), 'Phone entry'))).toEqual(['Waits for you']);
    await go('#/');
    expect(page('home').querySelector('a[href="#/list"]')!.textContent).toContain('5 decisions');
  });
});

// ------------------------------------------------------------------------------------------------------ every screen

const SCREENS: [string, (state: unknown, over?: Over) => Promise<HTMLElement>][] = [
  ['the Area page', (s, o) => area(s, 'alpha', o)],
  ['Decided', (s, o) => decided(s, o)],
  ['one entry', (s, o) => entry(s, 'd-one', o)],
  ['the plan page', (s, o) => planPage(s, o)],
];

describe('every screen', () => {
  it.each(SCREENS)('%s is new at each draw and follows the state it is given', async (_name, draw) => {
    const state = stateOf();
    const before = JSON.stringify(state);
    const one = await draw(state);
    const two = await draw(state);
    expect(two).not.toBe(one);
    expect(two.outerHTML).toBe(one.outerHTML);
    expect(JSON.stringify(state)).toBe(before);
    const empty = await draw(noDisplay());
    expect(empty.textContent).toContain('Nothing here yet.');
    expect((await draw(state)).outerHTML).toBe(one.outerHTML);
  });

  it.each(SCREENS.filter(([name]) => name !== 'Decided'))("%s takes none of the slots' rows", async (_name, draw) => {
    const mine = slotRow();
    const root = await draw(stateOf(), { entries: [mine] });
    expect(root.contains(mine)).toBe(false);
    expect(root.querySelector('a[href="#/answers"]')).toBeNull();
  });

  it.each(SCREENS)('%s does not throw on new keys of the wrong kind', async (_name, draw) => {
    const junk = { by: [], question: 7, why: {} };
    const state = stateOf({
      ...vocab({}),
      decided: DECIDED.map((d) => ({ ...d, ...junk })),
      plan: planOf({ now: nowOf({ short: 7, pieces: PIECES.map((p) => ({ ...p, waits: 'v2-tap', day: {} })) }), past: 7, asks: 7 }),
    });
    noNonsense(await draw(state));
  });
});
