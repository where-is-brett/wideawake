// @vitest-environment happy-dom
// A held answer the site refuses because answering was switched or ended: when the answer was signed under the held
// session, the page falls to the lock at once; an answer signed under an earlier session leaves the held one open.
// The lock is the real one over the real Worker's world; only the answer route's reply is the made-up refusal.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST, idOf } from './answer-chains.ts';
import { fakeCredentials, click } from './fake-authenticator.ts';
import { fakeIdb } from './fake-idb.ts';
import { sessionWorld } from './session-world.ts';
import type { SessionWorld } from './session-world.ts';
import { h } from '../public/app/h.js';
import { HELD_STORE, useIdbFactory } from '../public/app/device-key.js';
import { heldEntriesForTests, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { VisitKey, resetVisitKey, useOffStart } from '../public/app/visit-key.js';
import { resetCardState } from '../public/app/view-confirm.js';
import { resetYourAnswers } from '../public/app/view-answers.js';
import { offStarter, resetSwitchState } from '../public/app/view-switch.js';
import { resetRegisterState } from '../public/app/view-register.js';
import { pageFetch } from '../public/app/page-fetch.js';
import { SLOTS, load } from '../public/app/router.js';
import { openLock, resetLock } from '../public/app/lock.js';


const T0 = new Date('2026-12-03T10:00:00Z');
const ITEM = 'v2-tap';
const PROPOSAL = 'No, email only.';
const OPEN_BUTTON = 'Open with Face ID';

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

type Reply = { status: number; error: string };
let sends: string[];
let idb: ReturnType<typeof fakeIdb>;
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
  sends = [];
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

/** The world's Worker answers every call but the answer route, whose reply is the made-up refusal and is counted. */
function serveRefusing(w: SessionWorld, reply: Reply) {
  const real = w.fetcherFor('owner');
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const u = new URL(url, location.href);
    if (u.pathname === '/api/answers' && String(init?.method ?? 'GET').toUpperCase() === 'POST') {
      sends.push(String(init?.body));
      return Promise.resolve(new Response(JSON.stringify({ error: reply.error }), { status: reply.status, headers: { 'Content-Type': 'application/json' } }));
    }
    return real(url, init as never);
  });
}

/** The world, the lock drawn, the tap, and the session open: the page holds a session. */
async function opened(reply: Reply) {
  const w = await sessionWorld({ locked: true });
  serveRefusing(w, reply);
  const credentials = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
  const reload = vi.fn();
  let done = false;
  void openLock({ credentials, reload }).then(() => (done = true));
  await settle();
  const button = [...app().querySelectorAll('button')].find((x) => x.textContent === OPEN_BUTTON) as HTMLButtonElement | undefined;
  expect(button, 'the open button').toBeDefined();
  click(button!, () => {});
  await settle(20);
  expect(done).toBe(true);
  expect(reload).not.toHaveBeenCalled();
  return { w, reload };
}

/** Puts one record in the outbox, as an earlier load of the page left it: stale, so the page sends it again on load. */
async function seedSending(id: string, session: string) {
  const body = JSON.stringify({ answer: { id, item: ITEM, kind: 'tap', choice: 'proposed', text: PROPOSAL, rev: 'ab'.repeat(32), session, signature: 'x' } });
  const rec = {
    id, item: ITEM, choice: 'proposed', text: PROPOSAL, at: T0.getTime() - 90_000, state: 'sending',
    body, tries: 1, claim: 'another-page', claimAt: T0.getTime() - 80_000, reason: null,
  };
  const db: any = await new Promise((resolve, reject) => {
    const req = idb.factory.open('answering', 1);
    req.addEventListener('upgradeneeded', () => {
      if (!req.result.objectStoreNames.contains(HELD_STORE)) req.result.createObjectStore(HELD_STORE, { keyPath: 'id' });
    });
    req.addEventListener('success', () => resolve(req.result));
    req.addEventListener('error', () => reject(req.error));
  });
  await new Promise<void>((resolve) => {
    const tx = db.transaction(HELD_STORE, 'readwrite');
    tx.addEventListener('complete', () => resolve());
    tx.objectStore(HELD_STORE).put(rec);
  });
  db.close();
}

const loadPage = async () => {
  location.hash = '#/item/' + ITEM;
  await load((url, init) => pageFetch(url, init as RequestInit), () => {}, SLOTS);
  await settle(20);
};

describe('an answer refused because answering was switched', () => {
  it('a refusal 422 mode for an answer signed under an earlier session leaves the held one open; one signed under the held session falls at once: #locked=ended, once', async () => {
    const { reload } = await opened({ status: 422, error: 'mode' });
    const held = VisitKey.current()!.session;
    expect(held).not.toBe(idOf(701));

    await seedSending(idOf(700), idOf(701));
    await loadPage();
    expect(sends).toHaveLength(1);
    expect(heldEntriesForTests().find((e) => e.id === idOf(700))?.state).toBe('refused');
    const reloadAfterOlder = reload.mock.calls.slice();
    expect(reloadAfterOlder).toEqual([]);
    expect(VisitKey.current()?.session).toBe(held);

    resetHoldState();
    await seedSending(idOf(702), held);
    await loadPage();
    expect(sends).toHaveLength(2);
    expect(reload.mock.calls).toEqual([['#locked=ended']]);
    expect(VisitKey.current()).toBeNull();
  });
});
