// @vitest-environment happy-dom
// Every function of today's page, in the plain look, one case each. Each case opens the page
// through look/start.js, with the lock, the browser's network and the clock made up. Made-up values only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { ANSWERING_ON } from './fake-answering.ts';
import { fakeCredentials } from './fake-authenticator.ts';
import { fakeIdb } from './fake-idb.ts';
import { dateText } from '../public/app/model.js';

// Read by a path in a variable, so that each case fails on its own while a module is missing.
const START_JS = '../public/app/look/start.js';
const MAIN_JS = '../public/app/main.js';
const LIST_START_JS = '../public/app/look/start-list.js';
const LOCK_JS = '../public/app/lock.js';
const FETCH_JS = '../public/app/page-fetch.js';
const DEVICE_KEY_JS = '../public/app/device-key.js';
const VISIT_KEY_JS = '../public/app/visit-key.js';
const CONFIRM_JS = '../public/app/view-confirm.js';

// The session that the made-up lock leaves behind it, when a case sets one.
const lock = vi.hoisted(() => ({ session: null as unknown, keyAt: null as string | null }));
vi.mock('../public/app/visit-key.js', async (original) => {
  const actual = await original<typeof import('../public/app/visit-key.js')>();
  return {
    ...actual,
    // With none set, the page's own: the one a case signs with.
    VisitKey: Object.freeze({ ...actual.VisitKey, current: () => lock.session ?? actual.VisitKey.current() }),
    keyAtStart: () => lock.keyAt ?? actual.keyAtStart(),
  };
});

// ------------------------------------------------------------------------------------------------ the made-up records

const NOW = new Date('2026-12-23T12:00:00.000Z');
const FRESH = '2026-12-23T11:50:00.000Z';
const OLD = '2026-12-20T11:50:00.000Z';
const VISIT = '2026-12-19T08:00:00.000Z';
const MAC = { seenAt: '2026-12-23T11:59:00.000Z', wake: 'on' };
const SESSION = { session: 's-open', mode: 'on', from: '2026-12-23T11:00:00Z', until: '2026-12-23T13:00:00Z' };

const TITLE = 'The intake form';
const Q_TAP = 'Should the form ask for a phone number?';
const Q_OLD = 'Should a second person read it?';

const DECIDED = [
  { id: 'd-one', group: 'alpha', text: 'One page for the whole form.', day: '2026-12-20', by: 'principal', question: 'One page or three steps?' },
  { id: 'd-two', group: 'alpha', text: 'Save a draft every minute.', day: '2026-12-18', by: 'coordinator' },
  { id: 'd-three', group: 'beta', text: 'Three colours at most.', day: '2026-12-12', by: 'coordinator' },
  { id: 'd-four', group: 'beta', text: 'No pictures in the first round.', day: '2026-12-11', by: 'principal' },
];
const PIECES = [
  { id: 'a', title: 'Address block', group: 'alpha', state: 'done', day: '2026-11-24', waits: [] },
  { id: 'b', title: 'Phone entry', group: 'alpha', state: 'building', day: null, waits: ['v2-tap'] },
  { id: 'c', title: 'Summary view', group: 'beta', state: 'todo', day: null, waits: [] },
];
const PLAN = {
  now: { id: 'p-1', title: TITLE, short: 'Intake', done: 1, total: 3, pieces: PIECES },
  next: [{ id: 'n1', title: 'Reminder mails' }],
  later: ['A second language'],
  past: [{ id: 'q1', title: 'Sign-up page', day: '2026-11-02' }],
};

const displayOf = (over: Record<string, unknown> = {}) => ({
  ...exampleDisplayV2,
  built: { ...exampleDisplayV2.built, at: FRESH },
  items: exampleDisplayV2.items.map((i) => (i.id === 'v2-session' ? { ...i, replaces: 'v2-old' } : i)),
  reworked: [{ id: 'v2-old', group: 'beta', text: Q_OLD, day: '2026-12-10', replaces: null, replacedBy: 'v2-session' }],
  decided: DECIDED,
  usage: { ...exampleDisplayV2.usage, allowance: { usedPercent: 42, at: FRESH } },
  plan: PLAN,
  ...over,
});
const stateOf = (over: Record<string, unknown> = {}, display: Record<string, unknown> = {}): any => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: displayOf(display),
  receivedAt: FRESH,
  holds: [] as string[],
  previousVisit: VISIT,
  chats: {},
  mac: MAC,
  ...over,
});
const answering = (over: Record<string, unknown> = {}, display: Record<string, unknown> = {}) =>
  stateOf({ answering: ANSWERING_ON, liveAnswers: [], rpId: 'dash.example.test', ...over }, display);

/** An answer this dashboard signed today, which the Mac reports as not recorded. */
const NOT_RECORDED = {
  id: 'A'.repeat(26), item: 'v2-tap', kind: 'tap', choice: 'proposed', text: 'No, email only.', day: '2026-12-23', at: FRESH,
  sessionFrom: '2026-12-23T11:00:00Z', receipt: { state: 'not-recorded', commit: null, reason: null, at: FRESH },
};

const HEAVY = {
  items: [{
    key: 'a'.repeat(64), project: 'example-project', action: 'do-it', params: {}, title: 'Made-up heavy step', text: ['Pick one.'],
    group: 'g1', askedAt: FRESH, goneAt: null,
  }],
  records: [],
  pausedSince: null,
};

// ------------------------------------------------------------------------------------------------ the browser's network

/** What the made-up site holds now; a case changes it between two reads. */
let site: { state: any; status: number; lock: { status: number; body?: unknown }; seq: number };
let asked: string[];
const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
/** The calls that change something, as the page sent them. */
let sent: { method: string; path: string; body: any }[];
/** Set by `signing`: the site then takes answers. `refuse` is the word it refuses the next ones with. */
let takes: { on: boolean; refuse: string | null; ids: number; held: Set<string> };
/** The replies to the next calls of the route that sends now; with none left the site lets the answer go. */
let nowReplies: (Response | Promise<Response>)[];
/** While set, the site has not yet taken an answer that was sent to it. */
let gate: Promise<void> | null;
/** What the site says it holds of the ids asked; with none set, none of them. */
let heldReply: ((ids: string[]) => Response) | null;
/** The answer routes, as far as the page reads them. */
const answerRoute = (path: string, method: string, body: any): Response | Promise<Response> | null => {
  if (path === '/api/answers/now') return nowReplies.shift() ?? reply(200, { state: 'released' });
  const holds = /^\/api\/holds\/(.+)$/.exec(path);
  if (holds !== null) {
    const id = decodeURIComponent(holds[1]!);
    const rest = (site.state.holds as string[]).filter((x) => x !== id);
    site.state = { ...site.state, holds: method === 'PUT' ? [...rest, id] : rest };
    site.seq++;
    return method === 'PUT' ? reply(201) : new Response(null, { status: 204 });
  }
  if (path === '/api/answering/begin') {
    const session = { session: 'S'.repeat(26), from: '2026-12-23T12:00:00Z', until: '2026-12-23T13:00:00Z' };
    return reply(201, { ...session, mode: 'on', rpId: location.hostname });
  }
  if (path === '/api/answering/start' || path === '/api/answering/stop') return new Response(null, { status: 204 });
  if (path === '/api/answers/ids') {
    const answer = String(++takes.ids).padStart(26, '0');
    return reply(201, { answer, day: '2026-12-23', builtFrom: 'b'.repeat(40), rpId: location.hostname });
  }
  if (path === '/api/answers/withdraw') return takes.held.delete(body.id) ? reply(200, { state: 'withdrawn' }) : reply(404);
  if (path === '/api/answers') {
    if (takes.refuse !== null) return reply(422, { error: takes.refuse });
    takes.held.add(body.answer.id);
    const taken = () => reply(201, { id: body.answer.id, wait: site.state.answering.undoWait });
    return gate === null ? taken() : gate.then(taken);
  }
  return null;
};
const network = async (url: string, init?: any) => {
  const path = String(url).split('?')[0]!;
  asked.push(path);
  const method = String(init?.method ?? 'GET');
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
  if (method !== 'GET') sent.push({ method, path, body });
  const answered = takes.on && path !== '/api/answers/held' ? answerRoute(path, method, body) : null;
  if (answered !== null) return answered;
  if (path === '/api/state') return reply(site.status, site.state);
  if (path === '/api/lock') return reply(site.lock.status, site.lock.body);
  // While the lock is up, the call that prepares its session is left unanswered.
  if (site.lock.status === 200 && (site.lock.body as any).answering === 'on') return new Promise<Response>(() => {});
  if (path === '/api/pulse') return reply(200, { seq: site.seq });
  if (path === '/api/answers/held') return heldReply === null ? reply(200, { held: [] }) : heldReply(body.ids);
  if (path === '/api/projects') return reply(200, { projects: ['alpha', 'beta'] });
  return reply(200);
};

// ------------------------------------------------------------------------------------------------ opening the page

/** The page's root; the preview's line is a `main` of its own before it, and a fallen lock's root has no id. */
const app = () => document.body.querySelector<HTMLElement>('main:not([data-preview-line])')!;
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 10; j++) await vi.advanceTimersByTimeAsync(0);
    await new Promise((r) => setImmediate(r));
  }
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};
/** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
const moved = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const done = moved();
  location.hash = hash;
  await done;
  await settle();
};

/** The start page of the look as it stands before its script runs: the two bar colours and the base sheet, loaded. */
function startPage() {
  const metas = ['light', 'dark'].map((scheme) => {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    meta.setAttribute('content', '#000000');
    meta.setAttribute('media', `(prefers-color-scheme: ${scheme})`);
    return meta;
  });
  // No rel and no href, so happy-dom fetches nothing.
  const base = document.createElement('link');
  base.setAttribute('data-look', 'base');
  Object.defineProperty(base, 'sheet', { value: { cssRules: [{}] }, configurable: true });
  document.head.replaceChildren(...metas, base);
  const main = document.createElement('main');
  main.id = 'app';
  document.body.replaceChildren(main);
}

/**
 * Runs look/start.js. With `realLock` the page's own lock asks the made-up site; else the lock opens at once. `stored`
 * puts into the phone's store what an earlier visit left there.
 */
async function open(hash = '#/', o: { realLock?: true; stored?: (store: any) => Promise<unknown> } = {}) {
  if (location.hash !== hash) {
    const done = moved();
    location.hash = hash;
    await done;
  }
  vi.doMock(FETCH_JS, async (original) => ({ ...(await original<object>()), pageFetch: network }));
  if (!o.realLock) vi.doMock(LOCK_JS, async (original) => ({ ...(await original<object>()), openLock: async () => {} }));
  const store = await import(/* @vite-ignore */ DEVICE_KEY_JS);
  store.useIdbFactory(fakeIdb().factory);
  await o.stored?.(store);
  await import(/* @vite-ignore */ START_JS);
  await settle();
}

const added: [EventTarget, string, any][] = [];

beforeEach(() => {
  vi.resetModules();
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      real(type, fn, o);
    }) as never);
  }
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(NOW);
  localStorage.clear();
  lock.session = null;
  lock.keyAt = null;
  asked = [];
  sent = [];
  takes = { on: false, refuse: null, ids: 0, held: new Set() };
  nowReplies = [];
  gate = null;
  heldReply = null;
  site = { state: stateOf(), status: 200, lock: { status: 403 }, seq: 1 };
  vi.stubGlobal('fetch', network);
  startPage();
});
afterEach(async () => {
  // A session that a case signed with does not pass to the next.
  ((await import(/* @vite-ignore */ VISIT_KEY_JS)) as any).resetVisitKey();
  delete (navigator as any).credentials;
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  for (const path of [LOCK_JS, FETCH_JS]) vi.doUnmock(path);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ------------------------------------------------------------------------------------------------ reading the page

const screen = () => app().querySelector('[data-screen]')?.getAttribute('data-screen');
const words = () => app().textContent!;
const link = (href: string, within: ParentNode = app()) => within.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
const heading = (name: string) => [...app().querySelectorAll('h2')].find((x) => x.textContent === name) ?? null;
const headings = () => [...app().querySelectorAll('h2')].map((x) => x.textContent);
const buttonOf = (label: string) => [...app().querySelectorAll('button')].find((x) => x.textContent === label);
/** The decided entries under a heading, as they stand. */
const entriesUnder = (name: string) => [...heading(name)!.parentElement!.querySelectorAll('[data-decided]')].map((x) => x.getAttribute('data-decided'));
const follows = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
/** Follows a link on the page, as the browser would. */
const tap = async (el: Element | null | undefined) => {
  expect(el, 'something to tap').toBeTruthy();
  await go(el!.getAttribute('href')!);
};
const key = async (name: string) => {
  const before = location.hash;
  const done = moved();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  if (location.hash !== before) await done;
  await settle();
};
const draftBox = () => app().querySelector<HTMLTextAreaElement>('textarea[data-draft]')!;
const type = async (text: string) => {
  draftBox().value = text;
  draftBox().dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
};

// ------------------------------------------------------------------------------------------------ answering

/** The made-up passkey in the phone's place, and the site taking answers. Before `open`. */
async function signing() {
  const passkey = fakeCredentials({ hostname: location.hostname, origin: location.origin, key: await madeUpKey() });
  Object.defineProperty(navigator, 'credentials', { value: passkey, configurable: true });
  takes.on = true;
  return passkey;
}
/** The page has no layout here: every question and its answers are 100 px high, so the panel takes them as short. */
const laidOut = () =>
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, x: 0, y: 0, height: this.classList.contains('decision-main') ? 100 : 0 } as DOMRect;
  });
/** Waits for the thing itself: signing and hashing are real, and take what they take. */
const until = async (what: () => unknown, said: string) => {
  const limit = performance.now() + 10_000;
  while (!what()) {
    if (performance.now() > limit) throw new Error('not seen: ' + said);
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((r) => setImmediate(r));
  }
};

/** On the page as the person sees it. */
const seen = (node: Element | null | undefined) => !!node && node.isConnected && node.closest('[hidden], [inert]') === null;
const allSeen = (selector: string, within: ParentNode = app()) => [...within.querySelectorAll<HTMLElement>(selector)].filter(seen);
const textsOf = (selector: string, within: ParentNode = app()) => allSeen(selector, within).map((x) => x.textContent);
/** Every control that signs, or leads to where one does: "Read and answer" goes to the run, "Read more" to the decision's page. */
const SIGNS = '.plain-answers button, button.option, button.none-control, button.confirm, button.confirm-this, a.plain-read[href^="#/run/"]';
const answerButtons = () => allSeen('.plain-answers button');
const answerButton = (k: string) => allSeen(`.plain-answers button[data-key="${k}"]`)[0];
/** The answers are drawn and can be tapped, and the 600 ms of the guard are over. */
const tappable = async () => {
  await until(() => answerButtons().length > 0 && answerButtons().every((b) => !b.hasAttribute('aria-disabled')), 'answers to tap');
  await advance(600);
};
const press = async (el: Element | null | undefined) => {
  expect(seen(el), 'something to press').toBe(true);
  (el as HTMLElement).click();
  await settle();
};
const posted = (path: string) => sent.filter((c) => c.path === path);
/** The answers sent, each as its choice and its text. */
const answered = () => posted('/api/answers').map((c) => [c.body.answer.choice, c.body.answer.text]);
const undoIn = (selector: string) => allSeen(`${selector} button`).find((b) => b.textContent === 'Undo');
/** What the page's own lines say of an item today, as one text; null with no line. */
const todaysLine = async (id: string) =>
  (((await import(/* @vite-ignore */ CONFIRM_JS)) as any).cardLineOf(id)?.line.textContent as string | undefined) ?? null;

const itemOf = (id: string) => exampleDisplayV2.items.find((i) => i.id === id)!;
/** The made-up item with some of its fields written anew. */
const rewritten = (id: string, texts: Record<string, string>) => ({
  ...itemOf(id),
  fields: itemOf(id).fields.map((f) => (f.name in texts ? { ...f, text: texts[f.name]! } : f)),
});
/** A second light decision. */
const SECOND = { ...rewritten('v2-tap', { question: 'Should the list be sorted by date?' }), id: 'v2-tap2', group: 'beta' };

const press600 = async (el: Element | null | undefined) => {
  await advance(600);
  await press(el);
};
/** Opens More on the card or panel and presses one of its items. */
const fromMenu = async (item: string) => {
  await press(allSeen('button.menu-more')[0]);
  await press600(allSeen('.menu ' + item)[0]);
};
/** A finger's swipe across the run card. */
const swipe = async (from: number, to: number) => {
  const card = app().querySelector('article.run-card')!;
  const at = (type: string, x: number) =>
    card.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', pointerId: 1, clientX: x, clientY: 300 }));
  const before = location.hash;
  const done = moved();
  at('pointerdown', from);
  at('pointermove', to);
  at('pointerup', to);
  expect(location.hash, 'the swipe moves').not.toBe(before);
  await done;
  await settle();
};

// ------------------------------------------------------------------------------------------------ the second tap

const AGAIN = 'Tap again to send';
const NOW_WORDS = 'Sending now';
/** The strip of an answer in its wait names it, counts its seconds and has Undo. */
const STRIP_WAITS = /^Sending .+ in \d+ s.*Undo/;
/** A reply of the site that comes when it is called for, or never. */
const later = () => {
  let come = (_r: Response) => {};
  const reply = new Promise<Response>((resolve) => (come = resolve));
  return { reply, come };
};
/** A decision's card on the panel, the second tap switched on; with `passkey` and the site's gate set as the case needs. */
async function secondTapPanel() {
  await signing();
  laidOut();
  site.state = answering({ sendNow: true }, { items: [itemOf('v2-tap'), SECOND] });
  await open();
  await tappable();
}
const chosen = (k = 'option-1') => app().querySelector<HTMLButtonElement>(`.plain-answers button[data-key="${k}"]`);
/** A tap on an answer, and the wait for what it starts: the answer sent and its Undo drawn. */
async function firstTap(k = 'option-1') {
  const before = posted('/api/answers').length;
  await press(answerButton(k));
  await until(() => posted('/api/answers').length > before && undoIn('.plain-panel .answer-bar'), 'the answer on its way');
}
/** The second tap, 600 ms after the words came. */
const secondTap = (k = 'option-1') => press600(chosen(k));
/** What stands on the chosen button, on the line under it, and how many Undos are to be had. */
const sight = (k = 'option-1') => ({
  button: textsOf('.plain-again:not([aria-hidden="true"])', chosen(k) ?? app()).join(''),
  line: textsOf('.plain-panel .answer-bar .row-b').join(''),
  undo: allSeen('button').filter((b) => b.textContent === 'Undo').length,
});
/** What the strip says on another screen. */
const stripElsewhere = async () => {
  await go('#/settings');
  return textsOf('.hold-strip').join('');
};

/** Today's page on its own start, as `open` does the look's. */
async function openToday(hash: string) {
  const done = moved();
  location.hash = hash;
  await done;
  vi.doMock(FETCH_JS, async (original) => ({ ...(await original<object>()), pageFetch: network }));
  vi.doMock(LOCK_JS, async (original) => ({ ...(await original<object>()), openLock: async () => {} }));
  ((await import(/* @vite-ignore */ DEVICE_KEY_JS)) as any).useIdbFactory(fakeIdb().factory);
  await import(/* @vite-ignore */ MAIN_JS);
  await settle();
}

// ------------------------------------------------------------------------------------------------ every function, one by one

describe('Shell', () => {
  it('Lock: open with Face ID, register, owner only, cannot open, session over after 12 hours', async () => {
    site.lock = { status: 200, body: { answering: 'on', mode: 'on', rpId: 'dash.example.test', project: 'example-project' } };
    await open('#locked=expired', { realLock: true });
    expect(screen()).toBe('lock');
    expect(words()).toContain('Locked after 12 hours.');
    expect(buttonOf('Open with Face ID')).toBeTruthy();
    expect(asked).toContain('/api/lock');

    // Each other answer of the site, on a page opened anew.
    const others = [
      [{ status: 200, body: { registration: true } }, 'Register this phone'],
      [{ status: 403 }, 'This dashboard is for its owner only.'],
      [{ status: 200, body: { answering: 'off' } }, "This dashboard can't open: answering is off at the site."],
    ] as const;
    for (const [answer, said] of others) {
      vi.resetModules();
      startPage();
      site.lock = answer;
      await open('#/', { realLock: true });
      expect(words()).toContain(said);
    }
    expect(asked).not.toContain('/api/state');
  });

  it('Refresh every minute, at once on a change, and on return', async () => {
    await open();
    const home = app().querySelector('[data-screen="home"]')!;
    const holding = (n: number) => stateOf({ holds: ['v2-tap', 'v2-session', 'v2-confirm'].slice(0, n) });

    site.state = holding(1);
    await advance(60_000);
    expect(words()).toContain('1 not now');

    site.state = holding(2);
    site.seq = 2;
    await advance(10_000);
    expect(words()).toContain('2 not now');

    site.state = holding(3);
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(words()).toContain('3 not now');
    expect(app().querySelector('[data-screen="home"]'), 'updated in place').toBe(home);
  });

  it('"Couldn\'t refresh just now", Retry, Copy of a kept draft', async () => {
    await open('#/chat/v2-tap');
    await type('A made-up draft');
    await go('#/');
    site.status = 401;
    await advance(60_000);
    const notice = app().querySelector('.notice')!;
    expect(notice.textContent).toContain("Couldn't refresh just now");
    expect(buttonOf('Retry')).toBeTruthy();
    expect(notice.querySelector('button.copy-draft')?.textContent).toBe('Copy');
    expect(follows(notice, app().querySelector('[data-screen="home"]')!)).toBe(true);
  });

  it('"Can\'t reach the dashboard right now."', async () => {
    site.status = 500;
    await open();
    expect(words()).toContain("Can't reach the dashboard right now.");
    expect(buttonOf('Retry')).toBeTruthy();
  });

  // Scroll cannot be checked where nothing is laid out: the look in a browser has it.
  it('Draft, focus and scroll kept across a redraw', async () => {
    await open('#/chat/v2-tap');
    const box = draftBox();
    await type('A made-up draft');
    box.focus();
    box.setSelectionRange(2, 6);
    site.state = stateOf({ chats: { 'v2-tap': { settledAt: null, messages: [{ from: 'lead', text: 'A made-up reply', at: FRESH, pickedUpAt: null }] } } });
    await advance(60_000);
    expect(words()).toContain('A made-up reply');
    expect(draftBox()).not.toBe(box);
    expect(draftBox().value).toBe('A made-up draft');
    expect(document.activeElement).toBe(draftBox());
    expect([draftBox().selectionStart, draftBox().selectionEnd]).toEqual([2, 6]);
  });

  it('Arrow keys, Escape', async () => {
    await open('#/run');
    const next = link(app().querySelector('a.run-next')!.getAttribute('href')!)!.getAttribute('href')!;
    await key('ArrowRight');
    expect(location.hash).toBe(next);
    await go('#/item/v2-tap');
    const close = app().querySelector('article.sheet a.close')!.getAttribute('href')!;
    await key('Escape');
    expect(location.hash).toBe(close);
  });
  it.todo('Arrow keys, Escape');

  it('Every address (`#/item/…`, `#/run/…`, `#/group/…` and the rest)', async () => {
    site.state = answering({ answering: { ...ANSWERING_ON, offOffered: true }, registration: true, heavy: HEAVY });
    await open('#/list');
    // Each address with an element of its screen and the words it holds.
    const addresses = [
      ['#/', 'h1.plain-date', String(NOW.getFullYear())],
      ['#/item/v2-tap', '[data-screen="item"][data-item="v2-tap"] .question', Q_TAP],
      ['#/run', '[data-screen="run"] .run-count', '5 left'],
      ['#/run/alpha', '[data-screen="run"] .run-count', '2 left'],
      // The second card of the area: the run without it in the address opens on the first.
      ['#/run/alpha/v2-tap', '[data-screen="run"] .question', Q_TAP],
      ['#/group/alpha', '[data-screen="group"] .group-summary .capsule', 'Alpha'],
      ['#/list', '[data-screen="list"] .list-title', 'Needs you'],
      ['#/decided', '[data-screen="decided"] .list-title', 'Decided'],
      ['#/decided/d-one', '[data-screen="decided-item"] .decided-when', 'Decided by you'],
      ['#/plan', '[data-screen="plan"] .list-title', 'Plan'],
      ['#/tokens', '[data-screen="tokens"] .allowance-line', '42% of the week'],
      ['#/settings', '[data-screen="settings"] .list-title', 'Settings'],
      ['#/chat/v2-tap', '[data-screen="chat"] .chat-label', 'Chat'],
      ['#/heavy/g1', '[data-screen="heavy"] h2', 'Made-up heavy step'],
      ['#/answers', '.list-title', 'Your answers'],
      ['#/switch', '[data-screen="switch-page"] [data-screen="switch"]', 'Face ID'],
      ['#/undo', '[data-screen="undo"] .list-title', 'Undo'],
      ['#/confirm/v2-tap/proposed', '[data-screen="confirm"] .question', Q_TAP],
      ['#/register', '[data-screen="register"] h2', 'Register your passkey'],
    ] as const;
    for (const [hash, mark, said] of addresses) {
      await go(hash);
      expect.soft(app().querySelector(mark)?.textContent, hash).toContain(said);
    }

    // The first word of every address the router knows stands in a row above.
    const router = readFileSync(join(__dirname, '..', 'public', 'app', 'router.js'), 'utf8');
    const listed = /\[([^\]]*)\]\.includes\(first\)/.exec(router)![1]!;
    const slots = /SLOT_SCREENS = Object\.freeze\(\{([^}]*)\}\)/.exec(router)![1]!;
    const known = [
      ...[...listed.matchAll(/'([^']+)'/g)].map((m) => m[1]!),
      ...[...router.matchAll(/first === '([^']+)'/g)].map((m) => m[1]!),
      ...[...slots.matchAll(/(\w+):/g)].map((m) => m[1]!),
    ];
    const followed = addresses.map(([hash]) => hash.split('/')[1]!).filter((w) => w !== '');
    expect([...new Set(followed)].sort()).toEqual([...new Set(known)].sort());
  });

  it("The preview's one line above the page", async () => {
    site.lock = { status: 200, body: { answering: 'preview' } };
    await open('#/', { realLock: true });
    const line = document.querySelector('[data-preview-line]')!;
    expect(line.textContent).toBe('Preview: nothing can be answered here. Answer in your sessions.');
    expect(follows(line, app())).toBe(true);
    expect(screen()).toBe('home');
  });

  it('List of projects', async () => {
    vi.doMock(FETCH_JS, async (original) => ({ ...(await original<object>()), pageFetch: network }));
    await import(/* @vite-ignore */ LIST_START_JS);
    await vi.waitFor(() => expect(link('/p/alpha/')).not.toBeNull());
    expect(link('/p/beta/')!.textContent).toBe('beta');
    expect(words()).toContain('Projects');
  });
  it.todo("List of projects, in the remembered theme's colours");
});

describe('Home', () => {
  it('No display yet: "Nothing here yet.", and Settings', async () => {
    site.state = stateOf({ display: null });
    await open();
    expect(words()).toContain('Nothing here yet.');
    await tap(link('#/settings'));
    expect(screen()).toBe('settings');
  });

  it('Date', async () => {
    await open();
    // Noon by the made-up clock is another day in some zones: the day is the phone's own.
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][NOW.getDay()];
    expect(app().querySelector('h1')!.textContent).toBe(`${day} ${dateText(NOW)}`);
  });
  it.todo('Date');

  it('"Last brought up to date …"', async () => {
    site.state = stateOf({ receivedAt: OLD });
    await open();
    expect(app().querySelector('.status.stale')!.textContent).toContain('Last brought up to date');
  });

  it('Mac seen, wake on or off', async () => {
    site.state = stateOf({ mac: { ...MAC, wake: 'off' } });
    await open();
    expect(app().querySelector('.mac-line strong')!.textContent).toContain('wake off');
    await go('#/settings');
    expect(heading('This Mac')!.nextElementSibling!.textContent).toContain('wake off');
  });

  // "Being checked" is not looked for: answer.js calls no answer "checking" any more, so the page never says it.
  it('"Needs you", count, put off, sending, being checked', async () => {
    site.state = answering({ holds: ['v2-session'] });
    // An answer an earlier visit left to be sent.
    const left = {
      id: 'B'.repeat(26), item: 'v2-confirm', choice: 'proposed', text: 'Green', at: NOW.getTime(), state: 'held', body: '{}', tries: 0,
      claim: null, claimAt: null, reason: null,
    };
    await open('#/', { stored: async (store) => expect(await store.outboxHold(left)).toBe('ok') });
    const needs = heading('Needs you')!.closest('section')!;
    expect(needs.querySelector('.plain-number')!.textContent).toBe('3 decisions');
    expect(needs.querySelector('.plain-note')!.textContent).toBe('1 not now · 1 sending');
    await tap(link('#/list', needs));
    expect(screen()).toBe('list');
  });

  it('"Not delivered" with a link to the oldest', async () => {
    // Two, the older one second in the data and second in the run.
    const newer = { ...NOT_RECORDED, id: 'C'.repeat(26), item: 'v2-confirm', text: 'Green' };
    const before = '2026-12-23T09:00:00.000Z';
    const older = { ...NOT_RECORDED, at: before, receipt: { ...NOT_RECORDED.receipt, at: before } };
    site.state = answering({ yourAnswers: [newer, older] });
    await open();
    const line = app().querySelector('a.plain-attention')!;
    expect(line.textContent).toBe('2 not delivered');
    expect(line.getAttribute('href')).toBe('#/run/v2-tap');
    const usable = app().querySelector('.plain-panel article.run-card :is(.plain-answers button, a.plain-read[href^="#/run/"])');
    expect(usable, 'the rest stays usable').not.toBeNull();
    await tap(line);
    expect(screen()).toBe('run');
  });

  it.each([
    ['its answers', true],
    ['"Read and answer"', false],
  ])('Start: the first waiting decision stands on the home with %s', async (_, short) => {
    site.state = answering();
    if (short) laidOut();
    await open();
    const card = app().querySelector('.plain-panel article.run-card')!;
    expect(card.getAttribute('data-item')).toBe('v2-confirm');
    expect(card.querySelector('.question')!.textContent).toBe('Which colour for the submit button?');
    const buttons = card.querySelectorAll('.plain-answers button');
    const read = card.querySelector('a.plain-read');
    if (short) {
      expect(buttons.length).toBeGreaterThan(0);
      expect(read).toBeNull();
    } else {
      expect(buttons.length).toBe(0);
      expect(read!.textContent).toBe('Read and answer');
      await tap(read);
      expect(screen()).toBe('run');
    }
  });
  it.todo('Start');

  it('Decided for you, n new', async () => {
    await open();
    expect(link('#/decided')!.textContent).toBe('Decided for you1 new');
    await tap(link('#/decided'));
    expect(screen()).toBe('decided');
  });

  it('Your answers, n today', async () => {
    site.state = answering({ yourAnswers: [NOT_RECORDED] });
    await open();
    expect(link('#/answers')!.textContent).toBe('Your answers1 today');
    await go('#/decided');
    expect(link('#/answers', heading('By you')!.parentElement!)).not.toBeNull();
    await tap(link('#/answers'));
    expect(words()).toContain('No, email only.');
    expect(buttonOf('Dismiss')).toBeTruthy();
  });

  it('Plan, n of m', async () => {
    await open();
    const goal = link('#/plan')!;
    expect(goal.textContent).toContain(TITLE);
    expect(goal.textContent).toContain('1 of 3 built');
    await tap(goal);
    expect(screen()).toBe('plan');
  });

  it('Tokens, n%', async () => {
    await open('#/settings');
    const row = link('#/tokens')!;
    expect(row.querySelector('.row-value')!.textContent).toBe('42%');
    await tap(row);
    expect(screen()).toBe('tokens');
  });

  it('Areas with counts, stage and new dot', async () => {
    site.state = stateOf({ previousVisit: '2026-11-30T12:00:00Z' });
    await open();
    expect(heading('Areas')).not.toBeNull();
    const area = link('#/group/alpha')!;
    expect(area.textContent).toContain('2 decisions');
    expect(area.querySelector('[aria-label="New"]')).not.toBeNull();
    expect(link('#/group/gamma')!.querySelector('[aria-label="New"]')).toBeNull();
    await tap(area);
    expect(app().querySelector('.stage.current')!.textContent).toBe('Build');
  });
  it.todo('Areas with counts, stage and new dot');

  it.todo('Moving without you');

  it('Heavy decisions', async () => {
    site.state = stateOf({ heavy: HEAVY });
    await open();
    const row = link('#/heavy/g1')!;
    expect(row.textContent).toContain('Made-up heavy step');
    expect(follows(row, heading('Needs you')!)).toBe(true);
    await tap(row);
    expect(app().querySelector('[data-screen="heavy"] h2')!.textContent).toBe('Made-up heavy step');
    expect(buttonOf('Approve with Face ID')).toBeTruthy();
  });

  it('Session line: open until, off', async () => {
    lock.session = SESSION;
    lock.keyAt = ANSWERING_ON.trustedKey.fingerprint;
    site.state = answering();
    await open();
    expect(app().querySelector('.session-head')!.textContent).toContain('Answering open until');
    lock.session = null;
    site.state = answering({ answering: { ...ANSWERING_ON, mode: 'off' } });
    await advance(60_000);
    expect(app().querySelector('.session-head a.off-row')!.textContent).toContain('Face ID check off');
  });

  it('Held answer with Undo', async () => {
    const passkey = await signing();
    laidOut();
    site.state = answering({}, { items: [itemOf('v2-tap'), SECOND] });
    await open();
    await tappable();
    await press(answerButton('option-1'));
    await until(() => undoIn('.plain-panel .answer-bar'), 'Undo on the panel');
    expect(answered()).toEqual([['option', 'Yes, optional']]);
    const id = posted('/api/answers')[0]!.body.answer.id;
    expect(allSeen('.plain-panel .answer-bar')[0]!.textContent).toContain('Sending in');
    expect(allSeen('.hold-strip'), 'one line, on the panel').toEqual([]);

    await go('#/settings');
    await until(() => undoIn('.hold-strip'), 'Undo in the strip');
    await press600(undoIn('.hold-strip'));
    await until(() => words().includes('Undone. Nothing was sent.'), 'undone');
    expect(posted('/api/answers/withdraw').map((c) => c.body)).toEqual([{ id }]);

    await go('#/');
    await tappable();
    await press(answerButton('proposed'));
    await until(() => posted('/api/answers').length === 2, 'the answer given again');
    expect(answered()[1]).toEqual(['proposed', 'No, email only.']);
    expect(passkey.calls, 'one Face ID for the session').toHaveLength(1);
  });
});

describe('Area', () => {
  it('Name, stage track, working line, waits on, news, new dots', async () => {
    site.state = stateOf({ previousVisit: '2026-11-30T12:00:00Z' });
    await open();
    await tap(link('#/group/alpha'));
    // Alpha waits on nothing and has a new line; Beta says what it waits on.
    expect(app().querySelector('.news-line [aria-label="New"]')).not.toBeNull();
    await go('#/group/beta');
    const inOrder = ['.group-summary .capsule', '.track', '.working-line', '.waits-on', '.news-line'].map((s) => app().querySelector(s)!);
    expect(inOrder.map((x) => x.textContent)).toEqual([
      'Beta',
      'IdeaPlanBuildShip',
      'Sketching the options',
      'Waits on An answer on the first question',
      expect.stringContaining('Started'),
    ]);
    inOrder.slice(1).forEach((node, i) => expect(follows(inOrder[i]!, node), `part ${i + 1}`).toBe(true));
  });

  it('Waiting rows with tags, replaced rows, "Start a run of these"', async () => {
    site.state = stateOf({ holds: ['v2-session'] });
    await open('#/group/beta');
    expect(app().querySelector('[data-item="v2-session"] .held-tag')!.textContent).toBe('Not now');
    expect(app().querySelector('[data-reworked="v2-old"] .reworked-tag')!.textContent).toBe('Replaced');
    const run = link('#/run/beta')!;
    expect(run.textContent).toBe('Answer these');
    await tap(run);
    expect(screen()).toBe('run');
  });

  it('Decisions already made in the area', async () => {
    await open('#/group/beta');
    expect(entriesUnder('Decided here')).toEqual(['d-three', 'd-four']);
    await go('#/group/alpha');
    expect(entriesUnder('Decided here')).toEqual(['d-one', 'd-two']);
    await tap(link('#/decided/d-one'));
    expect(screen()).toBe('decided-item');
  });
});

describe('Decisions', () => {
  it('List of all, by area, with tags', async () => {
    site.state = stateOf({ holds: ['v2-tap'] });
    await open('#/list');
    const areas = allSeen('.list-group').map((g) => [
      g.querySelector('.capsule')!.textContent,
      allSeen('a.list-row', g).map((r) => r.getAttribute('data-item')),
    ]);
    expect(areas).toEqual([
      ['Alpha', ['v2-confirm', 'v2-tap']],
      ['Beta', ['v2-session', 'v2-check']],
      [exampleDisplayV2.vocab.looseGroup, ['v2-bare']],
    ]);
    const row = (id: string) => app().querySelector(`a.list-row[data-item="${id}"]`)!;
    expect(textsOf('.held-tag', row('v2-tap'))).toEqual(['Not now']);
    expect(textsOf('.new-version-tag', row('v2-session'))).toEqual(['New version']);
    expect(allSeen('.held-tag, .new-version-tag')).toHaveLength(2);
    await tap(row('v2-tap'));
    expect(textsOf('.question')).toEqual([Q_TAP]);
  });

  it('Run: one at a time, count left, Back and Next, swipe, end screen', async () => {
    await signing();
    site.state = answering({ chat: true });
    await open('#/run');
    const standing = () => allSeen('article.run-card').map((c) => c.getAttribute('data-item'));
    const count = () => textsOf('.run-count');
    expect(standing()).toEqual(['v2-confirm']);
    expect(count()).toEqual(['5 left']);
    expect(textsOf('a.run-next')).toEqual(['Next']);
    await tap(allSeen('a.run-next')[0]);
    expect(standing()).toEqual(['v2-tap']);
    expect(count(), 'a card passed over is still left').toEqual(['5 left']);
    expect(textsOf('a.run-back')).toEqual(['Back']);
    await tap(allSeen('a.run-back')[0]);
    expect(standing()).toEqual(['v2-confirm']);
    await swipe(600, 300);
    expect(standing()).toEqual(['v2-tap']);
    await swipe(300, 600);
    expect(standing()).toEqual(['v2-confirm']);

    // An answer takes its card off the count, and Undo gives it back.
    await tap(allSeen('a.run-next')[0]);
    await tappable();
    // A finger's next touch, which ends the wait for the swipe's own click; without it that wait takes this tap.
    document.body.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
    await press(answerButton('proposed'));
    await until(() => undoIn('.answer-bar'), 'the answer held');
    expect(answered()).toEqual([['proposed', 'No, email only.']]);
    expect(count()).toEqual(['4 left']);
    await press600(undoIn('.answer-bar'));
    await until(() => count()[0] === '5 left', 'the count given back');

    // The end screen's cases: what was put off, and all done.
    const every = ['v2-confirm', 'v2-tap', 'v2-session', 'v2-check', 'v2-bare'];
    await go('#/run/%23end');
    site.state = answering({ chat: true, holds: every });
    await advance(60_000);
    expect(standing()).toEqual([]);
    expect(textsOf('.run-end-title')).toEqual(['5 not now']);
    expect(textsOf('.run-end a.role-primary')).toEqual(['Go to the first']);
    site.state = answering({ chat: true, liveAnswers: every.map((item) => ({ item, at: FRESH })) });
    await advance(60_000);
    expect(textsOf('.run-end-title')).toEqual(['All done']);
    await tap(allSeen('.run-end a.role-primary')[0]);
    expect(screen()).toBe('home');
  });

  it('Card: recommended first, other options, None of these', async () => {
    await signing();
    const long = 'Yes, as a field of its own with a line under it that says what it is used for. '.repeat(8).trim();
    const item = {
      ...rewritten('v2-tap', {}),
      offersNone: true,
      fields: itemOf('v2-tap').fields.flatMap((f) =>
        f.name === 'option' ? [{ ...f, text: long }, { ...f, text: 'Ask at the end' }, { ...f, text: 'None of these' }] : [f],
      ),
    };
    site.state = answering({ chat: true }, { vocab: { ...exampleDisplayV2.vocab, noneOption: 'None of these' }, items: [item] });
    await open('#/run/v2-tap');
    await tappable();
    const drawnAs = () => answerButtons().map((b) => [b.querySelector('.option-text')!.textContent, b.querySelector('.pill')?.textContent ?? null]);
    const wanted = [
      ['No, email only.', 'Recommended'],
      [long, null],
      ['Ask at the end', null],
      ['None of these', null],
    ];
    expect(drawnAs()).toEqual(wanted);
    expect(answerButtons().at(-1)!.classList.contains('none-control')).toBe(true);
    expect(textsOf('.options-title')).toEqual(['Other options']);
    // Today's answers stay under the dressed ones, and are not seen.
    expect(allSeen('button.option').every((b) => b.closest('.plain-answers') !== null)).toBe(true);
    await go('#/item/v2-tap');
    await tappable();
    expect(drawnAs()).toEqual(wanted);
  });

  it("Choosing None of these opens the decision's chat", async () => {
    const passkey = await signing();
    const item = {
      ...itemOf('v2-tap'),
      offersNone: true,
      fields: itemOf('v2-tap').fields.flatMap((f) => (f.name === 'option' ? [f, { ...f, text: 'None of these' }] : [f])),
    };
    site.state = answering({ chat: true }, { vocab: { ...exampleDisplayV2.vocab, noneOption: 'None of these' }, items: [item] });
    await open('#/run/v2-tap');
    await tappable();
    await press(answerButtons().find((b) => b.classList.contains('none-control')));
    await until(() => screen() === 'chat' && undoIn('.hold-strip'), "the chat, with Undo on it");
    expect(location.hash).toBe('#/chat/v2-tap');
    expect(textsOf('.question')).toEqual([Q_TAP]);
    expect(passkey.calls).toHaveLength(1);
    expect(posted('/api/answers').map((c) => [c.body.answer.choice, c.body.answer.text])).toEqual([['option', 'None of these']]);
  });

  it('More about this: why, if otherwise, meanwhile, where it sits, what for, asked, settles, what waits on it', async () => {
    const full = rewritten('v2-tap', {
      why: 'Fewer fields.',
      otherwise: 'The form keeps both.',
      meanwhile: 'The layout goes on.',
      context: 'The first step of the form.',
      purpose: 'To reach the sender.',
      asked: 'Asked by the form lead',
    });
    const item = { ...full, waiting: 2, fields: [...full.fields, { name: 'settles', text: 'Which fields are asked.' }] };
    site.state = answering({}, { items: [item] });
    const rows = [
      ['Why', 'Fewer fields.'],
      ['If otherwise', 'The form keeps both.'],
      ['Meanwhile', 'The layout goes on.'],
      ['Where this sits', 'The first step of the form.'],
      ['What it is for', 'To reach the sender.'],
      ['Asked', 'Asked by the form lead'],
      ['This settles', 'Which fields are asked.'],
      ['What waits on it', '2 waiting'],
    ];
    const shown = () => allSeen('.more-row').map((r) => [...r.children].map((x) => x.textContent));
    await signing();
    await open('#/item/v2-tap');
    for (const hash of ['#/item/v2-tap', '#/run/v2-tap']) {
      await go(hash);
      const toggle = () => allSeen('.more-toggle')[0]!;
      expect(toggle().textContent, hash).toBe('More about this');
      if (toggle().getAttribute('aria-expanded') !== 'true') await press(toggle());
      expect(toggle().closest('.expanded'), hash).not.toBeNull();
      expect(shown(), hash).toEqual(rows);
    }
    // On the panel what waits on it stands in the card, and the rest are its reasons.
    await go('#/');
    const toggle = allSeen('.plain-under .more-toggle')[0]!;
    expect(toggle.textContent).toBe('Reasons');
    if (toggle.getAttribute('aria-expanded') !== 'true') await press(toggle);
    expect(toggle.closest('.expanded')).not.toBeNull();
    expect(shown()).toEqual([rows.at(-1), ...rows.slice(0, -1)]);
  });

  it('Not now, Undo of the last Not now, Bring back', async () => {
    takes.on = true;
    site.state = answering({ chat: true });
    const standing = () => allSeen('article.run-card').map((c) => c.getAttribute('data-item'));
    const holds = () => site.state.holds;
    await open();
    expect(standing()).toEqual(['v2-confirm']);
    // From the panel's menu.
    await fromMenu('.later-hold');
    expect(holds()).toEqual(['v2-confirm']);
    expect(standing()).toEqual(['v2-tap']);
    // From the card's menu: the run goes on, and the one put off says so and can be brought back.
    await go('#/run/v2-tap');
    await fromMenu('.later-hold');
    expect(holds()).toEqual(['v2-confirm', 'v2-tap']);
    expect(standing()).toEqual(['v2-session']);
    await go('#/run/v2-tap');
    expect(textsOf('article.run-card .held-tag')).toEqual(['Not now']);
    await fromMenu('.later-lift');
    expect(holds()).toEqual(['v2-confirm']);
    expect(allSeen('article.run-card .held-tag')).toEqual([]);

    // With answering off the card after it keeps an Undo of the last one, and a put off card its Bring back.
    site.state = stateOf({ holds: [] });
    await advance(60_000);
    await fromMenu('.later-hold');
    expect(standing()).toEqual(['v2-session']);
    const line = () => allSeen('.held-line')[0]!;
    expect(line().textContent).toContain(`Not now: "${Q_TAP}".`);
    await press600(undoIn('.held-line'));
    expect(holds()).toEqual([]);
    expect(standing()).toEqual(['v2-tap']);
    await fromMenu('.later-hold');
    await go('#/run/v2-tap');
    await press600(allSeen('.held-line button').find((b) => b.textContent === 'Bring back'));
    expect(holds()).toEqual([]);
    expect(allSeen('.held-line')).toEqual([]);
  });

  it('Status lines, receipts (Sent, Picked up, Done), refused, already answered elsewhere', async () => {
    await signing();
    laidOut();
    const items = [itemOf('v2-tap'), SECOND];
    site.state = answering({}, { items });
    takes.refuse = 'barred';
    await open();
    await tappable();
    await press(answerButton('proposed'));
    await until(() => allSeen('.answer-bar .status-line').length === 1, 'the refusal');

    /** The one line, in the panel and then on the card, against today's for the item and in words. */
    const both = async (said: string) => {
      for (const [hash, place] of [['#/', '.plain-panel .answer-bar'], ['#/run/v2-tap', '.run .answer-bar']] as const) {
        await go(hash);
        const line = await todaysLine('v2-tap');
        expect(line, hash).toBe(said);
        expect(textsOf(`${place} .status-line`), hash).toEqual([line]);
      }
    };
    await both('Not delivered: the site refused it (this item does not take answers from here) Dismiss');
    await press600(allSeen('.status-line button').find((b) => b.textContent === 'Dismiss'));
    await until(() => allSeen('.status-line').length === 0, 'dismissed');

    const given = (state: string | null) => ({
      ...NOT_RECORDED,
      receipt: state === null ? null : { state, commit: state === 'landed' ? 'c0ffee1' : null, reason: null, at: FRESH },
    });
    for (const [state, said] of [[null, 'Sent'], ['picked-up', 'Picked up'], ['landed', 'Done c0ffee1'], ['not-recorded', 'Not delivered Dismiss']] as const) {
      site.state = answering({ yourAnswers: [given(state)] }, { items });
      await go('#/');
      await advance(60_000);
      await both(said);
    }

    // Given elsewhere: the dashboard holds it, and its receipt stands under that line.
    await go('#/');
    site.state = answering({ liveAnswers: [{ item: 'v2-tap', at: FRESH }], yourAnswers: [given('picked-up')] }, { items });
    await advance(60_000);
    for (const hash of ['#/', '#/run/v2-tap']) {
      await go(hash);
      const lines = textsOf('.answer-bar .status-line, .answer-bar .row-b p');
      expect(lines[0], hash).toContain('This dashboard holds your answer to this item, given at ');
      expect(lines, hash).toContain('Picked up');
      expect(allSeen('.plain-answers button:not([aria-disabled])'), hash).toEqual([]);
    }
  });

  it('New version, Replaced', async () => {
    site.state = answering({ chat: true });
    await open('#/group/beta');
    expect(textsOf('[data-item="v2-session"] .new-version-tag')).toEqual(['New version']);
    for (const hash of ['#/item/v2-session', '#/run/v2-session']) {
      await go(hash);
      expect(textsOf('.sheet-head .new-version-tag'), hash).toEqual(['New version']);
    }
    await go('#/group/beta');
    const replaced = app().querySelector('[data-reworked="v2-old"]')!;
    expect(textsOf('.reworked-tag', replaced)).toEqual(['Replaced']);
    // It stands right under what replaced it, and opens as today: the earlier question's own chat.
    expect(replaced.previousElementSibling!.getAttribute('data-item')).toBe('v2-session');
    await tap(replaced);
    expect(textsOf('.question')).toEqual([Q_OLD]);
  });

  it('Where to answer when it cannot be done here', async () => {
    takes.on = true;
    site.state = answering({ answering: null }, { items: [itemOf('v2-tap')] });
    await open();
    const place = exampleDisplayV2.vocab.answerPlace;
    const cases = [
      ['answering off', { answering: null }, 'v2-tap'],
      ['not this phone', { me: { label: 'Other', owner: false } }, 'v2-tap'],
      ['only at the Mac', {}, 'v2-session'],
    ] as const;
    for (const [name, over, id] of cases) {
      const item = itemOf(id);
      const question = item.fields[0]!.text;
      await go('#/');
      site.state = answering(over, { items: [item] });
      await advance(60_000);
      // The panel first says that the one before has gone, and goes on by its "Next".
      if (words().includes('That one is no longer waiting.')) await press600(allSeen('.plain-next')[0]);
      for (const hash of ['#/', `#/run/${id}`, `#/item/${id}`]) {
        await go(hash);
        expect(textsOf('.question'), `${name} ${hash}`).toEqual([question]);
        expect(textsOf('.options .option-text'), `${name} ${hash}`).toContain(item.fields[1]!.text);
        expect(allSeen(SIGNS), `${name} ${hash}`).toEqual([]);
      }
      // Today's words for the place: the panel has them, and the end of a run where nothing can be answered at all. The
      // card and the sheet have no line of their own for it, as today's have none.
      await go('#/');
      expect(textsOf('.plain-panel .screen-line'), name).toEqual([`Answer in ${place}`]);
      await go('#/run/%23end');
      if (id === 'v2-tap') expect(textsOf('.run-end p'), name).toEqual([`1 still waits for your answer. You answer in ${place}.`]);
      else {
        await go(`#/confirm/${id}/proposed`);
        expect(textsOf('.screen-line'), name).toEqual([`Answer in ${place}`]);
        expect(allSeen(SIGNS), name).toEqual([]);
      }
    }
    expect(sent.filter((c) => c.path.startsWith('/api/answer'))).toEqual([]);
  });

  it('Undo-off warning, "Face ID check off"', async () => {
    const passkey = await signing();
    const off = 'Undo is off: this answer is sent at once. Once sent, it cannot be undone.';
    site.state = answering({ answering: { ...ANSWERING_ON, undoWait: 0 } }, { items: [itemOf('v2-tap')] });
    await open('#/run/v2-tap');
    await tappable();
    expect(textsOf('.answer-caption')).toEqual([off]);
    await press(answerButton('option-1'));
    expect(textsOf('.plain-marked .plain-again')).toEqual(['Tap again to send']);
    expect([passkey.calls.length, posted('/api/answers').length], 'the first tap signs nothing').toEqual([0, 0]);
    await advance(500);
    await press(answerButton('option-1'));
    // A tap that sends locks the answers at once, before anything is signed.
    expect(allSeen('.plain-answers button[aria-disabled], .plain-answers button.selected'), 'too soon').toEqual([]);
    expect([passkey.calls.length, posted('/api/answers').length], 'too soon').toEqual([0, 0]);
    await press600(answerButton('option-1'));
    await until(() => posted('/api/answers').length > 0, 'the answer sent');
    await settle();
    expect([passkey.calls.length, posted('/api/answers').length]).toEqual([1, 1]);
    expect(answered()).toEqual([['option', 'Yes, optional']]);

    await go('#/');
    site.state = answering({ answering: { ...ANSWERING_ON, mode: 'off' } }, { items: [SECOND] });
    await advance(60_000);
    expect(textsOf('.session-head')).toEqual([expect.stringContaining('Face ID check off')]);
  });

  it('Confirm screen, heavy card', async () => {
    const passkey = await signing();
    site.state = answering({ heavy: HEAVY });
    await open('#/run/v2-confirm');
    await tappable();
    await press(answerButton('proposed'));
    await until(() => screen() === 'confirm', 'the confirm screen');
    expect(location.hash).toBe('#/confirm/v2-confirm/proposed');
    expect(textsOf('.question')).toEqual([itemOf('v2-confirm').fields[0]!.text]);
    expect(textsOf('button.confirm-this')).toEqual(['Confirm this answer']);
    expect([passkey.calls.length, posted('/api/answers').length]).toEqual([0, 0]);

    await go('#/');
    await tap(allSeen('a[href="#/heavy/g1"]')[0]);
    expect(textsOf('button')).toContain('Approve with Face ID');
  });

  it('Second tap, the site has not yet got the answer: "Sending now", the seconds and Undo stay, and Undo forgets the tap', async () => {
    await secondTapPanel();
    let arrive = () => {};
    gate = new Promise<void>((resolve) => (arrive = resolve));
    await firstTap();
    expect(sight()).toEqual({ button: AGAIN, line: expect.stringMatching(/Sending in \d+ s.*Undo/), undo: 1 });
    await secondTap();
    expect(sight()).toEqual({ button: NOW_WORDS, line: expect.stringMatching(/Sending in \d+ s.*Undo/), undo: 1 });
    expect(await stripElsewhere()).toMatch(STRIP_WAITS);
    await press600(undoIn('.hold-strip'));
    arrive();
    await until(() => words().includes('Undone. Nothing was sent.'), 'undone');
    expect(posted('/api/answers/now')).toEqual([]);

    // Left alone, the tap is asked the moment the site has the answer.
    gate = new Promise<void>((resolve) => (arrive = resolve));
    await go('#/');
    await tappable();
    await firstTap('proposed');
    await secondTap('proposed');
    expect(posted('/api/answers/now')).toEqual([]);
    arrive();
    await until(() => sight('proposed').line.includes('Sent'), 'sent');
    expect(posted('/api/answers/now')).toHaveLength(1);
  });

  it('Second tap, nothing back yet: "Sending now" on the button and the line, no Undo', async () => {
    await secondTapPanel();
    await firstTap();
    nowReplies = [later().reply];
    await secondTap();
    expect(sight()).toEqual({ button: NOW_WORDS, line: NOW_WORDS, undo: 0 });
    expect(await stripElsewhere(), 'no strip for it until it ends').toBe('');
    expect(allSeen('button').filter((b) => b.textContent === 'Undo')).toEqual([]);
  });

  it('Second tap, released: "Sent", no Undo', async () => {
    await secondTapPanel();
    await firstTap();
    await secondTap();
    expect(posted('/api/answers/now').map((c) => c.body)).toEqual([{ id: posted('/api/answers')[0]!.body.answer.id }]);
    expect(sight()).toEqual({ button: '', line: 'Sent', undo: 0 });
    expect(await stripElsewhere()).toBe('Sent');
  });

  it.each([
    ['no reply in 15 seconds', () => later().reply, 15_000],
    ['a 5xx', () => reply(503), 0],
    ['a 200 that cannot be read', () => new Response('not json', { status: 200 }), 0],
  ])('Second tap, %s: "Sending now", no Undo, asked again', async (_name, first, until15) => {
    await secondTapPanel();
    await firstTap();
    nowReplies = [first(), later().reply];
    await secondTap();
    await advance(until15);
    const sending = { button: NOW_WORDS, line: NOW_WORDS, undo: 0 };
    expect(sight()).toEqual(sending);
    expect(posted('/api/answers/now')).toHaveLength(1);
    await advance(3_000);
    expect(posted('/api/answers/now')).toHaveLength(2);
    expect(sight()).toEqual(sending);
  });

  it('Second tap, the wait runs out first: "Sending now" until then, then "Sent", no Undo', async () => {
    await secondTapPanel();
    await firstTap();
    nowReplies = [later().reply, later().reply, later().reply, later().reply];
    await secondTap();
    await advance(50_000);
    expect(sight()).toEqual({ button: NOW_WORDS, line: NOW_WORDS, undo: 0 });
    for (let i = 0; i < 15 && sight().line !== 'Sent'; i++) await advance(1_000);
    expect(sight()).toEqual({ button: '', line: 'Sent', undo: 0 });
    expect(await stripElsewhere()).toBe('Sent');
  });

  it.each([
    ['404', () => reply(404), ''],
    ['401', () => reply(401), AGAIN],
    ['403', () => reply(403), AGAIN],
    ['409', () => reply(409), AGAIN],
    ['a redirect', () => ({ type: 'opaqueredirect', status: 0 }) as unknown as Response, AGAIN],
  ])('Second tap, a clear no (%s): the seconds go on, "Could not send it sooner", Undo back and dead for 600 ms', async (_name, no, button) => {
    await secondTapPanel();
    await firstTap();
    nowReplies = [no()];
    await secondTap();
    const said = sight();
    expect(said).toEqual({ button, line: expect.stringMatching(/Sending in \d+ s/), undo: 1 });
    expect(said.line).toContain('Could not send it sooner. It goes by itself.');
    await press(undoIn('.plain-panel .answer-bar'));
    expect(posted('/api/answers/withdraw')).toEqual([]);
    expect(await stripElsewhere()).toMatch(STRIP_WAITS);
    await press600(undoIn('.hold-strip'));
    await until(() => words().includes('Undone. Nothing was sent.'), 'undone');
  });

  it('Second tap, a clear no after a call with no clear reply: "Sending now" until the wait is over, no Undo', async () => {
    await secondTapPanel();
    await firstTap();
    const taken = Date.now();
    nowReplies = [reply(503), ...Array.from({ length: 9 }, () => reply(403))];
    await secondTap();
    while (sight().line !== 'Sent') {
      expect(sight(), `${Date.now() - taken} ms after the site took it`).toEqual({ button: NOW_WORDS, line: NOW_WORDS, undo: 0 });
      expect(Date.now() - taken).toBeLessThan(65_000);
      await advance(1_000);
    }
    expect(Date.now() - taken, 'at the wait\'s end, not before').toBeGreaterThanOrEqual(60_000);
    // At once, and after 3, 10 and 30 seconds: each no after the first call was heard.
    expect(posted('/api/answers/now')).toHaveLength(4);
    expect(sight()).toEqual({ button: '', line: 'Sent', undo: 0 });
    expect(await stripElsewhere()).toBe('Sent');
  });

  it('Second tap, taken back elsewhere: "Undone. Nothing was sent."', async () => {
    await secondTapPanel();
    await firstTap();
    nowReplies = [reply(200, { state: 'withdrawn' })];
    await secondTap();
    await until(() => sight().line.includes('Undone'), 'undone');
    expect(sight()).toEqual({ button: '', line: 'Undone. Nothing was sent.', undo: 0 });
    expect(await stripElsewhere()).toBe('Undone. Nothing was sent.');
  });

  it('Second tap, the site could not store the answer: "Not delivered", answer again', async () => {
    await secondTapPanel();
    await firstTap();
    nowReplies = [reply(200, { state: 'not-stored' })];
    await secondTap();
    await until(() => sight().line.includes('Not delivered'), 'not delivered');
    expect(sight()).toEqual({ button: '', line: expect.stringContaining('Not delivered: the site could not store it. Answer again.'), undo: 0 });
    expect(words()).not.toContain('Sent');
    expect(await stripElsewhere(), 'the line alone says it, as for any refusal').toBe('');
  });

  it('Second tap, not stored, and not known until the wait ends: "No reply yet. Checking…", never "Sent", no Undo', async () => {
    await secondTapPanel();
    await firstTap();
    const taken = Date.now();
    nowReplies = Array.from({ length: 20 }, () => reply(200, { state: 'not-stored' }));
    heldReply = () => reply(503);
    await secondTap();
    while (Date.now() - taken < 150_000) {
      const { line, undo } = sight();
      const over = Date.now() - taken >= 60_000;
      expect([line, undo], `${Date.now() - taken} ms after the site took it`).toEqual([over ? 'No reply yet. Checking…' : NOW_WORDS, 0]);
      await advance(1_000);
    }
    expect(words()).not.toContain('Sent');
    expect(await stripElsewhere()).not.toContain('Sent');
  });

  it('Second tap, not stored, but the site does hold it: asked again, and "Sent"', async () => {
    await secondTapPanel();
    await firstTap();
    nowReplies = [reply(200, { state: 'not-stored' })];
    heldReply = (ids) => reply(200, { held: ids });
    await secondTap();
    expect(sight()).toEqual({ button: NOW_WORDS, line: NOW_WORDS, undo: 0 });
    await advance(3_000);
    expect(posted('/api/answers/now')).toHaveLength(2);
    expect(sight()).toEqual({ button: '', line: 'Sent', undo: 0 });
  });

  it("Where to tap twice, on today's page: a decision's own sheet and a card gone back to, not the card that comes next", async () => {
    await signing();
    site.state = answering({ sendNow: true }, { items: [itemOf('v2-tap'), SECOND] });
    const offered = () => textsOf('.options .again-words');
    const option = (k = 'proposed') => app().querySelector<HTMLButtonElement>(`.options button[data-key="${k}"]`)!;
    await openToday('#/run/v2-tap');
    await until(() => seen(app().querySelector('button.confirm')), 'the card');
    await press600(app().querySelector('button.confirm'));
    await until(() => posted('/api/answers').length === 1 && location.hash === '#/run/v2-tap2', 'the next card');
    await advance(600);
    expect(offered(), 'the card that comes next').toEqual([]);

    await go('#/run/v2-tap');
    expect(offered(), 'the card gone back to').toEqual([AGAIN]);
    await go('#/item/v2-tap');
    expect(offered(), "the decision's own sheet").toEqual([AGAIN]);
    expect(posted('/api/answers/now')).toEqual([]);
    await press600(option());
    await until(() => words().includes('Sent'), 'sent');
    expect(posted('/api/answers/now')).toHaveLength(1);
  });
});

describe('Decided', () => {
  it('Decided', async () => {
    await open('#/decided');
    expect(headings()).toEqual(['By the coordinator', 'By you']);
    expect(entriesUnder('By the coordinator')).toEqual(['d-two', 'd-three']);
    expect(entriesUnder('By you')).toEqual(['d-one', 'd-four']);
    await tap(link('#/decided/d-two'));
    expect(words()).toContain('This stands unless you change it.');
    expect(link('#/chat/d-two')).not.toBeNull();
  });
});

describe('Plan', () => {
  it('Plan', async () => {
    await open('#/plan');
    expect(words()).toContain('Holds up this piece:');
    expect(link('#/run/v2-tap')!.textContent).toBe(Q_TAP);
    for (const word of [TITLE, 'Reminder mails', 'A second language', 'Sign-up page']) expect(words()).toContain(word);

    site.state = stateOf({}, { plan: { now: { id: 'p-1', title: TITLE, done: 1, total: 3 }, next: PLAN.next, later: PLAN.later } });
    await advance(60_000);
    expect(words()).toContain('1 of 3 done');
    expect(headings()).toEqual(['Now', 'Next', 'Later']);
  });
});

describe('Tokens', () => {
  it('Tokens', async () => {
    await open('#/settings');
    await tap(link('#/tokens'));
    expect(screen()).toBe('tokens');
    expect(words()).toContain('42% of the week');
    expect(headings()).toEqual(['By model', 'Output by day', 'Output by where the work ran']);
  });
});

describe('Settings', () => {
  it('Settings', async () => {
    lock.session = SESSION;
    lock.keyAt = ANSWERING_ON.trustedKey.fingerprint;
    site.state = answering({ answering: { ...ANSWERING_ON, offOffered: true } });
    await open();
    await tap(link('#/settings'));
    expect(headings()).toEqual(['Answering', 'This Mac', 'Tokens', 'About']);
    const rows = heading('Answering')!.nextElementSibling!;
    expect(rows.textContent).toContain('Face ID check');
    expect(link('#/undo', rows)).not.toBeNull();
    expect(buttonOf('Lock')).toBeTruthy();
  });
});

describe('Chat', () => {
  it('Chat', async () => {
    const asks = (question: string) => {
      expect(screen()).toBe('chat');
      expect(app().querySelector('.question')!.textContent).toBe(question);
    };
    await open('#/item/v2-tap');
    app().querySelector<HTMLButtonElement>('button.menu-more')!.click();
    await settle();
    await tap(document.querySelector('a.later-chat'));
    asks(Q_TAP);
    await go('#/group/beta');
    await tap(app().querySelector('[data-reworked="v2-old"]'));
    asks(Q_OLD);
    await go('#/decided/d-two');
    await tap(link('#/chat/d-two'));
    asks('Save a draft every minute.');
  });
});
