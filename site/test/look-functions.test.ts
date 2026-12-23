// @vitest-environment happy-dom
// Every function of today's page, in the plain look, one case each. Each case opens the page
// through look/start.js, with the lock, the browser's network and the clock made up. Made-up values only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { ANSWERING_ON } from './fake-answering.ts';
import { fakeIdb } from './fake-idb.ts';
import { dateText } from '../public/app/model.js';

// Read by a path in a variable, so that each case fails on its own while a module is missing.
const START_JS = '../public/app/look/start.js';
const LIST_START_JS = '../public/app/look/start-list.js';
const LOCK_JS = '../public/app/lock.js';
const FETCH_JS = '../public/app/page-fetch.js';
const DEVICE_KEY_JS = '../public/app/device-key.js';

// The session that the made-up lock leaves behind it, when a case sets one.
const lock = vi.hoisted(() => ({ session: null as unknown, keyAt: null as string | null }));
vi.mock('../public/app/visit-key.js', async (original) => {
  const actual = await original<typeof import('../public/app/visit-key.js')>();
  return {
    ...actual,
    VisitKey: Object.freeze({ ...actual.VisitKey, current: () => lock.session }),
    keyAtStart: () => lock.keyAt,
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
const answering = (over: Record<string, unknown> = {}) => stateOf({ answering: ANSWERING_ON, liveAnswers: [], rpId: 'dash.example.test', ...over });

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
const network = async (url: string) => {
  const path = String(url).split('?')[0]!;
  asked.push(path);
  if (path === '/api/state') return reply(site.status, site.state);
  if (path === '/api/lock') return reply(site.lock.status, site.lock.body);
  // While the lock is up, the call that prepares its session is left unanswered.
  if (site.lock.status === 200 && (site.lock.body as any).answering === 'on') return new Promise<Response>(() => {});
  if (path === '/api/pulse') return reply(200, { seq: site.seq });
  if (path === '/api/answers/held') return reply(200, { held: [] });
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
  site = { state: stateOf(), status: 200, lock: { status: 403 }, seq: 1 };
  vi.stubGlobal('fetch', network);
  startPage();
});
afterEach(() => {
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
    expect(link('#/run'), 'the rest stays usable').not.toBeNull();
    await tap(line);
    expect(screen()).toBe('run');
  });

  it('Start', async () => {
    await open();
    expect(link('#/run')!.textContent).toBe('Start');
    await tap(link('#/run'));
    expect(screen()).toBe('run');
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

  it.todo('Held answer with Undo');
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
  it.todo('List of all, by area, with tags');
  it.todo('Run: one at a time, count left, Back and Next, swipe, end screen');
  it.todo('Card: recommended first, other options, None of these');
  it.todo("Choosing None of these opens the decision's chat");
  it.todo('More about this: why, if otherwise, meanwhile, where it sits, what for, asked, settles, what waits on it');
  it.todo('Not now, Undo of the last Not now, Bring back');
  it.todo('Status lines, receipts (Sent, Picked up, Done), refused, already answered elsewhere');
  it.todo('New version, Replaced');
  it.todo('Where to answer when it cannot be done here');
  it.todo('Undo-off warning, "Face ID check off"');
  it.todo('Confirm screen, heavy card');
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
