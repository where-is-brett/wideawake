// @vitest-environment happy-dom
// What the page's "Stop answering" tests pinned, pinned again through the switch: a held answer is sent before the
// switch's use and kept, an answer held while the use is in flight is refused as ended at its timer and draws W11,
// and the use waits for a send left unanswered. The real page (router, card, session key, hold, switch screen) with its
// fetches routed in process to the real Worker; a gate holds a request on a path until the test lets it go.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST } from './answer-chains.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { fakeIdb } from './fake-idb.ts';
import { USE_PATH, W_LINES, switchWorld } from './fake-switch.ts';
import type { SwitchWorld } from './fake-switch.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { setVisibility } from './fake-answering.ts';
import { resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { useMotion } from '../public/app/motion.js';
import { VisitKey, resetVisitKey, useOffStart } from '../public/app/visit-key.js';
import { CONFIRM, cardLineOf, resetCardState } from '../public/app/view-confirm.js';
import { offStarter, resetSwitchState } from '../public/app/view-switch.js';
import { resetYourAnswers } from '../public/app/view-answers.js';
import { SLOTS, load } from '../public/app/router.js';


const T0 = new Date('2026-12-03T10:00:00Z'); // a whole second: the Worker cuts its time to seconds
const ITEM = 'v2-tap';
const ANSWERS_PATH = '/api/answers';
const W11_TEXT = 'Not delivered: answering had closed. Confirm again to open it.';
const MODES = ['on', 'off'] as const;
type Mode = (typeof MODES)[number];

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

const app = () => document.getElementById('app')!;
const realSetTimeout = globalThis.setTimeout;
/** Lets the real crypto and the in-process Worker answer, and the fake clock's due timers run. */
const settle = async (rounds = 12) => {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => realSetTimeout(r, 5));
    await vi.advanceTimersByTimeAsync(0);
  }
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};
const buttonOf = (label: string) => {
  const b = [...app().querySelectorAll('button')].find((x) => x.textContent === label);
  expect(b, 'the button ' + label).toBeDefined();
  return b as HTMLButtonElement;
};
const press = (label: string) => click(buttonOf(label), () => {});
const confirmIn = (root: Element) => [...root.querySelectorAll('button.confirm')][0] as HTMLButtonElement | undefined;
const cardLine = () => cardLineOf(ITEM)?.line.textContent ?? null;

// The router adds listeners to the window and the document on each load; they are taken away after each test.
const added: [EventTarget, string, any][] = [];

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
  vi.stubGlobal('Request', OriginRequest);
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
  useMotion(null);
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  // The reset forgets the off session's starter, which the switch module registered when it was loaded.
  useOffStart(offStarter);
  resetYourAnswers();
  resetSwitchState();
  useIdbFactory(fakeIdb().factory);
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
  resetSwitchState();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The real page on `hash`, every fetch it makes answered by the world's Worker as the owner, a path held when asked. */
async function page(w: SwitchWorld, hash: string) {
  const real = w.fetcherFor('owner');
  const paths: string[] = [];
  const gated = new Set<string>();
  const waiting: [string, () => void][] = [];
  vi.stubGlobal('fetch', (path: string, init?: object) => {
    paths.push(path);
    if (gated.delete(path)) return new Promise((resolve) => waiting.push([path, () => resolve(real(path, init as never))]));
    return real(path, init as never);
  });
  vi.stubGlobal('navigator', { ...globalThis.navigator, credentials: fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key }) });
  location.hash = hash;
  const handle = await load((url, init) => fetch(url, init as RequestInit), () => {}, SLOTS);
  await settle();
  return {
    handle,
    paths,
    /** The next request on `path` is left pending. */
    hold: (path: string) => void gated.add(path),
    /** Lets every request left pending on `path` go to the Worker. */
    release: (path: string) => {
      for (const [p, go] of waiting.splice(0)) if (p === path) go();
    },
    /** The paths asked since the last call, among those named. */
    asked: (...names: string[]) => paths.filter((x) => names.includes(x)),
  };
}
type Page = Awaited<ReturnType<typeof page>>;

const switchLabel = (mode: Mode) => (mode === 'on' ? W_LINES.W22_BUTTON : W_LINES.W21_OFF.button);
/** On the switch screen: waits for the prepared switch, passes the guard, and taps once. */
async function tapSwitch(from: Mode) {
  location.hash = '#/switch';
  await settle(20);
  await advance(600);
  press(switchLabel(from));
}
/** The switch off made through the page, so the mode is off and the page holds the device key. */
async function made(p: Page, w: SwitchWorld) {
  await tapSwitch('on');
  await settle(40);
  expect((await (await w.call('owner', 'GET', '/api/state')).json()).answering.mode).toBe('off');
  // A session begun in the switch's own second is older than its use (the Worker cuts its time to seconds): the clock moves on.
  await advance(5_000);
  p.paths.length = 0;
}
/** On the tap card: Confirm, past the guard; the made-up authenticator opens the session. */
async function confirmYes(hidden = false) {
  location.hash = '#/item/' + ITEM;
  await settle(20);
  await advance(600);
  // A hidden page claims nothing at Confirm: the card is drawn and prepared while shown, then hidden before the tap.
  if (hidden) setVisibility('hidden');
  click(confirmIn(app())!, () => {});
  await settle(30);
}

const answerIds = (w: SwitchWorld) => (w.raw.prepare('SELECT id FROM answers ORDER BY id').all() as { id: string }[]).map((r) => r.id);
/** The sessions the page started (a row only begun is not one). */
const sessionRows = (w: SwitchWorld) =>
  w.raw.prepare('SELECT id, ended_at FROM sessions WHERE started_at IS NOT NULL ORDER BY id').all() as { id: string; ended_at: string | null }[];

describe('the switch does what Stop did', { timeout: 120_000 }, () => {
  it.each(MODES)("%s: a held answer is sent and kept before the switch's use, and the switch ends the session row", async (mode) => {
    const w = await switchWorld();
    const p = await page(w, '#/item/' + ITEM);
    if (mode === 'off') await made(p, w);
    await confirmYes();
    // Confirm sends at once: the Worker has kept it (held at the site for its minute), the session still open.
    const kept = answerIds(w);
    expect(kept).toHaveLength(1);
    expect(p.asked(ANSWERS_PATH)).toEqual([ANSWERS_PATH]);
    const open = sessionRows(w);
    expect(open).toHaveLength(1);
    expect(open[0]!.ended_at).toBeNull();

    await tapSwitch(mode);
    await settle(40);
    // The Worker still keeps the same answer, sent once; the use follows it; after the 204 the session row is ended.
    expect(answerIds(w)).toEqual(kept);
    expect(p.asked(ANSWERS_PATH, USE_PATH)).toEqual([ANSWERS_PATH, USE_PATH]);
    const [ended] = sessionRows(w);
    expect(ended!.id).toBe(open[0]!.id);
    expect(ended!.ended_at).not.toBeNull();
    expect(VisitKey.current()).toBeNull();
    await expect(VisitKey.sign('ab'.repeat(32))).rejects.toThrow();
  });

  it.each(MODES)("%s: an answer held (page hidden) during the switch's await is sent at the next show after its minute, refused ended, and the card draws W11", async (mode) => {
    const w = await switchWorld();
    const p = await page(w, '#/item/' + ITEM);
    if (mode === 'off') await made(p, w);
    // The switch is tapped with its use held at the gate.
    p.hold(USE_PATH);
    await tapSwitch(mode);
    await settle(20);
    expect(p.asked(USE_PATH)).toEqual([USE_PATH]);
    // During the await, an answer is held on the card; the session is still open. The page is hidden, which claims
    // nothing (a shown page sends at Confirm), so the answer waits for the minute's end and the next show.
    await confirmYes(true);
    expect(answerIds(w)).toEqual([]);
    expect(sessionRows(w).at(-1)!.ended_at).toBeNull();
    expect(p.asked(ANSWERS_PATH)).toEqual([]);
    const quiet = () => {
      const text = app().textContent ?? '';
      expect(text).not.toMatch(/not delivered/i);
      expect(text).not.toMatch(/answering stopped/i);
      expect(cardLine() ?? '').not.toMatch(/not delivered/i);
    };
    // While the switch's use is still out: no false line yet.
    quiet();

    // The use goes through (204): the session is ended at the site. Nothing has been sent or refused yet.
    p.release(USE_PATH);
    await settle(40);
    expect(sessionRows(w).every((r) => r.ended_at !== null)).toBe(true);
    expect(p.asked(ANSWERS_PATH)).toEqual([]);
    quiet();
    await advance(30_000);
    quiet();
    await advance(31_000);
    expect(p.asked(ANSWERS_PATH), 'nothing is sent while the page is hidden').toEqual([]);
    // The show after the minute sends it; the Worker refuses an answer to an ended session.
    setVisibility('visible');
    await settle(40);
    expect(p.asked(ANSWERS_PATH)).toEqual([ANSWERS_PATH]);
    expect(answerIds(w)).toEqual([]);
    expect(cardLine()).toBe(`${W11_TEXT} Dismiss`);
  });

  it.each(MODES)("%s: the switch's use post waits for an unanswered held send, and follows it once released", async (mode) => {
    const w = await switchWorld();
    const p = await page(w, '#/item/' + ITEM);
    if (mode === 'off') await made(p, w);
    // Confirm sends at once, and the send is left unanswered.
    p.hold(ANSWERS_PATH);
    await confirmYes();
    expect(p.asked(ANSWERS_PATH)).toEqual([ANSWERS_PATH]);

    // The switch waits for that send; it makes no second one.
    await tapSwitch(mode);
    await settle(40);
    expect(p.asked(ANSWERS_PATH)).toEqual([ANSWERS_PATH]);
    expect(p.asked(USE_PATH)).toEqual([]);
    expect(sessionRows(w).every((r) => r.ended_at === null)).toBe(true);

    // Let it go: the answer is kept, and only then the use is posted.
    p.release(ANSWERS_PATH);
    await settle(40);
    expect(answerIds(w)).toHaveLength(1);
    expect(p.asked(ANSWERS_PATH, USE_PATH)).toEqual([ANSWERS_PATH, USE_PATH]);
    expect(sessionRows(w).every((r) => r.ended_at !== null)).toBe(true);
    expect(VisitKey.current()).toBeNull();
    await expect(VisitKey.sign('ab'.repeat(32))).rejects.toThrow();
  });
});
