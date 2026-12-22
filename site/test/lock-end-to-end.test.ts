// @vitest-environment happy-dom
// The lock across the deploy, end to end: a page loaded before the deploy meets the locked site, and one whole visit
// runs from the tap to the fall. Every call goes to the real Worker, built without the lock's test seam.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST } from './answer-chains.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { fakeIdb } from './fake-idb.ts';
import { sessionWorld } from './session-world.ts';
import type { SessionWorld } from './session-world.ts';
import { h } from '../public/app/h.js';
import { LOCK_HEADER } from '../public/app/contract.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { VisitKey, resetVisitKey, useOffStart } from '../public/app/visit-key.js';
import { resetCardState } from '../public/app/view-confirm.js';
import { resetYourAnswers } from '../public/app/view-answers.js';
import { offStarter, resetSwitchState } from '../public/app/view-switch.js';
import { resetRegisterState } from '../public/app/view-register.js';
import { pageFetch } from '../public/app/page-fetch.js';
import { SLOTS, load } from '../public/app/router.js';
import { openLock, resetLock } from '../public/app/lock.js';


const T0 = new Date('2026-12-03T10:00:00Z'); // a whole second: the Worker cuts its time to seconds
const ITEM = 'v2-tap';
const L1_BUTTON = 'Open with Face ID';
/** Today's refresh notice, as router.js writes it: it has no constant, so the source is read to hold the words. */
const ROUTER_SOURCE = readFileSync(join(process.cwd(), 'site/public/app/router.js'), 'utf8');
const NOTICE = /h\('p', null, "(Couldn't refresh[^"]*)"\)/.exec(ROUTER_SOURCE)?.[1] ?? '';

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

const app = () => document.body.querySelector('main')!;
const realSetTimeout = globalThis.setTimeout;
const settle = async (rounds = 12) => {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => realSetTimeout(r, 5));
    await vi.advanceTimersByTimeAsync(0);
  }
};
const buttonOf = (label: string) => [...app().querySelectorAll('button')].find((x) => x.textContent === label) as HTMLButtonElement | undefined;
const press = (label: string) => {
  const b = buttonOf(label);
  expect(b, 'the button ' + label).toBeDefined();
  click(b!, () => {});
};

type Logged = { method: string; path: string; header: string | null; body: string | null };
let log: Logged[];
/** When set, a POST to /api/answers is kept here and refused at the network, so its body can be sent again by the old page. */
let hold: { on: boolean; body: string | null };

const added: [EventTarget, string, any][] = [];
let idb: ReturnType<typeof fakeIdb>;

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
  resetLock();
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  useOffStart(offStarter);
  resetYourAnswers();
  resetSwitchState();
  resetRegisterState();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  log = [];
  hold = { on: false, body: null };
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  resetLock();
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  resetSwitchState();
  resetRegisterState();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  history.replaceState(null, '', location.pathname);
});

/** Every fetch the page makes goes to the world's Worker as the owner, and is logged with its lock header and body. */
function serveAs(w: SessionWorld) {
  const real = w.fetcherFor('owner');
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const u = new URL(url, location.href);
    const method = String(init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : null;
    log.push({ method, path: u.pathname, header: new Headers(init?.headers).get(LOCK_HEADER), body });
    if (hold.on && method === 'POST' && u.pathname === '/api/answers') {
      hold.body = body;
      return Promise.reject(new TypeError('offline'));
    }
    return real(url, init as never);
  });
}
const credsOf = (w: SessionWorld) => fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
function watch(p: Promise<void>) {
  const s = { done: false };
  p.then(() => (s.done = true), () => {});
  return s;
}
/** The world, the lock drawn and prepared, the tap, and the session open. */
async function opened() {
  const w = await sessionWorld({ locked: true });
  serveAs(w);
  const credentials = credsOf(w);
  const reload = vi.fn();
  const done = watch(openLock({ credentials, reload }));
  await settle();
  press(L1_BUTTON);
  await settle(20);
  expect(done.done).toBe(true);
  return { w, credentials, reload };
}
/** Opens the item and presses Confirm: the page asks for its id, signs, holds, and sends. */
async function answerItem(credentials: ReturnType<typeof credsOf>) {
  vi.stubGlobal('navigator', { ...globalThis.navigator, credentials });
  location.hash = '#/item/' + ITEM;
  const handle = await load((url, init) => pageFetch(url, init as RequestInit), () => {}, SLOTS);
  await settle();
  await vi.advanceTimersByTimeAsync(600);
  await settle();
  const confirm = [...app().querySelectorAll('button.confirm')][0] as HTMLButtonElement | undefined;
  expect(confirm, 'the Confirm button').toBeDefined();
  click(confirm!, () => {});
  await settle(30);
  return handle;
}

describe('an old page meets the new site', () => {
  it('shows the existing refresh notice, its Retry reloads once, and an unsigned send to /api/answers still lands', async () => {
    const { w, credentials } = await opened();
    // The page's good state, as it was before the deploy.
    const state = await (await pageFetch('/api/state')).json();
    // One answer made through the page and kept at the network, so the old page can send it unsigned.
    hold.on = true;
    await answerItem(credentials);
    await vi.advanceTimersByTimeAsync(61_000);
    await settle(30);
    expect(hold.body, 'the answer the page sent').not.toBeNull();
    hold.on = false;
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    location.hash = '';

    // Today's page: a fetcher that sends no lock header at all.
    const plain = w.fetcherFor('owner');
    const sent: string[] = [];
    let first = true;
    const oldFetch = async (url: string, init?: object) => {
      sent.push(url);
      if (url === '/api/state' && first) {
        first = false;
        return new Response(JSON.stringify(state), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return plain(url, init as never);
    };
    // The locked site refuses an unsigned call to a locked route with a 401.
    const refused = await plain('/api/state');
    expect(refused.status).toBe(401);
    expect(JSON.parse(await refused.text())).toEqual({ refused: 'locked', reason: 'none' });
    sent.length = 0;

    const reload = vi.fn();
    const handle = await load(oldFetch, reload, SLOTS);
    await settle();
    expect(app().textContent).not.toContain(NOTICE);
    await handle.refresh();
    await settle();
    // The refresh went out without a lock header: two plain calls to /api/state, the second refused.
    expect(sent.filter((u) => u === '/api/state')).toHaveLength(2);
    expect(NOTICE).toBe("Couldn't refresh just now");
    expect(app().querySelector('.notice')?.textContent ?? '').toContain(NOTICE);
    const retry = [...app().querySelectorAll('.notice button')].find((b) => b.textContent === 'Retry') as HTMLButtonElement | undefined;
    expect(retry, 'the Retry button').toBeDefined();
    expect(reload).not.toHaveBeenCalled();
    click(retry!, () => {});
    expect(reload).toHaveBeenCalledTimes(1);

    // A direct unsigned POST standing in for the old outbox's send of that answer: /api/answers is an open route, so it still lands.
    const res = await plain('/api/answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: hold.body! });
    expect(res.status).toBe(201);
    expect((w.raw.prepare('SELECT id FROM answers').all() as unknown[]).length).toBe(1);
  });
});

describe('the whole visit', () => {
  it('opens with one tap, answers, shows the Mac its answer after the minute, and falls at until', async () => {
    const { w, credentials, reload } = await opened();
    expect(credentials.calls).toEqual([{ method: 'get', sync: true }]);
    expect(VisitKey.current()?.mode).toBe('on');

    const handle = await answerItem(credentials);
    expect(log.filter((c) => c.path === '/api/answers' && c.method === 'POST')).toHaveLength(1);
    expect(credentials.calls).toHaveLength(1);

    const macItems = async () => {
      const mac = await w.call('mac', 'GET', '/mac/answers');
      expect(mac.status).toBe(200);
      return (JSON.parse(await mac.text()) as { answers: { item: string }[] }).answers.map((a) => a.item);
    };
    // Held at the site for its minute: the Mac sees nothing yet.
    expect(await macItems()).toEqual([]);
    await vi.advanceTimersByTimeAsync(61_000);
    await settle(30);
    expect(await macItems()).toEqual([ITEM]);

    expect(reload).not.toHaveBeenCalled();
    const until = Date.parse(VisitKey.current()!.until);
    vi.setSystemTime(until);
    await handle.refresh();
    await settle();
    await handle.refresh();
    await settle();
    expect(reload.mock.calls).toEqual([['#locked=expired']]);
  });
});
