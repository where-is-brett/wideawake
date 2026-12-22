// @vitest-environment happy-dom
// A sent answer leaves the list and the area screen, and every count agrees with the rows, before and after the state
// lists it live. Undo stays reachable while the row is gone, and brings the row back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, setVisibility } from './fake-answering.ts';
import { useIdbFactory } from '../public/app/device-key.js';
import { holdAnswer, keepState, resetCardLines, resetHoldState, setCoordinatorForTests, startHold, stripNode, undo, useHold } from '../public/app/answer.js';
import { offers } from '../public/app/model.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { resetCardState } from '../public/app/view-confirm.js';
import { deps as answersDeps, openYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { renderHome } from '../public/app/view-home.js';
import { renderList } from '../public/app/view-list.js';
import { renderGroup } from '../public/app/view-group.js';
import '../public/app/slots/hold.js';
import { h } from '../public/app/h.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const GROUP = 'alpha';
const COORD = exampleDisplayV2.vocab.coordinator;

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let mode: Mode;

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const sends = () => net.calls.filter((c) => c.url === '/api/answers');
const display = () => ({ ...exampleDisplayV2, items: exampleDisplayV2.items.map((i) => ({ ...i, answerAt: `${i.id} desk` })) });
const stateOf = (over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode: mode.mode }, display: display(), ...over });
const draw = async (state: unknown) => {
  startHold(state as never);
  keepState(state as never);
  await advance(0);
};
const hold = () => {
  const it = itemById(ITEM);
  const key = (offers(it as any) as any[])[0].key as string;
  return holdAnswer(signedFor(it, key, mode, 1));
};
const text = (n: Element | null) => n?.textContent ?? '';
const rowsIn = (root: ParentNode) => root.querySelectorAll('.list-row').length;
const hasRow = (root: ParentNode, item: string) => root.querySelector(`.list-row[data-item="${item}"]`) !== null;
const groupIds = (state: any) => [...new Set((state.display.items as any[]).map((i) => i.group as string))];
const headOf = (list: Element, g: string) => text(list.querySelector(`.list-group[data-group="${g}"] .group-count`));
const rowsOfGroup = (list: Element, g: string) => list.querySelectorAll(`.list-group[data-group="${g}"] .list-row`).length;
const heroNum = (state: unknown) => Number(text(renderHome(state as never, T0).querySelector('.hero-num')));
const buttonIn = (root: Element | null, label: string) => (root === null ? undefined : [...root.querySelectorAll('button')].find((b) => b.textContent === label));

/** Every group: the list's rows equal the area screen's rows, and (with nothing held for later) the list's head. */
const agree = (state: any) => {
  const list = renderList(state) as Element;
  let total = 0;
  for (const g of groupIds(state)) {
    const inList = rowsOfGroup(list, g);
    const area = renderGroup(state, g) as Element;
    expect(area.querySelectorAll('.group-waiting .list-row').length, `group ${g}: the area screen has the list's rows`).toBe(inList);
    if (inList > 0) expect(Number.parseInt(headOf(list, g), 10), `group ${g}: the head equals its rows`).toBe(inList);
    total += inList;
  }
  return list;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  setVisibility('visible');
  useIdbFactory(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(MODES)('F7: a sent answer leaves the list and the area screen, $mode', (m: Mode) => {
  beforeEach(() => {
    mode = m;
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
    setCoordinatorForTests(COORD);
  });

  it('while held, when sent with no new state, and in the next state that lists it: the row is gone, the heads and Home agree with the rows', async () => {
    const state = stateOf();
    await draw(state);
    const before = agree(state);
    expect(hasRow(before, ITEM), 'before: the row is there').toBe(true);
    expect(rowsOfGroup(before, GROUP), 'before: two rows in the group').toBe(2);
    expect(headOf(before, GROUP)).toBe('2');
    const heroBefore = heroNum(state);

    expect(await hold()).toEqual({ ok: true });
    await advance(30_000);
    const held = agree(state);
    expect(hasRow(held, ITEM), 'held: the list has no row').toBe(false);
    expect(hasRow(renderGroup(state, GROUP) as Element, ITEM), 'held: the area screen has no row').toBe(false);
    expect(headOf(held, GROUP)).toBe('1');
    expect(heroNum(state)).toBe(heroBefore - 1);

    await advance(30_000);
    expect(sends(), 'sent at the Confirm, and not again at +60 s').toHaveLength(1);
    const sent = agree(state);
    expect(hasRow(sent, ITEM), 'sent: the list has no row, with no new state drawn').toBe(false);
    expect(hasRow(renderGroup(state, GROUP) as Element, ITEM), 'sent: the area screen has no row').toBe(false);
    expect(headOf(sent, GROUP)).toBe('1');
    expect(heroNum(state)).toBe(heroBefore - 1);

    const next = stateOf({ liveAnswers: [{ item: ITEM, at: '2026-12-02T22:01:00Z' }] });
    await draw(next);
    const listed = agree(next);
    expect(hasRow(listed, ITEM), 'next state: still no row').toBe(false);
    expect(hasRow(renderGroup(next, GROUP) as Element, ITEM)).toBe(false);
    expect(headOf(listed, GROUP)).toBe('1');
    expect(heroNum(next)).toBe(heroBefore - 1);
  });

  it('a group left with no rows is dropped from the list, and its area screen shows its quiet form, not a blank', async () => {
    const only = stateOf({ display: { ...display(), items: display().items.filter((i) => i.group !== GROUP || i.id === ITEM) } });
    await draw(only);
    expect(rowsOfGroup(renderList(only) as Element, GROUP), 'one row before').toBe(1);
    expect(await hold()).toEqual({ ok: true });
    await advance(5_000);
    const list = agree(only);
    expect(list.querySelector(`.list-group[data-group="${GROUP}"]`), 'the empty group is dropped').toBeNull();
    const area = renderGroup(only, GROUP) as Element;
    expect(area.querySelector('.group-waiting'), 'no empty rows block').toBeNull();
    expect(area.querySelector('.run-start'), 'no run to start').toBeNull();
    // The page's existing quiet form: its empty line, or (when the group has news) the news in place of it.
    const quiet = area.querySelector('.group-empty') !== null || area.querySelector('.group-news') !== null;
    expect(quiet, 'the quiet form, not a blank').toBe(true);
    if (area.querySelector('.group-empty') !== null) expect(text(area.querySelector('.group-empty'))).toContain('Nothing waits on you here');
  });

  it('Undo brings the row back on both screens, the head and Home with it; Undo is reachable from the strip and from Your answers while the row is gone', async () => {
    const state = stateOf();
    await draw(state);
    const heroBefore = heroNum(state);
    expect(await hold()).toEqual({ ok: true });
    await advance(30_000);
    expect(hasRow(agree(state), ITEM)).toBe(false);
    const strip = stripNode();
    expect(buttonIn(strip as Element | null, 'Undo'), 'the strip offers Undo').toBeTruthy();
    answersDeps.post = async () => ({ status: 200, body: { held: [] } }) as never;
    openYourAnswers();
    const answers = renderYourAnswers(state as never) as Element;
    document.getElementById('app')!.replaceChildren(answers);
    await advance(0);
    expect(buttonIn(answers, 'Undo'), 'Your answers offers Undo').toBeTruthy();
    expect(await undo(ID(1), 'line')).toBe(true);
    await advance(0);
    const back = agree(state);
    expect(hasRow(back, ITEM), 'the row is back in the list').toBe(true);
    expect(hasRow(renderGroup(state, GROUP) as Element, ITEM), 'and on the area screen').toBe(true);
    expect(headOf(back, GROUP)).toBe('2');
    expect(heroNum(state)).toBe(heroBefore);
    await advance(10 * 60_000);
    expect(sends(), 'it was sent once, at the Confirm, and never again').toHaveLength(1);
    expect(net.calls.filter((c) => c.url === '/api/answers/withdraw'), 'the Undo asked the site to withdraw it').toHaveLength(1);
  });
});
