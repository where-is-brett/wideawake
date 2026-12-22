// @vitest-environment happy-dom
// With the check on, Home draws nothing about the check, a just-ended session included (P46); off Home the head is W10 as today.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { W10_ON } from '../public/app/slots/session.js';
import { resetCardLines } from '../public/app/answer.js';
import { VisitKey, makePost, noteState, resetVisitKey } from '../public/app/visit-key.js';
import { resetCardState } from '../public/app/view-confirm.js';
import { HOST } from './answer-chains.ts';
import { ANSWERING_ON, answeringState } from './fake-answering.ts';
import { fakeCredentials } from './fake-authenticator.ts';
import { sessionWorld } from './session-world.ts';

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

const ov = vi.hoisted(() => ({ current: undefined as unknown, closed: undefined as unknown }));
vi.mock('../public/app/visit-key.js', async (original) => {
  const actual = await original<typeof import('../public/app/visit-key.js')>();
  return {
    ...actual,
    VisitKey: Object.freeze({
      ...actual.VisitKey,
      current: () => (ov.current !== undefined ? ov.current : actual.VisitKey.current()),
    }),
    closedMode: () => (ov.closed !== undefined ? ov.closed : actual.closedMode()),
  };
});

const FROM = '2026-12-05T10:00:00Z';

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 2));
};
const stateOn = () => answeringState({ answering: { ...ANSWERING_ON, mode: 'on' } });
const app = () => document.getElementById('app')!;

const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
let realWindowAdd: typeof window.addEventListener;
let realDocAdd: typeof document.addEventListener;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(FROM));
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
  ov.current = undefined;
  ov.closed = undefined;
  resetVisitKey();
  resetCardState();
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
  realWindowAdd = window.addEventListener.bind(window);
  realDocAdd = document.addEventListener.bind(document);
  vi.spyOn(window, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
    if (t === 'hashchange') added.push([window, t, l]);
    realWindowAdd(t, l, o);
  }) as any);
  vi.spyOn(document, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
    if (l !== undefined && t === 'visibilitychange') added.push([document, t, l]);
    realDocAdd(t, l, o);
  }) as any);
});
afterEach(() => {
  resetCardLines();
  resetCardState();
  resetVisitKey();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const [target, t, l] of added.splice(0)) target.removeEventListener(t, l);
  vi.useRealTimers();
  location.hash = '#/';
});

const realSlots = () => SLOTS.map((s) => (s === holdSlot ? {} : s));
async function page(hash: string, state: unknown) {
  location.hash = hash;
  const fetcher = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? state : {}) });
  await load(fetcher as any, undefined, realSlots() as any);
  await settle();
}
const go = async (hash: string) => {
  location.hash = hash;
  await settle();
};

/** Home itself drew: its own sections are on the page, and the error card is not. */
const expectHome = () => {
  expect(app().textContent).not.toContain("Can't reach the dashboard");
  expect(app().textContent).toContain('Your answers');
};

describe('Home is silent about the check while it is on', () => {
  it('after a session ends, Home draws no line about the check, and #/list draws W10_ON exactly', async () => {
    ov.current = null;
    ov.closed = 'on';
    await page('#/list', stateOn());
    expect(document.querySelector('.session-head')!.textContent).toBe(W10_ON);
    await go('#/');
    expectHome();
    expect(app().textContent).not.toContain(W10_ON);
    expect(app().textContent).not.toContain('Face ID check');
    expect(app().textContent).not.toContain('Answering closed');
    expect(document.querySelector('.session-head')?.textContent ?? '').not.toContain('Face ID');
    await go('#/list');
    expect(document.querySelector('.session-head')!.textContent).toBe(W10_ON);
  });

  it('a malformed display with the check on, on Home: the key is dropped, and Home says nothing about the check', async () => {
    vi.stubGlobal('Request', OriginRequest);
    const w = await sessionWorld();
    location.hash = '#/';
    noteState(stateOn());
    const token = await VisitKey.prepare(makePost(w.fetcherFor('owner')));
    expect('error' in (token as object)).toBe(false);
    expect(await VisitKey.start(token as object, fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key }))).toEqual({});
    let state: unknown = stateOn();
    const fetcher = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? state : {}) });
    const ctl = await load(fetcher as any, undefined, realSlots() as any);
    await settle();
    expect(VisitKey.current()).not.toBeNull();
    expect(document.querySelector('.session-head')!.textContent).toContain('Answering open until');
    state = answeringState({ answering: { ...ANSWERING_ON, mode: 'on' }, display: 'x' });
    await ctl.refresh();
    await settle();
    expect(VisitKey.current()).toBeNull();
    // The error card is no Home: send the good state again and have Home itself draw over the dropped session.
    state = stateOn();
    await ctl.refresh();
    await settle();
    expectHome();
    expect(app().textContent).not.toContain(W10_ON);
    expect(app().textContent).not.toContain('Answering closed');
    expect(app().textContent).not.toContain('Face ID check');
    expect(document.querySelector('.session-head')?.textContent ?? '').not.toContain('Face ID');
  });

  it('with an on session open, Home still shows W8', async () => {
    ov.current = { session: 'x', mode: 'on' as const, from: FROM, until: '2026-12-05T11:00:00Z' };
    await page('#/', stateOn());
    expectHome();
    expect(document.querySelector('.session-head')!.textContent).toContain('Answering open until');
    expect(app().textContent).not.toContain('Face ID check');
  });
});
