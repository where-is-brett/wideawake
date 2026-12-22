// @vitest-environment happy-dom
// An answer whose minute ran out offline, its tries run up to one, three or five in that load, is never stranded: a later load sends it
// while online, on the load itself, on the show, and on the online event, whatever its stored try count. Each load is
// reached as a real page reaches it: through the router, the hold slot's beforeDraw plugging the page's own calls.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { holdAnswer, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { resetCardState } from '../public/app/view-confirm.js';
import { resetYourAnswers } from '../public/app/view-answers.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const SCREENS: [string, string][] = [
  ['a list screen', '#/list'],
  ['Your answers', '#/answers'],
  ['Home', '#/'],
];

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
/** While true, every request to /api/ rejects before it reaches the site, as offline. */
let down = false;
/** Every send the page tried, reached or not. */
let tried: string[] = [];
const added: [EventTarget, string, any][] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** Waits on a condition in at most 50 rounds of `step` ms, and ends in a labelled expect. */
const waitFor = async (label: string, cond: () => boolean, step: number) => {
  for (let rounds = 0; rounds < 50 && !cond(); rounds++) await advance(step);
  expect(cond(), label).toBe(true);
};
/** The page's fetch: offline, every /api/ request rejects and nothing reaches the site. */
const pageFetch = (url: string, init?: any): Promise<any> => {
  if (url === '/api/answers') tried.push(url);
  if (down && url.startsWith('/api/')) return Promise.reject(new TypeError('Failed to fetch'));
  return net.fetcher(url, init);
};
/** The router's own fetch of the state: it always answers, so every load draws an answering-on state. */
const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
const slots = () => [{}, cardSlot, {}, holdSlot, answersSlot, {}];
/** The sends that reached the site. */
const arrived = () => net.calls.filter((c) => c.url === '/api/answers');
const stored = () => (idb.dump('held') as any[]).find((r) => r.id === ID(1));

/** The old page goes: its listeners, its memory, its plugged calls. The store stays. */
const unload = () => {
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetYourAnswers();
  resetVisitKey();
  useMotion(null);
};
/** A new page opens at the hash over the same store, through the router. */
const reload = async (hash: string) => {
  unload();
  location.hash = hash;
  await flush();
  await load(loader, () => {}, slots());
  await flush();
};

beforeEach(async () => {
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      real(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
  down = false;
  tried = [];
  resetAnnouncerForTests();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', pageFetch);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  setVisibility('visible');
});
afterEach(() => {
  unload();
  resetAnnouncerForTests();
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  location.hash = '';
});

const CASES = MODES.flatMap((m) => [1, 3, 5].map((tries) => ({ ...m, m, tries })));

describe.each(CASES)('a waiting answer with $tries tries, $mode', ({ m, tries }: { m: Mode; tries: number }) => {
  /** The first load: he holds an answer, its minute ends offline, and its tries mount to `tries` with real failing sends. */
  const strand = async () => {
    stateNow = answeringState({ answering: { ...ANSWERING_ON, mode: m.mode } });
    location.hash = '#/answers';
    await flush();
    await load(loader, () => {}, slots());
    await advance(0);
    // Confirm sends at once while the page is shown, so the answer is held on a hidden page: it claims nothing, and its
    // first try is at the show after the minute, offline, with its tries counted from there.
    setVisibility('hidden');
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1)), 'held').toEqual({ ok: true });
    down = true;
    await advance(60_000);
    expect(tried.length, 'a hidden page tried nothing in the minute').toBe(0);
    setVisibility('visible');
    await advance(0);
    await waitFor(`its tries mount to ${tries}`, () => stored()?.tries === tries, 3_000);
    expect(stored(), `stored waiting, no claim, ${tries} tries`).toEqual(expect.objectContaining({ state: 'waiting', claim: null, tries }));
    expect(arrived(), 'nothing reached the site').toHaveLength(0);
    expect(tried.length, `${tries} real sends were tried`).toBe(tries);
    expect(app().textContent ?? '', 'drawn waiting').toContain('Waiting to send');
  };

  it.each(SCREENS)('reloaded online on %s: sent once on the load', async (_name, hash) => {
    await strand();
    down = false;
    await reload(hash);
    await waitFor('sent on the load', () => arrived().length === 1, 100);
    expect(arrived()[0]!.body.answer.id, 'the same answer').toBe(ID(1));
    await advance(10 * 60_000);
    expect(arrived(), 'sent once only').toHaveLength(1);
  });

  it.each(SCREENS)('reloaded hidden on %s, then shown online: sent once on the show', async (_name, hash) => {
    await strand();
    down = false;
    setVisibility('hidden');
    await reload(hash);
    await advance(1_000);
    setVisibility('visible');
    await waitFor('sent on the show', () => arrived().length === 1, 100);
    expect(arrived()[0]!.body.answer.id, 'the same answer').toBe(ID(1));
    await advance(10 * 60_000);
    expect(arrived(), 'sent once only').toHaveLength(1);
  });

  it.each(SCREENS)('reloaded offline on %s, then online: sent once on the online event', async (_name, hash) => {
    await strand();
    await reload(hash);
    await advance(1_000);
    expect(arrived(), 'nothing reached the site while offline').toHaveLength(0);
    down = false;
    window.dispatchEvent(new Event('online'));
    await waitFor('sent on the online event', () => arrived().length === 1, 100);
    expect(arrived()[0]!.body.answer.id, 'the same answer').toBe(ID(1));
    await advance(10 * 60_000);
    expect(arrived(), 'sent once only').toHaveLength(1);
  });

  it('probe: the walk\'s symptom appears only while the page reports itself hidden, and goes at the first show', async () => {
    await strand();
    down = false;
    setVisibility('hidden');
    await reload('#/answers');
    await advance(1_000);
    expect(app().textContent ?? '', 'drawn waiting after the reload').toContain('Waiting to send');
    window.dispatchEvent(new Event('online'));
    await advance(120_000);
    expect(arrived(), 'two minutes and an online event, hidden: nothing sent').toHaveLength(0);
    setVisibility('visible');
    await waitFor('sent at the first show', () => arrived().length === 1, 100);
  });
});
