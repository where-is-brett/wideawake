// @vitest-environment happy-dom
// Walk fixes for answering, second: the held line's trouble tone drawn (X1), Your answers and the hold agreeing on an
// earlier load's record that reads W31 (X2 to X6), and Home's "not recorded" link following the hold in place (X7).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { heldPut, useIdbFactory } from '../public/app/device-key.js';
import * as hold from '../public/app/answer.js';
import { checkHeld, holdAnswer, keepState, lineFor, needsYou, resetHoldState, setCoordinatorForTests, useHold } from '../public/app/answer.js';
import { answeringChanged } from '../public/app/view-confirm.js';
import { w31 } from '../public/app/view-held.js';
import { EMPTY_TITLE, deps as answersDeps, openYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { renderHome } from '../public/app/view-home.js';
import * as run from '../public/app/view-run.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';
import '../public/app/slots/hold.js';
import '../public/app/slots/answers.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const ASKED = '/api/answers/held';
const COORD = exampleDisplayV2.vocab.coordinator;
const W31_TEXT = w31(COORD);
const QUESTION = 'Should the form ask for a phone number?';
const ANSWER_TEXT = 'No, email only.';

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const settle = async () => {
  for (let i = 0; i < 5; i++) await advance(0);
};
const text = (n: Element | null) => n?.textContent ?? '';
const asks = () => net.calls.filter((c) => c.url === ASKED);
/** Waits on a condition in at most 50 rounds, and ends in a labelled expect. */
const until = async (label: string, cond: () => boolean) => {
  for (let rounds = 0; rounds < 50 && !cond(); rounds++) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((res) => setImmediate(res));
  }
  expect(cond(), label).toBe(true);
};
/** The new read-only export; null until it exists, so a case fails on its assertion. */
const notHeld = (): Map<string, { item: string; at: number }> | null => {
  const f = (hold as Record<string, unknown>).notHeldOfLoad;
  return typeof f === 'function' ? (f as () => Map<string, { item: string; at: number }>)() : null;
};
/** A record written straight into the store, as an earlier load leaves it. */
async function record(n: number, item: string, at: number, state: 'held' | 'sending' = 'held', words = ANSWER_TEXT) {
  const ok = await heldPut({ id: ID(n), item, choice: 'proposed', text: words, at, state });
  useIdbFactory(idb.factory);
  return ok;
}
const display = { ...exampleDisplayV2, items: exampleDisplayV2.items.map((i) => ({ ...i, answerAt: `${i.id} desk` })) };
/** Your answers opened and drawn into the page, the Worker holding nothing. */
async function openAnswers(over: Record<string, unknown> = {}, post: (p: string, b: unknown) => Promise<any> = async () => ({ status: 200, body: { held: [] } })): Promise<Element> {
  answersDeps.post = post as never;
  openYourAnswers();
  const node = renderYourAnswers(answeringState({ answering: { ...ANSWERING_ON }, display, ...over }) as never) as Element;
  app().replaceChildren(node);
  await settle();
  return node;
}
const cardsOf = (node: Element) => [...node.querySelectorAll('section.card')];

beforeEach(() => {
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetHoldState();
  resetYourAnswers();
  resetPageMemory();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  (run as any).setHomeRefresh?.(null);
  resetHoldState();
  useHold(null);
  resetYourAnswers();
  resetPageMemory();
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ---- K1: the style sheet ----

describe('X1: the held line in the trouble tone', () => {
  const lines = () => readFileSync(process.cwd() + '/site/public/app.css', 'utf8').split('\n');

  it('app.css holds .held-line.tone-trouble on its own line, once, after the .held-line rule and the held line\'s join rule', () => {
    const l = lines();
    const rule = '.held-line.tone-trouble { color: var(--danger); }';
    const base = l.findIndex((x) => x.startsWith('.held-line {'));
    const join = l.indexOf('.held-line .held-join .held-undo { padding-inline-end: 0; }');
    expect(base).toBeGreaterThanOrEqual(0);
    expect(join).toBeGreaterThan(base);
    expect(l.filter((x) => x === rule)).toHaveLength(1);
    expect(l.indexOf(rule)).toBeGreaterThan(join);
  });

  it('the .tone-trouble and .held-line rules are unchanged', () => {
    const l = lines();
    expect(l).toContain('.tone-trouble { color: var(--danger); font-weight: 600; }');
    expect(l).toContain(
      '.held-line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin: 0; font-size: 15px; color: var(--muted); }',
    );
  });
});

// ---- K2: Your answers and the hold ----

describe.each(MODES)('walk fixes 2: Your answers and the hold, $mode', (m: Mode) => {
  const own = (n: number, item = ITEM) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));
  const plug = () => {
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
    setCoordinatorForTests(COORD);
  };
  beforeEach(plug);

  it('X2: a held record 600 s old, not named: needsYou lists it, notHeldOfLoad has it, Your answers draws one W31 row with its question and answer, no empty line', async () => {
    const at = T0.getTime() - 600_000;
    await record(1, ITEM, at);
    await checkHeld();
    expect(asks().map((c) => c.body.ids)).toEqual([[ID(1)]]);
    expect(needsYou()).toEqual([{ item: ITEM, at }]);
    const got = notHeld();
    expect(got).toBeInstanceOf(Map);
    expect([...(got ?? new Map())]).toEqual([[ID(1), { item: ITEM, at }]]);
    const node = await openAnswers();
    await until('the W31 row is drawn', () => cardsOf(node).length === 1);
    const card = cardsOf(node)[0]!;
    expect(text(card)).toContain(QUESTION);
    expect(text(card)).toContain(ANSWER_TEXT);
    expect(text(card)).toContain(W31_TEXT);
    expect(text(node)).not.toContain(EMPTY_TITLE);
  });

  it('X3: the same record 30 s old: left out of needsYou and notHeldOfLoad during the deferral; after the re-ask that does not name it, its row is drawn on the redraw, and the empty line is gone', async () => {
    await record(1, ITEM, T0.getTime() - 30_000);
    await checkHeld();
    expect(asks()).toHaveLength(1);
    expect(needsYou()).toEqual([]);
    expect(notHeld()).toBeInstanceOf(Map);
    expect(notHeld()?.size).toBe(0);
    const node = await openAnswers();
    expect(cardsOf(node)).toHaveLength(0);
    await advance(WRITE_TIMEOUT_MS - 1);
    expect(needsYou()).toEqual([]);
    expect(notHeld()?.size).toBe(0);
    await advance(1);
    expect(asks()).toHaveLength(2);
    expect(needsYou().map((x) => x.item)).toEqual([ITEM]);
    // The redraw the hold's change triggers: the same node, no reopen.
    await until('the W31 row is drawn on the redraw', () => cardsOf(node).length === 1);
    expect(text(cardsOf(node)[0]!)).toContain(W31_TEXT);
    expect(text(node)).not.toContain(EMPTY_TITLE);
  });

  it('X4: the item\'s latest entry a newer held answer of this load: notHeldOfLoad leaves the old record out and Your answers draws no W31 row for it', async () => {
    await record(1, ITEM, T0.getTime() - 600_000, 'held', 'the older answer');
    expect(await own(2)).toEqual({ ok: true });
    await checkHeld();
    expect(notHeld()).toBeInstanceOf(Map);
    expect(notHeld()?.has(ID(1))).toBe(false);
    expect(notHeld()?.size).toBe(0);
    expect(needsYou().map((x) => x.item)).not.toContain(ITEM);
    const node = await openAnswers();
    expect(text(node)).not.toContain(W31_TEXT);
    expect(text(node)).not.toContain('the older answer');
  });

  it('X5: lineFor and needsYou give what they gave for a W31, and notHeldOfLoad is a new Map each call', async () => {
    const at = T0.getTime() - 600_000;
    await record(1, ITEM, at);
    await checkHeld();
    const got = lineFor(ITEM);
    expect(got?.confirm).toBe(true);
    expect(got?.line.textContent).toBe(W31_TEXT);
    expect(needsYou()).toEqual([{ item: ITEM, at }]);
    const a = notHeld();
    expect(a).toBeInstanceOf(Map);
    expect(a?.size).toBe(1);
    a?.clear();
    const b = notHeld();
    expect(b?.size).toBe(1);
    expect(b).not.toBe(a);
    expect(notHeld()).not.toBe(b);
  });

  it('X8: the record of an item the kept state lists live: notHeldOfLoad leaves it out, and Your answers draws no W31 row for it', async () => {
    await record(1, ITEM, T0.getTime() - 600_000);
    await checkHeld();
    const st = answeringState({ answering: { ...ANSWERING_ON, mode: m.mode }, display, liveAnswers: [{ item: ITEM, at: '2026-12-02T22:30:00Z' }] });
    keepState(st);
    expect(needsYou().map((x) => x.item)).not.toContain(ITEM);
    expect(notHeld()).toBeInstanceOf(Map);
    expect(notHeld()?.size).toBe(0);
    const node = await openAnswers({ liveAnswers: st.liveAnswers });
    expect(text(node)).not.toContain(W31_TEXT);
    expect(text(node)).not.toContain(ANSWER_TEXT);
  });

  it('X8: the record of an item shown as a session card: notHeldOfLoad leaves it out, and Your answers draws no W31 row for it', async () => {
    const SESSION = 'v2-session';
    await record(1, SESSION, T0.getTime() - 600_000);
    await checkHeld();
    keepState(answeringState({ answering: { ...ANSWERING_ON, mode: m.mode }, display }));
    expect(needsYou().map((x) => x.item)).not.toContain(SESSION);
    expect(notHeld()).toBeInstanceOf(Map);
    expect(notHeld()?.size).toBe(0);
    const node = await openAnswers();
    expect(text(node)).not.toContain(W31_TEXT);
    expect(text(node)).not.toContain(ANSWER_TEXT);
  });

  it('X9: a real W31 and the real needsYou, with notHeldOfLoad empty: no "No answers yet."', async () => {
    await record(1, ITEM, T0.getTime() - 600_000);
    await checkHeld();
    expect(needsYou().map((x) => x.item)).toEqual([ITEM]);
    answersDeps.notHeldOfLoad = () => new Map();
    const node = await openAnswers();
    expect(cardsOf(node)).toHaveLength(0);
    expect(text(node)).not.toContain(EMPTY_TITLE);
  });

  it('X10: the opening\'s own held ask fails: the row still draws W31, from notHeldOfLoad', async () => {
    await record(1, ITEM, T0.getTime() - 600_000);
    await checkHeld();
    const node = await openAnswers({}, async () => {
      throw new Error('down');
    });
    await until('the W31 row is drawn', () => cardsOf(node).length === 1);
    expect(text(cardsOf(node)[0]!)).toContain(ANSWER_TEXT);
    expect(text(cardsOf(node)[0]!)).toContain(W31_TEXT);
  });

  it('X12: with no coordinator name, W31 has no node: notHeldOfLoad leaves the record out, and Your answers draws no W31 row', async () => {
    setCoordinatorForTests(null);
    await record(1, ITEM, T0.getTime() - 600_000);
    await checkHeld();
    expect(needsYou()).toEqual([]);
    expect(notHeld()).toBeInstanceOf(Map);
    expect(notHeld()?.size).toBe(0);
    const node = await openAnswers();
    expect(cardsOf(node)).toHaveLength(0);
    expect(text(node)).not.toContain(ANSWER_TEXT);
  });
});

describe('X6: the empty line says nothing while needsYou lists an item', () => {
  const pending = [{ item: ITEM, at: 1 }];
  const quiet = async () => {
    answersDeps.ownList = async () => [];
    answersDeps.post = async () => ({ status: 200, body: { held: [] } });
    openYourAnswers();
    const node = renderYourAnswers(answeringState({ display }) as never) as Element;
    app().replaceChildren(node);
    await settle();
    return node;
  };

  it('an own entry in needsYou with no stored record and no Worker row: no "No answers yet."', async () => {
    (answersDeps as any).needsYou = () => pending;
    const node = await quiet();
    expect(cardsOf(node)).toHaveLength(0);
    expect(text(node)).not.toContain(EMPTY_TITLE);
  });

  it('with needsYou empty, a throw or not an array, the empty line is said', async () => {
    for (const source of [() => [], () => { throw new Error('down'); }, () => null, () => 'x'] as (() => unknown)[]) {
      (answersDeps as any).needsYou = source;
      const node = await quiet();
      expect(text(node), String(source)).toContain(EMPTY_TITLE);
      resetYourAnswers();
    }
  });
});

// ---- Home follows the hold in place ----

describe.each(MODES)('X7: Home\'s "not recorded" link follows the hold, $mode', (m: Mode) => {
  const stateOf = (items: string[]) =>
    answeringState({ answering: { ...ANSWERING_ON, mode: m.mode }, display: { ...exampleDisplayV2, items: items.map((id) => itemById(id)) } });
  const attention = (root: ParentNode) => root.querySelector('a.run-attention');
  const mount = (st: unknown) => {
    const main = document.createElement('main');
    main.id = 'app';
    const root = renderHome(st as never, T0);
    main.append(root);
    document.body.replaceChildren(main);
    return root;
  };
  beforeEach(() => {
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged });
    setCoordinatorForTests(COORD);
  });

  it('Home drawn with nothing needed, then the hold concludes W31: the link appears in place, with the href renderHome gives; answering again takes it away in place', async () => {
    await record(1, ITEM, T0.getTime() - 30_000);
    const root = mount(stateOf([ITEM]));
    const num = root.querySelector('.hero-num');
    expect(attention(root)).toBeNull();
    await checkHeld();
    expect(attention(root)).toBeNull();
    await advance(WRITE_TIMEOUT_MS);
    const link = attention(root);
    expect(link, 'the link follows the hold').not.toBeNull();
    expect(text(link)).toBe('1 not delivered');
    expect(link?.getAttribute('href')).toBe('#/run/' + encodeURIComponent(ITEM));
    expect(link?.parentElement?.classList.contains('hero-status')).toBe(true);
    const start = root.querySelector('a.start');
    expect(start).not.toBeNull();
    expect(start!.compareDocumentPosition(link!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(root.querySelector('.hero-num')).toBe(num);
    expect(location.hash).toBe('#/');
    // He answers the item again, held: the link goes, in place.
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 2))).toEqual({ ok: true });
    expect(attention(root)).toBeNull();
    expect(root.querySelector('.hero-num')).toBe(num);
  });

  it('an existing link\'s count is rewritten in place when a second item is concluded', async () => {
    await record(1, ITEM, T0.getTime() - 30_000);
    const root = mount(stateOf([ITEM, OTHER]));
    await checkHeld();
    await advance(10_000);
    await record(2, OTHER, Date.now() - 30_000);
    await checkHeld();
    await advance(5_000);
    const link = attention(root);
    expect(text(link)).toBe('1 not delivered');
    expect(link?.getAttribute('href')).toBe('#/run/' + encodeURIComponent(ITEM));
    await advance(WRITE_TIMEOUT_MS - 5_000);
    expect(attention(root)).toBe(link);
    expect(text(link)).toBe('2 not delivered');
    expect(link?.getAttribute('href')).toBe('#/run/' + encodeURIComponent(ITEM));
    expect(root.querySelectorAll('a.run-attention')).toHaveLength(1);
  });

  it('X11: when the oldest item is answered again and another stays, the link leads to the new oldest', async () => {
    const st = stateOf([ITEM, OTHER]);
    await record(1, ITEM, T0.getTime() - 30_000);
    const root = mount(st);
    await checkHeld();
    await advance(10_000);
    await record(2, OTHER, Date.now() - 30_000);
    await checkHeld();
    await advance(WRITE_TIMEOUT_MS);
    const link = attention(root);
    expect(text(link)).toBe('2 not delivered');
    expect(link?.getAttribute('href')).toBe('#/run/' + encodeURIComponent(ITEM));
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 3))).toEqual({ ok: true });
    expect(attention(root)).toBe(link);
    expect(text(link)).toBe('1 not delivered');
    expect(link?.getAttribute('href')).toBe('#/run/' + encodeURIComponent(OTHER));
    const fresh = attention(renderHome(st, T0));
    expect(link?.getAttribute('href')).toBe(fresh?.getAttribute('href'));
    expect(text(link)).toBe(text(fresh));
  });

  it('X11: the link\'s place among Home\'s children is the place renderHome gives for the same state', async () => {
    const st = stateOf([ITEM, OTHER]);
    await record(1, ITEM, T0.getTime() - 30_000);
    const root = mount(st);
    // A send in progress gives the sending line, which the link follows.
    expect(await holdAnswer(signedFor(itemById(OTHER), 'proposed', m, 2))).toEqual({ ok: true });
    await checkHeld();
    await advance(WRITE_TIMEOUT_MS);
    expect(attention(root)).not.toBeNull();
    const order = (r: ParentNode) => [...r.querySelector('.hero-status')!.children].map((c) => c.className);
    const drawn = order(root);
    expect(drawn).toContain('hero-pending tone-neutral');
    expect(order(renderHome(st, T0))).toEqual(drawn);
  });
});
