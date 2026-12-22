// @vitest-environment happy-dom
// Home says the check is off in one place: a row to Settings, read from the state's mode. Elsewhere the head keeps W9 while an off session is current.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { OFF_ROW, slot as sessionSlot } from '../public/app/slots/session.js';
import { resetCardLines } from '../public/app/answer.js';
import { VisitKey, makePost, noteState, resetVisitKey } from '../public/app/visit-key.js';
import { resetCardState } from '../public/app/view-confirm.js';
import { HOST, P } from './answer-chains.ts';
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

// An off session exists only when a test lays one over the real key, as the session slot's own test does.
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
const OFF = { session: 'x', mode: 'off' as const, from: FROM, until: '-' };
const W9_TEXT = 'Face ID check off';

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 2));
};
const stateOf = (mode: 'on' | 'off', over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode }, ...over });
const app = () => document.getElementById('app')!;
const holders = () => [...app().querySelectorAll('*')].filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').includes('Face ID check')));

const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
let realWindowAdd: typeof window.addEventListener;
let realDocAdd: typeof document.addEventListener;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(FROM));
  vi.stubGlobal('Request', OriginRequest);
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
const head = (state: unknown) => sessionSlot.header(state as never) as HTMLElement | null;

describe('the off row on Home', () => {
  it('with an off session open, W9 is drawn on #/list, and on Home exactly one line says the check is off', async () => {
    ov.current = OFF;
    await page('#/list', stateOf('off'));
    const listHead = document.querySelector('.session-head')!;
    expect(listHead.textContent).toBe(W9_TEXT);
    expect(listHead.querySelector('a')).toBeNull();
    await go('#/');
    const said = [...app().querySelectorAll('*')].filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').includes(W9_TEXT)));
    expect(said.length).toBe(1);
    const row = said[0]!.closest('a')!;
    expect(row.classList.contains('role-row')).toBe(true);
    expect(row.classList.contains('off-row')).toBe(true);
    expect(row.getAttribute('href')).toBe('#/settings');
    expect(row.querySelector('.row-label')!.textContent).toBe(OFF_ROW);
    expect(row.querySelector('.row-chev')!.textContent).toBe('›');
    expect(row.querySelector('.row-chev')!.getAttribute('aria-hidden')).toBe('true');
    expect(holders().length).toBe(1);
  });

  it('the off row is drawn on Home with the mode off and no session', async () => {
    await page('#/', stateOf('off'));
    const row = document.querySelector('.session-head a.off-row')!;
    expect(row.textContent).toBe(`${OFF_ROW}›`);
    expect(document.querySelector('.session-head')!.textContent).toBe(row.textContent);
  });

  it('with a closed off session on Home, the row is drawn and no W10 line', async () => {
    ov.current = null;
    ov.closed = 'off';
    await page('#/', stateOf('off'));
    expect(document.querySelector('.session-head a.off-row')).not.toBeNull();
    expect(app().textContent).not.toContain('Answering closed');
  });

  it('the off row is drawn at a hash route() sends home, such as #/list/x, and not at #/answers or #/settings', () => {
    for (const hash of ['#/list/x', '#/nowhere']) {
      location.hash = hash;
      expect(head(stateOf('off'))!.querySelector('a.off-row')).not.toBeNull();
    }
    for (const hash of ['#/answers', '#/settings', '#/list']) {
      location.hash = hash;
      expect(document.querySelector('.off-row')).toBeNull();
      const h = head(stateOf('off'));
      expect(h === null || h.querySelector('.off-row') === null).toBe(true);
    }
  });

  it('with the mode on there is nothing about the check on Home', async () => {
    await page('#/', stateOf('on'));
    expect(document.querySelector('.off-row')).toBeNull();
    expect(app().textContent).not.toContain('Face ID check');
    ov.current = { session: 'x', mode: 'on' as const, from: FROM, until: '2026-12-05T11:00:00Z' };
    await page('#/', stateOf('on'));
    expect(document.querySelector('.off-row')).toBeNull();
    expect(app().textContent).not.toContain('Face ID check');
    expect(app().textContent).toContain('Answering open until');
  });

  it('the head reads the mode from the state it is given', () => {
    const off = stateOf('off');
    const on = stateOf('on');
    expect(head(off)!.querySelector('a.off-row')).not.toBeNull();
    expect(head(on)).toBeNull();
    expect(head(on)).toBeNull();
    expect(head(off)!.querySelector('a.off-row')).not.toBeNull();
    expect(head(off)!.querySelectorAll('a.off-row').length).toBe(1);
  });

  it('no off row for a non-owner or a malformed answering', () => {
    expect(head(answeringState({ me: { label: 'Me', owner: false }, answering: { ...ANSWERING_ON, mode: 'off' } }))).toBeNull();
    expect(head(answeringState({ answering: [] }))).toBeNull();
    const noMode: Record<string, unknown> = { ...ANSWERING_ON };
    delete noMode.mode;
    expect(head(answeringState({ answering: noMode }))).toBeNull();
  });

  it('a session start or drop on Home redraws the head in place with the row kept', async () => {
    const w = await sessionWorld();
    location.hash = '#/';
    sessionSlot.beforeDraw(stateOf('on') as never);
    noteState({ display: { project: { id: P } }, answering: { mode: 'on', trustedKey: { fingerprint: ANSWERING_ON.trustedKey.fingerprint } } });
    // the head is drawn on Home for the state he has, with the watcher registered
    app().replaceChildren(sessionSlot.header(stateOf('on') as never) ?? document.createElement('i'));
    const token = await VisitKey.prepare(makePost(w.fetcherFor('owner')));
    expect('error' in (token as object)).toBe(false);
    expect(await VisitKey.start(token as object, fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key }))).toEqual({});
    // a start: on Home with the mode on the head shows W8, and nothing about the check
    expect(document.querySelector('.off-row')).toBeNull();
    // the state now says off: the session is dropped, and the watcher redraws the head in place as the row
    sessionSlot.beforeDraw(stateOf('off') as never);
    expect(VisitKey.current()).toBeNull();
    expect(document.querySelectorAll('.session-head a.off-row').length).toBe(1);
    expect(holders().length).toBe(1);
    // a drop with the state seen as off leaves the one row
    VisitKey.drop('ended');
    sessionSlot.header(stateOf('off') as never);
    expect(document.querySelectorAll('.session-head a.off-row').length).toBe(1);
    expect(holders().length).toBe(1);
  });
});
