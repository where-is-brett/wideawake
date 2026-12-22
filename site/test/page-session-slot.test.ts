// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST, P } from './answer-chains.ts';
import { exampleDisplay } from '../../format/example-display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { validateDisplay } from '../../format/display.ts';
import { fakeCredentials } from './fake-authenticator.ts';
import { ANSWERING_ON, answeringState, preparedFor } from './fake-answering.ts';
import { sessionWorld } from './session-world.ts';
import { h } from '../public/app/h.js';
import { load } from '../public/app/router.js';
import * as viewHome from '../public/app/view-home.js';
import * as viewList from '../public/app/view-list.js';
import * as viewConfirm from '../public/app/view-confirm.js';
import { W36, confirmTap, openView, resetCardState, showFace, useAnswering } from '../public/app/view-confirm.js';
import { renderItem } from '../public/app/view-item.js';
import { slot as registerSlot } from '../public/app/slots/register.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as sessionSlot, W10_OFF, W10_ON, W20_OFF, W20_ON, dropReason, w10, w20, w8Text } from '../public/app/slots/session.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';
import { slot as switchSlot } from '../public/app/slots/switch.js';
import { PREPARED_MAX_MS, VisitKey, keyAtStart, makePost, noteState, pageSha256, resetVisitKey } from '../public/app/visit-key.js';

// Off sessions exist only from piece 10, so a test that needs one lays it over the real module here; with no override set, every call is the real one.
const ov = vi.hoisted(() => ({ current: undefined as unknown, closed: undefined as unknown, drops: [] as string[] }));
vi.mock('../public/app/visit-key.js', async (original) => {
  const actual = await original<typeof import('../public/app/visit-key.js')>();
  return {
    ...actual,
    VisitKey: Object.freeze({ ...actual.VisitKey, drop: (reason: string) => (ov.drops.push(reason), actual.VisitKey.drop(reason)), current: () => (ov.current !== undefined ? ov.current : actual.VisitKey.current()) }),
    closedMode: () => (ov.closed !== undefined ? ov.closed : actual.closedMode()),
  };
});

const T0 = new Date('2026-12-03T08:00:00Z');
const STATE = { display: { project: { id: P } }, answering: { mode: 'on', trustedKey: { fingerprint: ANSWERING_ON.trustedKey.fingerprint } } };
const FP = ANSWERING_ON.trustedKey.fingerprint;
const UNTIL = '2026-12-03T20:00:00Z';
const FROM = '2026-12-03T08:00:00Z';
const SESSION = { session: 'x', mode: 'on' as const, from: FROM, until: UNTIL };
const REAL = [registerSlot, cardSlot, sessionSlot, holdSlot, answersSlot, switchSlot];
const app = () => document.getElementById('app')!;

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

// A load adds listeners and a timer to the page; each test takes them off again, so no earlier load draws in a later test.
const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
beforeEach(() => {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
  vi.stubGlobal('Request', OriginRequest);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject | null, o?: unknown) => {
      if (fn !== null) added.push([target, type, fn]);
      real(type, fn, o as never);
    });
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  ov.current = undefined;
  ov.closed = undefined;
  ov.drops.length = 0;
  resetVisitKey();
  resetCardState();
  noteState(STATE);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  for (const [target, type, fn] of added.splice(0)) target.removeEventListener(type, fn);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  ov.current = undefined;
  ov.closed = undefined;
  resetVisitKey();
  resetCardState();
  location.hash = '#/';
});

const flush = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const credsFor = (w: Awaited<ReturnType<typeof sessionWorld>>) => fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });

/** A world, a real prepare and a real start: a held session whose until is `UNTIL`. */
async function startSession() {
  const w = await sessionWorld();
  noteState(STATE);
  const post = makePost(w.fetcherFor('owner'));
  const token = await VisitKey.prepare(post);
  expect('error' in token).toBe(false);
  const r = await VisitKey.start(token as object, credsFor(w));
  expect(r).toEqual({});
  // the until the Worker gives for the clock at the call: whole seconds plus SESSION_MAX_MS (43_200_000)
  expect(VisitKey.current()?.until).toBe(new Date(Math.floor(Date.now() / 1000) * 1000 + 43_200_000).toISOString().replace('.000Z', 'Z'));
  if (Date.now() === T0.getTime()) expect(VisitKey.current()?.until).toBe(UNTIL);
  return { w, post };
}

/** The kept head, when it is on the page. */
const headOf = () => app().querySelector('.session-head') as HTMLElement;

/** Draws the slot's parts the way the router does, with the head put in the page; for a held session, so the head is there. */
function mount(state: unknown): HTMLElement {
  sessionSlot.beforeDraw(state as never);
  const head = sessionSlot.header(state as never) as HTMLElement | null;
  if (head !== null) app().replaceChildren(head);
  expect(head).not.toBeNull();
  return head as HTMLElement;
}

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

describe('the words', () => {
  it("are section 17's", () => {
    expect(W10_ON).toBe('Answering closed. Your next Confirm asks for a Face ID check.');
    expect(W10_OFF).toBe('Answering closed.');
    expect(w10('on')).toBe(W10_ON);
    expect(w10('off')).toBe(W10_OFF);
    expect(W20_ON).toBe('Reloading ends answering. Your next Confirm asks for a Face ID check.');
    expect(W20_OFF).toBe('Reloading ends answering.');
    expect(w20('on')).toBe(W20_ON);
    expect(w20('off')).toBe(W20_OFF);
  });
  it('w8Text is open until the time; a later day shows its date', () => {
    expect(w8Text(UNTIL, new Date('2026-12-03T22:00:00Z'))).toBe('Answering open until 09:00');
    expect(w8Text(UNTIL, T0)).toBe('Answering open until 4 Dec 2026, 09:00');
  });
});

describe('dropReason, case by case', () => {
  const GOOD = answeringState();
  const reason = (state: unknown, current = SESSION, keyAt: string | null = FP) => dropReason(state, current, keyAt);

  it('is null for a well-formed owner state with the same mode, key and no later switch', () => {
    expect(reason(GOOD)).toBeNull();
  });
  it('names each reason', () => {
    expect(reason(null)).toBe('state');
    expect(reason([])).toBe('state');
    expect(reason({ ...GOOD, me: { label: 'Me', owner: false } })).toBe('reader');
    expect(reason({ ...GOOD, me: undefined })).toBe('reader');
    expect(reason({ ...GOOD, answering: null })).toBe('off');
    const { answering: _gone, ...missing } = GOOD;
    expect(reason(missing)).toBe('off');
    expect(reason({ ...GOOD, answering: { ...ANSWERING_ON, trustedKey: { ...ANSWERING_ON.trustedKey, fingerprint: 'zzzzzzzzzzzzzzzzzzzz' } } })).toBe('key');
    expect(reason({ ...GOOD, answering: { ...ANSWERING_ON, mode: 'off' } })).toBe('mode');
    expect(reason({ ...GOOD, answering: { ...ANSWERING_ON, switchFrom: '2026-12-03T08:00:01Z' } })).toBe('switch');
    expect(reason({ ...GOOD, answering: { ...ANSWERING_ON, switchFrom: '2026-12-03T08:00:00Z' } })).toBeNull();
    expect(reason({ ...GOOD, answering: { ...ANSWERING_ON, switchFrom: '2026-12-03T07:59:59Z' } })).toBeNull();
    expect(reason({ ...GOOD, answering: { ...ANSWERING_ON, switchFrom: 'x' } })).toBe('switch');
    expect(reason({ ...GOOD, display: exampleDisplay })).toBe('display');
  });
  it('the first match wins', () => {
    expect(reason({ ...GOOD, me: { owner: false }, answering: null })).toBe('reader');
    expect(reason({ ...GOOD, answering: { ...ANSWERING_ON, mode: 'off', switchFrom: 'x' } })).toBe('mode');
    expect(reason({ ...GOOD, answering: { ...ANSWERING_ON, switchFrom: 'x' }, display: 'x' })).toBe('switch');
  });
  it('a key never recorded is a changed key', () => {
    expect(reason(GOOD, SESSION, null)).toBe('key');
  });
  it('the display is checked by its version and its items alone', () => {
    const item = exampleDisplayV2.items[0]!;
    for (const display of [
      'x',
      null,
      { ...exampleDisplayV2, format: 3 },
      { ...exampleDisplayV2, items: 5 },
      { ...exampleDisplayV2, items: [{ ...item, fields: [{ name: 'question' }] }] },
      { ...exampleDisplayV2, items: [{ ...item, id: 7 }] },
      { ...exampleDisplayV2, items: [null] },
    ]) {
      expect(reason({ ...GOOD, display }), JSON.stringify(display)?.slice(0, 40)).toBe('display');
    }
    expect(reason({ ...GOOD, display: { ...exampleDisplayV2, items: [] } })).toBeNull();
  });
});

describe('drops the key on a malformed display, before any view draws', () => {
  const item = exampleDisplayV2.items[0]!;
  const BAD: [string, unknown][] = [
    ['items 5', { ...exampleDisplayV2, items: 5 }],
    ['an item with only a question field', { ...exampleDisplayV2, items: [{ ...item, fields: [{ name: 'question' }] }] }],
    ['format 3', { ...exampleDisplayV2, format: 3 }],
    ['display x', 'x'],
    ['an empty display', {}],
    ['a format-2 display without built', { ...exampleDisplayV2, built: undefined }],
    ['built that is not an object', { ...exampleDisplayV2, built: null }],
  ];
  it.each(BAD)('%s', async (_name, display) => {
    location.hash = '#/list';
    expect(validateDisplay(display).ok).toBe(false);
    let state: unknown = answeringState();
    const fetcher = async (url: string) => ok(url === '/api/state' ? state : {});
    await startSession();
    const ctl = await load(fetcher as never, undefined, REAL as never);
    const head = app().querySelector('.session-head') as HTMLElement;
    expect(head.textContent).toBe(w8Text(UNTIL, new Date()));
    expect(VisitKey.current()).not.toBeNull();

    const seen: unknown[] = [];
    const heads: string[] = [];
    const watch = (mod: Record<string, unknown>, name: string) => {
      const real = mod[name] as (...a: unknown[]) => unknown;
      return vi.spyOn(mod as Record<string, (...a: unknown[]) => unknown>, name).mockImplementation((...a: unknown[]) => (seen.push(VisitKey.current()), heads.push(head.textContent ?? ''), real(...a)));
    };
    const home = watch(viewHome, 'renderHome');
    const open = watch(viewConfirm, 'openView');
    const list = watch(viewList, 'renderList');
    state = answeringState({ display });
    await ctl.refresh();
    expect(home.mock.calls.length + open.mock.calls.length + list.mock.calls.length).toBeGreaterThan(0);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((c) => c === null)).toBe(true);
    expect(heads.every((t) => t === W10_ON)).toBe(true);
    expect(VisitKey.current()).toBeNull();
    expect(head.textContent).toBe(W10_ON);
  });

  it('display x with a later switchFrom: the refresh succeeds and the key is dropped before any view', async () => {
    let state: unknown = answeringState();
    const fetcher = async (url: string) => ok(url === '/api/state' ? state : {});
    await startSession();
    const ctl = await load(fetcher as never, undefined, REAL as never);
    const seen: unknown[] = [];
    const real = viewHome.renderHome;
    vi.spyOn(viewHome as Record<string, (...a: any[]) => unknown>, 'renderHome').mockImplementation((...a: any[]) => (seen.push(VisitKey.current()), (real as (...a: any[]) => unknown)(...a)));
    state = answeringState({ display: 'x', answering: { ...ANSWERING_ON, switchFrom: '2026-12-03T08:00:01Z' } });
    await ctl.refresh();
    expect(app().textContent).not.toContain("Couldn't refresh just now");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((c) => c === null)).toBe(true);
    expect(VisitKey.current()).toBeNull();
  });

  it('a state that is well-formed keeps the key', async () => {
    const fetcher = async (url: string) => ok(url === '/api/state' ? answeringState() : {});
    await startSession();
    await load(fetcher as never, undefined, REAL as never);
    expect(VisitKey.current()).not.toBeNull();
    expect(app().querySelector('.session-head')!.textContent).toBe(w8Text(UNTIL, new Date()));
  });
});

describe('each ending draws W10 once, in place', () => {
  const GOOD = answeringState();
  const bad = (over: Record<string, unknown>) => answeringState(over);
  const w10Only = (head: HTMLElement, text: string) => {
    expect(head.textContent).toBe(text);
    expect(head.children.length).toBe(1);
    expect(head.querySelectorAll('p').length).toBe(1);
    expect(head.querySelector('button')).toBeNull();
  };

  it('the until, in place and with no draw', async () => {
    location.hash = '#/list';
    await startSession();
    const head = mount(GOOD);
    expect(head.textContent).toBe(w8Text(UNTIL, new Date()));
    vi.setSystemTime(new Date(UNTIL).getTime() + 1);
    expect(VisitKey.current()).toBeNull();
    w10Only(head, W10_ON);
    expect(app().firstElementChild).toBe(head);
  });
  it('ended, by VisitKey.drop', async () => {
    location.hash = '#/list';
    await startSession();
    const head = mount(GOOD);
    VisitKey.drop('ended');
    w10Only(head, W10_ON);
  });
  it.each([
    ['state', null],
    ['reader', bad({ me: { label: 'Me', owner: false } })],
    ['off', bad({ answering: null })],
    ['key', bad({ answering: { ...ANSWERING_ON, trustedKey: { ...ANSWERING_ON.trustedKey, fingerprint: 'zzzzzzzzzzzzzzzzzzzz' } } })],
    ['display', bad({ display: exampleDisplay })],
  ])('the %s drop', async (_name, state) => {
    location.hash = '#/list';
    await startSession();
    const head = mount(GOOD);
    sessionSlot.beforeDraw(state as never);
    expect(VisitKey.current()).toBeNull();
    w10Only(head, W10_ON);
  });
  it('the mode drop shows the off form, the mode the state reports', async () => {
    location.hash = '#/list';
    await startSession();
    const head = mount(GOOD);
    sessionSlot.beforeDraw(bad({ answering: { ...ANSWERING_ON, mode: 'off' } }) as never);
    expect(VisitKey.current()).toBeNull();
    w10Only(head, W10_OFF);
  });
  it('the switch drop draws no W10, and the next start draws W8', async () => {
    await startSession();
    const head = mount(GOOD);
    sessionSlot.beforeDraw(bad({ answering: { ...ANSWERING_ON, switchFrom: '2026-12-03T08:00:01Z' } }) as never);
    expect(VisitKey.current()).toBeNull();
    expect(head.textContent).toBe('');
    expect(head.querySelector('p')).toBeNull();
    expect(head.isConnected).toBe(false);
    vi.setSystemTime(Date.parse('2026-12-03T08:00:02Z'));
    await startSession();
    expect(head.textContent).toBe(w8Text(UNTIL, new Date()));
  });
  it('the switch drop, and a header drawn afterwards, shows no W10', async () => {
    await startSession();
    mount(GOOD);
    sessionSlot.beforeDraw(bad({ answering: { ...ANSWERING_ON, switchFrom: '2026-12-03T08:00:01Z' } }) as never);
    expect(sessionSlot.header(GOOD as never)).toBeNull();
  });
  it('the drop queues the redraw with a timer, never inside the caller', async () => {
    await startSession();
    mount(GOOD);
    const changed = vi.spyOn(viewConfirm, 'answeringChanged');
    const timer = vi.spyOn(globalThis, 'setTimeout');
    sessionSlot.beforeDraw(bad({ answering: null }) as never);
    expect(changed).not.toHaveBeenCalled();
    expect(timer.mock.calls.some((c) => c[1] === 0)).toBe(true);
    await flush(2);
    expect(changed).toHaveBeenCalled();
  });
  it('the header after an ending draws W10 in the head, by the mode the state reports', async () => {
    location.hash = '#/list';
    await startSession();
    mount(GOOD);
    VisitKey.drop('ended');
    const again = sessionSlot.header(GOOD as never) as HTMLElement;
    w10Only(again, W10_ON);
    noteState({ answering: { mode: 'off' } });
    w10Only(sessionSlot.header(bad({ answering: { ...ANSWERING_ON, mode: 'off' } }) as never) as HTMLElement, W10_OFF);
  });
});

describe('the key the session was prepared under', () => {
  it('a first state after the start with a new fingerprint drops the session as key, with no earlier draw', async () => {
    location.hash = '#/list';
    await startSession();
    app().replaceChildren(sessionSlot.header(answeringState() as never) as HTMLElement); // the head is drawn; no beforeDraw has seen a state since the start
    const other = answeringState({ answering: { ...ANSWERING_ON, trustedKey: { ...ANSWERING_ON.trustedKey, fingerprint: 'zzzzzzzzzzzzzzzzzzzz' } } });
    expect(dropReason(other, VisitKey.current()!, keyAtStart())).toBe('key');
    sessionSlot.beforeDraw(other as never);
    expect(VisitKey.current()).toBeNull();
    expect(app().querySelector('.session-head')!.textContent).toBe(W10_ON);
  });
  it('a session prepared when no fingerprint had been noted drops on its first state', async () => {
    const w = await sessionWorld();
    noteState({ display: { project: { id: P } }, answering: { mode: 'on' } });
    const token = await VisitKey.prepare(makePost(w.fetcherFor('owner')));
    expect(await VisitKey.start(token as object, credsFor(w))).toEqual({});
    sessionSlot.beforeDraw(answeringState() as never);
    expect(VisitKey.current()).toBeNull();
  });
});

describe('keyAtStart is cleared on each drop reason', () => {
  const GOOD = answeringState();
  const bad = (over: Record<string, unknown>) => answeringState(over);
  const viaSlot = (state: unknown) => () => sessionSlot.beforeDraw(state as never);
  const REASONS: [string, () => unknown][] = [
    ['until, by the clock through current()', () => {
      vi.setSystemTime(new Date(UNTIL).getTime() + 1);
      VisitKey.current();
    }],
    ['pagehide', () => void window.dispatchEvent(new Event('pagehide'))],
    ['pageshow, persisted', () => {
      const e = new Event('pageshow');
      Object.defineProperty(e, 'persisted', { value: true });
      window.dispatchEvent(e);
    }],
    ['ended', () => VisitKey.drop('ended')],
    ['state', viaSlot(null)],
    ['reader', viaSlot(bad({ me: { label: 'Me', owner: false } }))],
    ['off', viaSlot(bad({ answering: null }))],
    ['key', viaSlot(bad({ answering: { ...ANSWERING_ON, trustedKey: { ...ANSWERING_ON.trustedKey, fingerprint: 'zzzzzzzzzzzzzzzzzzzz' } } }))],
    ['mode', viaSlot(bad({ answering: { ...ANSWERING_ON, mode: 'off' } }))],
    ['switch', viaSlot(bad({ answering: { ...ANSWERING_ON, switchFrom: '2026-12-03T08:00:01Z' } }))],
    ['display', viaSlot(bad({ display: 'x' }))],
  ];
  const SLOT_REASONS = ['state', 'reader', 'off', 'key', 'mode', 'switch', 'display'];
  it.each(REASONS)('%s', async (name, cause) => {
    await startSession();
    expect(keyAtStart()).toBe(FP);
    await cause();
    // the slot's own reasons drop for the reason each is named after
    if (SLOT_REASONS.includes(name)) expect(ov.drops).toEqual([name]);
    expect(VisitKey.current()).toBeNull();
    expect(keyAtStart()).toBeNull();
  });
  it('until, by its timer', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(T0);
    await startSession();
    expect(keyAtStart()).toBe(FP);
    await vi.advanceTimersByTimeAsync(43_200_000 + 1000);
    // before current() is asked: that call would expire the session itself, whether or not the timer fired
    expect(keyAtStart()).toBeNull();
    expect(VisitKey.current()).toBeNull();
  });
  it('replaced: a second start gives the new session\'s fingerprint, not the old one', async () => {
    const { w } = await startSession();
    expect(keyAtStart()).toBe(FP);
    noteState({ ...STATE, answering: { mode: 'on', trustedKey: { fingerprint: 'bbbbbbbbbbbbbbbbbbbb' } } });
    const token = await VisitKey.prepare(makePost(w.fetcherFor('owner')));
    expect(await VisitKey.start(token as object, credsFor(w))).toEqual({});
    expect(keyAtStart()).toBe('bbbbbbbbbbbbbbbbbbbb');
  });
  it('is a string or null, never an object', async () => {
    expect(keyAtStart()).toBeNull();
    await startSession();
    expect(typeof keyAtStart()).toBe('string');
  });
});

describe('the import-time watcher', () => {
  it('a freshly imported slot redraws the head at a start with no header call and no reset of the key', async () => {
    vi.resetModules();
    const key = await import('../public/app/visit-key.js');
    await import('../public/app/slots/session.js');
    key.noteState(STATE);
    const w = await sessionWorld();
    const token = await key.VisitKey.prepare(makePost(w.fetcherFor('owner')));
    expect(await key.VisitKey.start(token as object, credsFor(w))).toEqual({});
    expect(app().querySelector('.session-head')?.textContent).toBe(w8Text(UNTIL, new Date()));
    key.resetVisitKey();
  });
});

describe('W8 on a session start', () => {
  it('draws W8 exactly, with no draw by the router', async () => {
    sessionSlot.beforeDraw(answeringState() as never);
    expect(sessionSlot.header(answeringState() as never)).toBeNull();
    expect(app().children.length).toBe(0);
    await startSession();
    const head = headOf();
    expect(app().firstElementChild).toBe(head);
    expect(head.textContent).toBe(w8Text(UNTIL, new Date()));
    expect(head.textContent).toBe('Answering open until 4 Dec 2026, 09:00');
    expect(head.querySelector('button, .button')).toBeNull();
    expect(head.classList.contains('notice')).toBe(true);
    expect(head.classList.contains('session-head')).toBe(true);
    expect(head.tagName).toBe('DIV');
  });
  it('the header of a held session draws the same head', async () => {
    await startSession();
    const head = sessionSlot.header(answeringState() as never) as HTMLElement;
    expect(head.textContent).toBe(w8Text(UNTIL, new Date()));
  });
});

describe('W20 by the error card, only while a session is open', () => {
  it('errorLine gives a p of W20 while a session is held, and null after a drop', async () => {
    expect(sessionSlot.errorLine()).toBeNull();
    await startSession();
    const line = sessionSlot.errorLine() as HTMLElement;
    expect(line.tagName).toBe('P');
    expect(line.textContent).toBe(W20_ON);
    VisitKey.drop('ended');
    expect(sessionSlot.errorLine()).toBeNull();
  });
  it('the error card carries it when a screen fails to draw on a well-formed state', async () => {
    let state: unknown = answeringState();
    const fetcher = async (url: string) => ok(url === '/api/state' ? state : {});
    await startSession();
    const ctl = await load(fetcher as never, undefined, REAL as never);
    vi.spyOn(viewHome, 'renderHome').mockImplementation(() => {
      throw new Error('a screen that fails');
    });
    state = answeringState({ receivedAt: '2026-12-03T07:59:00Z' });
    await ctl.refresh();
    expect(app().textContent).toContain("Can't reach the dashboard right now.");
    expect(app().textContent).toContain(W20_ON);
    VisitKey.drop('ended');
    state = answeringState({ receivedAt: '2026-12-03T07:58:00Z' });
    await ctl.refresh();
    expect(app().textContent).toContain("Can't reach the dashboard right now.");
    expect(app().textContent).not.toContain('Reloading ends answering');
  });
  it('departure (a): a draw with no state at all drops the key first, so the plan\'s W20 case, a failed first load, cannot show W20', async () => {
    await startSession();
    await load((async () => ({ ok: false, status: 500, json: async () => ({}) })) as never, undefined, REAL as never);
    expect(VisitKey.current()).toBeNull();
    expect(app().textContent).not.toContain('Reloading ends answering');
  });
});

describe('Off: the forms', () => {
  const OFF = { session: 'x', mode: 'off' as const, from: FROM, until: '-' };
  it('the error line is the off form, and the head is W9', () => {
    location.hash = '#/list';
    ov.current = OFF;
    const line = sessionSlot.errorLine() as HTMLElement;
    expect(line.textContent).toBe(W20_OFF);
    expect((sessionSlot.header(answeringState({ answering: { ...ANSWERING_ON, mode: 'off' } }) as never) as HTMLElement).textContent).toBe('Face ID check off');
  });
  it('a closed session while the state reports off draws the off W10', () => {
    location.hash = '#/list';
    ov.closed = 'on';
    noteState({ answering: { mode: 'off' } });
    const head = sessionSlot.header(answeringState({ answering: { ...ANSWERING_ON, mode: 'off' } }) as never) as HTMLElement;
    expect(head.textContent).toBe(W10_OFF);
  });
  it('a held off session is dropped by a state that says on', () => {
    expect(dropReason(answeringState(), OFF, FP)).toBe('mode');
    expect(dropReason(answeringState({ answering: { ...ANSWERING_ON, mode: 'off' } }), OFF, FP)).toBeNull();
  });
  it('an off session has a from too: a later well-formed switch time drops it, an equal or earlier one does not, a malformed one does', () => {
    const off = (switchFrom: unknown) => answeringState({ answering: { ...ANSWERING_ON, mode: 'off', switchFrom } });
    expect(dropReason(off('2026-12-03T08:00:01Z'), OFF, FP)).toBe('switch');
    expect(dropReason(off('2026-12-03T08:00:00Z'), OFF, FP)).toBeNull();
    expect(dropReason(off('2026-12-03T07:59:59Z'), OFF, FP)).toBeNull();
    expect(dropReason(off('x'), OFF, FP)).toBe('switch');
  });
  it('the comparison uses the session\'s own from, not one worked out from its until', () => {
    const s = { ...SESSION, from: '2026-12-03T08:30:00Z' };
    const on = (switchFrom: string) => answeringState({ answering: { ...ANSWERING_ON, switchFrom } });
    expect(dropReason(on('2026-12-03T08:20:00Z'), s, FP)).toBeNull();
    expect(dropReason(on('2026-12-03T08:40:00Z'), s, FP)).toBe('switch');
  });
});

describe('off: the shell is Part A', () => {
  const quiet = (over: Record<string, unknown>) => answeringState(over);
  const STATES: [string, unknown][] = [
    ['answering null', quiet({ answering: null })],
    ['answering missing', (({ answering: _a, ...rest }) => rest)(quiet({}))],
    ['answering an array', quiet({ answering: [] })],
    ['another reader', quiet({ me: { label: 'Sam', owner: false } })],
  ];
  it.each(STATES)('%s: no header, no line, nothing dropped, nothing queued', async (_name, state) => {
    expect(sessionSlot.header(state as never)).toBeNull();
    expect(sessionSlot.errorLine()).toBeNull();
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const changed = vi.spyOn(viewConfirm, 'answeringChanged');
    sessionSlot.beforeDraw(state as never);
    expect(ov.drops).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
    expect(timer).not.toHaveBeenCalled();
  });
  it.each(STATES)('%s: the router draws what it draws with the session slot empty', async (_name, state) => {
    const fetcher = async (url: string) => ok(url === '/api/state' ? state : {});
    await load(fetcher as never, undefined, REAL as never);
    const real = app().innerHTML;
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    await load(fetcher as never, undefined, REAL.map((s) => (s === sessionSlot ? {} : s)) as never);
    expect(app().innerHTML).toBe(real);
    expect(real).not.toBe('');
  });
});

describe('the slot is frozen', () => {
  it('holds exactly beforeDraw, header and errorLine', () => {
    expect(Object.isFrozen(sessionSlot)).toBe(true);
    expect(Object.keys(sessionSlot).sort()).toEqual(['beforeDraw', 'errorLine', 'header']);
  });
});

describe('a drop during start returns dismissed, and the drop\'s own redraw is what shows', () => {
  it('the slot drops a session on a malformed minute while the card is mid-start: no W36, no key, W10 in the head', async () => {
    location.hash = '#/list';
    const w = await sessionWorld();
    const post = makePost(w.fetcherFor('owner'));
    const real = credsFor(w);
    let release!: () => void;
    let asked = 0;
    const credentials = {
      get: (o: never) =>
        new Promise((resolve, reject) => {
          asked++;
          release = () => real.get(o).then(resolve, reject);
        }),
    };
    const state = answeringState();
    noteState(STATE);
    useAnswering({
      prepareAnswer: async (itemId: string, display: any) => preparedFor(display.items.find((i: { id: string }) => i.id === itemId), 'h') as object,
      visitKey: VisitKey as never,
      preparedMaxMs: PREPARED_MAX_MS,
      post,
      sha256: pageSha256,
      credentials,
      give: async () => ({ ok: true }),
    });
    const view = openView(state, 'v2-tap', { key: 'item', from: null }) as { line: unknown };
    await flush();
    showFace('face');
    vi.setSystemTime(Date.now() + 700);
    sessionSlot.beforeDraw(state as never);
    expect(sessionSlot.header(state as never)).toBeNull();

    // the card's start is in flight, its prompt open
    const tap = confirmTap(view as never, 'proposed');
    await flush(3);
    expect(asked).toBe(1);

    // a second session opens meanwhile, then the minute's state fails the display check: the slot drops it
    noteState(STATE);
    const second = await VisitKey.prepare(post);
    expect(await VisitKey.start(second as object, credsFor(w))).toEqual({});
    const head = headOf();
    expect(head.textContent).toBe(w8Text(VisitKey.current()!.until, new Date()));
    sessionSlot.beforeDraw(answeringState({ display: 'x' }) as never);
    expect(VisitKey.current()).toBeNull();
    expect(head.textContent).toBe(W10_ON);
    await flush(3);

    // the prompt answers late: the start is dismissed, the card shows no W36, and the head is still the drop's own redraw
    release();
    expect(await tap).toBe('refused');
    await flush(3);
    expect(view.line).not.toBe(W36);
    expect(view.line).toBeNull();
    expect((renderItem(state as never, 'v2-tap', new Date()) as HTMLElement).textContent).not.toContain(W36);
    expect(head.textContent).not.toContain(W36);
    expect(head.textContent).toBe(W10_ON);
    expect(head.children.length).toBe(1);
    expect(VisitKey.current()).toBeNull();
    await expect(VisitKey.sign('ab'.repeat(32))).rejects.toThrow();
  });

  it('a state that calls for a drop arrives while the card is mid-start: the start is dismissed, no W36, no key, W10 in the head', async () => {
    location.hash = '#/list';
    const w = await sessionWorld();
    const post = makePost(w.fetcherFor('owner'));
    const real = credsFor(w);
    let release!: () => void;
    let asked = 0;
    const credentials = {
      get: (o: never) =>
        new Promise((resolve, reject) => {
          asked++;
          release = () => real.get(o).then(resolve, reject);
        }),
    };
    const state = answeringState();
    noteState(STATE);
    useAnswering({
      prepareAnswer: async (itemId: string, display: any) => preparedFor(display.items.find((i: { id: string }) => i.id === itemId), 'h') as object,
      visitKey: VisitKey as never,
      preparedMaxMs: PREPARED_MAX_MS,
      post,
      sha256: pageSha256,
      credentials,
      give: async () => ({ ok: true }),
    });
    const view = openView(state, 'v2-tap', { key: 'item', from: null }) as { line: unknown };
    await flush();
    showFace('face');
    vi.setSystemTime(Date.now() + 700);
    sessionSlot.beforeDraw(state as never);
    expect(sessionSlot.header(state as never)).toBeNull();

    const tap = confirmTap(view as never, 'proposed');
    await flush(3);
    expect(asked).toBe(1);

    // the minute's state fails the display check while no session is held yet; the start then gets its 204
    sessionSlot.beforeDraw(answeringState({ display: 'x' }) as never);
    expect(VisitKey.current()).toBeNull();
    release();
    expect(await tap).toBe('refused');
    await flush(3);

    expect(view.line).not.toBe(W36);
    expect(view.line).toBeNull();
    expect((renderItem(state as never, 'v2-tap', new Date()) as HTMLElement).textContent).not.toContain(W36);
    expect(VisitKey.current()).toBeNull();
    expect(headOf().textContent).toBe(W10_ON);
    await expect(VisitKey.sign('ab'.repeat(32))).rejects.toThrow();
  });
});

describe('the slot keeps the state it has seen after a drop, so a later session is checked against it', () => {
  const item = exampleDisplayV2.items[0]!;
  // one OTHER item fails the field check, so the card on the first item can stay open
  const BAD_DISPLAY = { ...exampleDisplayV2, items: [item, { ...item, id: 'other-item', fields: [{ name: 'question' }] }] };
  const LATER = '2026-12-03T08:00:01Z';

  /** A second real prepare and start, with no check that it is held. */
  async function startAgain(w: Awaited<ReturnType<typeof sessionWorld>>) {
    const token = await VisitKey.prepare(makePost(w.fetcherFor('owner')));
    expect('error' in token).toBe(false);
    expect(await VisitKey.start(token as object, credsFor(w))).toEqual({ error: 'dismissed' });
  }

  it.each([
    ['a display drop', answeringState({ display: BAD_DISPLAY }), ['display', 'display']],
    ['a switch drop with a bad display too', answeringState({ display: BAD_DISPLAY, answering: { ...ANSWERING_ON, switchFrom: LATER } }), ['switch', 'switch']],
    ['a key drop with no fingerprint', answeringState({ answering: { mode: 'on' } }), ['key', 'key']],
  ] as [string, unknown, string[]][])('%s: the next start is dropped too, and sign rejects', async (_name, bad, reasons) => {
    sessionSlot.beforeDraw(answeringState() as never);
    sessionSlot.header(answeringState() as never); // the page's draw arms the watcher, which a reset of the key forgets
    const { w } = await startSession();
    sessionSlot.beforeDraw(bad as never);
    expect(VisitKey.current()).toBeNull();
    await startAgain(w);
    await flush(3);
    expect(ov.drops).toEqual(reasons);
    expect(VisitKey.current()).toBeNull();
    await expect(VisitKey.sign('ab'.repeat(32))).rejects.toThrow();
  });

  it.each([
    ['a malformed switchFrom, a string', 'garbage'],
    ['a malformed switchFrom, a number', 12345],
    ['a switchFrom later than the second session\'s from', LATER],
  ] as [string, unknown][])('%s: the switch drop keeps the state as it was, so the next start is dropped as switch too', async (_name, switchFrom) => {
    sessionSlot.beforeDraw(answeringState() as never);
    sessionSlot.header(answeringState() as never);
    const { w } = await startSession();
    sessionSlot.beforeDraw(answeringState({ answering: { ...ANSWERING_ON, switchFrom } }) as never);
    expect(VisitKey.current()).toBeNull();
    // no state is drawn again, as when the router skips an identical minute
    await startAgain(w);
    await flush(3);
    expect(ov.drops).toEqual(['switch', 'switch']);
    expect(VisitKey.current()).toBeNull();
    await expect(VisitKey.sign('ab'.repeat(32))).rejects.toThrow();
  });

  it('a switch drop with a bad display too: once the clock is past switchFrom, the next start is dropped for its display', async () => {
    sessionSlot.beforeDraw(answeringState() as never);
    sessionSlot.header(answeringState() as never);
    const { w } = await startSession();
    sessionSlot.beforeDraw(answeringState({ display: BAD_DISPLAY, answering: { ...ANSWERING_ON, switchFrom: LATER } }) as never);
    expect(VisitKey.current()).toBeNull();
    vi.setSystemTime(Date.parse('2026-12-03T08:00:02Z'));
    await startAgain(w);
    await flush(3);
    expect(ov.drops).toEqual(['switch', 'display']);
    expect(VisitKey.current()).toBeNull();
    await expect(VisitKey.sign('ab'.repeat(32))).rejects.toThrow();
  });
});

describe('a state that arrives while a session is starting is checked once the session is held', () => {
  /** A page loaded on a good state, then a start whose prompt stays open until `release` answers it. */
  async function startInFlight() {
    let state: unknown = answeringState();
    const fetcher = async (url: string) => ok(url === '/api/state' ? state : {});
    const w = await sessionWorld();
    const ctl = await load(fetcher as never, undefined, REAL as never);
    const post = makePost(w.fetcherFor('owner'));
    const token = await VisitKey.prepare(post);
    expect('error' in token).toBe(false);
    const real = credsFor(w);
    let release!: () => void;
    const credentials = {
      get: (o: never) =>
        new Promise((resolve, reject) => {
          release = () => real.get(o).then(resolve, reject);
        }),
    };
    const start = VisitKey.start(token as object, credentials as never);
    await flush(3);
    expect(VisitKey.current()).toBeNull();
    return {
      ctl,
      start,
      release: () => release(),
      arrives: async (next: unknown) => {
        state = next;
        await ctl.refresh();
      },
    };
  }

  it('a malformed display that arrives mid-start drops the session as soon as it is held: no key, W10 in the head, sign rejects', async () => {
    location.hash = '#/list';
    const run = await startInFlight();
    await run.arrives(answeringState({ display: 'x' }));
    expect(VisitKey.current()).toBeNull();
    run.release();
    expect(await run.start).toEqual({ error: 'dismissed' });
    await flush(3);
    expect(ov.drops).toEqual(['display']);
    expect(VisitKey.current()).toBeNull();
    expect(headOf().textContent).toBe(W10_ON);
    await expect(VisitKey.sign('ab'.repeat(32))).rejects.toThrow();
  });

  it('a later switchFrom that arrives mid-start drops the session as switch once it is held', async () => {
    const run = await startInFlight();
    await run.arrives(answeringState({ answering: { ...ANSWERING_ON, switchFrom: '2026-12-03T08:00:01Z' } }));
    run.release();
    expect(await run.start).toEqual({ error: 'dismissed' });
    await flush(3);
    expect(ov.drops).toEqual(['switch']);
    expect(VisitKey.current()).toBeNull();
    await expect(VisitKey.sign('ab'.repeat(32))).rejects.toThrow();
  });

  it('a well-formed state that arrives mid-start leaves the session held, as before', async () => {
    const run = await startInFlight();
    await run.arrives(answeringState());
    run.release();
    expect(await run.start).toEqual({});
    await flush(3);
    expect(ov.drops).toEqual([]);
    expect(VisitKey.current()).not.toBeNull();
    expect(headOf().textContent).toBe(w8Text(UNTIL, new Date()));
  });
});
