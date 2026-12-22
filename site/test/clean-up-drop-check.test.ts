// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST, P } from './answer-chains.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeCredentials } from './fake-authenticator.ts';
import { ANSWERING_ON, answeringState, preparedFor } from './fake-answering.ts';
import { sessionWorld } from './session-world.ts';
import type { SessionWorld } from './session-world.ts';

type KeyMod = typeof import('../public/app/visit-key.js');
type SlotMod = typeof import('../public/app/slots/session.js');
type ConfirmMod = typeof import('../public/app/view-confirm.js');
type RouterMod = typeof import('../public/app/router.js');

// The same override as the session slot's own tests: with nothing set, every call is the real one.
const ov = vi.hoisted(() => ({ current: undefined as unknown, closed: undefined as unknown, drops: [] as string[] }));
vi.mock('../public/app/visit-key.js', async (original) => {
  const actual = await original<typeof import('../public/app/visit-key.js')>();
  return {
    ...actual,
    VisitKey: Object.freeze({ ...actual.VisitKey, drop: (reason: string) => (ov.drops.push(reason), actual.VisitKey.drop(reason)), current: () => (ov.current !== undefined ? ov.current : actual.VisitKey.current()) }),
    closedMode: () => (ov.closed !== undefined ? ov.closed : actual.closedMode()),
  };
});

const T0 = new Date('2026-12-03T10:00:00Z');
const STATE = { display: { project: { id: P } }, answering: { mode: 'on', trustedKey: { fingerprint: ANSWERING_ON.trustedKey.fingerprint } } };
const app = () => document.getElementById('app')!;
const rows = (w: SessionWorld) => w.raw.prepare('SELECT * FROM sessions ORDER BY id').all() as { id: string }[];

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

// Each test imports the page's modules afresh, so the session slot registers its checker at load and has seen no state.
let key: KeyMod;
let sessionSlot: SlotMod['slot'];
let confirm: ConfirmMod;
let router: RouterMod;
let REAL: unknown[];

const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
beforeEach(async () => {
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
  vi.resetModules();
  key = await import('../public/app/visit-key.js');
  sessionSlot = (await import('../public/app/slots/session.js')).slot;
  confirm = await import('../public/app/view-confirm.js');
  router = await import('../public/app/router.js');
  REAL = [
    (await import('../public/app/slots/register.js')).slot,
    (await import('../public/app/slots/card.js')).slot,
    sessionSlot,
    // the hold slot's first draw would plug the page's own calls over the test's, so it is left out, as the card's refresh tests do
    {},
    (await import('../public/app/slots/answers.js')).slot,
    (await import('../public/app/slots/switch.js')).slot,
  ];
  confirm.resetCardState();
  key.noteState(STATE);
  document.body.replaceChildren(document.createElement('main'));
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
  key.resetVisitKey();
  confirm.resetCardState();
});

const flush = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

/** A world and a post that records every path and body it is given; `rejectStop` makes the stop reject. */
async function postFor(o: { rejectStop?: boolean } = {}) {
  const w = await sessionWorld();
  const real = key.makePost(w.fetcherFor('owner'));
  const posts: [string, unknown][] = [];
  const post = (path: string, body: object) => {
    posts.push([path, body]);
    if (o.rejectStop && path === '/api/answering/stop') return Promise.reject(new Error('down'));
    return real(path, body);
  };
  const begins = () => posts.filter(([p]) => p === '/api/answering/begin').length;
  return { w, post, posts, begins };
}

/** Credentials that count each prompt and answer with the world's made-up authenticator. */
function countingCreds(w: SessionWorld) {
  const real = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
  const counter = { asked: 0, get: (o: never) => (counter.asked++, real.get(o)) };
  return counter;
}

const withoutAnswering = () => {
  const s = answeringState();
  delete s.answering;
  return s;
};
const HOUR_AHEAD = '2026-12-03T11:00:00Z';
const OTHER_FP = 'tsrqponmlkjihgfedcba';

const DROPS: [string, unknown][] = [
  ['reader', answeringState({ me: { label: 'Me', owner: false } })],
  ['off', withoutAnswering()],
  ['display', answeringState({ display: { ...exampleDisplayV2, format: 3 } })],
  ['switch, a malformed switchFrom', answeringState({ answering: { ...ANSWERING_ON, switchFrom: 'garbage' } })],
];

describe('prepare asks the checker before it begins a row', () => {
  it.each(DROPS)('prepare posts no begin while the seen state calls for a drop: %s', async (_name, state) => {
    const { w, post, begins } = await postFor();
    sessionSlot.beforeDraw(state as never);
    expect(await key.VisitKey.prepare(post)).toEqual({ error: 'dismissed' });
    expect(begins()).toBe(0);
    expect(rows(w)).toHaveLength(0);
  });

  it('a well-formed state still prepares: one begin, one row', async () => {
    const { w, post, begins } = await postFor();
    sessionSlot.beforeDraw(answeringState() as never);
    const token = await key.VisitKey.prepare(post);
    expect('error' in token).toBe(false);
    expect(begins()).toBe(1);
    expect(rows(w)).toHaveLength(1);
  });

  it('before any state is seen, the checker refuses nothing', async () => {
    const { w, post, begins } = await postFor();
    const token = await key.VisitKey.prepare(post);
    expect('error' in token).toBe(false);
    expect(begins()).toBe(1);
    expect(rows(w)).toHaveLength(1);
  });

  it('a prepare refusal posts nothing at all', async () => {
    const { post, posts } = await postFor();
    sessionSlot.beforeDraw(answeringState({ me: { label: 'Me', owner: false } }) as never);
    expect(await key.VisitKey.prepare(post)).toEqual({ error: 'dismissed' });
    expect(posts).toEqual([]);
  });

  it("the probe takes a switchFrom ahead of the phone's clock: prepare begins, start then refuses with dismissed, no Face ID asked, nothing signed", async () => {
    const { w, post, posts, begins } = await postFor();
    sessionSlot.beforeDraw(answeringState({ answering: { ...ANSWERING_ON, switchFrom: HOUR_AHEAD } }) as never);
    const token = await key.VisitKey.prepare(post);
    expect('error' in token).toBe(false);
    expect(begins()).toBe(1);
    const creds = countingCreds(w);
    expect(await key.VisitKey.start(token as object, creds)).toEqual({ error: 'dismissed' });
    expect(creds.asked).toBe(0);
    await flush(3);
    expect(posts.map(([p]) => p)).toEqual(['/api/answering/begin', '/api/answering/stop']);
    expect(rows(w)).toEqual([expect.objectContaining({ signature: null, device_signature: null })]);
    expect(key.VisitKey.current()).toBeNull();
  });
});

describe('start asks the checker before any Face ID', () => {
  const changedKey = () => answeringState({ answering: { ...ANSWERING_ON, trustedKey: { fingerprint: OTHER_FP, from: '2026-12-01' } } });

  it('a key change after the prepare: start asks for no Face ID and gives dismissed', async () => {
    const { w, post } = await postFor();
    sessionSlot.beforeDraw(answeringState() as never);
    const token = await key.VisitKey.prepare(post);
    expect('error' in token).toBe(false);
    sessionSlot.beforeDraw(changedKey() as never);
    const creds = countingCreds(w);
    expect(await key.VisitKey.start(token as object, creds)).toEqual({ error: 'dismissed' });
    expect(creds.asked).toBe(0);
    expect(key.VisitKey.current()).toBeNull();
  });

  it('the start refusal posts one stop with its session', async () => {
    const { w, post, posts } = await postFor();
    sessionSlot.beforeDraw(answeringState() as never);
    const token = (await key.VisitKey.prepare(post)) as { session: string };
    expect('error' in token).toBe(false);
    const at = posts.length;
    expect(posts.map(([p]) => p)).toEqual(['/api/answering/begin']);
    sessionSlot.beforeDraw(changedKey() as never);
    expect(await key.VisitKey.start(token, countingCreds(w))).toEqual({ error: 'dismissed' });
    await flush(3);
    expect(posts.slice(at)).toEqual([['/api/answering/stop', { session: token.session }]]);
  });

  it('a rejected stop still gives dismissed', async () => {
    const { w, post, posts } = await postFor({ rejectStop: true });
    sessionSlot.beforeDraw(answeringState() as never);
    const token = await key.VisitKey.prepare(post);
    expect('error' in token).toBe(false);
    sessionSlot.beforeDraw(changedKey() as never);
    const creds = countingCreds(w);
    expect(await key.VisitKey.start(token as object, creds)).toEqual({ error: 'dismissed' });
    await flush(3);
    expect(posts.map(([p]) => p)).toEqual(['/api/answering/begin', '/api/answering/stop']);
    expect(creds.asked).toBe(0);
    expect(key.VisitKey.current()).toBeNull();
  });
});

describe('the card', () => {
  const item = exampleDisplayV2.items[0]!;
  // one OTHER item fails the field check, so the card on the tap item still opens
  const bad = () => answeringState({ display: { ...exampleDisplayV2, items: [...exampleDisplayV2.items, { ...item, id: 'other-item', fields: [{ name: 'question' }] }] } });
  // a second refusing state, for a draw that refuses again with a different state
  const badSwitch = () => answeringState({ answering: { ...ANSWERING_ON, switchFrom: 'garbage' } });
  const buttonOf = (label: string) => [...app().querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement | undefined;
  const confirmIn = (root: Element) => [...root.querySelectorAll('button.confirm')][0] as HTMLButtonElement | undefined;

  /** The tap card opened through the router on `first`, with the real visit key, whose every prepare result is recorded. */
  async function cardOn(first: unknown) {
    const { w, post, begins } = await postFor();
    const creds = countingCreds(w);
    const prepared: unknown[] = [];
    const visitKey = { ...key.VisitKey, prepare: async (p: never) => {
      const r = await key.VisitKey.prepare(p);
      prepared.push(r);
      return r;
    } };
    confirm.useAnswering({
      prepareAnswer: async (itemId: string, display: any) => preparedFor(display.items.find((i: { id: string }) => i.id === itemId), 'h') as object,
      visitKey: visitKey as never,
      preparedMaxMs: key.PREPARED_MAX_MS,
      post,
      sha256: key.pageSha256,
      credentials: creds,
      give: async () => ({ ok: true }),
    });
    location.hash = '#/item/v2-tap';
    let state: unknown = first;
    const fetcher = async (url: string) => ok(url === '/api/state' ? state : {});
    const ctl = await router.load(fetcher as never, undefined, REAL as never);
    await flush();
    vi.setSystemTime(Date.now() + 700);
    return {
      w,
      begins,
      creds,
      prepared,
      arrives: async (next: unknown) => {
        state = next;
        await ctl.refresh();
        await flush();
      },
    };
  }

  it('the card: a tap while the seen state calls for a drop draws no line, asks no Face ID and begins no row', async () => {
    const { w, begins, creds, prepared } = await cardOn(bad());
    // the card asked for a prepare, and the check refused it
    expect(prepared.length).toBeGreaterThan(0);
    expect(prepared.every((r) => JSON.stringify(r) === JSON.stringify({ error: 'dismissed' }))).toBe(true);
    const button = confirmIn(app());
    expect(button, 'the Confirm button').toBeDefined();
    button!.click();
    await flush();
    await flush();
    expect(app().querySelector('.write-failed')).toBeNull();
    expect(app().textContent).not.toContain(confirm.W36);
    expect(creds.asked).toBe(0);
    expect(begins()).toBe(0);
    expect(rows(w)).toHaveLength(0);
  });

  it('a refusing draw, then a well-formed state: exactly one new begin, and Confirm is enabled', async () => {
    const page = await cardOn(bad());
    expect(page.prepared).toContainEqual({ error: 'dismissed' });
    expect(page.begins()).toBe(0);
    expect(confirmIn(app())?.disabled).toBe(true);
    await page.arrives(answeringState());
    expect(page.begins()).toBe(1);
    expect(rows(page.w)).toHaveLength(1);
    expect(confirmIn(app())?.disabled).toBe(false);
  });

  it('a second well-formed draw with no flip in between posts no further begin', async () => {
    const page = await cardOn(bad());
    await page.arrives(answeringState());
    expect(page.begins()).toBe(1);
    sessionSlot.beforeDraw(answeringState() as never);
    await flush();
    await page.arrives(answeringState({ receivedAt: '2026-12-02T11:31:00Z' }));
    expect(page.begins()).toBe(1);
    expect(rows(page.w)).toHaveLength(1);
  });

  it('nothing is prepared while the check still refuses: two refusing draws in a row post no begin', async () => {
    const page = await cardOn(bad());
    const asked = page.prepared.length;
    await page.arrives(badSwitch());
    sessionSlot.beforeDraw(badSwitch() as never);
    await flush();
    // no prepare was asked for across the two refusing draws, not only none that began a row
    expect(page.prepared.length).toBe(asked);
    expect(page.begins()).toBe(0);
    expect(rows(page.w)).toHaveLength(0);
    expect(confirmIn(app())?.disabled).toBe(true);
  });
});
