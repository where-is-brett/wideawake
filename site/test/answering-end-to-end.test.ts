// @vitest-environment happy-dom
// End to end: the real page (router, card, session key, hold, answers slot) with its fetches routed in process to the
// real Worker, the made-up authenticator, the Mac's routes, and the courier's own check.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBin, runZsh, testCopy } from '../../mac/courier/harness.ts';
import { HOST, idOf } from './answer-chains.ts';
import { answersWorld } from './answers-world.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { fakeIdb } from './fake-idb.ts';
import { sessionWorld } from './session-world.ts';
import type { SessionWorld } from './session-world.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { CONFIRM, cardLineOf, resetCardState } from '../public/app/view-confirm.js';
import { resetYourAnswers } from '../public/app/view-answers.js';
import { SLOTS, load } from '../public/app/router.js';


const T0 = new Date('2026-12-03T10:00:00Z'); // a whole second: the Worker cuts its time to seconds
const ITEM = 'v2-tap';
const COMMIT = 'c'.repeat(40);

// The real courier, its check run on each body as written to a file.
const dir = mkdtempSync(join(tmpdir(), 'wideawake-answering-e2e-'));
const home = join(dir, 'home');
mkdirSync(home);
const courier = testCopy(join(import.meta.dirname, '..', '..', 'mac', 'courier', 'courier'), join(dir, 'bin'));
const fakes = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let counter = 0;
function courierCheck(kind: 'answers' | 'outcome', text: string): string {
  const file = join(dir, `f${counter++}.json`);
  writeFileSync(file, text);
  const r = runZsh(courier, ['--check', file, '--kind', kind], { path: fakes, home, cwd: dir });
  return `${r.code} ${r.out.trimEnd()}`;
}

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

const app = () => document.getElementById('app')!;
const realSetTimeout = globalThis.setTimeout;
/** Lets the real crypto and the in-process Worker answer, and the fake clock's due timers run. */
const settle = async (rounds = 12) => {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => realSetTimeout(r, 5));
    await vi.advanceTimersByTimeAsync(0);
  }
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};
const buttonOf = (label: string) => {
  const b = [...app().querySelectorAll('button')].find((x) => x.textContent === label);
  expect(b, 'the button ' + label).toBeDefined();
  return b as HTMLButtonElement;
};
const press = (label: string) => click(buttonOf(label), () => {});
const confirmIn = (root: Element) => [...root.querySelectorAll('button.confirm')][0] as HTMLButtonElement | undefined;
const line = () => {
  const l = cardLineOf(ITEM);
  return l === null ? null : [l.line.textContent, l.confirm];
};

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
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The real page on `hash`, every fetch it makes answered by the world's Worker as the owner. */
async function page(w: SessionWorld, hash: string) {
  const real = w.fetcherFor('owner');
  const paths: string[] = [];
  vi.stubGlobal('fetch', (path: string, init?: object) => {
    paths.push(path);
    return real(path, init as never);
  });
  vi.stubGlobal('navigator', { ...globalThis.navigator, credentials: fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key }) });
  location.hash = hash;
  const handle = await load((url, init) => fetch(url, init as RequestInit), () => {}, SLOTS);
  await settle();
  return { handle, paths };
}

/** On the tap card: Confirm, past the guard; the made-up authenticator opens the session. */
async function confirmYes() {
  await advance(600);
  click(confirmIn(app())!, () => {});
  await settle(30);
}

const answerIds = (w: SessionWorld) => (w.raw.prepare('SELECT id FROM answers ORDER BY id').all() as { id: string }[]).map((r) => r.id);
const sessionRows = (w: SessionWorld) => w.raw.prepare('SELECT id, ended_at FROM sessions ORDER BY id').all() as { id: string; ended_at: string | null }[];

describe('answering end to end', { timeout: 120_000 }, () => {
  it('on: a tap answered on the card reaches the Mac', async () => {
    const w = await sessionWorld();
    const p = await page(w, '#/item/' + ITEM);
    await confirmYes();
    // Confirm sends at once: the site keeps the answer, and holds it for its minute.
    expect(p.paths.filter((x) => x === '/api/answers')).toEqual(['/api/answers']);
    const kept = answerIds(w);
    expect(kept).toHaveLength(1);
    // The minute passes on the page: nothing is sent again.
    await advance(60_000);
    expect(p.paths.filter((x) => x === '/api/answers')).toEqual(['/api/answers']);
    expect(answerIds(w)).toEqual(kept);
    const [session] = sessionRows(w);

    // The site holds a kept answer for its minute (held-at-site): the Mac reads it once the minute is up.
    await advance(60_000);
    // The Mac's route holds the answer and the session it names, and the courier's check takes the body.
    const mac = await w.call('mac', 'GET', '/mac/answers');
    expect(mac.status).toBe(200);
    const text = await mac.text();
    const served = JSON.parse(text) as { answers: { id: string; session: string; item: string }[]; sessions: { id: string; mode: string }[] };
    expect(served.answers.map((a) => [a.id, a.session, a.item])).toEqual([[kept[0], session!.id, ITEM]]);
    expect(served.sessions.map((s) => [s.id, s.mode])).toEqual([[session!.id, 'on']]);
    expect(courierCheck('answers', text)).toBe('0 ok');

    // The card's line: "Sent" after the next refresh, then "Done" with its commit once a landed receipt is posted.
    await p.handle.refresh();
    await settle();
    expect(line()).toEqual(['Sent', false]);
    const r = await w.call('mac', 'POST', '/mac/answer-receipts', { receipts: [{ id: kept[0], state: 'landed', commit: COMMIT, reason: null }] });
    expect(r.status).toBe(200);
    await p.handle.refresh();
    await settle();
    expect(line()).toEqual([`Done ${COMMIT}`, false]);
  });

  it('off: the Worker takes an off answer and the Mac reads it with its switch', async () => {
    const w = await answersWorld('off');
    const id = idOf(200);
    w.issue(id, ITEM);
    const body = await w.signed(id, ITEM, 'proposed', 'No, email only.');
    const r = await w.call('owner', 'POST', '/api/answers', body);
    expect(r.status).toBe(201);
    // The site holds a kept answer for its minute (held-at-site): the Mac reads it once the minute is up. This world's
    // route stamps `at` at its own fixed time (10:05:00), five minutes after T0, so the clock moves past that minute.
    await advance(6 * 60_000);
    const mac = await w.call('mac', 'GET', '/mac/answers');
    expect(mac.status).toBe(200);
    const text = await mac.text();
    const served = JSON.parse(text) as { answers: { id: string; session: string }[]; sessions: Record<string, unknown>[] };
    expect(served.answers.map((a) => [a.id, a.session])).toEqual([[id, w.session.id]]);
    expect(served.sessions).toHaveLength(1);
    const s = served.sessions[0]!;
    // Served with its switch's fields: the switch's assertion, the device key and signature, the switch and its from.
    expect(s).toMatchObject({
      id: w.session.id,
      mode: 'off',
      until: '-',
      authenticatorData: w.sw!.authenticatorData,
      clientDataJSON: w.sw!.clientDataJSON,
      signature: w.sw!.signature,
      deviceKey: w.session.deviceKey,
      deviceSignature: w.session.deviceSignature,
      switch: w.sw!.id,
      switchFrom: w.sw!.from,
    });
    expect(courierCheck('answers', text)).toBe('0 ok');
  });
});
