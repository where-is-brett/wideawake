// @vitest-environment happy-dom
// Polish (A118): what moves the answer buttons from outside the card's own draw restarts the 600 ms guard.
// Here: the session slot's "Open until" in a run card's head, filled or emptied by the session's watcher.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answeringState, fakeDeps } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import { h } from '../public/app/h.js';
import { shortTime } from '../public/app/model.js';
import { answeringChanged, inFlightKey, resetCardState, tapOk, useAnswering } from '../public/app/view-confirm.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as sessionSlot } from '../public/app/slots/session.js';

// A session laid over the real key, the key the session was prepared under, and the watcher the slot registers, kept so
// a test can fire it as a start or a drop does.
const ov = vi.hoisted(() => ({ current: null as unknown, keyAt: null as string | null, watcher: null as null | (() => void) }));
vi.mock('../public/app/visit-key.js', async (original) => {
  const actual = await original<typeof import('../public/app/visit-key.js')>();
  return {
    ...actual,
    VisitKey: Object.freeze({ ...actual.VisitKey, current: () => ov.current }),
    keyAtStart: () => ov.keyAt,
    watchSession: (fn: (() => void) | null) => {
      ov.watcher = fn;
      actual.watchSession(fn);
    },
  };
});


const NOW = new Date('2026-12-02T22:00:00Z');
const UNTIL = '2026-12-02T23:30:00Z';
const SESSION = { session: 's-open', mode: 'on' as const, until: UNTIL };
const OPEN_TEXT = `Open until ${shortTime(UNTIL, NOW)}`;
const GUARD = 600;
const ITEM = 'v2-tap';

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** Waits on a condition with the record cases' own bound (at most 50 rounds, A106), and ends in a labelled expect. */
const until = async (label: string, cond: () => boolean) => {
  for (let rounds = 0; rounds < 50 && !cond(); rounds++) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((res) => setImmediate(res));
  }
  expect(cond(), label).toBe(true);
};
const go = async (hash: string) => {
  const changed = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  location.hash = hash;
  await changed;
  await advance(0);
};
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  click(b!, () => {});
};
const confirm = () => app().querySelector('button.confirm') as HTMLButtonElement | null;
const live = () => confirm() !== null && !confirm()!.disabled;
const slotText = () => app().querySelector('header.run-head .session-until')?.textContent ?? null;
const fire = () => {
  expect(ov.watcher, "the session slot's watcher").not.toBeNull();
  ov.watcher!();
};

beforeEach(() => {
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  resetCardState();
  ov.current = null;
  ov.keyAt = null;
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  useAnswering(null);
  resetCardState();
  ov.current = null;
  ov.keyAt = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the session's slot in a run card's head (A118)", () => {
  it(`(A118 head slot) a run's card at 1024 px, the check on: the session ends at its until with no tap, and the head's "Open until" goes; a tap at its 599 ms asks nothing, at 600 ms one credential request`, async () => {
    vi.stubGlobal('innerWidth', 1024);
    const state = answeringState();
    ov.keyAt = state.answering.trustedKey.fingerprint;
    ov.current = SESSION;
    const f = await fakeDeps({ current: SESSION });
    useAnswering(f.deps);
    const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? state : {}) });
    await load(loader, () => {}, [{}, cardSlot, sessionSlot, {}, {}, {}]);
    await advance(0);
    await go('#/run/' + ITEM);
    await until('Confirm is live', live);
    expect(slotText(), "the head's slot shows the session").toBe(OPEN_TEXT);
    await advance(GUARD);
    expect(tapOk(), 'past the guard').toBe(true);
    // The visit key's own until: the session ends, its watchers run, and the card is told, with no tap.
    ov.current = null;
    f.setCurrent(null);
    fire();
    answeringChanged();
    const endedAt = Date.now();
    expect(slotText(), "the head's slot is empty").toBe('');
    await until('Confirm is live again, its prepare back', live);
    await advance(endedAt + GUARD - 1 - Date.now());
    press(confirm());
    await advance(0);
    expect(f.calls.length, 'no credential request at 599 ms').toBe(0);
    await advance(1);
    press(confirm());
    expect(f.calls.length, 'one credential request at 600 ms').toBe(1);
    // The tap's path ends inside this case.
    await until('the tap is given and its flight has settled', () => f.log.some((x) => x.startsWith('give:')) && inFlightKey(ITEM) === null);
  });
});
