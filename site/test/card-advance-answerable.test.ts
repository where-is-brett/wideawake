// @vitest-environment happy-dom
// Card advance: the count holds only what can be answered. An item that needs him again is counted only
// when its card in the kept display draws Confirm, by the card's own reading of its kind; what its own card and
// "Your answers" show does not change.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { heldPut, useIdbFactory } from '../public/app/device-key.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import {
  addCardLines,
  answeredNow,
  checkHeld,
  holdAnswer,
  keepState,
  lineFor,
  needsYou,
  receiptLineFor,
  resetCardLines,
  resetHoldState,
  setCoordinatorForTests,
  useHold,
} from '../public/app/answer.js';
import { cardKind } from '../public/app/model.js';
import { answeringChanged, resetCardState } from '../public/app/view-confirm.js';
import { w31 } from '../public/app/view-held.js';
import { W14, renderYourAnswers } from '../public/app/view-answers.js';
import { useMotion } from '../public/app/motion.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { renderRun, useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';
import { renderHome } from '../public/app/view-home.js';
import { renderList } from '../public/app/view-list.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const END = '#end';
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
// v2-session has no `by` field: a session-kind card, drawn with the plain row and no Confirm.
const SESSION = 'v2-session';
const NOT_RECORDED = '2026-12-02T21:00:00.000Z';

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
/** What the announcer's region said, each change once. */
let seen: string[] = [];

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const regionText = () => (document.body.querySelector('[aria-live]') as HTMLElement | null)?.textContent ?? '';
/** Samples the region every 50 ms for `ms`; every change is added to `seen`. */
const watch = async (ms: number) => {
  for (let t = 0; t < ms; t += 50) {
    const now = regionText();
    if (seen.length === 0 || seen[seen.length - 1] !== now) seen.push(now);
    await advance(50);
  }
  const last = regionText();
  if (seen.length === 0 || seen[seen.length - 1] !== last) seen.push(last);
};
const spokenCounts = () => seen.filter((x) => x.endsWith('not delivered'));
const hrefOf = (id: string) => '#/run/' + encodeURIComponent(id);
const control = (root: ParentNode) => root.querySelector('a.run-attention') as HTMLAnchorElement | null;
const ids = () => needsYou().map((x) => x.item);

beforeEach(() => {
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  seen = [];
  resetAnnouncerForTests();
  useMotion(null);
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetPageMemory();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  useNeedsYou(needsYou);
  useAnsweredNow(answeredNow);
});
afterEach(() => {
  resetAnnouncerForTests();
  useNeedsYou(needsYou);
  useAnsweredNow(answeredNow);
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  useIdbFactory(null);
  setVisibility('visible');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(MODES)('only what can be answered is counted, $mode', (m: Mode) => {
  const onState = (over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode: m.mode }, ...over });
  const holdFakes = () => {
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
    setCoordinatorForTests('the coordinator');
  };
  const hold = (n: number, item: string) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));
  /** The answer's reply (the reply to the `send`th send, from 0) is a refusal with this word, then its send at 60 s. */
  const refuse = async (n: number, item: string, word: string, send = 0) => {
    net.answers[send] = { status: word === 'ended' ? 409 : 422, body: { error: word } };
    expect(await hold(n, item)).toEqual({ ok: true });
    await advance(60_000);
  };
  /** A record written straight into the store, as an earlier visit leaves it. */
  const record = (n: number, item: string, at: number) => heldPut({ id: ID(n), item, choice: 'proposed', text: 'No, email only.', at, state: 'held' });
  const row = (id: string, item: string, receiptState: string, at = NOT_RECORDED) => ({
    id,
    item,
    kind: m.tap,
    choice: 'proposed',
    text: 't',
    day: '2026-12-03',
    at,
    sessionFrom: null,
    receipt: { state: receiptState, commit: null, reason: null, at },
  });
  /** The kept state, as the answers slot keeps it on each draw. */
  const kept = (over: Record<string, unknown> = {}) => {
    const st = onState(over);
    keepState(st);
    return st;
  };
  /** No run control, no end-screen trouble title, no Home control and no list tag on this state. */
  const countedNowhere = (st: any) => {
    expect(control(renderRun(st, null, OTHER, T0)), 'run control').toBeNull();
    const end = renderRun(st, null, END, T0);
    expect(end.querySelector('.run-end-title.tone-trouble'), 'end trouble title').toBeNull();
    expect(end.querySelector('.run-end-title')?.textContent).toBe(`${exampleDisplayV2.items.length} left`);
    expect(control(renderHome(st, T0)), 'Home control').toBeNull();
    expect(renderList(st).querySelector('.attention-tag'), 'list tag').toBeNull();
  };

  beforeEach(() => holdFakes());

  it('the fixture: v2-session is session-kind, so its card draws no Confirm', () => {
    const st = onState();
    expect(cardKind(st.display.items.find((i: any) => i.id === SESSION), st)).toBe('session');
    expect(cardKind(st.display.items.find((i: any) => i.id === ITEM), st)).toBe('tap');
  });

  it('a not-recorded receipt for a session-kind item is not in needsYou, not counted, not spoken', async () => {
    const st = kept({ yourAnswers: [row('r-1', SESSION, 'not-recorded')] });
    await watch(500);
    expect(ids()).toEqual([]);
    countedNowhere(st);
    expect(spokenCounts()).toEqual([]);
  });

  it('a not-recorded receipt for an answerable item beside it is still counted, and the control leads there', async () => {
    const st = kept({ yourAnswers: [row('r-1', SESSION, 'not-recorded', '2026-12-02T20:00:00.000Z'), row('r-2', ITEM, 'not-recorded')] });
    await watch(500);
    expect(ids()).toEqual([ITEM]);
    const a = control(renderRun(st, null, OTHER, T0))!;
    expect([a.textContent, a.getAttribute('href')]).toEqual(['1 not delivered', hrefOf(ITEM)]);
    const home = control(renderHome(st, T0))!;
    expect([home.textContent, home.getAttribute('href')]).toEqual(['1 not delivered', hrefOf(ITEM)]);
    const tagged = [...renderList(st).querySelectorAll('.list-row')].filter((r) => r.querySelector('.attention-tag'));
    expect(tagged.map((r) => r.getAttribute('data-item'))).toEqual([ITEM]);
    expect(spokenCounts()).toEqual(['1 not delivered']);
  });

  it("an earlier visit's W31 for a session-kind item is not counted, not spoken, and the control does not lead there", async () => {
    await record(1, SESSION, T0.getTime() - 180_000);
    await checkHeld();
    expect(lineFor(SESSION)?.line.textContent).toBe(w31('the coordinator'));
    const st = kept();
    await watch(500);
    expect(ids()).toEqual([]);
    countedNowhere(st);
    expect(spokenCounts()).toEqual([]);
    // A newer refusal on an answerable card: the control counts it alone and leads to it, not to the older W31.
    await refuse(2, ITEM, 'rev');
    await watch(500);
    expect(ids()).toEqual([ITEM]);
    const a = control(renderRun(st, null, OTHER, T0))!;
    expect([a.textContent, a.getAttribute('href')]).toEqual(['1 not delivered', hrefOf(ITEM)]);
    const home = control(renderHome(st, T0))!;
    expect([home.textContent, home.getAttribute('href')]).toEqual(['1 not delivered', hrefOf(ITEM)]);
    const end = renderRun(st, null, END, T0).querySelector('.run-end')!;
    expect([end.querySelector('.run-end-title')?.textContent, end.querySelector('.role-primary')?.textContent, end.querySelector('.role-primary')?.getAttribute('href')]).toEqual(['1 answer needs you', 'Open it', hrefOf(ITEM)]);
    expect(spokenCounts()).toEqual(['1 not delivered']);
  });

  it("what such an item's own card line and its Your-answers row show does not change: still Not recorded", async () => {
    const st = kept({ yourAnswers: [row('r-1', SESSION, 'not-recorded')] });
    expect(ids()).toEqual([]);
    // The card's reading of its receipt is unchanged: the "Not recorded" line, keeping Confirm.
    const r = receiptLineFor(SESSION)!;
    expect(r.confirm).toBe(true);
    expect(r.line.textContent).toBe(`${W14.notRecorded} Dismiss`);
    // Your answers still draws the row, reading Not recorded.
    const node = renderYourAnswers(st) as Element;
    expect(node.textContent).toContain(W14.notRecorded);
  });

  it('a W31 for an item made session-kind by a newer display leaves the count when that display is kept', async () => {
    await record(1, ITEM, T0.getTime() - 180_000);
    await checkHeld();
    const before = kept();
    await watch(500);
    expect(ids()).toEqual([ITEM]);
    expect(control(renderHome(before, T0))?.textContent).toBe('1 not delivered');
    // The newer display drops its `by` field: the same item, now answered only in its session.
    const items = exampleDisplayV2.items.map((i) => (i.id === ITEM ? { ...i, fields: i.fields.filter((f) => f.name !== 'by') } : i));
    const after = kept({ display: { ...exampleDisplayV2, items } });
    await watch(500);
    expect(ids()).toEqual([]);
    countedNowhere(after);
    expect(spokenCounts()).toEqual(['1 not delivered']);
  });

  it('a refused answer whose card line withholds Confirm is never counted', async () => {
    // A source whose refusal line withholds Confirm for this word, as read-back's blocked line does.
    addCardLines({ lineForRefusal: (_item: string, error: string) => (error === 'rev' ? { line: h('p', null, 'Blocked.'), confirm: false } : null) });
    await refuse(1, ITEM, 'rev');
    expect(lineFor(ITEM)?.confirm).toBe(false);
    expect(ids()).toEqual([]);
    const st = kept();
    expect(ids()).toEqual([]);
    countedNowhere(st);
  });
});
