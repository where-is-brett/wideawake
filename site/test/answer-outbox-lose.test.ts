// @vitest-environment happy-dom
// R6's warning reaches him: an answer held in this page's memory alone (the store would not keep it) carries "Closing this
// page will lose this answer." wherever it is drawn, and never the promise that this page will say so when he comes back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { holdAnswer, lineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { w12First } from '../public/app/view-held.js';
import { answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { deps as answersDeps, openYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';


const T0 = new Date('2026-12-02T22:00:00Z');
// alpha's order is v2-confirm, v2-tap: an answer on v2-confirm's run card moves him on to v2-tap's.
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const LOSE = 'Closing this page will lose this answer.';
const TAIL = 'If your phone does not send it, this page says so when you come back.';

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
const added: [EventTarget, string, any][] = [];
let seen: string[] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
const withHold = () => [{}, cardSlot, {}, holdSlot, {}, {}];
const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
const texts = () => strips().map((s) => s.textContent);
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};
const unload = () => {
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
};
const onState = (m: Mode) => answeringState({ answering: { ...ANSWERING_ON, mode: m.mode } });
const drawnItem = () => app().querySelector('[data-item]')?.getAttribute('data-item') ?? null;
const region = () => document.body.querySelector('[aria-live]')?.textContent ?? '';
/** Samples the announcer every 50 ms for `ms`: each change once. */
const watch = async (ms: number) => {
  for (let t = 0; t < ms; t += 50) {
    const now = region();
    if (seen.length === 0 || seen[seen.length - 1] !== now) seen.push(now);
    await advance(50);
  }
};
const heard = () => seen.filter((x) => x !== '');
/** Your answers drawn for the state, apart from the page, so the strip stays where it is. */
const yourAnswers = async () => {
  answersDeps.post = async () => ({ status: 200, body: { held: [] } }) as never;
  openYourAnswers();
  const node = renderYourAnswers(stateNow) as Element;
  await advance(0);
  return node;
};
const rowOf = (list: Element, text: string) => [...list.querySelectorAll('section.card')].find((c) => c.querySelector('.capsule')?.textContent === text) ?? null;

beforeEach(async () => {
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      real(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  seen = [];
  resetAnnouncerForTests();
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetYourAnswers();
  useMotion(null);
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  await go('#/');
});
afterEach(() => {
  resetAnnouncerForTests();
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetYourAnswers();
  unload();
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(MODES)('F1: the lose line follows a memory-only answer, $mode', (m) => {
  const CHOICE = (fullPreparedFor(itemById(OTHER), m, 1) as any).offers.proposed.text as string;
  const start = async () => {
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
    const f = await fakeDeps({
      current: { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: [fullPreparedFor(itemById(OTHER), m, 1)],
      signs: [SIG],
    });
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
    useAnswering(f.deps);
    await load(loader, () => {}, withHold());
    await advance(0);
  };
  /** Confirmed on OTHER's run card with the store refusing the write, then moved on to the next card. */
  const confirmedOnRunCard = async () => {
    await start();
    await go('#/run/v2-confirm');
    idb.failNext('put');
    expect(await holdAnswer(signedFor(itemById(OTHER), 'proposed', m, 1))).toEqual({ ok: true });
    await advance(0);
    await go('#/run/v2-tap');
    expect(drawnItem()).toBe(ITEM);
  };

  beforeEach(() => {
    stateNow = onState(m);
  });

  it('on the next card the strip carries the lose line; so do the card line and its row in Your answers; the W12 tail is drawn nowhere', async () => {
    await confirmedOnRunCard();
    expect(texts(), 'the strip').toEqual([`Sending "Green" for "Which colour for the submit button?" in 60 sUndo ${LOSE}`]);
    expect(lineFor(OTHER)?.line.textContent, 'the card line').toBe(`${w12First(60)} ${LOSE}`);
    const list = await yourAnswers();
    const row = rowOf(list, CHOICE);
    expect(row, 'its row in Your answers').not.toBeNull();
    expect(row!.querySelector('.held-line')?.textContent, 'its held line there').toBe(`${w12First(60)} ${LOSE}`);
    expect(app().textContent ?? '', 'no tail on the page').not.toContain(TAIL);
    expect(list.textContent ?? '', 'no tail in Your answers').not.toContain(TAIL);
    expect(lineFor(OTHER)?.line.textContent ?? '', 'no tail on the card').not.toContain(TAIL);
  });

  it('its "Waiting to send" line carries the lose line, on the card and in Your answers, and no W12 tail', async () => {
    for (let i = 0; i < 10; i++) net.answers[i] = 'reject';
    await confirmedOnRunCard();
    await advance(60_000);
    expect(lineFor(OTHER)?.line.textContent, 'the card line').toBe(`Waiting to send ${CHOICE} Cancel ${LOSE}`);
    const list = await yourAnswers();
    const row = rowOf(list, CHOICE)!;
    expect(row.querySelector('p.answer-status')?.textContent ?? '', 'the row waits to send').toMatch(/^Waiting to send Cancel/);
    expect(row.querySelector('p.notice')?.textContent, 'the row warns').toBe(LOSE);
    expect((row.textContent ?? '').split(LOSE).length - 1, 'once in the row').toBe(1);
    expect(list.textContent ?? '').not.toContain(TAIL);
  });

  it('the spoken line for the hold carries the lose line once', async () => {
    await start();
    await go('#/run/v2-confirm');
    idb.failNext('put');
    expect(await holdAnswer(signedFor(itemById(OTHER), 'proposed', m, 1))).toEqual({ ok: true });
    await watch(1_000);
    expect(heard()).toEqual([`${w12First(60)} ${LOSE}`]);
  });

  it('a stored answer keeps the strip and spoken line it had, with no lose line', async () => {
    await start();
    await go('#/run/v2-confirm');
    expect(await holdAnswer(signedFor(itemById(OTHER), 'proposed', m, 1))).toEqual({ ok: true });
    await watch(1_000);
    await go('#/run/v2-tap');
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 59 sUndo']);
    expect(heard()).toEqual([w12First(60)]);
  });
});
