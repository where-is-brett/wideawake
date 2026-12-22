// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST, P, idOf } from './answer-chains.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { base64urlEncode } from '../public/app/contract.js';
import { fakeCredentials } from './fake-authenticator.ts';
import { answeringState } from './fake-answering.ts';
import { offers } from '../public/app/model.js';
import { CONFIRM, answeringChanged, confirmTap, openView, resetCardState, showFace, useAnswering } from '../public/app/view-confirm.js';
import { renderItem } from '../public/app/view-item.js';
import { sessionWorld } from './session-world.ts';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';
import { PREPARED_MAX_MS, VisitKey, closedMode, makePost, noteState, pageSha256, resetVisitKey, useOffStart, watchSession } from '../public/app/visit-key.js';
import { slot as sessionSlot } from '../public/app/slots/session.js';


const T0 = new Date('2026-12-03T10:00:00Z');
const STATE = { display: { project: { id: P } }, answering: { mode: 'on' } };
const HASH = 'ab'.repeat(32);
const DAY_MS = 43_200_000;

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
  vi.stubGlobal('Request', OriginRequest);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetCardState();
  resetVisitKey();
  noteState(STATE);
  document.body.replaceChildren();
});
afterEach(() => {
  resetCardState();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetVisitKey();
});

const flush = async () => {
  // setImmediate is not faked: the real key and digest work finishes between rounds.
  for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
};
/** Real setImmediate rounds until `ok()` holds or `ms` of real time pass; it never throws, so the assertions after it fail. */
const settle = async (ok: () => boolean, ms = 10_000): Promise<void> => {
  const end = performance.now() + ms;
  while (!ok() && performance.now() < end) await new Promise((r) => setImmediate(r));
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

const credsFor = (w: Awaited<ReturnType<typeof sessionWorld>>) => fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
const anyCreds = async () => fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: await madeUpKey() });

/** A post that answers begin with `begin` and every later path with the given answer. */
function scripted(begin: unknown, answer: { status: number; body: unknown }) {
  const post = async (path: string, _body: object) => (path.endsWith('/begin') ? { status: 201, body: begin } : answer);
  return post;
}
const GOOD = { session: idOf(5), from: '2026-12-03T10:00:00Z', until: '2026-12-03T22:00:00Z', mode: 'on', rpId: HOST };

/** A real prepare and a real start. */
async function started() {
  const w = await sessionWorld();
  const post = makePost(w.fetcherFor('owner'));
  const token = (await VisitKey.prepare(post)) as { session: string; until: string };
  const r = await VisitKey.start(token, credsFor(w));
  expect(r).toEqual({});
  return { w, token };
}

/**
 * Every setTimeout call made from now on: `ids` holds those with a delay of more than an hour, and `others` the
 * delay of each call that is neither that nor the post's own timeout (NaN included), so "no timer" is proved.
 */
function sessionTimers() {
  const real = globalThis.setTimeout;
  const ids: ReturnType<typeof setTimeout>[] = [];
  const others: unknown[] = [];
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
    const id = real(fn, ms, ...rest);
    if (typeof ms === 'number' && ms > 3_600_000) ids.push(id as unknown as ReturnType<typeof setTimeout>);
    else if (ms !== WRITE_TIMEOUT_MS) others.push(ms);
    return id;
  }) as typeof setTimeout);
  return { ids, others };
}

const para = (t: string) => {
  const p = document.createElement('p');
  p.textContent = t;
  return p;
};
/** The head row's session slot's text in the page, or null with no slot. */
const slotText = () => document.querySelector('.session-until')?.textContent ?? null;

describe('a session that ends by its own time tells the card', () => {
  it('Confirm changes with no tap when the session ends by its own time', async () => {
    const w = await sessionWorld();
    const base = makePost(w.fetcherFor('owner'));
    const begun: string[] = [];
    let gate: Promise<void> | null = null;
    const post = async (path: string, body: object) => {
      if (path.endsWith('/begin')) {
        begun.push(path);
        if (gate !== null) await gate;
      }
      return base(path, body);
    };
    let lineFor: (id: string) => unknown = () => null;
    const give = vi.fn(async () => ({ ok: true }));
    const state = answeringState();
    // The real card over the real VisitKey and the real post. The ids call is a test one that asks nothing
    // of the site: the real prepareAnswer is exercised in the flow test.
    useAnswering({
      prepareAnswer: async (itemId: string, display: any) => ({
        offers: Object.fromEntries(offers(display.items.find((i: { id: string }) => i.id === itemId)).map((o: { key: string }) => [o.key, { hash: HASH }])),
      }),
      visitKey: VisitKey as never,
      preparedMaxMs: PREPARED_MAX_MS,
      post,
      sha256: pageSha256,
      credentials: credsFor(w),
      give,
      lineFor: (id: string) => lineFor(id),
    } as never);
    sessionSlot.header(state as never); // arms the slot's watcher, which resetVisitKey forgets, as the page's draw does
    const container = document.createElement('div');
    document.body.append(container);
    location.hash = '#/item/v2-tap';
    container.append(renderItem(state, 'v2-tap', new Date(Date.now())) as Node);
    const view = openView(state, 'v2-tap', { key: 'item', from: null }) as never;
    const text = () => container.textContent ?? '';
    const confirm = () => [...container.querySelectorAll('button')].filter((b) => (b.textContent ?? '').startsWith(CONFIRM)) as HTMLButtonElement[];
    await settle(() => begun.length === 1 && confirm().length > 0 && confirm().every((b) => !b.disabled));
    expect(begun).toHaveLength(1);
    showFace('face');
    await advance(700);
    expect(await confirmTap(view, 'proposed')).toBe('given');
    expect(give).toHaveBeenCalledTimes(1);
    expect(VisitKey.current()).not.toBeNull();

    lineFor = () => ({ line: para('undone'), confirm: true });
    answeringChanged();
    await settle(() => (slotText() ?? '').startsWith('Open until ') && confirm().length > 0 && confirm().every((b) => !b.disabled) && begun.length === 1);
    expect(slotText()).toMatch(/^Open until .+/);
    expect(confirm().length).toBeGreaterThan(0);
    expect(confirm().every((b) => !b.disabled)).toBe(true);
    expect(begun).toHaveLength(1);

    // No tap from here: only the clock moves. The holder's new result is held back until released.
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    await vi.advanceTimersByTimeAsync(DAY_MS);
    await settle(() => begun.length === 2 && slotText() === '' && confirm().length > 0 && confirm().every((b) => b.disabled) && VisitKey.current() === null && closedMode() === 'on');
    expect(begun).toHaveLength(2);
    expect(slotText()).toBe('');
    expect(confirm().length).toBeGreaterThan(0);
    expect(confirm().every((b) => b.disabled)).toBe(true);
    expect(VisitKey.current()).toBeNull();
    expect(closedMode()).toBe('on');
    gate = null;
    release();
    await vi.advanceTimersByTimeAsync(0);
    await settle(() => confirm().length > 0 && confirm().every((b) => !b.disabled) && begun.length === 2 && give.mock.calls.length === 1);
    expect(confirm().length).toBeGreaterThan(0);
    expect(confirm().every((b) => !b.disabled)).toBe(true);
    expect(begun).toHaveLength(2);
    expect(give).toHaveBeenCalledTimes(1);
  });
});

describe('the clock read by current() and sign()', () => {
  it('past until, current() is null and sign() refuses, with no timer run', async () => {
    const w = await sessionWorld();
    const timers = sessionTimers();
    const t = (await VisitKey.prepare(makePost(w.fetcherFor('owner')))) as { until: string };
    expect(await VisitKey.start(t, credsFor(w))).toEqual({});
    // The session's own timer is cleared by hand, so only the clock read can end the session.
    expect(timers.ids).toHaveLength(1);
    clearTimeout(timers.ids[0]);
    let ran = 0;
    watchSession(() => void ran++);
    const spy = vi.spyOn(globalThis, 'setTimeout');
    spy.mockClear();
    vi.setSystemTime(Date.parse(t.until));
    await expect(VisitKey.sign(HASH)).rejects.toThrow();
    expect(ran).toBe(1);
    expect(spy.mock.calls.filter((c) => c[1] === 0)).toHaveLength(1);
    expect(VisitKey.current()).toBeNull();
    expect(closedMode()).toBe('on');
  });

  it('current() past until queues answeringChanged once, outside the caller', async () => {
    const w = await sessionWorld();
    const base = makePost(w.fetcherFor('owner'));
    let gate: Promise<void> | null = null;
    const post = async (path: string, body: object) => {
      if (path.endsWith('/begin') && gate !== null) await gate;
      return base(path, body);
    };
    const state = answeringState();
    useAnswering({
      prepareAnswer: async (itemId: string, display: any) => ({
        offers: Object.fromEntries(offers(display.items.find((i: { id: string }) => i.id === itemId)).map((o: { key: string }) => [o.key, { hash: HASH }])),
      }),
      visitKey: VisitKey as never,
      preparedMaxMs: PREPARED_MAX_MS,
      post,
      sha256: pageSha256,
      credentials: credsFor(w),
      give: async () => ({ ok: true }),
    } as never);
    sessionSlot.header(state as never); // arms the slot's watcher, which resetVisitKey forgets, as the page's draw does
    const container = document.createElement('div');
    document.body.append(container);
    location.hash = '#/item/v2-tap';
    container.append(renderItem(state, 'v2-tap', new Date(Date.now())) as Node);
    openView(state, 'v2-tap', { key: 'item', from: null });
    await flush();
    const timers = sessionTimers();
    const t = (await VisitKey.prepare(post)) as { until: string };
    expect(await VisitKey.start(t, credsFor(w))).toEqual({});
    clearTimeout(timers.ids[0]);
    answeringChanged();
    await flush();
    expect(slotText()).toMatch(/^Open until .+/);
    const spy = vi.spyOn(globalThis, 'setTimeout');
    spy.mockClear();
    gate = new Promise<void>(() => {});
    vi.setSystemTime(Date.parse(t.until));
    expect(VisitKey.current()).toBeNull();
    // Inside current() the slot's watcher has emptied the slot; the card has not been redrawn yet, and the redraw is queued.
    expect(slotText()).toBe('');
    expect((container.querySelector('.answer-bar button.confirm') as HTMLButtonElement).disabled).toBe(false);
    const queued = spy.mock.calls.filter((c) => c[1] === 0);
    expect(queued).toHaveLength(1);
    expect(queued[0]![0]).toBe(answeringChanged);
    await vi.advanceTimersByTimeAsync(0);
    expect((container.querySelector('.answer-bar button.confirm') as HTMLButtonElement).disabled).toBe(true);
  });

  it('at until - 1 ms the session holds; at until it ends', async () => {
    const w = await sessionWorld();
    const t = (await VisitKey.prepare(makePost(w.fetcherFor('owner')))) as { until: string };
    expect(await VisitKey.start(t, credsFor(w))).toEqual({});
    const until = Date.parse(t.until);
    let ran = 0;
    watchSession(() => void ran++);
    await vi.advanceTimersByTimeAsync(until - 1 - Date.now());
    expect(Date.now()).toBe(until - 1);
    expect(VisitKey.current()).not.toBeNull();
    expect(ran).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(Date.now()).toBe(until);
    expect(VisitKey.current()).toBeNull();
    expect(ran).toBe(1);
    expect(closedMode()).toBe('on');
  });
});

describe('Off: no timer', () => {
  it('an off current session sets no timer and signs', async () => {
    noteState({ answering: { mode: 'off' } });
    const OFF = { ...GOOD, mode: 'off', until: '-' };
    const post = scripted(OFF, { status: 204, body: null });
    const token = (await VisitKey.prepare(post)) as object;
    const fields = { deviceKey: base64urlEncode((await madeUpKey()).raw65), deviceSignature: 'A'.repeat(86) };
    useOffStart(async () => fields);
    const timers = sessionTimers();
    expect(await VisitKey.start(token, await anyCreds())).toEqual({});
    expect(timers.ids).toEqual([]);
    expect(timers.others).toEqual([]);
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(VisitKey.current()).toEqual({ session: OFF.session, mode: 'off', from: OFF.from, until: '-' });
    expect(await VisitKey.sign(HASH)).toHaveLength(86);
  });
});

describe('pagehide and pageshow', () => {
  const pageEvent = (type: string, persisted: boolean) => {
    // happy-dom's PageTransitionEvent takes no `persisted` in its init, so an Event with an own `persisted` stands in.
    const ev = new Event(type);
    Object.defineProperty(ev, 'persisted', { value: persisted });
    return ev;
  };

  it('pagehide drops; a persisted pageshow is a new visit', async () => {
    await started();
    window.dispatchEvent(pageEvent('pagehide', true));
    expect(VisitKey.current()).toBeNull();
    expect(closedMode()).toBe('on');

    resetVisitKey();
    noteState(STATE);
    await started();
    let ran = 0;
    watchSession(() => void ran++);
    const spy = vi.spyOn(globalThis, 'setTimeout');
    spy.mockClear();
    window.dispatchEvent(pageEvent('pageshow', true));
    expect(VisitKey.current()).toBeNull();
    expect(ran).toBe(1);
    expect(spy.mock.calls.some((c) => c[1] === 0)).toBe(true);
  });

  it('a persisted pageshow queues answeringChanged', async () => {
    await started();
    const spy = vi.spyOn(globalThis, 'setTimeout');
    spy.mockClear();
    window.dispatchEvent(pageEvent('pageshow', true));
    const queued = spy.mock.calls.filter((c) => c[1] === 0);
    expect(queued).toHaveLength(1);
    expect(queued[0]![0]).toBe(answeringChanged);
  });

  it('a pageshow that is not persisted changes nothing', async () => {
    await started();
    let ran = 0;
    watchSession(() => void ran++);
    const spy = vi.spyOn(globalThis, 'setTimeout');
    spy.mockClear();
    window.dispatchEvent(pageEvent('pageshow', false));
    expect(VisitKey.current()).not.toBeNull();
    expect(ran).toBe(0);
    expect(closedMode()).toBeNull();
    expect(spy.mock.calls.some((c) => c[1] === 0)).toBe(false);
  });
});
