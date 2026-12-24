// @vitest-environment happy-dom
// While the lock fills the page, nothing of an answer that can be taken back is shown, counted, spoken or taken back:
// on a first opening, and after the lock has fallen into the page. The real lock and the real Worker; made-up values only.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BUILT, DAY, HOST, P, idOf, put } from './answer-chains.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { rev } from '../../format/contract.js';
import { webcryptoSha256 } from '../src/passkey.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { fakeIdb } from './fake-idb.ts';
import { sessionWorld } from './session-world.ts';
import type { SessionWorld } from './session-world.ts';
import { h } from '../public/app/h.js';
import { HELD_STORE, useIdbFactory } from '../public/app/device-key.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { heldEntriesForTests, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { resetVisitKey, useOffStart } from '../public/app/visit-key.js';
import { resetCardState } from '../public/app/view-confirm.js';
import { resetYourAnswers } from '../public/app/view-answers.js';
import { offStarter, resetSwitchState } from '../public/app/view-switch.js';
import { resetRegisterState } from '../public/app/view-register.js';
import { pageFetch } from '../public/app/page-fetch.js';
import { SLOTS, load } from '../public/app/router.js';
import { openLock, resetLock } from '../public/app/lock.js';
import { lockScreen } from '../public/app/view-lock.js';

const NOW = new Date('2026-12-03T10:05:00Z');
const ITEM = 'v2-tap';
const PROPOSAL = 'No, email only.';
const OPEN = 'Open with Face ID';

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

const main = () => document.body.querySelector('main')!;
const realSetTimeout = globalThis.setTimeout;
/** Lets the real crypto and the in-process Worker answer, and the fake clock's due timers run. */
const settle = async (rounds = 20) => {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => realSetTimeout(r, 5));
    await vi.advanceTimersByTimeAsync(0);
  }
};
const buttonOf = (label: string) => [...main().querySelectorAll('button')].find((b) => b.textContent === label);
const word = () => main().querySelector('.hold-strip > p')?.textContent ?? null;

const added: [EventTarget, string, any][] = [];
let idb: ReturnType<typeof fakeIdb>;
let w: SessionWorld;
let paths: string[];
/** Set to keep the site's answer to a withdraw back until it is called. */
let letGo: (() => void) | null;
let hold: boolean;
/** Set to have the site answer the reading of the state with this status. */
let stateGives: number | null;

const reset = () => {
  resetLock();
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  resetSwitchState();
  resetRegisterState();
  resetAnnouncerForTests();
};

beforeEach(async () => {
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
  vi.setSystemTime(NOW);
  reset();
  // The reset forgets the off starter the page registers at import: it is put back.
  useOffStart(offStarter);
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
  w = await sessionWorld({ locked: true });
  paths = [];
  letGo = null;
  hold = false;
  stateGives = null;
  const real = w.fetcherFor('owner');
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url, location.href).pathname;
    paths.push(path);
    if (stateGives !== null && path === '/api/state') return new Response('{}', { status: stateGives });
    const res = await real(url, init as never);
    if (hold && path === '/api/answers/withdraw') await new Promise<void>((resolve) => (letGo = resolve));
    return res;
  });
});
afterEach(() => {
  reset();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  history.replaceState(null, '', location.pathname);
});

/** The one answer in the phone's store, given `ago` ms ago, as the page left it when it was closed. */
async function kept(state: 'held' | 'cancelling', ago = 20_000) {
  const id = idOf(730);
  const { row, sessionKey } = await w.chains.onSession(idOf(600));
  put(w.raw, 'sessions', row);
  put(w.raw, 'issued', { answer: id, project: P, item: ITEM, day: DAY, builtFrom: BUILT, issuedAt: '2026-12-03T10:04:00.000Z', usedAt: null });
  const fields = exampleDisplayV2.items.find((i) => i.id === ITEM)!.fields;
  const r = await rev(P, ITEM, fields, webcryptoSha256);
  const a = await w.chains.answer(id, row, sessionKey, { item: ITEM, kind: 'tap', choice: 'proposed', text: PROPOSAL, rev: r, builtFrom: BUILT, day: DAY });
  const body = JSON.stringify({ answer: { id: a.id, item: a.item, kind: a.kind, choice: a.choice, text: a.text, rev: a.rev, session: a.session, signature: a.signature } });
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
    tx.objectStore(HELD_STORE).put({ id, item: ITEM, choice: 'proposed', text: PROPOSAL, at: NOW.getTime() - ago, state, body: state === 'held' ? body : null, tries: 0, claim: null, claimAt: null, reason: null });
  });
  db.close();
}

/** The lock on the page, the store read and what waits sent. */
const locked = async () => {
  const creds = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
  const reload = vi.fn();
  void openLock({ credentials: creds, reload });
  await settle();
  return reload;
};
/** Opened with one tap, and the page drawn. */
const opened = async () => {
  click(buttonOf(OPEN)!, () => {});
  await settle();
  const page = await load((url, init) => pageFetch(url, init as RequestInit), () => {}, SLOTS);
  await settle();
  return page;
};
const shutBySite = async (page: { refresh(): Promise<void> }) => {
  w.raw.prepare('UPDATE sessions SET ended_at = ?').run('2026-12-03T10:05:01.000Z');
  await page.refresh();
  await settle();
};
const FALLEN = lockScreen('locked', 'Locked.').outerHTML;
const spoken = () => document.querySelector('.announcer')?.textContent ?? '';

it.each([['waits to be sent', 'held'], ['was being taken back', 'cancelling']] as const)('a first opening with an answer that %s: the lock is all there is until it opens', async (_name, state) => {
  await kept(state);
  await locked();
  const before = main().innerHTML;
  for (let i = 0; i < 4; i++) {
    await vi.advanceTimersByTimeAsync(1_000);
    await settle(2);
    expect(main().innerHTML).toBe(before);
  }
  expect(main().querySelector('.hold-strip')).toBeNull();
  expect(document.body.textContent).not.toContain(PROPOSAL);
  expect(document.body.textContent).not.toContain('Undo');
  expect(spoken()).toBe('');
  expect(paths).not.toContain('/api/answers/withdraw');
  expect(heldEntriesForTests()).toHaveLength(1);
});

it('an answer whose wait is over, sent while the lock shows: nothing is spoken there, and its "Sent" on the page goes after its time', async () => {
  await kept('held', 70_000);
  await locked();
  expect(paths).toContain('/api/answers');
  expect(heldEntriesForTests().map((e) => e.state)).toEqual(['sent']);
  await vi.advanceTimersByTimeAsync(1_000);
  await settle();
  expect(spoken()).toBe('');
  await opened();
  expect(word()).toBe('Sent');
  await vi.advanceTimersByTimeAsync(3_000);
  await settle();
  expect(word()).toBeNull();
});

it('the lock opened: what it sent has its Undo on the strip', async () => {
  await kept('held');
  await locked();
  await opened();
  expect(main().querySelector('.hold-strip button')?.textContent).toBe('Undo');
});

it('the lock fallen into a page with an Undo on the strip: the lock is all there is', async () => {
  await kept('held');
  const reload = await locked();
  const page = await opened();
  expect(main().querySelector('.hold-strip')).not.toBeNull();
  await shutBySite(page);
  expect(reload).toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5_000);
  await settle();
  expect(main().innerHTML).toBe(FALLEN);
});

it('an answer whose wait ends after the lock has fallen is not spoken there', async () => {
  await kept('held');
  await locked();
  const page = await opened();
  await shutBySite(page);
  await vi.advanceTimersByTimeAsync(45_000);
  await settle();
  expect(heldEntriesForTests().map((e) => e.state)).toEqual(['sent']);
  expect(spoken()).toBe('');
});

it('an Undo whose answer comes after the lock has fallen is neither shown nor spoken there', async () => {
  await kept('held');
  await locked();
  const page = await opened();
  await vi.advanceTimersByTimeAsync(600);
  hold = true;
  (main().querySelector('.hold-strip button') as HTMLButtonElement).click();
  await settle();
  expect(letGo).not.toBeNull();
  await shutBySite(page);
  letGo!();
  await settle();
  await vi.advanceTimersByTimeAsync(2_000);
  await settle();
  expect(heldEntriesForTests().map((e) => e.state)).toEqual(['undone']);
  expect(main().innerHTML).toBe(FALLEN);
  expect(word()).toBeNull();
  expect(spoken()).toBe('');
});

it.each([401, 500])('the first reading of the state gives %i and the lock falls: a kept Undo is not asked there', async (status) => {
  await kept('cancelling');
  await locked();
  stateGives = status;
  await opened();
  expect(paths).toContain('/api/state');
  expect(document.getElementById('app')).toBeNull();
  await vi.advanceTimersByTimeAsync(5_000);
  await settle();
  expect(paths).not.toContain('/api/answers/withdraw');
  expect(heldEntriesForTests().map((e) => e.state)).toEqual(['cancelling']);
});
