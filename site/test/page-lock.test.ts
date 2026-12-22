// @vitest-environment happy-dom
// The lock on the page: it draws at once, opens with one tap, and falls back into itself when the session goes.
// Every call goes to the real Worker, built without the lock's test seam, through the page's own fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT, DAY, HOST, P, idOf, put } from './answer-chains.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { rev } from '../../format/contract.js';
import { webcryptoSha256 } from '../src/passkey.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { fakeIdb } from './fake-idb.ts';
import { sessionWorld } from './session-world.ts';
import type { SessionWorld } from './session-world.ts';
import { h } from '../public/app/h.js';
import { LOCK_HEADER, isOpenRoute } from '../public/app/contract.js';
import { HELD_STORE, deviceKeyMake, useIdbFactory } from '../public/app/device-key.js';
import { heldEntriesForTests, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { VisitKey, resetVisitKey, useOffStart } from '../public/app/visit-key.js';
import { W36, resetCardState } from '../public/app/view-confirm.js';
import { resetYourAnswers } from '../public/app/view-answers.js';
import { W25, offStarter, resetSwitchState } from '../public/app/view-switch.js';
import { resetRegisterState } from '../public/app/view-register.js';
import { pageFetch } from '../public/app/page-fetch.js';
import { SLOTS, load, route } from '../public/app/router.js';
import { openLock, resetLock } from '../public/app/lock.js';
import { lockScreen } from '../public/app/view-lock.js';


const T0 = new Date('2026-12-03T10:00:00Z'); // a whole second: the Worker cuts its time to seconds
const ITEM = 'v2-tap';
const ITEM_TITLE = 'Should the form ask for a phone number?';
const PROPOSAL = 'No, email only.';
const SWITCH_FROM = '2026-12-03T09:00:00Z';

const L1_TITLE = 'Dashboard';
const L1_STATE = 'Locked';
const L1_BUTTON = 'Open with Face ID';
const L2 = 'Locked after 12 hours.';
const L3_PLAIN = 'Locked.';
const L3_SWITCHED = 'Locked: the Face ID check was switched.';
const L4 = 'This dashboard is for its owner only.';
const L5 = 'Face ID did not open it: no passkey for this dashboard on this device, or the check was cancelled.';
const L6 = "This dashboard can't open: answering is off at the site.";
const L7_BUTTON = 'Register this phone';
const L8_BUTTON = 'Lock';

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

/** The page's root as shown: the one main, which after a fall is the lock's own copy of #app. */
const app = () => document.body.querySelector('main')!;
const realSetTimeout = globalThis.setTimeout;
/** Lets the real crypto and the in-process Worker answer, and the fake clock's due timers run. */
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
/** The lock's own drawing of a kind and a line, as the root should hold it whole. */
const lockHtml = (kind: Parameters<typeof lockScreen>[0], line: string | null) => lockScreen(kind, line).outerHTML;

type Logged = { method: string; path: string; header: string | null };
let log: Logged[];

// The router adds listeners to the window and the document on each load; they are taken away after each test.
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
  // The reset forgets the off starter the page registers at import: it is put back.
  useOffStart(offStarter);
  resetYourAnswers();
  resetSwitchState();
  resetRegisterState();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  log = [];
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

/** Every fetch the page makes goes to the world's Worker as `who`, and is logged with its lock header. */
function serveAs(w: SessionWorld, who: 'owner' | 'sam' = 'owner') {
  const real = w.fetcherFor(who);
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const u = new URL(url, location.href);
    log.push({ method: String(init?.method ?? 'GET').toUpperCase(), path: u.pathname, header: new Headers(init?.headers).get(LOCK_HEADER) });
    return real(url, init as never);
  });
}
const credsOf = (w: SessionWorld) => fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
/** A promise watched for settling. */
function watch(p: Promise<void>) {
  const s = { done: false, failed: false };
  p.then(
    () => (s.done = true),
    () => (s.failed = true),
  );
  return s;
}
/** The world, the lock drawn and prepared, the tap, and the session open. */
async function opened(o: Parameters<typeof sessionWorld>[0] = {}) {
  const w = await sessionWorld({ locked: true, ...o });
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
const sessionRows = (w: SessionWorld) => w.raw.prepare('SELECT id, ended_at FROM sessions ORDER BY id').all() as { id: string; ended_at: string | null }[];

describe('the lock on load', () => {
  it('a load draws the lock before any call', async () => {
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    let answered = false;
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      (real as (u: string, i?: RequestInit) => Promise<Response>)(url, init).then((r) => {
        answered = true;
        return r;
      }),
    );
    void openLock({ credentials: credsOf(w), reload: vi.fn() });
    expect(answered).toBe(false);
    const text = app().textContent ?? '';
    expect(text).toContain(L1_TITLE);
    expect(text).toContain(L1_STATE);
    expect(buttonOf(L1_BUTTON)).toBeDefined();
    await settle();
    expect(log[0]).toEqual({ method: 'GET', path: '/api/lock', header: null });
  });

  it('no locked call before start', async () => {
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    const credentials = credsOf(w);
    const done = watch(openLock({ credentials, reload: vi.fn() }));
    await settle();
    expect(log.length).toBeGreaterThan(0);
    for (const c of log) expect(isOpenRoute(c.method, c.path), `${c.method} ${c.path}`).toBe(true);
    // The prepared one is renewed while he waits: still only open routes.
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    await settle();
    for (const c of log) expect(isOpenRoute(c.method, c.path), `${c.method} ${c.path}`).toBe(true);
    expect(done.done).toBe(false);
    expect(credentials.calls).toEqual([]);
  });

  it('one tap opens it', async () => {
    const { credentials } = await opened();
    expect(credentials.calls).toEqual([{ method: 'get', sync: true }]);
    expect(VisitKey.current()?.mode).toBe('on');
    log.length = 0;
    const res = await pageFetch('/api/state');
    expect(res.status).toBe(200);
    expect(log).toHaveLength(1);
    expect(log[0]!.path).toBe('/api/state');
    expect(log[0]!.header).not.toBeNull();
  });

  it('an answer takes no second prompt', async () => {
    const { w, credentials } = await opened();
    vi.stubGlobal('navigator', { ...globalThis.navigator, credentials });
    location.hash = '#/item/' + ITEM;
    await load((url, init) => pageFetch(url, init as RequestInit), () => {}, SLOTS);
    await settle();
    await vi.advanceTimersByTimeAsync(600);
    await settle();
    const confirm = [...app().querySelectorAll('button.confirm')][0] as HTMLButtonElement | undefined;
    expect(confirm, 'the Confirm button').toBeDefined();
    click(confirm!, () => {});
    await settle(30);
    expect(log.filter((c) => c.path === '/api/answers' && c.method === 'POST')).toHaveLength(1);
    expect((w.raw.prepare('SELECT id FROM answers').all() as unknown[]).length).toBe(1);
    expect(credentials.calls).toHaveLength(1);
  });
});

describe('when the lock falls', () => {
  it('a locked refusal mid-visit reloads into the lock once: ended', async () => {
    const { w, reload } = await opened();
    const handle = await load((url, init) => pageFetch(url, init as RequestInit), () => {}, SLOTS);
    await settle();
    expect(reload).not.toHaveBeenCalled();
    for (const row of sessionRows(w)) w.raw.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run('2026-12-03T10:00:30.000Z', row.id);
    await handle.refresh();
    await settle();
    await handle.refresh();
    await settle();
    expect(reload.mock.calls).toEqual([['#locked=ended']]);
  });

  it('a locked refusal mid-visit reloads into the lock once: at until', async () => {
    const { reload } = await opened();
    const handle = await load((url, init) => pageFetch(url, init as RequestInit), () => {}, SLOTS);
    await settle();
    const until = Date.parse(VisitKey.current()!.until);
    vi.setSystemTime(until + 1000);
    await handle.refresh();
    await settle();
    await handle.refresh();
    await settle();
    expect(reload.mock.calls).toEqual([['#locked=expired']]);
  });

  it('pagehide draws the lock in place', async () => {
    await opened();
    location.hash = '#/item/' + ITEM;
    await load((url, init) => pageFetch(url, init as RequestInit), () => {}, SLOTS);
    await settle();
    expect(app().textContent).toContain(ITEM_TITLE);
    window.dispatchEvent(new Event('pagehide'));
    expect(app().innerHTML).toBe(lockHtml('locked', null));
    expect(app().textContent).not.toContain(ITEM_TITLE);
  });

  it('L8 locks', async () => {
    const { w, reload } = await opened();
    location.hash = '#/settings';
    await load((url, init) => pageFetch(url, init as RequestInit), () => {}, SLOTS);
    await settle();
    log.length = 0;
    press(L8_BUTTON);
    await settle();
    const stop = log.filter((c) => c.method === 'POST' && c.path === '/api/answering/stop');
    expect(stop).toHaveLength(1);
    expect(stop[0]!.header).not.toBeNull();
    expect(sessionRows(w).every((r) => r.ended_at !== null)).toBe(true);
    expect(VisitKey.current()).toBeNull();
    expect(reload.mock.calls).toEqual([['#locked=ended']]);
  });
});

describe('the fragment', () => {
  const CASES: [string, string][] = [
    ['#locked=expired', L2],
    ['#locked=switched', L3_SWITCHED],
    ['#locked=ended', L3_PLAIN],
    ['#locked=none', L3_PLAIN],
    ['#locked=<b>x</b>', L3_PLAIN],
    ['#locked=%3Cimg%3E', L3_PLAIN],
    ['#locked=' + 'x'.repeat(5000), L3_PLAIN],
  ];
  it.each(CASES)('a fragment draws its reason and is removed: %s', async (hash, line) => {
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    history.replaceState(null, '', location.pathname + hash);
    void openLock({ credentials: credsOf(w), reload: vi.fn() });
    expect(app().innerHTML).toBe(lockHtml('locked', line));
    expect(app().querySelectorAll('b, img')).toHaveLength(0);
    expect(location.hash).toBe('');
    expect(location.href).toBe(`https://${HOST}/`);
    await settle();
  });

  it("the router's own hash routes are untouched", async () => {
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    for (const hash of ['#/item/' + ITEM, '#/run/alpha', '#/settings']) {
      history.replaceState(null, '', location.pathname + hash);
      void openLock({ credentials: credsOf(w), reload: vi.fn() });
      expect(location.hash).toBe(hash);
      resetLock();
    }
    expect(route('#locked=x')).toEqual({ screen: 'home', arg: null });
    await settle();
  });
});

describe('when it cannot open', () => {
  it('owner-only', async () => {
    const w = await sessionWorld({ locked: true });
    serveAs(w, 'sam');
    const done = watch(openLock({ credentials: credsOf(w), reload: vi.fn() }));
    await settle();
    expect(app().innerHTML).toBe(lockHtml('owner-only', L4));
    expect(log.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/lock']);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await settle();
    expect(log.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/lock']);
    expect(done.done || done.failed).toBe(false);
  });

  it('off at site', async () => {
    const w = await sessionWorld({ locked: true, env: { ANSWERS: 'off' } });
    serveAs(w);
    const done = watch(openLock({ credentials: credsOf(w), reload: vi.fn() }));
    await settle();
    expect(app().innerHTML).toBe(lockHtml('cannot-open', L6));
    expect(log.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/lock']);
    expect(done.done || done.failed).toBe(false);
  });

  it('registration', async () => {
    const w = await sessionWorld({ locked: true, env: { ANSWERS: 'off', REGISTRATION: 'on' } });
    serveAs(w);
    vi.stubGlobal('navigator', { ...globalThis.navigator, credentials: credsOf(w) });
    void openLock({ credentials: credsOf(w), reload: vi.fn() });
    await settle();
    expect(buttonOf(L7_BUTTON)).toBeDefined();
    expect(log.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/lock']);
    press(L7_BUTTON);
    await settle();
    expect(app().querySelector('[data-screen="register"]')).not.toBeNull();
    expect(app().textContent).toContain('Register your passkey');
  });

  it('a refused prompt', async () => {
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    const calls: string[] = [];
    const credentials = {
      get: () => {
        calls.push('get');
        return Promise.reject(new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'));
      },
    };
    const done = watch(openLock({ credentials, reload: vi.fn() }));
    await settle();
    press(L1_BUTTON);
    await settle();
    expect(calls).toEqual(['get']);
    expect(app().textContent).toContain(L5);
    expect(done.done || done.failed).toBe(false);
  });

  it('a prepare clock refusal', async () => {
    // The Worker's clock is six minutes ahead: begin's from is beyond the page's skew.
    const w = await sessionWorld({ locked: true, skewMs: 6 * 60_000 });
    serveAs(w);
    const done = watch(openLock({ credentials: credsOf(w), reload: vi.fn() }));
    await settle();
    expect(app().textContent).toContain(W36);
    expect(done.done || done.failed).toBe(false);
  });
});

/** Puts one record in the outbox, as an earlier load of the page left it. */
async function seedOutbox(rec: Record<string, unknown>) {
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

/** A genuine answer body to the tap item, signed under a started session the world holds, its id issued. */
async function signedBody(w: SessionWorld, id: string): Promise<string> {
  const { row, sessionKey } = await w.chains.onSession(idOf(600));
  put(w.raw, 'sessions', row);
  put(w.raw, 'issued', { answer: id, project: P, item: ITEM, day: DAY, builtFrom: BUILT, issuedAt: '2026-12-03T10:04:00.000Z', usedAt: null });
  const fields = exampleDisplayV2.items.find((i) => i.id === ITEM)!.fields;
  const r = await rev(P, ITEM, fields, webcryptoSha256);
  const a = await w.chains.answer(id, row, sessionKey, { item: ITEM, kind: 'tap', choice: 'proposed', text: PROPOSAL, rev: r, builtFrom: BUILT, day: DAY });
  return JSON.stringify({ answer: { id: a.id, item: a.item, kind: a.kind, choice: a.choice, text: a.text, rev: a.rev, session: a.session, signature: a.signature } });
}

describe('while locked', () => {
  it('held answers still send while locked', async () => {
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    const id = idOf(700);
    const body = JSON.stringify({ answer: { id, item: ITEM, kind: 'tap', choice: 'proposed', text: PROPOSAL, rev: 'ab'.repeat(32), session: idOf(701), signature: 'x' } });
    // A record another page claimed long ago, whose send never settled: stale, and sent again on load.
    await seedOutbox({
      id, item: ITEM, choice: 'proposed', text: PROPOSAL, at: T0.getTime() - 90_000, state: 'sending',
      body, tries: 1, claim: 'another-page', claimAt: T0.getTime() - 80_000, reason: null,
    });
    const credentials = credsOf(w);
    const done = watch(openLock({ credentials, reload: vi.fn() }));
    await settle(20);
    const sends = log.filter((c) => c.method === 'POST' && c.path === '/api/answers');
    expect(sends.length).toBeGreaterThan(0);
    for (const s of sends) expect(s.header).toBeNull();
    for (const c of log) expect(isOpenRoute(c.method, c.path), `${c.method} ${c.path}`).toBe(true);
    expect(buttonOf(L1_BUTTON)).toBeDefined();
    expect(credentials.calls).toEqual([]);
    expect(done.done).toBe(false);
  });

  // The page counts an answer's Undo minute from the record's own stored time (answer.js, undoLeftMs), not from the
  // moment the lock's resend reached the site.
  const RESENT = new Date('2026-12-03T10:05:00Z');

  it("an answer resent while locked keeps its Undo, counted from its own stored time", async () => {
    vi.setSystemTime(RESENT);
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    const id = idOf(710);
    const body = await signedBody(w, id);
    // Held 20 s before the resend: 40 s of its minute are left when the site takes it.
    await seedOutbox({ id, item: ITEM, choice: 'proposed', text: PROPOSAL, at: RESENT.getTime() - 20_000, state: 'held', body, tries: 0, claim: null, claimAt: null, reason: null });
    const credentials = credsOf(w);
    const done = watch(openLock({ credentials, reload: vi.fn() }));
    await settle(20);
    const sends = log.filter((c) => c.method === 'POST' && c.path === '/api/answers');
    expect(sends).toHaveLength(1);
    expect(sends[0]!.header).toBeNull();
    expect((w.raw.prepare('SELECT id FROM answers').all() as { id: string }[]).map((r) => r.id)).toEqual([id]);
    expect(heldEntriesForTests().find((e) => e.id === id)?.state).toBe('atSite');
    // Ten seconds later he opens it: 30 s are left, counted from the stored time; from the resend it would be 50 s.
    // The clock runs on, so the held line's own ticker counts the ten seconds as the page would.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(Date.now()).toBe(RESENT.getTime() + 10_000);
    press(L1_BUTTON);
    await settle(20);
    expect(done.done).toBe(true);
    location.hash = '#/item/' + ITEM;
    await load((url, init) => pageFetch(url, init as RequestInit), () => {}, SLOTS);
    await settle();
    expect(app().textContent).toContain('Sending in 30 s · Undo');
    expect(app().textContent).not.toContain('Sending in 50 s');
  });

  it('an answer more than a minute old, resent while locked, shows as sent with no Undo', async () => {
    vi.setSystemTime(RESENT);
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    const id = idOf(720);
    const body = await signedBody(w, id);
    await seedOutbox({ id, item: ITEM, choice: 'proposed', text: PROPOSAL, at: RESENT.getTime() - 90_000, state: 'held', body, tries: 0, claim: null, claimAt: null, reason: null });
    const done = watch(openLock({ credentials: credsOf(w), reload: vi.fn() }));
    await settle(20);
    expect(log.filter((c) => c.method === 'POST' && c.path === '/api/answers')).toHaveLength(1);
    expect((w.raw.prepare('SELECT id FROM answers').all() as { id: string }[]).map((r) => r.id)).toEqual([id]);
    expect(heldEntriesForTests().find((e) => e.id === id)?.state).toBe('sent');
    press(L1_BUTTON);
    await settle(20);
    expect(done.done).toBe(true);
    location.hash = '#/item/' + ITEM;
    await load((url, init) => pageFetch(url, init as RequestInit), () => {}, SLOTS);
    await settle();
    expect(app().textContent).not.toContain('Sending in');
    expect(app().textContent).not.toContain('Undo');
  });
});

describe('the Face ID check off', () => {
  it('off mode with a device key opens with no prompt', async () => {
    const made = await deviceKeyMake();
    expect(await made!.keep(SWITCH_FROM)).toBe(true);
    const w = await sessionWorld({ locked: true, env: { CHECK_OFF: 'on' } });
    put(w.raw, 'switches', await w.chains.offSwitch(idOf(900), await madeUpKey(), { deviceKey: made!.publicKey, from: SWITCH_FROM }));
    serveAs(w);
    const credentials = credsOf(w);
    const done = watch(openLock({ credentials, reload: vi.fn() }));
    await settle(20);
    expect(done.done).toBe(true);
    expect(credentials.calls).toEqual([]);
    // No button to tap: the open button is never enabled.
    expect(buttonOf(L1_BUTTON)?.disabled ?? true).toBe(true);
    expect(VisitKey.current()?.mode).toBe('off');
  });

  it('off mode without a device key shows W25', async () => {
    const w = await sessionWorld({ locked: true, env: { CHECK_OFF: 'on' } });
    put(w.raw, 'switches', await w.chains.offSwitch(idOf(900), await madeUpKey(), { from: SWITCH_FROM }));
    serveAs(w);
    const credentials = credsOf(w);
    const done = watch(openLock({ credentials, reload: vi.fn() }));
    await settle(20);
    expect(app().textContent).toContain(W25);
    expect(log.some((c) => c.path === '/api/answering/start')).toBe(false);
    expect(credentials.calls).toEqual([]);
    expect(done.done).toBe(false);
  });
});

describe('review round 1', () => {
  it('Critical 1: the default reload draws the lock at once and loads the page again, with the fragment set', async () => {
    const reloads = vi.spyOn(location, 'reload').mockImplementation(() => {});
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    const credentials = credsOf(w);
    // No reload given: the page's own.
    const done = watch(openLock({ credentials }));
    await settle();
    press(L1_BUTTON);
    await settle(20);
    expect(done.done).toBe(true);
    location.hash = '#/item/' + ITEM;
    const handle = await load((url, init) => pageFetch(url, init as RequestInit), () => {}, SLOTS);
    await settle();
    expect(app().textContent).toContain(ITEM_TITLE);
    for (const row of sessionRows(w)) w.raw.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run('2026-12-03T10:00:30.000Z', row.id);
    await handle.refresh();
    await settle();
    expect(reloads).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe('#locked=ended');
    expect(location.pathname).toBe('/');
    // The lock is on screen, and the router's hash change did not draw the dashboard over it.
    expect(app().innerHTML).toBe(lockHtml('locked', L3_PLAIN));
    expect(app().textContent).not.toContain(ITEM_TITLE);
  });

  it('Important 2: a prepared session gone stale while the phone slept is asked again on show: one tap opens', async () => {
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    const credentials = credsOf(w);
    const done = watch(openLock({ credentials, reload: vi.fn() }));
    await settle();
    // Asleep: the clock moves eleven minutes and no timer runs.
    vi.setSystemTime(Date.now() + 11 * 60_000);
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    press(L1_BUTTON);
    await settle(20);
    expect(credentials.calls).toHaveLength(1);
    expect(done.done).toBe(true);
    expect(app().textContent).not.toContain(W36);
  });

  it('Important 2: a tap on a stale prepared session asks again quietly, with no W36', async () => {
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    const credentials = credsOf(w);
    const done = watch(openLock({ credentials, reload: vi.fn() }));
    await settle();
    vi.setSystemTime(Date.now() + 11 * 60_000);
    const begins = log.filter((c) => c.path === '/api/answering/begin').length;
    press(L1_BUTTON);
    await settle(20);
    expect(app().textContent).not.toContain(W36);
    expect(log.filter((c) => c.path === '/api/answering/begin').length).toBe(begins + 1);
    press(L1_BUTTON);
    await settle(20);
    expect(done.done).toBe(true);
  });

  it('Important 3: a lock read that failed is tried again on the button, and on online', async () => {
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    const real = globalThis.fetch as (u: string, i?: RequestInit) => Promise<Response>;
    let down = 2;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (down-- > 0 ? Promise.reject(new TypeError('offline')) : real(url, init)));
    const credentials = credsOf(w);
    const done = watch(openLock({ credentials, reload: vi.fn() }));
    await settle();
    expect(app().textContent).toContain(W36);
    expect(buttonOf(L1_BUTTON)?.disabled).toBe(false);
    // The button tries again (down once more), then online does.
    press(L1_BUTTON);
    await settle();
    expect(app().textContent).toContain(W36);
    window.dispatchEvent(new Event('online'));
    await settle(20);
    expect(app().textContent).not.toContain(W36);
    press(L1_BUTTON);
    await settle(20);
    expect(done.done).toBe(true);
  });

  it('Important 3: a failed prepare is tried again on becoming visible', async () => {
    const w = await sessionWorld({ locked: true, skewMs: 6 * 60_000 });
    serveAs(w);
    const done = watch(openLock({ credentials: credsOf(w), reload: vi.fn() }));
    await settle();
    expect(app().textContent).toContain(W36);
    expect(buttonOf(L1_BUTTON)?.disabled).toBe(false);
    w.clock.skewMs = 0;
    document.dispatchEvent(new Event('visibilitychange'));
    await settle(20);
    expect(app().textContent).not.toContain(W36);
    press(L1_BUTTON);
    await settle(20);
    expect(done.done).toBe(true);
  });

  it('Minor 4: with the check off and a device key, a page loaded after a fall waits for a tap', async () => {
    const made = await deviceKeyMake();
    expect(await made!.keep(SWITCH_FROM)).toBe(true);
    const w = await sessionWorld({ locked: true, env: { CHECK_OFF: 'on' } });
    put(w.raw, 'switches', await w.chains.offSwitch(idOf(900), await madeUpKey(), { deviceKey: made!.publicKey, from: SWITCH_FROM }));
    serveAs(w);
    history.replaceState(null, '', location.pathname + '#locked=ended');
    const credentials = credsOf(w);
    const done = watch(openLock({ credentials, reload: vi.fn() }));
    await settle(20);
    expect(log.some((c) => c.path === '/api/answering/start')).toBe(false);
    expect(done.done).toBe(false);
    press(L1_BUTTON);
    await settle(20);
    expect(done.done).toBe(true);
    expect(credentials.calls).toEqual([]);
  });

  it('Minor 5: pagehide empties the announcer and the motion layer too', async () => {
    await opened();
    const announcer = h('div', { class: 'announcer' }, ITEM_TITLE);
    const layer = h('div', { class: 'motion-layer' }, h('p', null, ITEM_TITLE));
    document.body.append(announcer, layer);
    window.dispatchEvent(new Event('pagehide'));
    expect(announcer.textContent).toBe('');
    expect(layer.childNodes).toHaveLength(0);
    expect(document.body.textContent).not.toContain(ITEM_TITLE);
  });

  it('Minor 6: the W25 screen has no open button above the switch', async () => {
    const w = await sessionWorld({ locked: true, env: { CHECK_OFF: 'on' } });
    put(w.raw, 'switches', await w.chains.offSwitch(idOf(900), await madeUpKey(), { from: SWITCH_FROM }));
    serveAs(w);
    void openLock({ credentials: credsOf(w), reload: vi.fn() });
    await settle(20);
    expect(app().textContent).toContain(W25);
    expect(buttonOf(L1_BUTTON)).toBeUndefined();
  });
});

describe('review round 2', () => {
  it('finding 1: after a fall, nothing the dashboard keeps drawing (the hold strip, the session head) reaches the lock', async () => {
    const at = new Date('2026-12-03T10:05:00Z');
    vi.setSystemTime(at);
    const w = await sessionWorld({ locked: true });
    serveAs(w);
    const id = idOf(730);
    const body = await signedBody(w, id);
    // Held 20 s ago: its strip counts down on the page.
    await seedOutbox({ id, item: ITEM, choice: 'proposed', text: PROPOSAL, at: at.getTime() - 20_000, state: 'held', body, tries: 0, claim: null, claimAt: null, reason: null });
    const reload = vi.fn();
    const done = watch(openLock({ credentials: credsOf(w), reload }));
    await settle(20);
    press(L1_BUTTON);
    await settle(20);
    expect(done.done).toBe(true);
    location.hash = '#/';
    const handle = await load((url, init) => pageFetch(url, init as RequestInit), () => {}, SLOTS);
    await settle();
    expect(app().querySelector('.hold-strip')).not.toBeNull();
    for (const row of sessionRows(w)) w.raw.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run('2026-12-03T10:05:01.000Z', row.id);
    await handle.refresh();
    await settle();
    expect(reload.mock.calls).toEqual([['#locked=ended']]);
    // The strip's ticker and the page's own redraws run on: the lock stays all there is.
    await vi.advanceTimersByTimeAsync(3_000);
    await settle();
    expect(app().innerHTML).toBe(lockHtml('locked', L3_PLAIN));
  });

  it('finding 2: with the check off, an open that fails on the network shows W36 and can be tried again', async () => {
    const made = await deviceKeyMake();
    expect(await made!.keep(SWITCH_FROM)).toBe(true);
    const w = await sessionWorld({ locked: true, env: { CHECK_OFF: 'on' } });
    put(w.raw, 'switches', await w.chains.offSwitch(idOf(900), await madeUpKey(), { deviceKey: made!.publicKey, from: SWITCH_FROM }));
    serveAs(w);
    const real = globalThis.fetch as (u: string, i?: RequestInit) => Promise<Response>;
    let down = true;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (down && url.includes('/api/answering/begin') ? Promise.reject(new TypeError('offline')) : real(url, init)));
    const done = watch(openLock({ credentials: credsOf(w), reload: vi.fn() }));
    await settle(20);
    expect(app().textContent).toContain(W36);
    expect(buttonOf(L1_BUTTON)?.disabled).toBe(false);
    down = false;
    press(L1_BUTTON);
    await settle(20);
    expect(done.done).toBe(true);
  });

  it('finding 3: a prepare dismissed because the mode changed reads the lock again, and opens', async () => {
    const made = await deviceKeyMake();
    expect(await made!.keep(SWITCH_FROM)).toBe(true);
    const w = await sessionWorld({ locked: true, env: { CHECK_OFF: 'on' } });
    put(w.raw, 'switches', await w.chains.offSwitch(idOf(900), await madeUpKey(), { deviceKey: made!.publicKey, from: SWITCH_FROM }));
    serveAs(w);
    const real = globalThis.fetch as (u: string, i?: RequestInit) => Promise<Response>;
    let first = true;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const res = await real(url, init);
      if (!first || !url.includes('/api/lock')) return res;
      // The first read is from before the switch: it says on.
      first = false;
      const b = (await res.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...b, mode: 'on', switchFrom: null, switchAt: null }), { status: 200 });
    });
    const credentials = credsOf(w);
    const done = watch(openLock({ credentials, reload: vi.fn() }));
    await settle(30);
    expect(log.filter((c) => c.path === '/api/lock')).toHaveLength(2);
    expect(done.done).toBe(true);
    expect(credentials.calls).toEqual([]);
    expect(VisitKey.current()?.mode).toBe('off');
  });
});
